# Changelog

All notable changes to this project are documented here. This project follows [Semantic Versioning](https://semver.org/).

## 0.5.2

### Added

- Published to the [MCP Registry](https://registry.modelcontextprotocol.io) as `io.github.XavierMarchena/mcp-server-cr-academic`. The release workflow publishes `server.json` after the npm package, using GitHub OIDC authentication.
- `server.json` now uses the 2025-12-11 schema and includes a title, website, repository ID, and `runtimeHint`.

### Changed

- The npm release is gated by the `release` environment, which requires approval from a reviewer. Release tags `v*` are protected from being moved or deleted.

## 0.5.1

### Security

- The outbound address guard now also refuses IPv6 addresses (6to4 `2002::/16`, NAT64 `64:ff9b::/96`, IPv4-compatible `::/96`) that embed a private or loopback IPv4 address.

### Documentation

- Added `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1), a pull request template, and an issue template config that disables blank issues and links to private security reporting.
- `SECURITY.md` is now in English.

## 0.5.0

### Added

- Kímuk aggregator fallback for UNA: when UNA's direct harvest fails, `search_academic_publications` serves UNA metadata from Kímuk's VuFind API (`reponame_str:"Repositorio UNA"` filter, terms and date range applied server-side), enriching the returned hits with year/abstract from each record's EndNote export. Results carry `aggregator: "kimuk"`, `access: "metadata_only"`, and the UNA handle as `external_url`; `sources.UNA.status` reports `aggregator_fallback: kimuk (stale, index ends 2024)` because Kímuk's Repositorio UNA index (10,604 records) is frozen in 2024. Fallback records can be cited with `format_citation`; `download_pdf` answers `metadata_only` for them, since the files still live on the unreachable UNA host.
- Failed harvests are remembered for `CR_ACADEMIC_FAILURE_CACHE_TTL` seconds (default 600) and re-reported without contacting the repository again, so searches against a down repository (notably UNA, whose fallback would otherwise wait out its retry delays on every search) stay fast.

### Documentation

- Document that the UNA repository is currently unreachable: its WAF resets/rejects HTTPS requests (diagnosed 2026-12-14), so no UNA files can be downloaded until UNA/CGT allowlists the harvest. Includes verification steps for restoring it.
- Record the exploration of aggregator metadata fallbacks for UNA: Kímuk's API carries the Repositorio UNA index but frozen in 2024 and without year/abstract in search summaries; LA Referencia carries UNA journals rather than Repositorio UNA items, so it is not a substitute and is not used.

## 0.4.1

### Changed

- The npm package no longer declares a `repository` field, so the npm page no longer links to the source repository. The User-Agent sent to repository servers no longer includes a GitHub URL.

### Security

- Vulnerability reports go through GitHub private vulnerability reporting instead of a personal email address.

## 0.4.0

### Changed

- `download_pdf` saves into `./cr-academic-downloads/{REPO}/` (the working directory) instead of `~/cr-academic-downloads`. Set `CR_ACADEMIC_DOWNLOAD_DIR` to keep the previous location.
- Downloaded files are named after the record title in lowercase (title part capped at 80 characters), followed by the handle, for example `analisis_de_contexto_del_planes_2026-2030_20.500.12337_11841.pdf`. A name that is already taken gets a numbered suffix instead of being overwritten.

## 0.3.0

### Changed

- The UNED repository is disabled. Its HTTPS service does not accept connections (diagnosed 2026-11-14), so it is left out of default searches. An explicit search reports `sources.UNED.status` as `disabled: …`, and `download_pdf` for UNED fails with `not_configured` without contacting the repository. The reason lives in `disabledReason` in `src/config.ts`, and the README explains how to re-enable it.
- The `downloadable` parameter of `search_academic_publications` is removed. Its only effect was a UNED-specific filter, so it has no function now that UNED is disabled. Clients that still send it are not affected: the extra field is ignored.
- The README's error-code table for `download_pdf` has its header restored, and the `unsafe_url` code is documented.

### Security

- Every outbound request goes through `safeFetch` (`src/netguard.ts`). Only `http` and `https` are followed, embedded credentials are refused, and hosts or redirects that resolve to private, loopback, link-local or cloud-metadata addresses are blocked. Each redirect is checked again, up to five hops. Blocked links fail with the new `unsafe_url` code.
- JSON, XML and HTML responses are capped in size (20 MiB for API responses, 5 MiB for pages).
- Text from repositories is cleaned of control characters and truncated (title 300, abstract 1000, creators and subjects 200 each, at most 20 items) and marked as untrusted in the tool description.
- BibTeX output escapes LaTeX control characters, and the `url` field is kept only when it is a plain http(s) address.
- The file cache is capped at 5000 entries, and at most two downloads run at the same time.
- The optional headless browser checks the target address before opening it.
- `fast-xml-parser` and `unpdf` are updated to their latest patch releases.

### Packaging

- Requires Node.js 24 or newer. `unpdf` (its PDF parser) declares that range, and its bundled PDF.js needs globals that Node 20 does not have.
- `prepack` builds `dist/` before any `npm pack` or publish; `prepublishOnly` also runs the type check and tests.
- `publishConfig.access` is `public`. `homepage` and `bugs` are removed because they pointed at a private repository.
- ESLint (typescript-eslint and eslint-plugin-security) and a coverage gate (`npm run test:coverage`, thresholds in `vitest.config.ts`). `prepublishOnly` runs typecheck, lint, coverage and build.
- `minimatch` is pinned to a patched version through `overrides`, which clears the moderate advisory in the development toolchain.
- `SECURITY.md`, a CI workflow (type check, tests on Node 24, `npm audit`, `npm pack --dry-run`), CodeQL and Dependabot are added.

### Added

- `download_pdf`: downloads a record's PDF from CONARE, UCR, and other enabled repositories into `CR_ACADEMIC_DOWNLOAD_DIR` (default `~/cr-academic-downloads`) and returns the path, size, and SHA-256. An optional `output_dir` selects a subfolder, which must stay inside the download folder. It resolves the item through the repository REST API, enforces a 100 MiB cap, checks the `%PDF-` header, and writes atomically. Failures come back with a code such as `no_files`, `restricted`, or `not_configured`.
- `download_pdf` follows link-only records to an open copy of the same work: another harvested record with the same DOI, the linked PDF, or an OpenAlex open-access PDF. A copy is accepted only when its text contains the DOI or most of the record's title. The result reports `via` and `source_url`.
- `download_pdf` no longer saves link-only files when no open copy is found. Some CONARE records (11 of 40 in a sample) store a one-page PDF that only links to the article, usually by DOI. Those return `link_only` with `external_url` instead of being saved. Detection uses `unpdf` (a new runtime dependency) to read the PDF text.
- CONARE handles such as `20.500.12337/11841` are now extracted from records, so `format_citation` and `download_pdf` work for CONARE.
- `format_citation` and `download_pdf` accept repository URLs (for example `https://repositorio.uned.ac.cr/handle/20.500.14951/3427`) as well as bare handles.
- BCCR, UNA and TEC are now verified and searchable, so default searches cover six repositories. BCCR is read through its DSpace REST API because its OAI-PMH endpoint returns HTTP 500. UNA is read over OAI-PMH, which takes about five minutes for a full harvest. TEC is read over OAI-PMH.
- HTTP requests to repositories retry up to five times with growing pauses on dropped connections, HTTP 429, and HTTP 5xx responses. Repositories such as UNA reset connections during long harvests.
- `download_pdf` returns structured fields (`status`, `code`, `message`, `external_url`, `path`, ...) through `structuredContent`, so clients no longer need to parse the JSON text.
- `search_academic_publications` adds `has_pdf` to each returned result (`true`, `false`, or `null` when the repository could not be checked). The check runs only on returned results and is cached for the cache TTL.
- `search_academic_publications` also reports `access: "metadata_only"` plus `external_url` for records the repository holds as metadata only (UNED graduation projects).
- `download_pdf` now follows link-only records further than before: it mines the linked page for documents, renders Tableau dashboards through their static-image CDN, and falls back to a figure from a plain web article. New failure codes `stale_link`, `web_article_only`, `blocked_by_captcha` and `external_login_required` say why a link could not be followed, each carrying `external_url`.
- `download_pdf` retries an Open Journal Systems download with `?download=1` when the plain URL hits the bot wall, which is what blocked the UNA `uniciencia` articles.
- `CR_ACADEMIC_BROWSER=playwright|puppeteer` optionally renders the linked page in a headless browser as a last resort. No browser package is installed by default.
## 0.2.0

Unreleased development line; no npm release was published for this version. The first published release is 0.3.0.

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
