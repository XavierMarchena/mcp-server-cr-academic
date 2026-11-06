import { REQUEST_TIMEOUT_S, USER_AGENT } from "./config.js";

export class UpstreamError extends Error {}

const ATTEMPTS = 5;
const RETRY_DELAY_MS = 2000;

function retryable(e: unknown): boolean {
  if (!(e instanceof UpstreamError)) return true;
  return /HTTP (429|5\d\d)$/.test(e.message);
}

async function fetchOnce(url: string, accept: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_S * 1000);
  let resp;
  try {
    resp = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: accept }, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
  if (!resp.ok) throw new UpstreamError(`HTTP ${resp.status}`);
  return resp.text();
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
