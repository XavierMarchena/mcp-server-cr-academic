import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { REPOSITORIES, CACHE_TTL_SECONDS, type Repository } from "./config.js";
import { OAIClient, HarvestCache, norm, type Record as Rec } from "./oai.js";
import { DSpaceClient } from "./dspace.js";
import { STYLES, format_citation } from "./citations.js";

export const SERVER_VERSION = "0.2.0";

function verifiedRepos(codes?: string[] | null): Repository[] {
  if (!codes) return Object.values(REPOSITORIES).filter(r => r.verified);
  return codes.map(c => {
    const r = REPOSITORIES[c.trim().toUpperCase()];
    if (!r) throw new Error(`unknown institution '${c}'`);
    return r;
  });
}

function normalizeHandle(handle: string): string {
  return handle.trim().replace(/^https?:\/\/hdl\.handle\.net\//i, "");
}

export function createServer(): McpServer {
  const mcp = new McpServer({ name: "mcp-server-cr-academic", version: SERVER_VERSION });
  const oai = new OAIClient();
  const dspace = new DSpaceClient();
  const cache = new HarvestCache(
    repo => (repo.harvest === "dspace" ? dspace.listItems(repo) : oai.listRecords(repo)),
    CACHE_TTL_SECONDS,
  );

  async function collect(repos: Repository[]) {
    const records: Rec[] = [];
    const sources: Record<string, { status: string; records_scanned: number }> = {};
    const outcomes = await Promise.all(repos.map(async repo => {
      if (!repo.verified || !repo.base) {
        return { repo, status: "not_configured", records: [] as Rec[], records_scanned: 0 };
      }
      try {
        const h = await cache.get(repo);
        return { repo, status: h.truncated ? "truncated" : "ok", records: h.records, records_scanned: h.records.length };
      } catch (e: any) {
        return { repo, status: `error: ${e.message}`, records: [] as Rec[], records_scanned: 0 };
      }
    }));
    for (const o of outcomes) {
      sources[o.repo.code] = { status: o.status, records_scanned: o.records_scanned };
      records.push(...o.records);
    }
    return { records, sources };
  }

  mcp.registerTool(
    "search_academic_publications",
    {
      description:
        "Search academic publications (theses, articles, reports) in Costa Rican institutional repositories. " +
        "Matches every query word against title, creators, abstract and subjects, accent-insensitive. " +
        "Returns matches sorted by publication year, newest first, among the harvested records, with handles and landing URLs.",
      inputSchema: {
        query: z.string().min(1).describe("Free-text search. Every word must appear in the record (case and accent insensitive)."),
        institutions: z.array(z.string()).optional().describe("Repository codes to search, e.g. [\"CONARE\", \"UNED\"]. Defaults to all verified repositories."),
        date_from: z.number().int().optional().describe("Earliest publication year, inclusive."),
        date_to: z.number().int().optional().describe("Latest publication year, inclusive."),
        max_results: z.number().int().min(1).max(20).default(10).describe("Maximum number of results to return (1-20)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async (args) => {
      const terms = norm(args.query).split(/\s+/).filter(Boolean);
      if (!terms.length) throw new Error("query must contain at least one word");
      const repos = verifiedRepos(args.institutions);
      const { records, sources } = await collect(repos);
      const hits = records.filter(rec => {
        if (args.date_from != null && (rec.year == null || rec.year < args.date_from)) return false;
        if (args.date_to != null && (rec.year == null || rec.year > args.date_to)) return false;
        const blob = norm(rec.search_text());
        return terms.every(t => blob.includes(t));
      }).sort((a, b) => (b.year || 0) - (a.year || 0) || a.title.localeCompare(b.title));
      const payload = {
        query: args.query,
        total_matches: hits.length,
        results: hits.slice(0, args.max_results),
        sources,
      };
      return { content: [{ type: "text", text: JSON.stringify(payload, null, 2) }] };
    }
  );

  mcp.registerTool(
    "format_citation",
    {
      description:
        "Format a citation for a publication returned by search_academic_publications. " +
        "Looks the record up by handle in the cached search results, so run a search first.",
      inputSchema: {
        handle: z.string().min(1).describe("Handle of the record, e.g. \"1234/5\" or \"https://hdl.handle.net/1234/5\"."),
        style: z.enum(STYLES).default("APA7").describe("Citation style: APA7, BibTeX or IEEE."),
        institution: z.string().optional().describe("Repository code to search in, e.g. \"UNED\". Defaults to all verified repositories."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      const handle = normalizeHandle(args.handle);
      const repos = verifiedRepos(args.institution ? [args.institution] : null);
      let record: Rec | undefined;
      for (const repo of repos) {
        record = cache.peek(repo.code)?.records.find(r => r.handle === handle);
        if (record) break;
      }
      if (!record) {
        throw new Error(
          `handle '${handle}' not found in cached search results. ` +
          `Run search_academic_publications first; cached results expire after ${CACHE_TTL_SECONDS} seconds.`
        );
      }
      return { content: [{ type: "text", text: format_citation(record, args.style) }] };
    }
  );

  return mcp;
}
