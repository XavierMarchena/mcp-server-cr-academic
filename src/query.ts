import { norm } from "./oai.js";

const STOPWORDS = new Set([
  // Spanish articles, prepositions, conjunctions (accent-free, as produced by norm)
  "a", "al", "con", "como", "de", "del", "el", "en", "es", "esa", "ese", "esta", "este", "esto", "eso",
  "estos", "estas", "la", "las", "le", "les", "lo", "los", "o", "para", "pero", "por", "que", "se", "sin",
  "sobre", "su", "sus", "un", "una", "unos", "unas", "y", "e", "u", "ya", "mas", "muy", "tambien",
  "entre", "hasta", "desde", "cuando", "donde", "quien", "cual",
  // Document-type words, which describe the record rather than its content
  "tesis", "tesina", "articulo", "libro", "informe", "trabajo",
  // English function words
  "the", "of", "and", "in", "on", "for", "with", "an", "to", "by", "from", "at", "is", "are", "be",
]);

export function queryTerms(query: string): string[] {
  const all = norm(query).split(/[^a-z0-9]+/).filter(Boolean);
  const terms = all.filter(t => t.length > 1 && !STOPWORDS.has(t));
  return terms.length ? terms : all;
}
