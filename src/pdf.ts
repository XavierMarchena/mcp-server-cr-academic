import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { extractText, getDocumentProxy } from "unpdf";
import { browserPdf, browserRequested } from "./browser.js";
import { DOWNLOAD_TIMEOUT_S, MAX_API_BYTES, MAX_FILENAME_SLUG, MAX_PDF_BYTES, MAX_PDF_PAGES, PDF_PARSE_TIMEOUT_MS, REQUEST_TIMEOUT_S, RETRY_BASE_MS, USER_AGENT, restBase, type Repository } from "./config.js";
import { decodeEntities, fragmentOf, isBotWall, isOjsDownloadUrl, looksLikeHtml, minePage, searchTerms, withOjsDownload } from "./html.js";
import { imageToPdf, probeImage } from "./imagepdf.js";
import { safeFetch, UnsafeUrlError, withHostLimit } from "./netguard.js";

export type DownloadErrorCode =
  | "outside_download_dir"
  | "unsafe_url"
  | "not_configured"
  | "not_found"
  | "restricted"
  | "no_files"
  | "no_pdf"
  | "link_only"
  | "stale_link"
  | "web_article_only"
  | "blocked_by_captcha"
  | "external_login_required"
  | "metadata_only"
  | "too_large"
  | "invalid_pdf"
  | "upstream_error"
  | "write_error";

export class DownloadError extends Error {
  constructor(public readonly code: DownloadErrorCode, message: string, public readonly externalUrl?: string) {
    super(message);
    this.name = "DownloadError";
  }
}

export interface Alternative {
  repo: Repository;
  handle: string;
}

export type FindAlternatives = (doi: string) => Alternative[];

export type DownloadVia = "record" | "repository" | "link" | "openalex" | "tableau" | "figure";

export interface PdfDownload {
  repo: string;
  handle: string;
  title: string;
  path: string;
  file_name: string;
  bytes: number;
  sha256: string;
  via: DownloadVia;
  source_url: string;
}

