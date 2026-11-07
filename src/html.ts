/**
 * Helpers for reading the web pages a link-only record points at.
 *
 * A repository can deposit a one-page PDF that only contains a URL. Following that URL
 * usually lands on an HTML page, not on the document, so this module turns such a page
 * into a list of candidate assets: documents to fetch, Tableau dashboards to render, and
 * figures to fall back on when the page is a plain article.
 */

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", sol: "/", colon: ":",
  rsquo: "\u2019", lsquo: "\u2018", ndash: "\u2013", mdash: "\u2014", hellip: "\u2026",
};

function codePoint(value: number, fallback: string): string {
  if (!Number.isFinite(value) || value < 0 || value > 0x10ffff) return fallback;
  try {
    return String.fromCodePoint(value);
  } catch {
    return fallback;
  }
}

/** Expands numeric and common named character references, including the `&#047;` form WordPress emits inside URLs. */
export function decodeEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]{1,6});/g, (m, hex) => codePoint(parseInt(hex, 16), m))
    .replace(/&#(\d{1,7});/g, (m, dec) => codePoint(parseInt(dec, 10), m))
    .replace(/&([a-zA-Z]+);/g, (m, name) => NAMED[name] ?? m);
}

export function stripFragment(url: string): string {
  const i = url.indexOf("#");
  return i < 0 ? url : url.slice(0, i);
}

export function fragmentOf(url: string): string | null {
  const i = url.indexOf("#");
  return i < 0 ? null : decodeURIComponent(url.slice(i + 1));
}

export function resolveHref(href: string, base: string): string | null {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith("#") || /^(?:data|javascript|mailto|tel|blob):/i.test(trimmed)) return null;
  try {
    return new URL(trimmed, base).toString();
  } catch {
    return null;
  }
}

/** The phrases bot-protection walls put in front of a real response. */
const BOT_WALL_PATTERNS = [
  /support\s+id\s+is/i,
  /bot-cgt/i,
  /please\s+enable\s+javascript\s+to\s+view\s+the\s+page\s+content/i,
  /(?:^|[^a-z])cf-chl_|__cf_chl_|cf-browser-verification/i,
  /g-recaptcha|h-captcha|hcaptcha\.com/i,
  /<title>\s*access\s+denied\s*<\/title>/i,
  /are\s+you\s+a\s+robot/i,
];

export function isBotWall(html: string): boolean {
  const head = html.slice(0, 8000);
  return BOT_WALL_PATTERNS.some(re => re.test(head));
}

export function looksLikeHtml(body: string): boolean {
  return /^\s*(?:<!doctype|<html|<head|<body|<script|<\?xml)/i.test(body.slice(0, 512));
}

/** Open Journal Systems serves its bot wall on `article/download`; `?download=1` answers with the file. */
export function isOjsDownloadUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return /\/article\/download\/\d+\/\d+/i.test(u.pathname) && !u.searchParams.has("download");
  } catch {
    return false;
  }
}

export function withOjsDownload(url: string): string {
  const u = new URL(url);
  u.searchParams.set("download", "1");
  return u.toString();
}

const DOCUMENT_EXT = /\.pdf$/i;
/** Open Journal Systems puts the file behind `article/download/<id>/<galley>` with no extension. */
const DIRECT_DOWNLOAD = /\/article\/download\/\d+\/\d+$/i;
const IMAGE_EXT = /\.(?:png|jpe?g|webp|avif)$/i;
const TABLEAU_HOST = "public.tableau.com";

/** Site chrome that is never the document: themes, logos, icons, avatars, sprites. */
const CHROME_PATH = /\/(?:wp-includes|wp-content\/themes?|themes?|assets|static|fonts?|dist|build)\//i;
const CHROME_NAME = /(logo|favicon|icon|sprite|pixel|avatar|gravatar|tracking|blank|spacer|placeholder|loader|spinner|badge|share|button|btn)/i;

export function isChromeAsset(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return true;
  }
  if (CHROME_PATH.test(parsed.pathname)) return true;
  const name = parsed.pathname.split("/").pop() ?? "";
  return CHROME_NAME.test(name) || /\.(?:svg|gif|ico)$/i.test(name);
}

export interface PageAssets {
  /** The `<title>` of the page. */
  title: string;
  /** Titles and alternative texts on the page, used to check a candidate against the record title. */
  text: string;
  pdfs: string[];
  tableau: string[];
  images: string[];
}

const URL_IN_TEXT = /(?:https?:)?\/\/[^\s"'<>)\]]+/gi;
const ATTRIBUTE = /(?:href|src|data-src|content)\s*=\s*"([^"]{1,400})"/gi;

function pushUnique(list: string[], url: string | null): void {
  if (url && !list.includes(url)) list.push(url);
}

/**
 * Collects the assets a page offers: direct documents, Tableau static renders, and images.
 * Entity references are expanded first because WordPress encodes slashes inside URLs.
 */
export function minePage(html: string, baseUrl: string): PageAssets {
  const decoded = decodeEntities(html);
  const title = (decoded.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "").replace(/\s+/g, " ").trim();

  const altTexts: string[] = [];
  for (const m of decoded.matchAll(/\balt\s*=\s*"([^"]{8,300})"/gi)) altTexts.push(m[1]);
  for (const m of decoded.matchAll(/"img_alt"\s*:\s*"([^"]{8,300})"/g)) altTexts.push(m[1]);
  const text = [title, ...altTexts].join(" ").replace(/\s+/g, " ").trim();

  const assets: PageAssets = { title, text, pdfs: [], tableau: [], images: [] };
  const seen = new Set<string>();

  const consider = (raw: string) => {
    const href = decodeEntities(raw).trim();
    if (seen.has(href)) return;
    seen.add(href);
    const url = resolveHref(href, baseUrl);
    if (!url) return;
    let pathname: string;
    try {
      pathname = new URL(url).pathname.toLowerCase();
    } catch {
      return;
    }
    if (DOCUMENT_EXT.test(pathname) || DIRECT_DOWNLOAD.test(pathname)) pushUnique(assets.pdfs, url);
    else if (url.includes(TABLEAU_HOST) && pathname.startsWith("/static/images/")) pushUnique(assets.tableau, url);
    else if (IMAGE_EXT.test(pathname) && !isChromeAsset(url)) pushUnique(assets.images, url);
  };

  for (const m of decoded.matchAll(ATTRIBUTE)) consider(m[1]);
  for (const m of decoded.matchAll(URL_IN_TEXT)) consider(m[0]);
  return assets;
}

/** Words that appear in almost every deposited file name and would only widen the search. */
const GENERIC_SEARCH_WORDS = new Set(["enlace", "contenido", "archivo", "documento", "copia", "version", "final", "descarga", "consultar", "titulo"]);

/** The keywords a site search should use, taken from the record title and the deposited file name. */
export function searchTerms(keys: string[], max = 4): string[] {
  const words: string[] = [];
  for (const key of keys) {
    for (const word of key.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9]+/)) {
      if (word.length < 4 || /^\d+$/.test(word) || GENERIC_SEARCH_WORDS.has(word) || words.includes(word)) continue;
      words.push(word);
    }
  }
  // Longest first: within a title, the longer words are the ones that pin the subject down.
  return words.sort((a, b) => b.length - a.length).slice(0, max);
}
