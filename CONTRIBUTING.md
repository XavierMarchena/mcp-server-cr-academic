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

## Security

Report vulnerabilities privately through [GitHub private vulnerability reporting](https://github.com/XavierMarchena/mcp-server-cr-academic/security/advisories/new). See `SECURITY.md`.