// Render the original white navbar artwork on a solid tile for dark and light tabs.
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const require = createRequire(import.meta.url);
const sharp = require(require.resolve("sharp", { paths: [require.resolve("next")] }));
const asset = (file) => fileURLToPath(new URL(`../public/${file}`, import.meta.url));
const mark = await sharp(asset("haven-mark.webp")).resize(56, 56).png().toBuffer();
const tile = Buffer.from('<svg width="64" height="64"><rect width="64" height="64" rx="14" fill="#225bea"/></svg>');
await sharp(tile).composite([{ input: mark, gravity: "centre" }]).png().toFile(asset("favicon.png"));
