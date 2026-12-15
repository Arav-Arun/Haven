import assert from "node:assert/strict";
import { test } from "node:test";

import { uploadMode } from "../src/lib/upload-mode.ts";

const alone = { folder: "0x1", joined: true, canJoin: true, writers: 1, minimum: 2, onlyWriter: true };

test("asks before signing only when there is someone to be told apart from", () => {
  assert.equal(uploadMode(alone, false), "only-writer");
  assert.equal(uploadMode({ ...alone, joined: false, writers: 0 }, false), "only-writer"); // still joining
  assert.equal(uploadMode({ ...alone, onlyWriter: false }, false), "too-few");
  assert.equal(uploadMode({ ...alone, onlyWriter: false, writers: 2 }, false), "anonymous");
  assert.equal(uploadMode({ ...alone, onlyWriter: false, writers: 2, joined: false }, false), "too-few");
});

test("waits for the check, and asks when it fails", () => {
  assert.equal(uploadMode(null, false), null);
  assert.equal(uploadMode(null, true), "too-few");
});
