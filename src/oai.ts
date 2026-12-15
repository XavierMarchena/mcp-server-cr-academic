import { XMLParser } from "fast-xml-parser";
import { MAX_HARVEST_PAGES, REPOSITORIES } from "./config.js";
import type { Repository } from "./config.js";
import { fetchText, UpstreamError } from "./http.js";

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", parseTagValue: false });

export function norm(text: string): string {
  return text.normalize("NFKD").replace(/[\u0080-\uffff]/g, "").toLowerCase();
}

export interface Record {
  repo: string;
  oai_id: string;
  handle: string | null;
  title: string;
  creators: string[];
  date: string | null;
  year: number | null;
  abstract: string;
  subjects: string[];
  rights: string | null;
  language: string | null;
  urls: string[];
  host?: string | null;
  /** Document type as stored by the repository, e.g. "Colección General" or "Proyecto fin de carrera". */
  type?: string | null;
  landing_url: string | null;
  search_text(): string;
}

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

export function makeRecord(r: Omit<Record, "landing_url" | "search_text">): Record {
  return {
    ...r,
    get landing_url() {
      const own = r.host ? r.urls.find(u => hostnameOf(u) === r.host) : undefined;
      if (own) return own;
      if (r.handle) return `https://hdl.handle.net/${r.handle}`;
      return r.urls[0] || null;
    },
    search_text() {
      return [r.title, ...r.creators, r.abstract, ...r.subjects].join(" ");
    },
  };
}

export const HANDLE_RE = /(?:handle\.net\/|\/handle\/|^)((?:\d{4,}|20\.\d+(?:\.\d+)*)\/[\w.-]+)/;
const YEAR_RE = /\b(1[89]\d{2}|20\d{2}|21\d{2})\b/;

export function yearOf(date: string | null): number | null {
  const m = date?.match(YEAR_RE);
  return m ? parseInt(m[1], 10) : null;
}

export function parseRecord(el: any, repo_code: string): Record | null {
  const header = el.header || el["header"];
  if (header && (header["@_status"] === "deleted")) return null;
  const md = el.metadata || el["metadata"];
  if (!md) return null;
  const dc = md["oai_dc:dc"] || md["dc"] || md;
  const all_ = (tag: string): string[] => {
    const v = dc[`dc:${tag}`] ?? dc[tag];
    if (v == null) return [];
    const arr = Array.isArray(v) ? v : [v];
    return arr.map((x: any) => String(x).trim()).filter(Boolean);
  };
  const first = (tag: string) => all_(tag)[0] ?? null;

  let handle: string | null = null;
  const urls: string[] = [];
  for (const ident of all_("identifier")) {
    if (ident.startsWith("http://") || ident.startsWith("https://")) urls.push(ident);
    const m = ident.match(HANDLE_RE);
    if (m && !handle) handle = m[1];
  }
  const date = first("date");
  const oai_id = header ? String(header.identifier ?? header["oai:identifier"] ?? "") : "";
  return makeRecord({
    repo: repo_code,
    oai_id,
    handle,
    title: first("title") || "Untitled",
    creators: all_("creator"),
    date,
    year: yearOf(date),
    abstract: first("description") || "",
    subjects: all_("subject"),
    rights: first("rights"),
    language: first("language"),
    type: first("type"),
    urls,
    host: REPOSITORIES[repo_code]?.host ?? null,
  });
}

export interface HarvestResult { records: Record[]; truncated: boolean; fetched_at: number; }

function checkOAIError(root: any): void {
  const err = root?.["OAI-PMH"]?.error;
  if (!err) return;
  const code = typeof err === "object" ? String(err["@_code"] ?? "unknown") : "unknown";
  if (code === "noRecordsMatch") return;
  const message = typeof err === "object" ? String(err["#text"] ?? "").trim() : String(err).trim();
  throw new UpstreamError(`OAI-PMH error ${code}${message ? `: ${message}` : ""}`);
}

export class OAIClient {
  private async get(base: string, params: { [key: string]: string }): Promise<any> {
    const url = new URL(base);
    Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
    const root = parser.parse(await fetchText(url.toString(), "text/xml"));
    checkOAIError(root);
    return root;
  }
  async listRecords(repo: Repository): Promise<HarvestResult> {
    let params: { [key: string]: string } = { verb: "ListRecords", metadataPrefix: "oai_dc" };
    const out: Record[] = [];
    for (let i = 0; i < MAX_HARVEST_PAGES; i++) {
      const root = await this.get(repo.base!, params);
      const recs = root?.["OAI-PMH"]?.ListRecords?.record;
      const arr = Array.isArray(recs) ? recs : (recs ? [recs] : []);
      for (const el of arr) {
        const r = parseRecord(el, repo.code);
        if (r) out.push(r);
      }
      const tokenNode = root?.["OAI-PMH"]?.ListRecords?.resumptionToken;
      const token = typeof tokenNode === "object" && tokenNode !== null ? tokenNode["#text"] : tokenNode;
      const tokenValue = token == null ? "" : String(token).trim();
      if (!tokenValue) return { records: out, truncated: false, fetched_at: Date.now() / 1000 };
      params = { verb: "ListRecords", resumptionToken: tokenValue };
    }
    return { records: out, truncated: true, fetched_at: Date.now() / 1000 };
  }
}

export class HarvestCache {
  private data = new Map<string, HarvestResult>();
  private pending = new Map<string, Promise<HarvestResult>>();
  private failures = new Map<string, { at: number; error: unknown }>();
  constructor(
    private harvest: (repo: Repository) => Promise<HarvestResult>,
    private ttl: number,
    /** Seconds a failed harvest is remembered and re-thrown without contacting the repository again (0 disables). */
    private failureTtl: number = 0,
  ) {}
  private fresh(code: string): HarvestResult | undefined {
    const hit = this.data.get(code);
    if (hit && Date.now() / 1000 - hit.fetched_at < this.ttl) return hit;
    return undefined;
  }
  peek(code: string): HarvestResult | undefined {
    return this.fresh(code);
  }
  async get(repo: Repository): Promise<HarvestResult> {
    const hit = this.fresh(repo.code);
    if (hit) return hit;
    const failure = this.failures.get(repo.code);
    if (failure && this.failureTtl > 0 && Date.now() / 1000 - failure.at < this.failureTtl) throw failure.error;
    const inFlight = this.pending.get(repo.code);
    if (inFlight) return inFlight;
    const harvest = this.harvest(repo)
      .then(result => {
        this.failures.delete(repo.code);
        this.data.set(repo.code, result);
        return result;
      })
      .catch(error => {
        this.failures.set(repo.code, { at: Date.now() / 1000, error });
        throw error;
      })
      .finally(() => this.pending.delete(repo.code));
    this.pending.set(repo.code, harvest);
    return harvest;
  }
}
