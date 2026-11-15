import { vi } from "vitest";

// Test hosts such as repo.test do not resolve. Every hostname resolves to a public address
// unless a test overrides the lookup itself; IP literals are checked without DNS.
vi.mock("node:dns/promises", async importOriginal => {
  const actual = await importOriginal<typeof import("node:dns/promises")>();
  return { ...actual, lookup: vi.fn(async () => [{ address: "93.184.216.34", family: 4 }]) };
});
