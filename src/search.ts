import { norm, type Record } from "./oai.js";

export interface SearchOptions {
  terms: string[];
  date_from?: number;
  date_to?: number;
}

const normalizedText = new WeakMap<Record, string>();

function blobOf(rec: Record): string {
  let blob = normalizedText.get(rec);
  if (blob === undefined) {
    blob = norm(rec.search_text());
    normalizedText.set(rec, blob);
  }
  return blob;
}

export function searchRecords(records: Record[], opts: SearchOptions): Record[] {
  const { terms, date_from, date_to } = opts;
  return records
    .filter(rec => {
      if (date_from != null && (rec.year == null || rec.year < date_from)) return false;
      if (date_to != null && (rec.year == null || rec.year > date_to)) return false;
      const blob = blobOf(rec);
      return terms.every(t => blob.includes(t));
    })
    .sort((a, b) => (b.year || 0) - (a.year || 0) || a.title.localeCompare(b.title));
}
