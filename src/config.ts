import { join } from "node:path";

export const USER_AGENT =
  process.env.CR_ACADEMIC_USER_AGENT ||
  "mcp-server-cr-academic/0.4.1";
export const CACHE_TTL_SECONDS = parseInt(process.env.CACHE_TTL || "86400", 10);
/** How long a failed harvest is remembered before the repository is tried again, in seconds (0 disables). */
export const HARVEST_FAILURE_TTL_SECONDS = parseInt(process.env.CR_ACADEMIC_FAILURE_CACHE_TTL || "600", 10);
export const MAX_HARVEST_PAGES = parseInt(process.env.MAX_HARVEST_PAGES || "300", 10);
export const REQUEST_TIMEOUT_S = 20.0;
export const DOWNLOAD_DIR = process.env.CR_ACADEMIC_DOWNLOAD_DIR || join(process.cwd(), "cr-academic-downloads");
/** Longest title slug used in a downloaded file name; the handle is appended after it. */
export const MAX_FILENAME_SLUG = 80;
export const DOWNLOAD_TIMEOUT_S = 120.0;
export const MAX_PDF_BYTES = 100 * 1024 * 1024;
/** Pause before the first retry of a download request; doubles on each further attempt. Tests set it to 0. */
export const RETRY_BASE_MS = parseInt(process.env.CR_ACADEMIC_RETRY_BASE_MS || "1000", 10);
/** Ceiling for JSON and XML answers from repository APIs (an OAI page is a few megabytes at most). */
export const MAX_API_BYTES = 20 * 1024 * 1024;
/** Maximum number of pages parsed from a downloaded PDF when extracting identity text. */
export const MAX_PDF_PAGES = 5;
/** Maximum time (ms) spent parsing a single PDF before giving up. */
export const PDF_PARSE_TIMEOUT_MS = 30000;

export interface Repository {
  code: string;
  name: string;
  harvest: "oai" | "dspace";
  base: string | null;
  host: string | null;
  verified: boolean;
  /** Set when a repository is switched off; the text is reported to clients instead of harvesting. */
  disabledReason?: string;
}

export function restBase(repo: Repository): string | null {
  if (!repo.base) return null;
  return repo.harvest === "dspace" ? repo.base : repo.base.replace(/\/oai\/request$/, "/api");
}

export const REPOSITORIES: Record<string, Repository> = {
  CONARE: { code: "CONARE", name: "Consejo Nacional de Rectores", harvest: "oai", base: "https://repositorio.conare.ac.cr/server/oai/request", host: "repositorio.conare.ac.cr", verified: true },
  BCCR: { code: "BCCR", name: "Banco Central de Costa Rica", harvest: "dspace", base: "https://repositorioinvestigaciones.bccr.fi.cr/server/api", host: "repositorioinvestigaciones.bccr.fi.cr", verified: true },
  UCR: { code: "UCR", name: "Universidad de Costa Rica (Repositorio SIBDI-UCR)", harvest: "oai", base: "https://repositorio.sibdi.ucr.ac.cr/server/oai/request", host: "repositorio.sibdi.ucr.ac.cr", verified: true },
  UNA: { code: "UNA", name: "Universidad Nacional", harvest: "oai", base: "https://repositorio.una.ac.cr/server/oai/request", host: "repositorio.una.ac.cr", verified: true },
  TEC: { code: "TEC", name: "Instituto Tecnológico de Costa Rica", harvest: "oai", base: "https://repositoriotec.tec.ac.cr/server/oai/request", host: "repositoriotec.tec.ac.cr", verified: true },
  UNED: {
    code: "UNED",
    name: "Universidad Estatal a Distancia",
    harvest: "dspace",
    base: "https://repositorio.uned.ac.cr/server/api",
    host: "repositorio.uned.ac.cr",
    verified: false,
    disabledReason: "the repository does not answer over HTTPS (connections time out), so nothing can be harvested or downloaded",
  },
};
