import { describe, expect, it } from "vitest";
import { toHex } from "viem";
import { randomBytes } from "../src/crypto";
import { contentBlob, MAX_TRANSFER_BYTES, openContent, storeContent } from "../src/file-content";
import { decryptPadded, MAX_FILE_BYTES } from "../src/padding";
import { compatibleImplementation, haven } from "../src/addresses";

describe("registry selection", () => {
  it("uses V2 only with an API that recognizes the recorded implementation", () => {
    expect(compatibleImplementation()).toBe(haven.driveRegistryImpl);
    expect(compatibleImplementation(haven.appRegistry)).toBe(haven.driveRegistryImpl);
    expect(compatibleImplementation(haven.driveRegistryV2Impl)).toBe(haven.driveRegistryV2Impl);
  });
});

describe("encrypted file storage", () => {
  const key = randomBytes(32);
  const meta = { name: "sample", mime: "application/octet-stream", size: MAX_FILE_BYTES + 1, fileKey: key };
  it("keeps single-object files readable by the old client", async () => {
    await storeContent(new Blob(["test"]), key, async (data) => {
      expect(new TextDecoder().decode(await decryptPadded(key, data))).toBe("test");
      return toHex(1, { size: 32 });
    });
  });
  it("streams slices, authenticates order and size, and rejects damaged indexes", async () => {
    const data = new Uint8Array(meta.size);
    for (let i = 0; i < data.length; i += 4093) data[i] = i % 251;
    const file = new Blob([data]);
    file.arrayBuffer = async () => { throw new Error("whole file read"); };
    const parts: Uint8Array[] = [];
    const ref = await storeContent(file, key, async (bytes) => {
      expect(bytes.length).toBeLessThanOrEqual(4 * 1024 * 1024);
      return toHex(parts.push(bytes), { size: 32 });
    });
    const root = parts.pop()!;
    expect(parts.length).toBe(7);
    expect(ref).toBe(toHex(8, { size: 32 }));
    const get = async (id: string) => parts[Number(id) - 1]!;
    const blob = await contentBlob(meta, root, get);
    expect(Buffer.from(await blob.arrayBuffer()).equals(data)).toBe(true);
    await expect(openContent(meta, root, async () => parts[1]!).next()).rejects.toThrow();
    await expect(openContent({ ...meta, size: meta.size + 1 }, root, get).next()).rejects.toThrow();
    root[30] = root[30]! ^ 1;
    await expect(openContent(meta, root, get).next()).rejects.toThrow();
  });
  it("checks the limit before reading", async () => {
    await expect(storeContent({ size: MAX_TRANSFER_BYTES + 1 } as Blob, key, async () => "0x")).rejects.toMatchObject({ code: "TOO_LARGE" });
  });
});
