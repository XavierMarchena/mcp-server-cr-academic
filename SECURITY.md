# Security Policy

## Supported Versions

Only the latest version published to npm receives security fixes.

## Reporting a Vulnerability

Do not open a public issue. Use [GitHub's private vulnerability reporting](https://github.com/XavierMarchena/mcp-server-cr-academic/security/advisories/new) and include:

- the affected version and your environment (operating system, Node.js version);
- steps to reproduce it and, if possible, a minimal test case;
- the impact you expect.

We will respond within 5 business days with an initial assessment and, if the report is valid, a remediation plan.

## Scope

In scope:

- access to internal, metadata, or otherwise private addresses from the server (SSRF);
- writing files outside the download folder;
- content injection into citations or tool output;
- excessive memory or disk use caused by remote responses.

Out of scope: failures of institutional repositories or third-party sites that the server queries.

## Security Design

- Every outbound request goes through `safeFetch` (`src/netguard.ts`): only `http(s)`, no credentials in the URL, no private, loopback, link-local, or metadata addresses, and every redirect is validated again.
- API and page responses have a size limit.
- Text fields received from repositories are truncated and sanitized before they are returned.
- The server does not execute remote content. The headless browser is optional and disabled by default.
