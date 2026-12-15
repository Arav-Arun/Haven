import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { crc32, writeZip, zipBlob } from "../src/zip";

describe("zip", () => {
  it("computes the standard CRC-32", () => {
    expect(crc32(new TextEncoder().encode("hello"))).toBe(0x3610a686);
  });

  it("stops fetching file chunks when the destination fails", async () => {
    let reads = 0;
    async function* chunks() {
      reads++;
      yield new Uint8Array([42]);
      reads++;
      yield new Uint8Array([43]);
    }
    async function* files() {
      yield { name: "test", chunks: chunks() };
    }
    await expect(writeZip(files(), async (part) => {
      if (part[0] === 42) throw new Error("disk full");
    })).rejects.toThrow("disk full");
    expect(reads).toBe(1);
  });

  it("writes an archive that unzip accepts, with unique, safe names", async () => {
    async function* content(text: string) {
      yield new TextEncoder().encode(text);
    }
    async function* files() {
      yield { name: "report.pdf", chunks: content("%PDF-1.4 a") };
      yield { name: "../escape.txt", chunks: content("x") };
      yield { name: "notes ✓.txt", chunks: content("unicode name") };
    }
    const zip = await zipBlob(files());
    const dir = mkdtempSync(join(tmpdir(), "haven-zip-"));
    const path = join(dir, "t.zip");
    writeFileSync(path, new Uint8Array(await zip.arrayBuffer()));
    const out = execFileSync("unzip", ["-t", path]).toString();
    expect(out).toMatch(/No errors detected/);
    const list = execFileSync("unzip", ["-Z1", path]).toString().trim().split("\n");
    // No path escapes the archive. (macOS's unzip prints non-ASCII names as "?", so the UTF-8 name is checked in the bytes.)
    expect(list.slice(0, 2)).toEqual(["report.pdf", "__escape.txt"]);
    expect(list).toHaveLength(3);
    const bytes = new Uint8Array(await zip.arrayBuffer());
    expect(Buffer.from(bytes).includes(Buffer.from("notes ✓.txt", "utf8"))).toBe(true);
  });
});
