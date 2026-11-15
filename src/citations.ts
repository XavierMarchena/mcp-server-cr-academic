import { REPOSITORIES } from "./config.js";
import type { Record } from "./oai.js";

export const STYLES = ["APA7", "BibTeX", "IEEE"] as const;

function split(creator: string): [string, string] {
  let last: string;
  let given: string;
  if (creator.includes(",")) {
    const parts = creator.split(",", 2);
    last = parts[0].trim(); given = (parts[1] || "").trim();
  } else {
    const parts = creator.split(/\s+/);
    last = parts[parts.length - 1] || "";
    given = parts.slice(0, -1).join(" ");
  }
  const initials = given.split(/[\s-]+/).filter(Boolean).map(w => w[0] + ".").join(" ");
  return [last, initials];
}

function clean(s: string) { return s.replace(/[{}]/g, ""); }

const LATEX_SPECIAL: { [char: string]: string } = {
  "\\": "\\textbackslash{}",
  "&": "\\&",
  "%": "\\%",
  "$": "\\$",
  "#": "\\#",
  "_": "\\_",
  "^": "\\textasciicircum{}",
  "~": "\\textasciitilde{}",
};

/** Makes a value safe inside a braced BibTeX field: no braces, no LaTeX control characters, one line. */
function bibtexField(s: string): string {
  return clean(s).replace(/\s+/g, " ").replace(/[\\&%$#_^~]/g, c => LATEX_SPECIAL[c]).trim();
}

/** A URL goes into a braced field verbatim, so only an http(s) address with no braces or spaces is kept. */
function bibtexUrl(url: string): string | null {
  if (!/^https?:\/\/[^\s{}]+$/i.test(url)) return null;
  return url;
}

export function format_citation(rec: Record, style: string): string {
  const repo_name = REPOSITORIES[rec.repo].name;
  if (style === "APA7") {
    const names = rec.creators.map(c => { const [last, ini] = split(c); return ini ? `${last}, ${ini}` : last; });
    const year = rec.year ?? "n.d.";
    const url = rec.landing_url ? ` ${rec.landing_url}` : "";
    if (names.length === 0) return `*${rec.title}* (${year}). ${repo_name}.${url}`;
    const author = names.length === 1 ? names[0] : names.slice(0, -1).join(", ") + ", & " + names[names.length - 1];
    return `${author} (${year}). *${rec.title}*. ${repo_name}.${url}`;
  }
  if (style === "BibTeX") {
    const surname = rec.creators.length ? split(rec.creators[0])[0].normalize("NFKD").replace(/[^\w]/g, "") : "record";
    const key = `${surname}${rec.year ?? ""}`;
    const lines = [`@misc{${key},`, `  title = {${bibtexField(rec.title)}},`];
    if (rec.creators.length) lines.push(`  author = {${rec.creators.map(bibtexField).join(" and ")}},`);
    if (rec.year) lines.push(`  year = {${rec.year}},`);
    lines.push(`  publisher = {${bibtexField(repo_name)}},`);
    const url = rec.landing_url ? bibtexUrl(rec.landing_url) : null;
    if (url) lines.push(`  url = {${url}},`);
    lines.push("}");
    return lines.join("\n");
  }
  if (style === "IEEE") {
    const names = rec.creators.map(c => { const [last, ini] = split(c); return `${ini} ${last}`.trim(); });
    let who = "";
    if (names.length === 1) who = names[0];
    else if (names.length === 2) who = `${names[0]} and ${names[1]}`;
    else if (names.length > 2) who = names.slice(0, -1).join(", ") + ", and " + names[names.length - 1];
    const head = who ? `${who}, "${rec.title},"` : `"${rec.title},"`;
    let text = `${head} ${repo_name}, ${rec.year ?? "n.d."}.`;
    if (rec.landing_url) text += ` [Online]. Available: ${rec.landing_url}`;
    return text;
  }
  throw new Error(`unsupported style: ${style}`);
}
