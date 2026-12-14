// Static pages on Swarm have no request-time nonce or response headers. Hash the exact
// bootstrap scripts Next emitted and put the policy before any script or preload.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const pages = readdirSync("out", { recursive: true }).filter((p) => p.endsWith(".html") && p !== "anon-rpc-iframe.html");
if (!pages.includes("index.html")) throw new Error("Missing static export");
for (const page of pages) {
  const path = join("out", page);
  const html = readFileSync(path, "utf8");
  const hashes = new Set();
  for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=/i.test(attrs) || !body) continue;
    hashes.add(`'sha256-${createHash("sha256").update(body.replace(/\r\n?/g, "\n")).digest("base64")}'`);
  }
  if (!html.includes("<head>") || !hashes.size || html.includes('http-equiv="Content-Security-Policy"')) {
    throw new Error(`Unexpected Next export layout in ${page}`);
  }
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'wasm-unsafe-eval' ${[...hashes].join(" ")}`,
    "script-src-attr 'none'",
    "worker-src 'self' blob: data:",
    "frame-src 'self' blob:",
    "connect-src 'self' https: wss:",
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join("; ");
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy}"/>`;
  writeFileSync(path, html.replace(/<head>(<meta charSet="utf-8"\s*\/>)?/i, (head) => head + meta));
}
console.log(`Applied script hashes to ${pages.length} static pages`);
