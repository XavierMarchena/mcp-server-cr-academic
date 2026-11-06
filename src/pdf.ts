import { createHash } from "node:crypto";
import { mkdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { extractText, getDocumentProxy } from "unpdf";
import { DOWNLOAD_TIMEOUT_S, MAX_PDF_BYTES, REQUEST_TIMEOUT_S, USER_AGENT, restBase, type Repository } from "./config.js";

export type DownloadErrorCode =
  | "outside_download_dir"
  | "not_configured"
  | "not_found"
  | "restricted"
  | "no_files"
  | "no_pdf"
  | "link_only"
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

export type DownloadVia = "record" | "repository" | "link" | "openalex";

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

export function extractDoi(url: string): string | null {
  const m = url.match(DOI_RE);
  return m ? m[0].replace(/[.,;]+$/, "").toLowerCase() : null;
}

export async function linkOnlyUrl(data: Buffer): Promise<string | null> {
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(data));
  } catch {
    return null;
  }
  if (pdf.numPages !== 1) return null;
  const { text: raw } = await extractText(pdf, { mergePages: true });
  const text = raw.replace(WRAPPED_URL_RE, "$1");
  const url = text.match(URL_RE);
  if (!url) return null;
  const rest = text.replace(URL_RE, "");
  if (rest.replace(/\s+/g, "").length > LINK_ONLY_MAX_TEXT) return null;
  return url[0].replace(/[.,;]+$/, "");
}

async function firstPagesText(data: Buffer): Promise<string> {
  const pdf = await getDocumentProxy(new Uint8Array(data));
  const parts: string[] = [];
  for (let i = 1; i <= Math.min(pdf.numPages, IDENTITY_PAGES); i++) {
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

export function fileNameFor(repo: string, handle: string): string {
  return `${repo}_${handle.replace(/[^\w.-]+/g, "_")}.pdf`;
}

async function request<T>(url: string, accept: string, timeoutS: number, read: (resp: Response) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutS * 1000);
  try {
    const resp = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: accept }, signal: controller.signal });
    if (resp.status === 404) throw new DownloadError("not_found", "the repository has no item or file at this address");
    if (resp.status === 401 || resp.status === 403) {
      throw new DownloadError("restricted", `the repository denied access (HTTP ${resp.status}); the file may require login`);
    }
    if (!resp.ok) throw new DownloadError("upstream_error", `the repository answered HTTP ${resp.status}`);
    return await read(resp);
  } catch (e) {
    if (e instanceof DownloadError) throw e;
    throw new DownloadError("upstream_error", `request failed: ${(e as Error).message}`);
  } finally {
    clearTimeout(timer);
  }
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

async function fetchPdfBytes(url: string): Promise<Buffer> {
  const data = await request(url, "application/pdf, */*", DOWNLOAD_TIMEOUT_S, r => readCapped(r, MAX_PDF_BYTES));
  if (data.subarray(0, 5).toString("latin1") !== "%PDF-") {
    throw new DownloadError("invalid_pdf", "the downloaded file does not start with a PDF header");
  }
  return data;
}

interface RecordPdf {
  title: string;
  doi: string | null;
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

  const item = await request(`${api}/pid/find?id=${encodeURIComponent(handle)}`, "application/json", timeoutMs, r => r.json());
  const bundles = await request(`${api}/core/items/${item.uuid}/bundles`, "application/json", timeoutMs, r => r.json());
  const original = (bundles._embedded?.bundles ?? []).find((b: { name: string }) => b.name === "ORIGINAL");
  if (!original) return { item, files: [] };
  const listing = await request(original._links.bitstreams.href, "application/json", timeoutMs, r => r.json());
  return { item, files: listing._embedded?.bitstreams ?? [] };
}

export interface RecordFiles {
  has_pdf: boolean;
}

export async function recordFiles(repo: Repository, handle: string): Promise<RecordFiles> {
  const { files } = await recordItem(repo, handle);
  return { has_pdf: pickPdf(files) !== undefined };
}

async function fetchRecordPdf(repo: Repository, handle: string): Promise<RecordPdf> {
  const { item, files } = await recordItem(repo, handle);
  if (!files.length) throw new DownloadError("no_files", "the record has no files");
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
  return { title: String(item.name ?? ""), doi: recordDoi(item), data, sourceUrl };
}

async function openAlexPdfUrls(doi: string): Promise<string[]> {
  const work = await request(`https://api.openalex.org/works/doi:${encodeURIComponent(doi)}`, "application/json", REQUEST_TIMEOUT_S, r => r.json());
  const urls: unknown[] = [work.best_oa_location?.pdf_url, ...(work.locations ?? []).map((l: { pdf_url?: string }) => l.pdf_url)];
  return [...new Set(urls.filter((u): u is string => typeof u === "string" && /^https?:\/\//.test(u)))].slice(0, 3);
}

interface ResolvedPdf {
  data: Buffer;
  via: DownloadVia;
  sourceUrl: string;
}

async function resolveLinkedDocument(
  link: string,
  doi: string | null,
  title: string,
  self: { code: string; handle: string },
  findAlternatives: FindAlternatives,
): Promise<{ resolved?: ResolvedPdf; attempts: string[] }> {
  const attempts: string[] = [];
  const label = (e: unknown) => (e as Error).message;

  for (const alt of doi ? findAlternatives(doi) : []) {
    if (alt.repo.code === self.code && alt.handle === self.handle) continue;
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

  const candidates: { url: string; via: DownloadVia }[] = [{ url: link, via: "link" }];
  if (doi) {
    try {
      for (const url of await openAlexPdfUrls(doi)) candidates.push({ url, via: "openalex" });
    } catch (e) {
      attempts.push(`openalex: ${label(e)}`);
    }
  }

  const seen = new Set<string>();
  for (const { url, via } of candidates) {
    if (seen.has(url)) continue;
    seen.add(url);
    try {
      const data = await fetchPdfBytes(url);
      if (await linkOnlyUrl(data)) {
        attempts.push(`${url}: also a link page`);
        continue;
      }
      if (!(await isSameDocument(data, doi, title))) {
        attempts.push(`${url}: a different document`);
        continue;
      }
      return { resolved: { data, via, sourceUrl: url }, attempts };
    } catch (e) {
      attempts.push(`${url}: ${label(e)}`);
    }
  }
  return { attempts };
}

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
    const { resolved, attempts } = await resolveLinkedDocument(link, doi, record.title, { code: repo.code, handle }, findAlternatives);
    if (!resolved) {
      throw new DownloadError(
        "link_only",
        `the repository holds a one-page link to the document, not the document itself; the content is at ${link}. ` +
          `No open copy was found. Tried: ${attempts.join("; ") || "nothing"}`,
        link,
      );
    }
    data = resolved.data;
    sourceUrl = resolved.sourceUrl;
    via = resolved.via;
  }

  const fileName = fileNameFor(repo.code, handle);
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
