# Contributing

Thanks for your interest. This is a small project; please keep changes focused. By participating you agree to follow our [Code of Conduct](CODE_OF_CONDUCT.md).

## Development

```bash
npm install
npm run build        # compile src/ to dist/
npm test             # run the test suite
npm run test:coverage # run with coverage thresholds
npm run lint         # ESLint with security rules
npm run typecheck    # TypeScript without emitting files
```

## Before submitting a pull request

- Run `npm run typecheck && npm run lint && npm run test:coverage && npm run build`.
- Keep commits focused and messages in the imperative mood.
- Update `CHANGELOG.md` under `Unreleased`.
- Do not commit `dist/`, `node_modules/`, or `.env`.
- Do not weaken security checks (SSRF guard, path traversal, size caps, retries) without discussion.

## Releasing

Releases are published by the `Release` workflow when a `v*` tag is pushed. Maintainers only:

1. Bump the version in `package.json`, `package-lock.json`, `server.json` (both `version` fields and the user-agent default), `src/config.ts`, `src/server.ts`, and the README user-agent example. Move `CHANGELOG.md` `Unreleased` to the new version.
2. Run `npm run typecheck && npm run lint && npm run test:coverage && npm run build`.
3. Commit, tag `vX.Y.Z`, and push the tag.
4. Approve the run in the `release` environment. The workflow publishes to npm (Trusted Publishing) and then to the MCP Registry (`mcp-publisher`, GitHub OIDC).

Release tags are protected by a repository ruleset and cannot be moved or deleted.

## Security

Report vulnerabilities privately through [GitHub private vulnerability reporting](https://github.com/XavierMarchena/mcp-server-cr-academic/security/advisories/new). See `SECURITY.md`.