const LINK_ONLY_MAX_TEXT = 300;
const URL_RE = /https?:\/\/[^\s"'<>]+/;
const WRAPPED_URL_RE = /(https?:\/\/[^\s"'<>]*)\n(?=[^\s"'<>]+(?:\n|$))/g;
const DOI_RE = /10\.\d{4,9}\/[^\s"'<>]+/;
const IDENTITY_PAGES = 2;
const TITLE_MATCH = 0.6;
const TITLE_STOPWORDS = new Set(["para", "como", "sobre", "entre", "desde", "with", "from", "that", "this", "using", "based"]);
const BROWSER_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const MAX_HTML_BYTES = 5 * 1024 * 1024;
const MAX_DOCUMENT_CANDIDATES = 8;
const MAX_SIBLING_PAGES = 3;
const MAX_IMAGE_CANDIDATES = 3;
const MIN_IMAGE_WIDTH = 300;

export function extractDoi(url: string): string | null {
  const m = url.match(DOI_RE);
  return m ? m[0].replace(/[.,;]+$/, "").toLowerCase() : null;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("pdf parse timeout")), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function linkOnlyUrl(data: Buffer): Promise<string | null> {
  let pdf;
  try {
    pdf = await withTimeout(getDocumentProxy(new Uint8Array(data)), PDF_PARSE_TIMEOUT_MS);
  } catch {
    return null;
  }
  if (pdf.numPages !== 1) return null;
  const { text: raw } = await withTimeout(extractText(pdf, { mergePages: true }), PDF_PARSE_TIMEOUT_MS);
  const text = raw.replace(WRAPPED_URL_RE, "$1");
  const url = text.match(URL_RE);
  if (!url) return null;
  const rest = text.replace(URL_RE, "");
  if (rest.replace(/\s+/g, "").length > LINK_ONLY_MAX_TEXT) return null;
  return url[0].replace(/[.,;]+$/, "");
}

async function firstPagesText(data: Buffer): Promise<string> {
  const pdf = await withTimeout(getDocumentProxy(new Uint8Array(data)), PDF_PARSE_TIMEOUT_MS);
  const parts: string[] = [];
  for (let i = 1; i <= Math.min(pdf.numPages, Math.min(IDENTITY_PAGES, MAX_PDF_PAGES)); i++) {
    const page = await pdf.getPage(i);
    const content = await page.getTextContent();
    parts.push(content.items.map(item => (item as { str?: string }).str ?? "").join(" "));
  }
  return parts.join("\n");
}

function titleWords(text: string): Set<string> {
  const plain = text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  return new Set((plain.match(/[a-z0-9]{4,}/g) ?? []).filter(w => !TITLE_STOPWORDS.has(w)));
}

export async function isSameDocument(data: Buffer, doi: string | null, title: string): Promise<boolean> {
  const text = await firstPagesText(data);
  if (doi && text.toLowerCase().replace(/\s+/g, "").includes(doi)) return true;
  const expected = titleWords(title);
  if (!expected.size) return false;
  const found = titleWords(text);
  let hits = 0;
  for (const word of expected) if (found.has(word)) hits++;
  return hits / expected.size >= TITLE_MATCH;
}

export function pickPdf(bitstreams: Bitstream[]): Bitstream | undefined {
  return bitstreams.find(b => /\.pdf$/i.test(b.name)) ?? bitstreams.find(b => b.mimeType === "application/pdf");
}

export interface Bitstream {
  name: string;
  sizeBytes?: number;
  mimeType?: string;
  _links: { content: { href: string } };
}

function isInside(base: string, path: string): boolean {
  const rel = relative(base, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel));
}

async function realPathOfExisting(path: string): Promise<string> {
  const names: string[] = [];
  let current = resolve(path);
  for (;;) {
    try {
      const real = await realpath(current);
      return names.length ? join(real, ...names.reverse()) : real;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      const parent = dirname(current);
      if (parent === current) return current;
      names.push(basename(current));
      current = parent;
    }
  }
}

export async function resolveOutputDir(root: string, requested?: string): Promise<string> {
  const resolvedRoot = resolve(root);
  const target = resolve(resolvedRoot, requested ?? ".");
  const outside = () => new DownloadError("outside_download_dir", `output_dir must stay inside the download folder ${resolvedRoot}`);
  if (!isInside(resolvedRoot, target)) throw outside();
  const realRoot = await realPathOfExisting(resolvedRoot);
  if (!isInside(realRoot, await realPathOfExisting(target))) throw outside();
  return target;
}

function safeHandle(handle: string): string {
  return handle.replace(/[^\w.-]+/g, "_");
}

/** Lowercase, ASCII, at most MAX_FILENAME_SLUG characters, cut at a word boundary when possible. */
function titleSlug(title: string): string {
  const plain = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (plain.length <= MAX_FILENAME_SLUG) return plain;
  const cut = plain.slice(0, MAX_FILENAME_SLUG);
  const lastBreak = cut.lastIndexOf("_");
  return (lastBreak > MAX_FILENAME_SLUG / 2 ? cut.slice(0, lastBreak) : cut).replace(/_+$/, "");
}

/** Adds `_2`, `_3`, ... before the extension when the name is already taken in `dir`. */
function uniqueFileName(dir: string, fileName: string): string {
  if (!existsSync(join(dir, fileName))) return fileName;
  const base = fileName.slice(0, -".pdf".length);
  for (let n = 2; ; n++) {
    const candidate = `${base}_${n}.pdf`;
    if (!existsSync(join(dir, candidate))) return candidate;
  }
}

/** `{title slug}_{handle}.pdf` when the record has a title, otherwise `{REPO}_{handle}.pdf`. */
export function fileNameFor(repo: string, handle: string, title?: string): string {
  const slug = title ? titleSlug(title) : "";
  if (!slug) return `${repo}_${safeHandle(handle)}.pdf`;
  return `${slug}_${safeHandle(handle)}.pdf`;
}

const RETRY_ATTEMPTS = 5;

/** Dropped connections and HTTP 429/5xx are worth another try; a definitive answer is not. */
function transient(e: unknown): boolean {
  if (!(e instanceof DownloadError) || e.code !== "upstream_error") return false;
  return /^request failed|answered HTTP (429|5\d\d)$/.test(e.message);
}

function backoff(attempt: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, RETRY_BASE_MS * 2 ** (attempt - 1)));
}

async function retrying<T>(attempt: () => Promise<T>): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await attempt();
    } catch (e) {
      if (n >= RETRY_ATTEMPTS || !transient(e)) throw e;
      await backoff(n);
    }
  }
}

