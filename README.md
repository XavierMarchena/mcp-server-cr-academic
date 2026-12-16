# mcp-server-cr-academic

An [MCP](https://modelcontextprotocol.io) server that searches Costa Rican academic repositories (theses, articles, and reports harvested over OAI-PMH) and formats citations. It runs over stdio, so it works with opencode, Claude Desktop, Claude Code, Cursor, VS Code, and other MCP clients.

> The diagrams in this README are written in [Mermaid](https://mermaid.js.org) and render on [GitHub](https://github.com/XavierMarchena/mcp-server-cr-academic#readme). npm does not render them, so read this document there.

## Architecture

```mermaid
flowchart LR
    client["MCP client<br/>(opencode, Claude, Cursor, VS Code)"] -- "stdio (JSON-RPC)" --> server["server.ts<br/>3 tools"]
    server --> search["search_academic_publications"]
    server --> cite["format_citation"]
    server --> dl["download_pdf"]
    search --> cache["HarvestCache<br/>memory cache and failure cache"]
    cache --> oai["OAI-PMH<br/>CONARE, UCR, UNA, TEC"]
    cache --> dspace["DSpace REST<br/>BCCR"]
    search -. "only when UNA fails" .-> kimuk["Kímuk<br/>CONARE aggregator"]
    dl --> pdf["pdf.ts<br/>fallback chain"]
    oai --> guard["safeFetch<br/>netguard.ts"]
    dspace --> guard
    kimuk --> guard
    pdf --> guard
    guard --> web["Repositories and<br/>third-party sites"]
```

## Tools

### `search_academic_publications`

Searches harvested records. Every word in `query` must appear in the title, creators, abstract, or subjects. Matching ignores case and accents. Results are sorted newest first.

| Parameter | Type | Description |
| --- | --- | --- |
| `query` | string, required | Free-text search. |
| `institutions` | string[] | Repository codes, for example `["CONARE", "UCR"]`. Defaults to all enabled repositories. |
| `date_from` | integer | Earliest publication year, inclusive. |
| `date_to` | integer | Latest publication year, inclusive. |
| `max_results` | integer, 1–20 | Defaults to 10. |

Matching uses the words that remain after dropping common Spanish and English stopwords, and document-type words such as "tesis" or "artículo". For example, "La tesis de Paola Aguero con el acta de los nublados" searches for `paola`, `aguero`, `acta`, and `nublados`. Every remaining word must match. The response includes `terms`, which lists the words used, and `sources`, which reports per repository whether the harvest was `ok`, `truncated`, `not_configured`, `disabled` (see [Repositories](#repositories)), failed with an error, or — for UNA only — served by the Kímuk aggregator fallback (`aggregator_fallback: ...`, see [Repositories](#repositories)).

Each result carries `has_pdf` (`true`, `false`, or `null` when the repository could not be checked). Records the repository holds as metadata only also carry `access: "metadata_only"` and `external_url`, pointing at the institutional login where the full text lives. UNA results served by the Kímuk fallback also carry `access: "metadata_only"`, `external_url` (the UNA handle), and `aggregator: "kimuk"`, with `has_pdf: null` because the UNA file check is skipped. For CONARE, `has_pdf: true` can still be a link-only file; `download_pdf` reports that case.

```mermaid
sequenceDiagram
    participant C as MCP client
    participant S as search tool
    participant H as HarvestCache
    participant R as Repository
    participant K as Kímuk (UNA fallback)
    C->>S: query, institutions, dates
    S->>H: records for each repository
    H->>R: harvest on cache miss (with retries)
    R-->>H: records
    H-->>S: records, or error for UNA
    alt UNA harvest failed
        S->>K: search "Repositorio UNA" with terms and dates
        K-->>S: summaries
        S->>K: EndNote export per hit (year, abstract)
        K-->>S: metadata
        S-->>C: results with aggregator "kimuk" and access "metadata_only"
    else harvest succeeded
        S-->>C: results with has_pdf per record
    end
```

### `format_citation`

Formats a citation for a record returned by a previous search. The record is looked up by handle in the cached results, so run a search first.

| Parameter | Type | Description |
| --- | --- | --- |
| `handle` | string, required | For example `1234/5` or `https://hdl.handle.net/1234/5`. |
| `style` | `APA7`, `BibTeX`, or `IEEE` | Defaults to `APA7`. |
| `institution` | string | Repository code to search in. Defaults to all enabled repositories. |

### `download_pdf`

Downloads the PDF of a record into a local folder and returns the saved path, size, and SHA-256 checksum. Use the handle from a search result.

| Parameter | Type | Description |
| --- | --- | --- |
| `institution` | string, required | Enabled repository code, for example `"UCR"`. |
| `handle` | string, required | Handle such as `20.500.14951/3427`, or its URL. |
| `output_dir` | string, optional | Subfolder of the download folder, for example `"tesis/UCR"`. Must stay inside the download folder. Defaults to a subfolder named after the repository, for example `cr-academic-downloads/UCR`. |

Files are named after the record title, in lowercase and without accents, followed by the handle: `analisis_de_contexto_del_planes_2026-2030_20.500.12337_11841.pdf`. The title part is capped at 80 characters. If the record has no usable title, the name is `{REPO}_{handle}.pdf`. If a file with the same name already exists, the new copy gets a numbered suffix (`_2`, `_3`, ...) instead of overwriting it.

Only enabled repositories are supported (BCCR, CONARE, UCR, UNA, TEC; UNED is disabled, see [Repositories](#repositories)). The tool reads the item through the repository's REST API, so it does not depend on search results and works for any handle the repository knows. It downloads only files the repository serves publicly, and it never bypasses logins.

Each download is capped at 100 MiB, checked for a `%PDF-` header, and written atomically, so a failed transfer leaves no partial file. Failures are returned as a tool error with a `code`:

| Code | Meaning |
| --- | --- |
| `outside_download_dir` | `output_dir` resolves outside the download folder, directly or through a link. Nothing is downloaded. |
| `not_found` | The repository has no item with this handle. |
| `no_files` | The record has no files attached. |
| `no_pdf` | The record has files, but none is a PDF. The message lists them. |
| `link_only` | The repository's PDF is a one-page link to the document (common for CONARE), and no open copy of the article could be found. Nothing is saved. The response includes `external_url` (the address the file points to, usually a DOI) and `message` lists what was tried. |
| `stale_link` | The repository's PDF links to a section of a web page that no longer exists there. Nothing is saved; `external_url` is the linked address. |
| `web_article_only` | The repository's PDF links to a web article that offers no document to download. Nothing is saved; `external_url` is the linked address. |
| `blocked_by_captcha` | The linked site answers automated requests with a bot-protection challenge, so the document could not be fetched. Nothing is saved; `external_url` is the linked address. |
| `external_login_required` | The repository holds only metadata for the record, and the full text lives behind an institutional login. `external_url` is the login address. |

When the repository only links to the article, `download_pdf` looks for an open copy in this order, and accepts the first one that is a real PDF of the same work:

1. Another record with the same DOI in the harvested repositories (`via: "repository"`).
2. The linked address, if it is itself a PDF (`via: "link"`).
3. Open-access PDF locations for the DOI from [OpenAlex](https://openalex.org) (`via: "openalex"`).
4. Documents the linked page itself points to, such as a journal's galley download (`via: "link"`).
5. A Tableau dashboard render the linked page embeds (`via: "tableau"`).
6. A figure from the linked web article, when the linked address is a plain web page (`via: "figure"`).
7. As a last resort, when `CR_ACADEMIC_BROWSER` is set and a browser package is installed, a headless rendering of the linked page (`via: "link"`).

A copy counts as the same work when its text contains the DOI, or when most of the record's title words appear in its first two pages. Paywalled and login-protected files are never fetched around, and sites that refuse automated access (such as HTTP 403) are reported as failed attempts.

```mermaid
flowchart TD
    A["download_pdf(institution, handle)"] --> B{"Repository enabled?"}
    B -- no --> E1["not_configured"]
    B -- yes --> C{"UNA record from the fallback?"}
    C -- yes --> E2["metadata_only"]
    C -- no --> D["Read the record through the REST API"]
    D --> F{"Public PDF file attached?"}
    F -- "no files or no PDF" --> E3["no_files / no_pdf"]
    F -- "login required" --> E4["external_login_required"]
    F -- "PDF is a link only" --> G["Try alternatives in order:<br/>same DOI, linked PDF, OpenAlex,<br/>linked page documents, Tableau, figure, browser"]
    F -- "PDF attached" --> H["Download (100 MiB cap)"]
    G -- "same work found" --> H
    G -- "nothing found" --> E5["link_only"]
    H --> I{"Starts with %PDF-?"}
    I -- yes --> OK["Saved atomically to the download folder"]
    I -- no --> E6["invalid_pdf"]
```

The result's `via` field says which route produced the file, and `source_url` gives where it came from. Open-access copies may be preprints or other versions of the work, not necessarily the published version.

| Code | Meaning |
| --- | --- |
| `unsafe_url` | A link points somewhere the server refuses to contact: a non-web address, a private or internal network address, or a redirect to one. Nothing is fetched. |
| `restricted` | The repository denied access, usually because the file requires login. |
| `too_large` | The file is larger than 100 MiB. |
| `invalid_pdf` | The file does not start with a PDF header. |
| `not_configured` | The repository is disabled or has no REST endpoint. The message gives the reason. |
| `metadata_only` | The record was served by the Kímuk aggregator fallback for UNA while UNA is unreachable, so its file (served by `repositorio.una.ac.cr`) cannot be fetched. Nothing is saved; `external_url` is the UNA handle. This applies to records returned by an earlier fallback search in the same server process. |

## Repositories

| Code | Institution | Status |
| --- | --- | --- |
| `CONARE` | Consejo Nacional de Rectores | Searchable |
| `UCR` | Universidad de Costa Rica (Repositorio SIBDI-UCR, including former Kérwá items) | Searchable |
| `BCCR` | Banco Central de Costa Rica (read through its REST API; its OAI-PMH endpoint returns HTTP 500) | Searchable |
| `UNA` | Universidad Nacional (Repositorio Académico Institucional, OAI-PMH) | **Temporarily unreachable** — its WAF resets/rejects HTTPS requests (diagnosed 2026-12-14; see below) |
| `TEC` | Instituto Tecnológico de Costa Rica (RepositorioTEC, OAI-PMH) | Searchable |
| `UNED` | Universidad Estatal a Distancia | **Disabled** (see below) |

### UNED is disabled

The UNED repository (`repositorio.uned.ac.cr`) is switched off in this version. Its HTTPS service does not accept connections, so no records can be harvested and no files can be downloaded. Diagnosed on 2026-11-14: DNS resolves, port 443 times out from several networks, and port 80 answers only with HTTP 403.

While it is disabled:

- Searches leave UNED out of the default set. An explicit `institutions: ["UNED"]` returns no records and reports `sources.UNED.status` as `disabled: …`.
- `download_pdf` with `institution: "UNED"` fails with the code `not_configured` and does not contact the repository.

To re-enable it, check that `https://repositorio.uned.ac.cr/server/api/discover/search/objects` answers over HTTPS, then set `verified: true` and remove `disabledReason` for UNED in `src/config.ts`, and run `npm test`. Aggregators such as Kímuk or LA Referencia hold UNED metadata but not its files, so they are not a substitute for downloads.

### UNA is unreachable

The UNA repository (`repositorio.una.ac.cr`, configured in `src/config.ts`) currently refuses almost every HTTPS request before returning data. It is **not** disabled in the configuration: searches still attempt it and report the failure per repository, but no UNA records can be harvested and no UNA files can be downloaded until the host accepts requests again. Other repositories are unaffected.

Diagnosed on 2026-12-14:

- DNS resolves (`repositorio.una.ac.cr` → `45.162.205.108`) and the TLS handshake completes, but reading the response fails with `ECONNRESET` (Node reports `fetch failed`, cause `ECONNRESET` on `read`, usually after about 0.1 s, occasionally after 10–12 s). This happens for `/`, `/server/oai/request`, and `/server/api/...` alike, from Node, curl, Chromium (`ERR_CONNECTION_RESET`), and an independent fetcher — so it is not specific to an endpoint, a User-Agent, or our HTTP client. Port 80 answers with a redirect to HTTPS.
- Occasionally the host instead returns the same 28,115-byte HTML page for `/`, `/server/api/...`, and `/server/oai/request` alike, where XML/JSON is expected. Responses captured from this host include UNA CGT's WAF rejection page ("Request Rejected … `BOT-CGT-<10743093463820142518>`"), and handle URLs (`hdl.handle.net/11056/...`) redirect to the same blocked host and return that rejection.
- UNA harvests were always fragile (a full OAI harvest takes about 5 minutes for about 14,000 records, and the host reset connections during long harvests; see the changelog), but the current state is near-total refusal rather than occasional drops.

While UNA is unreachable:

- `search_academic_publications` cannot harvest UNA directly. When the Kímuk fallback below succeeds, `sources.UNA.status` is `aggregator_fallback: kimuk (stale, index ends 2024)` and UNA metadata is served by Kímuk instead. When the fallback also fails, `sources.UNA.status` keeps the direct error (`error: fetch failed`, `records_scanned: 0`) and appends `aggregator_fallback: kimuk failed: <reason>`. The underlying direct cause (`ECONNRESET`) is not surfaced by the server (see below).
- `download_pdf` for UNA handles cannot succeed, because the files are served by the same host; handles returned by a fallback search are answered with the `metadata_only` code without contacting UNA.
- Known weaknesses on our side, to fix regardless of UNA: fetch errors lose their cause (`ECONNRESET` is reported only as `fetch failed`), harvests are all-or-nothing (a failure on a late OAI page discards earlier pages), and an HTML/WAF response is not validated against the expected XML/JSON, so a block page could be mistaken for an empty successful harvest. Failed harvests are remembered briefly (`CR_ACADEMIC_FAILURE_CACHE_TTL`, default 600 seconds) before the repository is tried again, so repeated searches do not re-run the retry delays.

To restore UNA, the durable fix is on UNA's side: ask UNA/CGT (`cienciaabierta@una.ac.cr`) to allowlist the deployment's egress IP and a contact-bearing `CR_ACADEMIC_USER_AGENT`, or to exempt `/server/oai/request` and `/server/api` from bot rules, quoting the `BOT-CGT-...` ID above. To verify a fix, check that `https://repositorio.una.ac.cr/server/oai/request?verb=Identify` returns OAI-PMH XML and `https://repositorio.una.ac.cr/server/api/discover/search/objects?query=*&dsoType=item&size=1&page=0` returns JSON, then run a UNA-only search (`institutions: ["UNA"]`) and confirm `records_scanned` is in the five figures, and download one UNA PDF. UNA does not need a configuration change to come back, since it is still marked verified; if its REST endpoint proves more reliable than OAI once reachable, switch its `harvest` type to `dspace` as was done for BCCR.

#### Metadata fallback through aggregators (explored and implemented 2026-12-14)

As an interim measure, UNA metadata is served from an aggregator instead of the blocked host when the direct harvest fails. Downloads cannot use this route: every copy still lives behind the same host above.

**Kímuk (CONARE) — viable, but stale.** Kímuk's VuFind API answers unauthenticated JSON at `https://kimuk.conare.ac.cr/api/v1/search` (observed 2026-12-14; no published API terms were found, so confirm support/terms with `kimuk@conare.ac.cr` before relying on it in production). Filtering with `filter[]=reponame_str:"Repositorio UNA"` selects exactly this repository (10,604 records); `instname_str:"Universidad Nacional de Costa Rica"` would also include the separate Portal de Revistas UNA journals and should not be used. For the test query `administracion publica` it returns 136 Repositorio UNA records, 49 of them with `publishDate:[2020 TO 2026]` (2020: 9, 2021: 6, 2022: 10, 2023: 18, 2024: 6). However, its Repositorio UNA index is **frozen in 2024**: a broad query returns 276 records for 2024 and none for 2025–2026, while UCR records in the same index are current through 2026 — so the staleness is UNA-specific (its harvester has presumably been blocked since 2024 too).

Kímuk summary records carry `id` (`RUNA_<hash>`), `title`, `authors` (`primary`/`secondary`), `subjects` (nested arrays), `languages`, and `urls` (the UNA handle, `http://hdl.handle.net/11056/...`) — enough to build a search result, but **no year, abstract, or type**; without enrichment, date filters and citations would degrade (yearless citations become `n.d.`). Pagination works at `limit=100` (107 pages for the full index, about 74 KB per page; `limit=1000` is rejected). Year and abstract are available per record only outside the search API: the record page shows publication date and description, and the EndNote export (`/Record/<id>/Export?style=EndNote`) returns `%D` (year), `%X` (abstract), `%G` (language), and `%U` (handle) — although its author lines (`%A`/`%E`) split authors unreliably, so authors should come from the API. The Dublin Core/MARC/MODS exports are not enabled in Kímuk's theme.

Implementation: an **on-demand fallback**, used only when the direct UNA harvest fails — the search queries Kímuk with the user's terms (`type=AllFields`), the `Repositorio UNA` filter, and a `publishDate` range translated from `date_from`/`date_to`, limited to `max_results`; maps the summaries to records; enriches those hits (at most 20) through the EndNote export for year/abstract (a failed enrichment keeps the summary record); skips the UNA REST `has_pdf` check (it would re-hit the blocked host); and reports `sources.UNA.status: "aggregator_fallback: kimuk (stale, index ends 2024)"` with `records_scanned` set to the number of summaries fetched. Fallback results carry `access: "metadata_only"`, `aggregator: "kimuk"`, and the handle as `external_url`, and `total_matches` includes Kímuk's reported result count for the query. Fallback records are remembered in memory for `format_citation`, and `download_pdf` answers `metadata_only` for them (see the error-code table) instead of contacting UNA. The first search after a UNA failure still pays the direct harvest's retry delays (about a minute); later searches within `CR_ACADEMIC_FAILURE_CACHE_TTL` go straight to Kímuk. Harvesting the whole Kímuk index instead was rejected: its summaries lack year/abstract, so 10,604 records could neither be date-filtered locally nor cited correctly without 10,604 enrichment requests.

**LA Referencia — not a substitute for this repository.** Its VuFind 11 API (`https://buscador.lareferencia.info/api/v1/search`) also answers unauthenticated JSON with the same sparse summary fields. A Costa Rica network filter (`network_name_str:"Costa Rica"`) works, and an institution filter for UNA returns records, but they are Portal de Revistas UNA journal articles (with duplicates), not Repositorio UNA items: a sample DSpace record (`11056/22977`) is absent there (handle search: 0 results). It remains a possible cross-check for UNA journals, which are out of scope for the current `UNA` repository entry.

Each search harvests every record a repository exposes, up to `MAX_HARVEST_PAGES` pages of 100 records. The default covers about 30,000 records per repository. Repositories that reach the limit are marked `truncated` in `sources`.

The server starts harvesting every repository as soon as it launches, so the first search usually finds the cache ready. Harvests run in parallel, and REST-based repositories fetch pages in batches. Repositories sometimes drop connections under load, so each request is retried up to five times with growing pauses. A cold harvest of UNA can still take several minutes, and a search that runs during it waits for the harvest to finish; UNA is currently unreachable, as described above. Later searches use the cache until `CACHE_TTL` expires.

## Configuration

Set these environment variables in your client's `env` or `environment` block. All are optional.

| Variable | Default | Description |
| --- | --- | --- |
| `CACHE_TTL` | `86400` | Seconds to keep harvested records in memory. |
| `CR_ACADEMIC_FAILURE_CACHE_TTL` | `600` | Seconds to remember a failed harvest and re-report its error without contacting the repository again. `0` disables it. |
| `MAX_HARVEST_PAGES` | `300` | Maximum OAI-PMH pages per repository per harvest (100 records per page). |
| `CR_ACADEMIC_USER_AGENT` | `mcp-server-cr-academic/0.5.2` | User-Agent sent to repository servers. Set it to a contact address if you run this heavily. |
| `CR_ACADEMIC_DOWNLOAD_DIR` | `./cr-academic-downloads` (the working directory where the server starts) | Root folder for `download_pdf`. Clients can choose only a subfolder with `output_dir`; paths that resolve outside this folder, including through links, are refused. |

Earlier versions saved downloads to `~/cr-academic-downloads`. Files already there are not moved; set `CR_ACADEMIC_DOWNLOAD_DIR` to that path to keep using it.
| `CR_ACADEMIC_BROWSER` | unset | Optional headless browser for link-only records that sit behind a JavaScript challenge. Set to `playwright` or `puppeteer` to enable it; the package must be installed separately, so the default install stays dependency-free. Used only as a last resort. |

Harvested records are cached in memory until `CACHE_TTL` expires.

## Installation

The server is published to npm as [`mcp-server-cr-academic`](https://www.npmjs.com/package/mcp-server-cr-academic) and listed in the [MCP Registry](https://registry.modelcontextprotocol.io) as `io.github.XavierMarchena/mcp-server-cr-academic`. Clients start it with `npx`, so no global install is needed:

```bash
npx -y mcp-server-cr-academic
```

The configuration examples below use this command.

## Client setup

Every snippet launches the package with `npx -y`, so nothing needs to be installed in advance. Requires Node.js 24 or newer.

### opencode

Add to `opencode.json` in your project, or to `~/.config/opencode/opencode.json` for all projects:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "cr-academic": {
      "type": "local",
      "command": ["npx", "-y", "mcp-server-cr-academic"],
      "enabled": true,
      "timeout": 180000
    }
  }
}
```

The `timeout` is raised because the first search, which harvests every repository, can take over a minute. opencode's default is 30 seconds. A search that includes UNA during its first harvest can take about five minutes, so either raise the timeout further or wait for the background harvest to finish.

### Claude Desktop

Add to `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "cr-academic": {
      "command": "npx",
      "args": ["-y", "mcp-server-cr-academic"]
    }
  }
}
```

### Claude Code

```bash
claude mcp add --transport stdio cr-academic -- npx -y mcp-server-cr-academic
```

### Cursor

Add to `.cursor/mcp.json` in your project, or to `~/.cursor/mcp.json` for all projects:

```json
{
  "mcpServers": {
    "cr-academic": {
      "command": "npx",
      "args": ["-y", "mcp-server-cr-academic"]
    }
  }
}
```

### VS Code

Add to `.vscode/mcp.json` in your workspace. VS Code uses `servers` as the top-level key, not `mcpServers`:

```json
{
  "servers": {
    "cr-academic": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "mcp-server-cr-academic"]
    }
  }
}
```

## Development

```bash
npm install
npm run build      # compile src/ to dist/
npm test           # run the test suite
npm run test:coverage  # run the suite with coverage thresholds
npm run lint       # ESLint with security rules
npm run typecheck  # TypeScript without emitting files
npm run bench      # run performance benchmarks (offline, uses fixed fixtures)
npm run inspect    # open MCP Inspector against dist/index.js
```

The entry point is `src/index.ts`, which connects the stdio transport. Tool definitions live in `src/server.ts`. Logs go to stderr only, because stdout carries the protocol.

## Security

The server reads text from third-party sites, so it treats every remote address as untrusted:

- Every outbound request is checked before it is sent: only `http` and `https`, no embedded credentials, and no hostname or redirect that resolves to a private, loopback, link-local or cloud-metadata address. Each redirect is checked again.
- API and HTML responses are capped in size, and downloads are capped at 100 MiB.
- Text from repositories (titles, abstracts, creators, subjects) is cleaned and truncated before it reaches the client, and `download_pdf` never writes outside `CR_ACADEMIC_DOWNLOAD_DIR`.
- BibTeX output escapes LaTeX control characters.
- At most two downloads run at the same time.

```mermaid
flowchart TD
    A["Outbound URL"] --> B{"http or https, no credentials?"}
    B -- no --> X["Refused (unsafe_url)"]
    B -- yes --> C{"Host is an IP literal?"}
    C -- no --> D["Resolve DNS"]
    C -- yes --> E{"Every address public?"}
    D --> E
    E -- no --> X
    E -- yes --> F["Send request with redirect set to manual"]
    F --> G{"Redirect response?"}
    G -- "yes, within 5 hops" --> A
    G -- no --> H["Return response, size capped"]
```

Known residual risks: a DNS record can change between the check and the connection, and the optional headless browser (`CR_ACADEMIC_BROWSER`) checks only the page it opens, not the sub-resources it loads. Enable it only if you accept that. To report a vulnerability, see [SECURITY.md](SECURITY.md).

## Known limitations

- Harvested records are kept in memory. A restart clears the cache, so `format_citation` needs a search first.
- Name formatting is simple. Creators with several given names or particles (for example "d.") may get awkward initials in citations.
- Only enabled repositories are searched by default.
- UNED is disabled because its repository does not answer over HTTPS. See [UNED is disabled](#uned-is-disabled).

## License

[MIT](LICENSE)
