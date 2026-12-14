// Serves the Anon-RPC harness bootstrap from our own origin, so a strict CSP can forbid inline scripts
// (anon-rpc browser-harness README, "Strict Content Security Policies").
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

import ts from "typescript";

const require = createRequire(import.meta.url);
const publicDir = new URL("../public/", import.meta.url);
mkdirSync(publicDir, { recursive: true });
copyFileSync(require.resolve("@anon-rpc/browser-harness/iframe-boot.js"), new URL("anon-rpc-iframe.js", publicDir));
writeFileSync(new URL("anon-rpc-iframe.html", publicDir), '<!doctype html><meta charset="utf-8"><script src="/anon-rpc-iframe.js"></script>\n');

// Compile the same standalone inbox module the web client uses for the module service worker.
const inbox = readFileSync(new URL("../../../packages/platform/src/inbox.ts", import.meta.url), "utf8");
const { outputText } = ts.transpileModule(inbox, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});
writeFileSync(new URL("inbox.js", publicDir), outputText);