async function request<T>(url: string, accept: string, timeoutS: number, read: (resp: Response) => Promise<T>): Promise<T> {
  return retrying(() => requestOnce(url, accept, timeoutS, read));
}

async function requestOnce<T>(url: string, accept: string, timeoutS: number, read: (resp: Response) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutS * 1000);
  try {
    const resp = await safeFetch(url, { headers: { "User-Agent": USER_AGENT, Accept: accept }, signal: controller.signal });
    if (resp.status === 404) throw new DownloadError("not_found", "the repository has no item or file at this address");
    if (resp.status === 401 || resp.status === 403) {
      throw new DownloadError("restricted", `the repository denied access (HTTP ${resp.status}); the file may require login`);
    }
    if (!resp.ok) throw new DownloadError("upstream_error", `the repository answered HTTP ${resp.status}`);
    return await read(resp);
  } catch (e) {
    if (e instanceof DownloadError) throw e;
    if (e instanceof UnsafeUrlError) throw new DownloadError("unsafe_url", e.message);
    throw new DownloadError("upstream_error", `request failed: ${(e as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
}

function readJson(resp: Response): Promise<any> {
  return readCapped(resp, MAX_API_BYTES).then(body => JSON.parse(body.toString("utf8")));
}

async function readCapped(resp: Response, maxBytes: number): Promise<Buffer> {
  if (Number(resp.headers.get("content-length")) > maxBytes) {
    throw new DownloadError("too_large", `the file is larger than ${maxBytes} bytes`);
  }
  const reader = resp.body?.getReader();
  if (!reader) throw new DownloadError("upstream_error", "the repository returned an empty response");
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new DownloadError("too_large", `the file is larger than ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

interface RecordPdf {
  title: string;
  doi: string | null;
  /** Name of the bitstream, which often names the topic more precisely than the record title. */
  name: string;
  data: Buffer;
  sourceUrl: string;
}

function recordDoi(item: { metadata?: Record<string, { value?: string }[]> }): string | null {
  for (const field of ["dc.identifier.doi", "dc.relation"]) {
    for (const entry of item.metadata?.[field] ?? []) {
      const doi = extractDoi(entry.value ?? "");
      if (doi) return doi;
    }
  }
  return null;
}

async function recordItem(repo: Repository, handle: string): Promise<{ item: any; files: Bitstream[] }> {
  const api = repo.verified ? restBase(repo) : null;
  if (!api) throw new DownloadError("not_configured", `${repo.code} is not configured for downloads`);
  const timeoutMs = REQUEST_TIMEOUT_S;

  const item = await request(`${api}/pid/find?id=${encodeURIComponent(handle)}`, "application/json", timeoutMs, readJson);
  const bundles = await request(`${api}/core/items/${item.uuid}/bundles`, "application/json", timeoutMs, readJson);
  const original = (bundles._embedded?.bundles ?? []).find((b: { name: string }) => b.name === "ORIGINAL");
  if (!original) return { item, files: [] };
  const listing = await request(original._links.bitstreams.href, "application/json", timeoutMs, readJson);
  return { item, files: listing._embedded?.bitstreams ?? [] };
}

export interface RecordFiles {
  has_pdf: boolean;
  /** Present when the repository holds no files at all and the full text lives behind a login elsewhere. */
  access?: "metadata_only";
  external_url?: string;
}

/**
 * UNED deposits graduation projects as metadata only: the item has no bundles, and its
 * `dc.identifier.uri` points at an Aleph MEDIA service that answers with a patron login.
 * Other repositories signal the same situation with any `service_type=MEDIA` link.
 */
function fullTextBehindLogin(item: { metadata?: Record<string, { value?: string }[]> }): string | null {
  for (const entry of item.metadata?.["dc.identifier.uri"] ?? []) {
    const url = String(entry.value ?? "");
    if (/service_type=MEDIA/i.test(url) && /aleph/i.test(url)) return url;
  }
  return null;
}

export async function recordFiles(repo: Repository, handle: string): Promise<RecordFiles> {
  const { item, files } = await recordItem(repo, handle);
  if (files.length) return { has_pdf: pickPdf(files) !== undefined };
  const loginUrl = fullTextBehindLogin(item);
  return loginUrl ? { has_pdf: false, access: "metadata_only", external_url: loginUrl } : { has_pdf: false };
}

async function fetchRecordPdf(repo: Repository, handle: string): Promise<RecordPdf> {
  const { item, files } = await recordItem(repo, handle);
  if (!files.length) {
    const loginUrl = fullTextBehindLogin(item);
    if (loginUrl) {
      throw new DownloadError(
        "external_login_required",
        `the repository keeps only the metadata for this record; the full text sits behind an institutional login at ${loginUrl}`,
        loginUrl,
      );
    }
    throw new DownloadError("no_files", "the record has no files");
  }
  const pdf = pickPdf(files);
  if (!pdf) {
    throw new DownloadError("no_pdf", `the record has no PDF; its files are: ${files.map(f => f.name).join(", ")}`);
  }
  if ((pdf.sizeBytes ?? 0) > MAX_PDF_BYTES) {
    throw new DownloadError("too_large", `the file is larger than ${MAX_PDF_BYTES} bytes`);
  }
  const sourceUrl = pdf._links.content.href;
  const data = await request(sourceUrl, "application/pdf, */*", DOWNLOAD_TIMEOUT_S, r => readCapped(r, MAX_PDF_BYTES));
  if (data.subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new DownloadError("invalid_pdf", "the downloaded file does not start with a PDF header");
  }
  return { title: String(item.name ?? ""), doi: recordDoi(item), name: pdf.name, data, sourceUrl };
}

async function openAlexPdfUrls(doi: string): Promise<string[]> {
  const work = await request(`https://api.openalex.org/works/doi:${encodeURIComponent(doi)}`, "application/json", REQUEST_TIMEOUT_S, readJson);
  const urls: unknown[] = [work.best_oa_location?.pdf_url, ...(work.locations ?? []).map((l: { pdf_url?: string }) => l.pdf_url)];
  return [...new Set(urls.filter((u): u is string => typeof u === "string" && /^https?:\/\//.test(u)))].slice(0, 3);
}

interface ResolvedPdf {
  data: Buffer;
  via: DownloadVia;
  sourceUrl: string;
}

/** Why a link-only record could not be followed, when "no open copy" is not the whole story. */
type Diagnosis = "stale_link" | "blocked_by_captcha" | "web_article_only";

interface LinkContext {
  /** The address the repository deposited, fragment included. */
  link: string;
  /** The address tried first: the DOI URL when the record carries one. */
  primary: string;
  doi: string | null;
  title: string;
  /** Record title plus bitstream name, used to search the linked site. */
  keys: string[];
  self: { code: string; handle: string };
  findAlternatives: FindAlternatives;
}

interface ResolveOutcome {
  resolved?: ResolvedPdf;
  attempts: string[];
  diagnosis?: Diagnosis;
}

type Candidate =
  | { kind: "document"; data: Buffer }
  | { kind: "page"; html: string }
  | { kind: "blocked" }
  | { kind: "failed"; error: DownloadError };

type RawResult = { data: Buffer; contentType: string } | { error: DownloadError };

async function fetchRaw(url: string, accept: string, ua: string = USER_AGENT): Promise<RawResult> {
  const host = new URL(url).hostname;
  return withHostLimit(host, async () => {
    for (let n = 1; ; n++) {
      const outcome = await fetchRawOnce(url, accept, ua);
      if (!("error" in outcome) || n >= RETRY_ATTEMPTS || !transient(outcome.error)) return outcome;
      await backoff(n);
    }
  });
}

async function fetchRawOnce(url: string, accept: string, ua: string): Promise<RawResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_S * 1000);
  try {
    const resp = await safeFetch(url, { headers: { "User-Agent": ua, Accept: accept }, signal: controller.signal });
    if (resp.status === 404) return { error: new DownloadError("not_found", "the repository has no item or file at this address") };
    if (resp.status === 401 || resp.status === 403) {
      return { error: new DownloadError("restricted", `the repository denied access (HTTP ${resp.status}); the file may require login`) };
    }
    if (!resp.ok) return { error: new DownloadError("upstream_error", `the repository answered HTTP ${resp.status}`) };
    const contentType = resp.headers.get("content-type") ?? "";
    const textual = /html|xhtml|xml|json|text\//i.test(contentType);
    try {
      const data = await readCapped(resp, textual ? MAX_HTML_BYTES : MAX_PDF_BYTES);
      // Some hosts (e.g. Open Journal Systems) answer the configured User-Agent with a
      // bot-protection challenge but serve the file to a browser. Retry once with one.
      if (ua === USER_AGENT && textual) {
        const text = data.toString("utf8");
        if (isBotWall(text)) return fetchRaw(url, accept, BROWSER_USER_AGENT);
      }
      return { data, contentType };
    } catch (e) {
      return { error: e instanceof DownloadError ? e : new DownloadError("upstream_error", `request failed: ${(e as Error).message}`) };
    }
  } catch (e) {
    if (e instanceof UnsafeUrlError) return { error: new DownloadError("unsafe_url", e.message) };
    return { error: e instanceof DownloadError ? e : new DownloadError("upstream_error", `request failed: ${(e as Error).message}`) };
  } finally {
    clearTimeout(timer);
  }
}

/** Classifies what a candidate URL answers with: the document, the page holding it, or a bot wall. */
async function fetchCandidate(url: string): Promise<Candidate> {
  const outcome = await fetchRaw(url, "application/pdf,text/html,*/*");
  if ("error" in outcome) return { kind: "failed", error: outcome.error };
  const { data, contentType } = outcome;
  if (data.subarray(0, 5).toString("latin1") === "%PDF-") return { kind: "document", data };
  const text = data.toString("utf8");
  if (isBotWall(text)) return { kind: "blocked" };
  if (looksLikeHtml(text) || /html|xhtml/i.test(contentType)) return { kind: "page", html: text };
  return { kind: "failed", error: new DownloadError("invalid_pdf", "the downloaded file does not start with a PDF header") };
}

async function fetchImage(url: string): Promise<{ data: Buffer } | { error: string }> {
  const outcome = await fetchRaw(url, "image/png,image/jpeg,*/*");
  if ("error" in outcome) return { error: outcome.error.message };
  const probe = probeImage(outcome.data);
  if (!probe) return { error: "not a PNG or JPEG" };
  if (!probe.supported) return { error: "unsupported image encoding" };
  if (probe.width < MIN_IMAGE_WIDTH) return { error: `only ${probe.width}px wide` };
  return { data: outcome.data };
}

function matchesTitle(text: string, expected: Set<string>): boolean {
  if (!expected.size || !text.trim()) return true;
  const found = titleWords(text);
  let hits = 0;
  for (const word of expected) if (found.has(word)) hits++;
  return hits / expected.size >= TITLE_MATCH;
}

const CONTENTISH_NAME = /(graf|chart|info|figur|cuadro|tabla|evol|distrib|indicador|resultado|estadist)/i;

function figureScore(url: string, expected: Set<string>): number {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 0;
  }
  const name = decodeURIComponent(parsed.pathname.split("/").pop() ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "");
  let score = CONTENTISH_NAME.test(name) ? 3 : 0;
  if (parsed.pathname.includes("/uploads/")) score += 2;
  for (const word of expected) if (name.includes(word)) { score += 2; break; }
  return score;
}

interface ImageCandidate {
  url: string;
  /** Page text the candidate came from; empty when the record's own landing page offered it. */
  text: string;
}

function selectImages(candidates: ImageCandidate[], limit: number, title: string): ImageCandidate[] {
  const expected = titleWords(title);
  return candidates
    .filter(candidate => matchesTitle(candidate.text, expected))
    .map(candidate => ({ candidate, score: figureScore(candidate.url, expected) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(entry => entry.candidate);
}

function originOf(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** A DOI resolver forwards to the publisher, so it is never the site that should be searched. */
function isDoiResolver(origin: string): boolean {
  try {
    const host = new URL(origin).hostname;
    return host === "doi.org" || host.endsWith(".doi.org");
  } catch {
    return true;
  }
}

/** Looks the linked site up through the WordPress REST API, which most Costa Rican repositories use. */
async function wpSearchPages(origin: string, terms: string[], attempts: string[]): Promise<string[]> {
  const found: string[] = [];
  for (const type of ["pages", "posts"]) {
    if (found.length) break;
    const url = `${origin}/wp-json/wp/v2/${type}?search=${encodeURIComponent(terms.join(" "))}&per_page=${MAX_SIBLING_PAGES}&_fields=link`;
    const outcome = await fetchRaw(url, "application/json");
    if ("error" in outcome) {
      attempts.push(`${url}: ${outcome.error.message}`);
      continue;
    }
    try {
      const rows: unknown = JSON.parse(outcome.data.toString("utf8"));
      for (const row of Array.isArray(rows) ? rows : []) {
        const link = (row as { link?: unknown })?.link;
        if (typeof link === "string" && !found.includes(link)) found.push(link);
      }
    } catch (e) {
      attempts.push(`${url}: ${(e as Error).message}`);
    }
  }
  return found;
}

/** Maps `public.tableau.com/static/images/…` back to the interactive view a browser could print. */
function tableauViewUrl(staticUrl: string): string | null {
  const match = staticUrl.match(/\/static\/images\/[^/]+\/(.+?)\/[^/]+\/\d+(?:_rss)?\.png$/i);
  return match ? `https://public.tableau.com/views/${match[1]}` : null;
}

async function resolveLinkedDocument(ctx: LinkContext): Promise<ResolveOutcome> {
  const attempts: string[] = [];
  const label = (e: unknown) => (e as Error).message;
  const note = (url: string, message: string) => attempts.push(`${url}: ${message}`);
  let blocked = false;
  let staleAnchor = false;
  let attemptedFigure = false;

  // 1) Another harvested record may hold the real file for the same DOI.
  for (const alt of ctx.doi ? ctx.findAlternatives(ctx.doi) : []) {
    if (alt.repo.code === ctx.self.code && alt.handle === ctx.self.handle) continue;
    const name = `${alt.repo.code} ${alt.handle}`;
    try {
      const copy = await fetchRecordPdf(alt.repo, alt.handle);
      if (!(await linkOnlyUrl(copy.data))) {
        return { resolved: { data: copy.data, via: "repository", sourceUrl: copy.sourceUrl }, attempts };
      }
      attempts.push(`${name}: also a link`);
    } catch (e) {
      attempts.push(`${name}: ${label(e)}`);
    }
  }

  const queue: { url: string; via: DownloadVia }[] = [{ url: ctx.primary, via: "link" }];
  if (ctx.link !== ctx.primary) queue.push({ url: ctx.link, via: "link" });
  if (ctx.doi) {
    try {
      for (const url of await openAlexPdfUrls(ctx.doi)) queue.push({ url, via: "openalex" });
    } catch (e) {
      attempts.push(`openalex: ${label(e)}`);
    }
  }

  const seen = new Set<string>();
  const visited: string[] = [];
  const tableau: ImageCandidate[] = [];
  const figures: ImageCandidate[] = [];
  let searchedSite = false;

  // 2) The linked page may be a hub whose section was moved or rebuilt. Search the same site
  //    for pages about this record and mine those instead; every asset found there is checked
  //    against the record title so a neighbouring dashboard is never taken for this one.
  const searchLinkedSite = async (): Promise<void> => {
    const terms = searchTerms(ctx.keys);
    const origin = originOf(ctx.link);
    if (!visited.length || !origin || !terms.length || isDoiResolver(origin)) return;
    for (const sibling of (await wpSearchPages(origin, terms, attempts)).slice(0, MAX_SIBLING_PAGES)) {
      if (seen.has(sibling)) continue;
      seen.add(sibling);
      const outcome = await fetchCandidate(sibling);
      if (outcome.kind === "blocked") {
        blocked = true;
        note(sibling, "answers with a bot-protection challenge");
        continue;
      }
      if (outcome.kind !== "page") {
        note(sibling, outcome.kind === "failed" ? label(outcome.error) : "holds a document that is not this record");
        continue;
      }
      const assets = minePage(outcome.html, sibling);
      const gate = `${assets.title} ${assets.text} ${fragmentOf(ctx.link) ?? ""}`.trim();
      for (const pdf of assets.pdfs) queue.push({ url: pdf, via: "link" });
      for (const render of assets.tableau) if (!tableau.some(t => t.url === render)) tableau.push({ url: render, text: gate });
      for (const image of assets.images) if (!figures.some(f => f.url === image)) figures.push({ url: image, text: gate });
      visited.push(sibling);
    }
  };

  while (queue.length && seen.size < MAX_DOCUMENT_CANDIDATES) {
    const { url, via } = queue.shift()!;
    if (seen.has(url)) continue;
    seen.add(url);

    const outcome = await fetchCandidate(url);
    if (outcome.kind === "failed") {
      note(url, label(outcome.error));
      continue;
    }
    if (outcome.kind === "blocked") {
      blocked = true;
      note(url, "answers with a bot-protection challenge");
      if (isOjsDownloadUrl(url)) queue.unshift({ url: withOjsDownload(url), via });
      continue;
    }
    if (outcome.kind === "document") {
      if (await linkOnlyUrl(outcome.data)) {
        note(url, "also a link page");
        continue;
      }
      if (!(await isSameDocument(outcome.data, ctx.doi, ctx.title))) {
        note(url, "a different document");
        continue;
      }
      return { resolved: { data: outcome.data, via, sourceUrl: url }, attempts };
    }

    const assets = minePage(outcome.html, url);
    visited.push(url);
    const fragment = fragmentOf(url);
    if (fragment && !decodeEntities(outcome.html).includes(fragment)) {
      staleAnchor = true;
      note(url, `the linked section #${fragment} is no longer on the page`);
    }
    if (!assets.pdfs.length) note(url, "a page that lists no document");
    for (const pdf of assets.pdfs) queue.push({ url: pdf, via });
    for (const render of assets.tableau) if (!tableau.some(t => t.url === render)) tableau.push({ url: render, text: "" });
    for (const image of assets.images) if (!figures.some(f => f.url === image)) figures.push({ url: image, text: "" });

    if (!queue.length && !searchedSite) {
      searchedSite = true;
      await searchLinkedSite();
    }
  }

  // 3) A dashboard render or a figure from the article beats returning nothing at all.
  for (const candidate of selectImages(tableau, MAX_IMAGE_CANDIDATES, ctx.title)) {
    const fetched = await fetchImage(candidate.url);
    if ("error" in fetched) {
      note(candidate.url, fetched.error);
      continue;
    }
    try {
      return { resolved: { data: imageToPdf([fetched.data]), via: "tableau", sourceUrl: candidate.url }, attempts };
    } catch (e) {
      note(candidate.url, label(e));
    }
  }
  for (const candidate of selectImages(figures, MAX_IMAGE_CANDIDATES, ctx.title)) {
    attemptedFigure = true;
    const fetched = await fetchImage(candidate.url);
    if ("error" in fetched) {
      note(candidate.url, fetched.error);
      continue;
    }
    try {
      return { resolved: { data: imageToPdf([fetched.data]), via: "figure", sourceUrl: candidate.url }, attempts };
    } catch (e) {
      note(candidate.url, label(e));
    }
  }

  // 4) When a browser is opted in, let it render the page a plain fetch could not read.
  if (browserRequested()) {
    const renderable = [ctx.link, ...tableau.map(t => tableauViewUrl(t.url))].filter((u): u is string => typeof u === "string");
    for (const target of renderable) {
      const printed = await browserPdf(target);
      if (printed) return { resolved: { data: printed, via: "link", sourceUrl: target }, attempts };
      note(target, "no configured browser could render it");
    }
  }

  const diagnosis: Diagnosis | undefined = staleAnchor ? "stale_link" : blocked ? "blocked_by_captcha" : attemptedFigure ? "web_article_only" : undefined;
  return { attempts, diagnosis };
}

const DIAGNOSIS_TEXT: Record<Diagnosis, string> = {
  stale_link: "The linked section is no longer on that page, so there is nothing to fetch there.",
  blocked_by_captcha: "The linked site answers with a bot-protection challenge instead of the document.",
  web_article_only: "The linked address is a web page rather than a document, and it offers no file to download.",
};

export async function downloadPdf(
  repo: Repository,
  handle: string,
  dir: string,
  findAlternatives: FindAlternatives = () => [],
): Promise<PdfDownload> {
  const record = await fetchRecordPdf(repo, handle);
  let data = record.data;
  let sourceUrl = record.sourceUrl;
  let via: DownloadVia = "record";

  const stubLink = await linkOnlyUrl(data);
  if (stubLink) {
    const doi = record.doi ?? extractDoi(stubLink);
    const link = doi ? `https://doi.org/${doi}` : stubLink;
    const { resolved, attempts, diagnosis } = await resolveLinkedDocument({
      link: stubLink,
      primary: link,
      doi,
      title: record.title,
      keys: [record.name, record.title],
      self: { code: repo.code, handle },
      findAlternatives,
    });
    if (!resolved) {
      const detail = diagnosis ? `${DIAGNOSIS_TEXT[diagnosis]} ` : "No open copy was found. ";
      throw new DownloadError(
        diagnosis ?? "link_only",
        `the repository holds a one-page link to the document, not the document itself; the content is at ${link}. ` +
          `${detail}Tried: ${attempts.join("; ") || "nothing"}`,
        link,
      );
    }
    data = resolved.data;
    sourceUrl = resolved.sourceUrl;
    via = resolved.via;
  }

  const fileName = uniqueFileName(dir, fileNameFor(repo.code, handle, record.title));
  const path = join(dir, fileName);
  const partial = join(dir, `.${fileName}.${process.pid}.${Date.now()}.part`);
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(partial, data);
    await rename(partial, path);
  } catch (e) {
    await rm(partial, { force: true }).catch(() => {});
    throw new DownloadError("write_error", `could not write ${path}: ${(e as Error).message}`);
  }

  return {
    repo: repo.code,
    handle,
    title: record.title,
    path,
    file_name: fileName,
    bytes: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
    via,
    source_url: sourceUrl,
  };
}
