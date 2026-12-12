// The Public view: everything anyone can read about a folder from Sepolia, Arkiv and Swarm, with no keys.

import { type Address, type Hex, type PublicView } from "@haven/types";
import { getAddress } from "viem";

import { EXPLORERS } from "../addresses";
import { listFiles as arkivListFiles, listFolderKeyCopies, listFolderWelcomes, listRefreshes, listRosters, listRotations, listTombs, listZkFiles, listZkJoins } from "../arkiv";
import { rolesIn } from "../ens";
import { anonCanReach, isAnonymous } from "../transport";

import type { ClientCore } from "./core";
import { now, lower, ownerNameOf, kindOf } from "./shared";
import { getFolder } from "./folder-state";
import { holding } from "./holdings";
import { holders } from "./members";

export async function publicView(ctx: ClientCore, folder: Address): Promise<PublicView> {
  const f = getAddress(folder);
  ctx.direct.clear();
  const h = ctx.holdings.get(lower(f)) ?? (ctx.keys ? await holding(ctx, f).catch(() => null) : null);
  const iso = h?.address;
  const reader = ctx.arkiv(undefined, iso);
  const [members, rotations, rosters, files, tombs, refreshes, copies, welcomes, zkFiles, zkJoins, block] = await Promise.all([
    holders(ctx, f, iso),
    listRotations(reader, f),
    listRosters(reader, f),
    arkivListFiles(reader, f),
    listTombs(reader, f),
    listRefreshes(reader, f),
    listFolderKeyCopies(reader, f),
    listFolderWelcomes(reader, f),
    listZkFiles(reader, f),
    listZkJoins(reader, f),
    reader.getBlockNumber(),
  ]);
  const validator = ctx.validator(undefined, iso);
  // Anonymous uploads are public too: they count, and are listed, exactly as a member's own reading sees them.
  const reading = await validator.folder({
    folder: f,
    rotations: rotations.records,
    refreshes: refreshes.records,
    files: files.records,
    tombs: tombs.records,
    zk: { files: zkFiles.records, joins: zkJoins.records },
    malformed: rotations.malformed + files.malformed + tombs.malformed + refreshes.malformed + zkFiles.malformed + zkJoins.malformed,
  });
  const shareChecked = await validator.shareRecords([...rosters.records, ...copies.records, ...welcomes.records]);
  const toTime = (b: bigint) => now() + Number(b - block) * 2;
  const bytesOf = (r: Record<string, unknown>) =>
    Object.values(r).reduce<number>((n, v) => n + (v instanceof Uint8Array ? v.length : 0), 0);
  const arkiv = [
    ...rotations.records.map((r) => ({ r, schema: "haven.rotation" })),
    ...rosters.records.map((r) => ({ r, schema: "haven.roster" })),
    ...files.records.map((r) => ({ r, schema: "haven.file" })),
    ...tombs.records.map((r) => ({ r, schema: "haven.tomb" })),
    ...refreshes.records.map((r) => ({ r, schema: "haven.refresh" })),
    ...copies.records.map((r) => ({ r, schema: "haven.keycopy" })),
    ...welcomes.records.map((r) => ({ r, schema: "haven.welcome" })),
    ...zkFiles.records.map((r) => ({ r, schema: "haven.zkfile" })),
    ...zkJoins.records.map((r) => ({ r, schema: "haven.zkjoin" })),
  ].map(({ r, schema }) => ({
    key: r.key,
    schema,
    owner: r.owner,
    expiresAt: toTime(r.expiresAtBlock),
    bytes: bytesOf(r as unknown as Record<string, unknown>),
    explorerUrl: `${EXPLORERS.arkiv}/entity/${r.key}`,
  }));

  // Padded sizes: a HEAD request per blob, the same route the files take.
  const swarm: { ref: Hex; paddedBytes: number }[] = [];
  const anon = ctx.cfg.anon;
  const routed = anon.supportsAnyHttps && isAnonymous(anon.status()) && anonCanReach(ctx.cfg.beeUrl);
  if (!routed && reading.files.length) ctx.direct.add("Swarm (file sizes)");
  const doFetch = routed ? (iso ? anon.isolated(iso) : anon.fetch) : globalThis.fetch.bind(globalThis);
  // A few at a time (these are plain HTTP, so they can't share a batch): one after another, a folder of N files cost
  // N round trips.
  const sizes: ({ ref: Hex; paddedBytes: number } | null)[] = new Array(reading.files.length).fill(null);
  let nextFile = 0;
  await Promise.all(
    Array.from({ length: Math.min(4, reading.files.length) }, async () => {
      while (nextFile < reading.files.length) {
        const i = nextFile++;
        const file = reading.files[i]!;
        const url = `${ctx.cfg.beeUrl.replace(/\/+$/, "")}/bytes/${file.swarmRef.slice(2)}`;
        try {
          const res = await doFetch(url, { method: "HEAD" });
          let length = res.ok ? Number(res.headers.get("content-length")) : 0;
          // The private network's relay can drop a HEAD reply's length: fetch the blob on the same route and measure it.
          if (!(length > 0)) {
            const got = await doFetch(url);
            length = got.ok ? (await got.arrayBuffer()).byteLength : 0;
          }
          if (length > 0) sizes[i] = { ref: file.swarmRef, paddedBytes: length };
        } catch {
          // not reachable: leave it out rather than guess
        }
      }
    }),
  );
  for (const s of sizes) if (s) swarm.push(s);

  // A member's holding learns the folder's name from its sealed folder info: open it if this page hasn't yet.
  const ensName = h?.ensName || (h ? ((await getFolder(ctx, f).catch(() => null))?.ensName ?? "") : "");
  const kind = ensName ? kindOf(ensName) : "drive";
  const ownerVisible = kind !== "room";
  const ending = members.filter((m) => m.until !== null).length;
  const padded = swarm.reduce((n, s) => n + s.paddedBytes, 0);
  const mb = padded / (1024 * 1024);
  const created = reading.versions.get(1)?.createdAt;
  const summary =
    `Anyone can see that this ${kind === "room" ? "room" : "folder"} exists` +
    `${created ? ` (created ${new Date(created * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" })})` : ""}, ` +
    `that ${members.length} address${members.length === 1 ? "" : "es"} hold access` +
    `${ending ? ` (${ending} with an end date)` : ""}, and that it holds ${reading.files.length} file${reading.files.length === 1 ? "" : "s"}` +
    `${padded ? ` of about ${mb >= 1 ? `${Math.round(mb)} MB` : `${Math.max(1, Math.round(padded / 1024))} KB`} padded` : ""}. ` +
    (!ensName
      ? "They can't see who the members are, or any names or contents."
      : ownerVisible
        ? `Its name shows it belongs to ${ownerNameOf(ensName) ?? "its owner"}. They can't see who the members are, or any names or contents.`
        : "They can't see who owns it, who the members are, or any names or contents.");
  return {
    folder: f,
    ensName,
    summary,
    ownerVisible,
    members: members.map((m) => ({ address: m.address, roles: rolesIn(m.roles), until: m.until })),
    arkiv,
    swarm,
    ignoredWrites: reading.hidden + shareChecked.hidden.length,
    directCalls: [...ctx.direct],
  };
}
