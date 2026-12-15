// Constants, small helpers and the types the client modules share.

import { type Address, type FolderKind, type Hex, type Role } from "@haven/types";
import { secp256k1 } from "@noble/curves/secp256k1";
import { bytesToHex, parseEther } from "viem";
import { normalize } from "viem/ens";

import { utf8 } from "../crypto";
import { checkKeyLog, currentKey } from "../keydir";
import { chainHead, EpochKeyChain } from "../epochs";
import { type KeyCopy } from "../keycopies";
import { type FolderReading } from "../validator";

/** tGLM the sharer sends a new editor or manager's stealth address, so it can write file entries. */
export const MEMBER_TGLM = parseEther("0.005");
/**
 * Sepolia ETH the sharer sends a new manager's stealth address, so it can grant and revoke. Sized for Sepolia's real
 * fees (a base fee of a few wei): a manager's grant or revoke is ~150k gas, so this covers hundreds of them.
 */
export const MANAGER_ETH = parseEther("0.0003");
/** Below this, an editor or manager shows "needs gas", and maintain() tops them up. */
export const LOW_TGLM = parseEther("0.001");
/** The least a key needs before the client sends a transaction with it. */
export const MIN_ETH = parseEther("0.0001");
export const MIN_TGLM = parseEther("0.0003");
export const STORE = {
  seed: "seed",
  maintenance: "maintenance",
  name: "name",
  root: "root",
  shares: "shares",
  scanned: "scanned-week",
  rooms: "rooms",
  device: "device",
  tofu: "tofu",
  synced: "subtree-sync",
  clock: "block-times",
  passed: "passed-checks",
  children: "child-names",
} as const;

export const now = () => Math.floor(Date.now() / 1000);
export const normName = (name: string) => normalize(name.trim().toLowerCase());
/** The gas a key needs before sharing with `people` people as `role`: its own fees, plus ETH for each new manager. */
export const shareGas = (role: Role, people: number) => ({
  sepolia: true,
  arkiv: true,
  minEth: MIN_ETH + (role === "manager" ? BigInt(people) * MANAGER_ETH : 0n),
});

/** "Chrome on macOS": a rough, local-only label for this device (sealed before it's stored). */
export function deviceLabel(): string {
  const ua = (globalThis.navigator?.userAgent ?? "").toLowerCase();
  if (!ua) return "Command line";
  const browser = ua.includes("edg/") ? "Edge" : ua.includes("firefox") ? "Firefox" : ua.includes("chrome") ? "Chrome" : ua.includes("safari") ? "Safari" : "Browser";
  const os = ua.includes("android") ? "Android" : ua.includes("iphone") || ua.includes("ipad") ? "iOS" : ua.includes("mac os") ? "macOS" : ua.includes("windows") ? "Windows" : ua.includes("linux") ? "Linux" : "";
  return `${browser}${os ? ` on ${os}` : ""}`;
}
export const lower = (a: string) => a.toLowerCase();
export const json = (v: unknown) => utf8(JSON.stringify(v));
export const parse = <T>(b: Uint8Array | null): T | null => (b ? (JSON.parse(new TextDecoder().decode(b)) as T) : null);

export function compressed(uncompressed: Hex): Hex {
  return bytesToHex(secp256k1.ProjectivePoint.fromHex(uncompressed.slice(2)).toRawBytes(true));
}

/** The registered owner name of a folder name: f-x.alice.haven.eth → alice.haven.eth. */
export function ownerNameOf(ensName: string): string | null {
  const parts = ensName.split(".");
  if (parts.length < 3 || ensName.endsWith(".rooms.haven.eth")) return null;
  return parts.slice(-3).join(".");
}

export function kindOf(ensName: string): FolderKind {
  if (ensName.endsWith(".rooms.haven.eth")) return "room";
  return ensName.startsWith("g-") ? "group" : "drive";
}

/** What a folder's sealed name carries, so members learn where it sits without scanning the chain. */
export interface FolderInfo {
  d: string; // display name
  e: string; // ENS name
  p: Address | null; // parent folder registry (null at the top)
  i?: 1; // inherits its parent's members (fixed at creation)
}

/** Rule id of a share with one of the user's groups: "group:<group registry>". */
export const GROUP_RULE = "group:";
/** Rule marking members a subfolder carries over from its parent folder. */
export const INHERITED = "inherited";

/** A key the user holds for one folder. */
export interface Holding {
  folder: Address;
  /** K, K_room[n] or the stealth key S. */
  key: Hex;
  address: Address;
  /** Opens this holder's key copies: ownSealKey(key, folder), or MK_S for a share. */
  seal: Uint8Array;
  source: "own" | "room" | "share";
  ensName?: string;
}

export interface StoredShare {
  folder: Address;
  sk: Hex;
  mk: Hex;
  seen: number;
  /**
   * The folder's name and ENS name, as last read while access was live. A member's key copy leaves Arkiv when the
   * share ends, so after that the sealed name can't be opened again; this keeps "Shared with me" readable.
   */
  name?: string;
  ensName?: string;
  /**
   * The key copies this member has opened, by version. Their Arkiv copy expires with their access, on purpose; kept
   * here, the files they could read stay readable after it ends, while anything written later stays locked.
   */
  copies?: SavedKeyCopy[];
}

/** A KeyCopy as kept on the device (the key as hex). */
export interface SavedKeyCopy {
  kind: "epoch" | "secret";
  version: number;
  index?: number;
  key: Hex;
}

/** A name's key log as readKeyLog returns it. */
export interface KeyLogRead {
  name: string;
  controller: Address | null;
  checked: Awaited<ReturnType<typeof checkKeyLog>>;
  havenKey: string | null;
  current: ReturnType<typeof currentKey>;
}

export interface FolderKeys {
  reading: FolderReading;
  /** Version → my key copy (an epoch key, or the folder secret for managers). */
  copies: Map<number, KeyCopy>;
  info: FolderInfo | null;
  displayName: string;
}

/** One EpochKeyChain per opened key copy, so a folder's files share the hashing instead of each walking the chain. */
const chains = new WeakMap<KeyCopy, EpochKeyChain>();

/** The key that opens epoch `epoch` of `version`, from my copies, or null if I can't compute it. */
export function epochKeyFrom(copies: Map<number, KeyCopy>, version: number, epoch: number): Uint8Array | null {
  const copy = copies.get(version);
  if (!copy) return null;
  if (copy.kind === "epoch" && epoch > copy.index) return null;
  let chain = chains.get(copy);
  if (!chain) {
    chain = new EpochKeyChain(copy.kind === "secret" ? chainHead(copy.key) : { index: copy.index, key: copy.key });
    chains.set(copy, chain);
  }
  try {
    return chain.key(epoch);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- the client
