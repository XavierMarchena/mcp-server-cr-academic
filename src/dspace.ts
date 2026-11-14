import { MAX_HARVEST_PAGES } from "./config.js";
import type { Repository } from "./config.js";
import { fetchText } from "./http.js";
import { makeRecord, yearOf, type HarvestResult, type Record } from "./oai.js";

const PAGE_SIZE = 100;
const PARALLEL_PAGES = 8;

interface MetadataValue { value: string }
interface DSpaceItem {
  uuid: string;
  handle?: string | null;
  name?: string | null;
  metadata?: { [key: string]: MetadataValue[] | undefined };
}

export function parseItem(item: DSpaceItem, repo: Repository): Record | null {
  if (!item?.uuid) return null;
  const md = item.metadata ?? {};
  const vals = (key: string): string[] => (md[key] ?? []).map(v => String(v.value).trim()).filter(Boolean);
  const first = (key: string): string | null => vals(key)[0] ?? null;

  const handle = item.handle ?? null;
  const urls: string[] = [];
  if (handle && repo.host) urls.push(`https://${repo.host}/handle/${handle}`);
  for (const u of vals("dc.identifier.uri")) if (!urls.includes(u)) urls.push(u);

  const date = first("dc.date.issued");
  return makeRecord({
    repo: repo.code,
    oai_id: item.uuid,
    handle,
    title: first("dc.title") || item.name || "Untitled",
    creators: vals("dc.contributor.author"),
    date,
    year: yearOf(date),
    abstract: first("dc.description.abstract") || "",
    subjects: vals("dc.subject"),
    rights: first("dc.rights"),
    language: first("dc.language.iso"),
    type: first("dc.type"),
    urls,
    host: repo.host,
  });
}

interface SearchPage {
  objects: { _embedded?: { indexableObject?: DSpaceItem } }[];
  totalPages: number;
}

async function fetchPage(repo: Repository, page: number): Promise<SearchPage> {
  const params = new URLSearchParams({ query: "*", dsoType: "item", size: String(PAGE_SIZE), page: String(page) });
  const body = JSON.parse(await fetchText(`${repo.base}/discover/search/objects?${params}`, "application/json"));
  const result = body?._embedded?.searchResult;
  return {
    objects: result?._embedded?.objects ?? [],
    totalPages: result?.page?.totalPages ?? 0,
  };
}

export class DSpaceClient {
  async listItems(repo: Repository): Promise<HarvestResult> {
    const first = await fetchPage(repo, 0);
    const pages = Math.min(first.totalPages, MAX_HARVEST_PAGES);
    const pageResults: SearchPage[] = [first];
    for (let start = 1; start < pages; start += PARALLEL_PAGES) {
      const batch = [];
      for (let page = start; page < Math.min(start + PARALLEL_PAGES, pages); page++) batch.push(fetchPage(repo, page));
      pageResults.push(...await Promise.all(batch));
    }
    const out: Record[] = [];
    for (const p of pageResults) {
      for (const o of p.objects) {
        const r = parseItem(o._embedded?.indexableObject as DSpaceItem, repo);
        if (r) out.push(r);
      }
    }
    return { records: out, truncated: first.totalPages > MAX_HARVEST_PAGES, fetched_at: Date.now() / 1000 };
  }
}
