# Changelog

All notable changes to this project are documented here. This project follows [Semantic Versioning](https://semver.org/).

## 0.2.0

Initial npm release.

- `search_academic_publications`: searches harvested records from Costa Rican institutional repositories (OAI-PMH), with accent-insensitive matching, year filters, and repository selection.
- `format_citation`: formats a citation (APA7, BibTeX, IEEE) for a record returned by a previous search.
- Repositories: CONARE and UCR (Repositorio SIBDI-UCR, including former Kérwá items) over OAI-PMH, and UNED over its DSpace REST API, which has current handles and complete coverage.
- Repositories are harvested in parallel, and REST pages are fetched eight at a time.
- Searches drop common Spanish and English stopwords and document-type words before matching, so natural-language queries work. The response reports the terms used.
- The server starts harvesting at launch, and concurrent searches share one in-progress harvest instead of starting duplicates.
- Search matching lives in its own module and caches each record's normalized text, which makes repeated searches about 3.5x faster on 30,000 records.
- Performance benchmarks (`npm run bench`) use `node:test` and `perf_hooks` to measure OAI and DSpace parsing and search over fixed, offline fixtures.
- Result links prefer the repository's own URL and fall back to the handle.
- OAI-PMH error responses are reported in the per-repository `sources` status.
- Configurable via `CACHE_TTL`, `MAX_HARVEST_PAGES` (default 300), and `CR_ACADEMIC_USER_AGENT`.
