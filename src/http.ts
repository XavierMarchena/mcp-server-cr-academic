import { MAX_API_BYTES, REQUEST_TIMEOUT_S, USER_AGENT } from "./config.js";
import { safeFetch, UnsafeUrlError } from "./netguard.js";

export class UpstreamError extends Error {}

const ATTEMPTS = 5;
const RETRY_DELAY_MS = 2000;

function retryable(e: unknown): boolean {
  if (e instanceof UnsafeUrlError) return false;
  if (!(e instanceof UpstreamError)) return true;
  return /HTTP (429|5\d\d)$/.test(e.message);
}

async function readBounded(resp: Response, maxBytes: number): Promise<string> {
  const declared = Number(resp.headers.get("content-length"));
  if (declared > maxBytes) throw new UpstreamError(`response larger than ${maxBytes} bytes`);
  const reader = resp.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new UpstreamError(`response larger than ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

async function fetchOnce(url: string, accept: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_S * 1000);
  try {
    const resp = await safeFetch(url, { headers: { "User-Agent": USER_AGENT, Accept: accept }, signal: controller.signal });
    if (!resp.ok) throw new UpstreamError(`HTTP ${resp.status}`);
    return await readBounded(resp, MAX_API_BYTES);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchText(url: string, accept: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchOnce(url, accept);
    } catch (e) {
      if (attempt >= ATTEMPTS || !retryable(e)) throw e;
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS * 2 ** (attempt - 1)));
    }
  }
}
