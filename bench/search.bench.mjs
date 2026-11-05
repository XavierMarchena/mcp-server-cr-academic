import { test } from "node:test";
import assert from "node:assert/strict";
import { norm } from "../dist/oai.js";
import { searchRecords } from "../dist/search.js";
import { queryTerms } from "../dist/query.js";
import { measure, format } from "./measure.mjs";
import { syntheticRecords } from "./fixtures.mjs";

const RECORD_COUNT = 30000;
const records = syntheticRecords(RECORD_COUNT);

// The search as it was before the normalized-text cache: every record is re-normalized on each call.
function naiveSearch(recs, { terms, date_from, date_to }) {
  return recs
    .filter(rec => {
      if (date_from != null && (rec.year == null || rec.year < date_from)) return false;
      if (date_to != null && (rec.year == null || rec.year > date_to)) return false;
      const blob = norm(rec.search_text());
      return terms.every(t => blob.includes(t));
    })
    .sort((a, b) => (b.year || 0) - (a.year || 0) || a.title.localeCompare(b.title));
}

const selective = queryTerms("La tesis de Paola Aguero con el acta de los nublados");
const broad = queryTerms("costa rica");

test(`search over ${RECORD_COUNT} records: selective query`, async t => {
  const current = await measure(() => searchRecords(records, { terms: selective }));
  const naive = await measure(() => naiveSearch(records, { terms: selective }));
  t.diagnostic(format("searchRecords (cached text), selective", current));
  t.diagnostic(format("naive search (re-normalizes), selective", naive));
  t.diagnostic(`speedup at p50: ${(naive.p50Ms / current.p50Ms).toFixed(2)}x`);
  assert.deepEqual(
    searchRecords(records, { terms: selective }).map(r => r.oai_id),
    naiveSearch(records, { terms: selective }).map(r => r.oai_id),
  );
  assert.ok(current.p95Ms < 250, `p95 ${current.p95Ms.toFixed(1)} ms exceeds the 250 ms budget`);
});

test(`search over ${RECORD_COUNT} records: broad query with many matches`, async t => {
  const current = await measure(() => searchRecords(records, { terms: broad }));
  t.diagnostic(format("searchRecords (cached text), broad", current));
  const hits = searchRecords(records, { terms: broad }).length;
  t.diagnostic(`matches: ${hits}`);
  assert.ok(current.p95Ms < 500, `p95 ${current.p95Ms.toFixed(1)} ms exceeds the 500 ms budget`);
});

test("query term extraction", async t => {
  const stats = await measure(() => queryTerms("La tesis de Paola Aguero con el acta de los nublados"), { iterations: 200 });
  t.diagnostic(format("queryTerms, natural-language sentence", stats));
  assert.ok(stats.p95Ms < 1, `p95 ${stats.p95Ms.toFixed(3)} ms exceeds the 1 ms budget`);
});
