import type { AnonymousWriters } from "@haven/core";

export type UploadMode =
  | "anonymous"
  /** Nobody else can write here, so there's nothing to hide and nothing to ask. */
  | "only-writer"
  /** Others can write here but too few have joined: signing would show which of them this is. */
  | "too-few";

/** The next upload can be anonymous: this user has joined, and there are enough writers to hide among. */
export const canHide = (w: AnonymousWriters) => w.canJoin && w.joined && w.writers >= w.minimum;

/** How the next upload would go with anonymous uploads on. Null while the folder's writers are still being checked. */
export function uploadMode(writers: AnonymousWriters | null, failed: boolean): UploadMode | null {
  if (!writers) return failed ? "too-few" : null;
  if (canHide(writers)) return "anonymous";
  return writers.onlyWriter ? "only-writer" : "too-few";
}
