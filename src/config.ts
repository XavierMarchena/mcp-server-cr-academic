export const USER_AGENT =
  process.env.CR_ACADEMIC_USER_AGENT ||
  "mcp-server-cr-academic/0.2.0 (+https://github.com/XavierMarchena/mcp-server-cr-academic)";
export const CACHE_TTL_SECONDS = parseInt(process.env.CACHE_TTL || "86400", 10);
export const MAX_HARVEST_PAGES = parseInt(process.env.MAX_HARVEST_PAGES || "300", 10);
export const REQUEST_TIMEOUT_S = 20.0;

export interface Repository {
  code: string;
  name: string;
  oai_base: string | null;
  host: string | null;
  verified: boolean;
}

export const REPOSITORIES: Record<string, Repository> = {
  CONARE: { code: "CONARE", name: "Consejo Nacional de Rectores", oai_base: "https://repositorio.conare.ac.cr/server/oai/request", host: "repositorio.conare.ac.cr", verified: true },
  BCCR: { code: "BCCR", name: "Banco Central de Costa Rica", oai_base: "https://repositorioinvestigaciones.bccr.fi.cr/oai/request", host: "repositorioinvestigaciones.bccr.fi.cr", verified: false },
  UCR: { code: "UCR", name: "Universidad de Costa Rica (Repositorio SIBDI-UCR)", oai_base: "https://repositorio.sibdi.ucr.ac.cr/server/oai/request", host: "repositorio.sibdi.ucr.ac.cr", verified: true },
  UNA: { code: "UNA", name: "Universidad Nacional", oai_base: null, host: null, verified: false },
  TEC: { code: "TEC", name: "Instituto Tecnológico de Costa Rica", oai_base: null, host: null, verified: false },
  UNED: { code: "UNED", name: "Universidad Estatal a Distancia", oai_base: "https://repositorio.uned.ac.cr/server/oai/request", host: "repositorio.uned.ac.cr", verified: true },
};
