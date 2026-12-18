import { z } from "zod";
import { jsonValue } from "../../shared/plugins/page-contract";

const maxBytes = 8 * 1024 * 1024;
const binary = z.instanceof(Uint8Array).refine(value => value.byteLength <= maxBytes);
export const requestSchema = z.object({
  url: z.string().max(8192),
  method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]).default("GET"),
  headers: z.record(z.string().max(128), z.string().max(8192)).optional(),
  json: jsonValue.optional(),
  body: z.union([z.string().max(maxBytes), binary]).optional(),
  timeoutMs: z.number().int().min(1).max(60_000).default(30_000),
  requestId: z.string().uuid().optional()
}).strict();

export async function pluginRequest(input: z.output<typeof requestSchema>, origins: ReadonlySet<string>, signal: AbortSignal) {
  const url = new URL(input.url);
  if (url.username || url.password || !origins.has(url.origin) || !["http:", "https:"].includes(url.protocol)) {
    throw new Error("Network origin is not authorized");
  }
  const headers = new Headers();
  if (Object.keys(input.headers ?? {}).length > 64) throw new Error("Too many request headers");
  for (const [key, value] of Object.entries(input.headers ?? {})) {
    if (/^(host|cookie2?|connection|transfer-encoding|content-length|upgrade|proxy-.*|sec-.*)$/i.test(key)) {
      throw new Error("Restricted request header");
    }
    headers.set(key, value);
  }
  if (input.body !== undefined && input.json !== undefined) throw new Error("Supply either json or body");
  let body = input.body;
  if (input.json !== undefined) {
    body = JSON.stringify(input.json);
    if (!headers.has("content-type")) headers.set("content-type", "application/json");
  }
  if (typeof body === "string" && Buffer.byteLength(body) > maxBytes) throw new Error("Request exceeds 8 MiB");
  // No browser session, cookie jar, automatic auth, redirects, or retries.
  const response = await fetch(url, {
    method: input.method, headers, body: body instanceof Uint8Array ? Uint8Array.from(body) : body,
    redirect: "manual", signal: AbortSignal.any([signal, AbortSignal.timeout(input.timeoutMs)])
  });
  if (response.status >= 300 && response.status < 400 && response.headers.has("location")) {
    await response.body?.cancel();
    throw new Error("Redirects require a separate authorized request");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (response.body) {
    const reader = response.body.getReader();
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) throw new Error("Response exceeds 8 MiB");
        chunks.push(value);
      }
    } finally { await reader.cancel().catch(() => {}); }
  }
  return {
    status: response.status,
    headers: Object.fromEntries([...response.headers].filter(([key]) => key !== "set-cookie")),
    body: Uint8Array.from(Buffer.concat(chunks, size))
  };
}
