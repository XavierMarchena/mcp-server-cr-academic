# Changelog

All notable changes to this project are documented here. This project follows [Semantic Versioning](https://semver.org/).

## 0.2.0

Initial npm release.

- `search_academic_publications`: searches harvested records from Costa Rican institutional repositories (OAI-PMH), with accent-insensitive matching, year filters, and repository selection.
- `format_citation`: formats a citation (APA7, BibTeX, IEEE) for a record returned by a previous search.
- Repositories: CONARE and UCR (Repositorio SIBDI-UCR, including former Kérwá items) over OAI-PMH, and UNED over its DSpace REST API, which has current handles and complete coverage.
- Repositories are harvested in parallel, and REST pages are fetched in batches.
- Result links prefer the repository's own URL and fall back to the handle.
- OAI-PMH error responses are reported in the per-repository `sources` status.
- Configurable via `CACHE_TTL`, `MAX_HARVEST_PAGES` (default 300), and `CR_ACADEMIC_USER_AGENT`.
