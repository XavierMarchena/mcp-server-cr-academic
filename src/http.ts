import { REQUEST_TIMEOUT_S, USER_AGENT } from "./config.js";

export class UpstreamError extends Error {}

export async function fetchText(url: string, accept: string): Promise<string> {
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
