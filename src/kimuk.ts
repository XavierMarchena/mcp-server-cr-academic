import { REPOSITORIES } from "./config.js";
import { fetchText, UpstreamError } from "./http.js";
import { HANDLE_RE, makeRecord, yearOf, type Record } from "./oai.js";

/**
 * Kímuk (CONARE's national aggregator) as a metadata fallback for UNA.
 *
 * UNA's own host currently resets/rejects HTTPS requests, so its OAI harvest
 * fails. Kímuk harvested the Repositorio UNA index (10,604 records) before
 * that, but the index is frozen in 2024 and its VuFind search API returns
 * only summary fields (no year or abstract); year and abstract are enriched
 * per record through the EndNote export. See the UNA section in README.md.
 */
export const KIMUK_BASE = "https://kimuk.conare.ac.cr";
export const KIMUK_UNA_SOURCE = "aggregator_fallback: kimuk (stale, index ends 2024)";

type FetchTextFn = (url: string, accept: string) => Promise<string>;

function namesOf(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (Array.isArray(value)) {
    return value
      .map((v) => (typeof v === "string" ? v : String((v as { name?: unknown })?.name ?? (v as { value?: unknown })?.value ?? "")))
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (value && typeof value === "object") return Object.keys(value).map((s) => s.trim()).filter(Boolean);
  return [];
}

function flattenStrings(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) flattenStrings(item, out);
  } else if (value != null) {
    const text = String(value).trim();
    if (text) out.push(text);
  }
  return out;
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/** Map one Kímuk VuFind summary record to the shared Record shape (repo UNA). */
export function parseKimukRecord(raw: any): Record | null {
  if (!raw || typeof raw !== "object" || !raw.id) return null;
  const authors = raw.authors && typeof raw.authors === "object" ? raw.authors : {};
  const creators = unique([...namesOf(authors.primary), ...namesOf(authors.secondary), ...namesOf(authors.corporate)]);
  const urls = (Array.isArray(raw.urls) ? raw.urls : [])
    .map((u: any) => (typeof u === "string" ? u : String(u?.url ?? "")))
    .filter((u: string) => /^https?:\/\//.test(u));
  let handle: string | null = null;
  for (const url of urls) {
    const m = url.match(HANDLE_RE);
    if (m) { handle = m[1]; break; }
  }
  const formats = Array.isArray(raw.formats) ? raw.formats.filter((f: unknown) => typeof f === "string") : [];
  const languages = Array.isArray(raw.languages) ? raw.languages : [];
  return makeRecord({
    repo: "UNA",
    oai_id: String(raw.id),
    handle,
    title: typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : "Untitled",
    creators,
    date: null,
    year: null,
    abstract: "",
    subjects: unique(flattenStrings(raw.subjects)),
    rights: null,
    language: typeof languages[0] === "string" ? languages[0] : null,
    type: formats[0] ?? null,
    urls,
    host: REPOSITORIES.UNA.host,
  });
}

export interface EndNoteFields {
  year: number | null;
  abstract: string;
  language: string | null;
}

/** Parse an EndNote REFER export (%D year, %X abstract, %G language; %A/%E authors are unreliable). */
export function parseEndNote(text: string): EndNoteFields {
  const fields = new Map<string, string>();
  let current: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^%([A-Z0-9])\s?(.*)$/);
    if (m) {
      current = m[1];
      fields.set(current, (fields.get(current) ? `${fields.get(current)} ` : "") + m[2].trim());
    } else if (current && line.trim()) {
      fields.set(current, `${fields.get(current) ?? ""} ${line.trim()}`);
    }
  }
  const abstract = (fields.get("X") ?? "").trim();
  const language = (fields.get("G") ?? "").trim() || null;
  return { year: yearOf(fields.get("D") ?? null), abstract, language };
}

export interface KimukSearch {
  resultCount: number;
  records: Record[];
}

export class KimukClient {
  constructor(private fetchTextFn: FetchTextFn = fetchText) {}

  async searchUna(terms: string[], dateFrom?: number, dateTo?: number, limit = 10): Promise<KimukSearch> {
    const params = new URLSearchParams({
      lookfor: terms.join(" "),
      type: "AllFields",
      page: "1",
      limit: String(limit),
    });
    params.append("filter[]", 'reponame_str:"Repositorio UNA"');
    if (dateFrom != null || dateTo != null) {
      params.append("filter[]", `publishDate:[${dateFrom ?? "*"} TO ${dateTo ?? "*"}]`);
    }
    const body = await this.fetchTextFn(`${KIMUK_BASE}/api/v1/search?${params}`, "application/json");
    let data: any;
    try {
      data = JSON.parse(body);
    } catch {
      throw new UpstreamError("Kímuk search returned invalid JSON");
    }
    const records = (Array.isArray(data?.records) ? data.records : [])
      .map((r: any) => parseKimukRecord(r))
      .filter((r: Record | null): r is Record => r !== null);
    const resultCount = typeof data?.resultCount === "number" ? data.resultCount : records.length;
    return { resultCount, records };
  }

  /** Fill in year/abstract/language from the record's EndNote export; best-effort fields are kept on failure by the caller. */
  async enrich(record: Record): Promise<Record> {
    const url = `${KIMUK_BASE}/Record/${encodeURIComponent(record.oai_id)}/Export?style=EndNote`;
    const parsed = parseEndNote(await this.fetchTextFn(url, "text/plain"));
    return makeRecord({
      repo: record.repo,
      oai_id: record.oai_id,
      handle: record.handle,
      title: record.title,
      creators: record.creators,
      date: parsed.year != null ? String(parsed.year) : record.date,
      year: parsed.year ?? record.year,
      abstract: parsed.abstract || record.abstract,
      subjects: record.subjects,
      rights: record.rights,
      language: parsed.language ?? record.language,
      type: record.type ?? null,
      urls: record.urls,
      host: record.host ?? null,
    });
  }
}
