import { test } from "node:test";
import assert from "node:assert/strict";
import { OAIClient } from "../dist/oai.js";
import { DSpaceClient } from "../dist/dspace.js";
import { REPOSITORIES } from "../dist/config.js";
import { measure, format, stubFetch } from "./measure.mjs";
import { oaiPage, dspacePage } from "./fixtures.mjs";

test("OAI-PMH: parse and normalize one 100-record page", async t => {
  const restore = stubFetch(() => oaiPage(100));
  try {
    const client = new OAIClient();
    const stats = await measure(() => client.listRecords(REPOSITORIES.CONARE));
    t.diagnostic(format("OAI listRecords, 100 records/page", stats));
    const result = await client.listRecords(REPOSITORIES.CONARE);
    assert.equal(result.records.length, 100);
    assert.ok(stats.p95Ms < 250, `p95 ${stats.p95Ms.toFixed(1)} ms exceeds the 250 ms budget`);
  } finally {
    restore();
  }
});

test("DSpace REST: page through 20 pages (2,000 items) with batched fetches", async t => {
  const pages = 20;
  const restore = stubFetch(url => dspacePage(Number(new URL(url).searchParams.get("page")), pages));
  try {
    const client = new DSpaceClient();
    const stats = await measure(() => client.listItems(REPOSITORIES.UNED), { iterations: 20 });
    t.diagnostic(format("DSpace listItems, 20 pages x 100 items", stats));
    const result = await client.listItems(REPOSITORIES.UNED);
    assert.equal(result.records.length, pages * 100);
    assert.equal(result.truncated, false);
    assert.ok(stats.p95Ms < 500, `p95 ${stats.p95Ms.toFixed(1)} ms exceeds the 500 ms budget`);
  } finally {
    restore();
  }
});
