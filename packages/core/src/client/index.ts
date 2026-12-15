// createDriveClient: the frozen DriveClient, built from the pieces in this package.
//
// Who signs what:
//   K          (from the seed)   own drive: folders, groups, links, mounts; drips from the API
//   K_room[n]  (from the seed)   each unlinked room; nothing links it to K or W
//   S          (stealth)         a folder someone shared with you; funded by the sharer
// Every Sepolia and Arkiv read goes through Anon-RPC (DriveConfig.anon), isolated per stealth address and per room.
// Every Arkiv entity is checked by the Validator before it counts.
//
// This file is only the public surface: each method hands off to the module that does the work, so it reads as a
// map of the client. Shared state and transports live in core.ts; docs/ARCHITECTURE.md walks through each flow.

import { type Address, type DriveConfig, type DownloadOptions, type FileEntry, type Folder, type Identity, type IncomingShare, type Member, type PublicView, type Receipt, type ShareLink, type ShareOptions, type SignInSource, type Timestamp } from "@haven/types";
import type { AnonymousWriters, FileProof, HavenClient, DeviceInfo, KeyInfo, LiveEvent, LiveStatus, SignTypedData, SubtreePreview, SubtreeRule } from "../extras";
import { type EpochKey } from "../epochs";

import { ClientCore } from "./core";
import * as session from "./session";
import * as folders from "./folders";
import * as folder_state from "./folder-state";
import * as files from "./files";
import * as anonymous from "./anonymous";
import * as keylog from "./keylog";
import * as sharing from "./sharing";
import * as members from "./members";
import * as teams from "./teams";
import * as live from "./live";
import * as inbox from "./inbox";
import * as maintain from "./maintain";
import * as links from "./links";
import * as public_view from "./public-view";

class Client implements HavenClient {
  private readonly ctx: ClientCore;

  constructor(config: DriveConfig) {
    this.ctx = new ClientCore(config);
  }

  // session
  signInMessage(address: Address): string {
    return session.signInMessage(this.ctx, address);
  }
  needsSecondSignature(address: Address): Promise<boolean> {
    return session.needsSecondSignature(this.ctx, address);
  }
  signIn(source: SignInSource): Promise<Identity> {
    return session.signIn(this.ctx, source);
  }
  restore(): Promise<Identity | null> {
    return session.restore(this.ctx);
  }
  onSignedOut(listener: () => void): () => void {
    return session.onSignedOut(this.ctx, listener);
  }
  signOut(): Promise<void> {
    return session.signOut(this.ctx);
  }
  exportSeed(): Promise<Uint8Array> {
    return session.exportSeed(this.ctx);
  }
  isNameAvailable(label: string): Promise<boolean> {
    return session.isNameAvailable(this.ctx, label);
  }
  claimName(label: string): Promise<Identity> {
    return session.claimName(this.ctx, label);
  }

  // folders, groups and rooms
  listFolders(parent: Address | "root" | "rooms" | "groups", onProgress?: (folders: Folder[]) => void): Promise<Folder[]> {
    return folders.listFolders(this.ctx, parent, onProgress);
  }
  createFolder(parent: Address | "root", displayName: string, opts?: { inherit?: boolean }): Promise<Folder> {
    return folders.createFolder(this.ctx, parent, displayName, opts);
  }
  createGroup(displayName: string): Promise<Folder> {
    return folders.createGroup(this.ctx, displayName);
  }
  createRoom(displayName: string): Promise<Folder> {
    return folders.createRoom(this.ctx, displayName);
  }

  // one folder
  getFolder(folder: Address): Promise<Folder> {
    return folder_state.getFolder(this.ctx, folder);
  }

  // files
  listFiles(folder: Address): Promise<FileEntry[]> {
    return files.listFiles(this.ctx, folder);
  }
  listVersions(folder: Address, fileId: string): Promise<FileEntry[]> {
    return files.listVersions(this.ctx, folder, fileId);
  }
  upload(folder: Address, file: Blob, name: string, onProgress?: (fraction: number) => void): Promise<FileEntry> {
    return files.upload(this.ctx, folder, file, name, onProgress);
  }
  uploadAnonymously(folder: Address, file: Blob, name: string, onProgress?: (fraction: number) => void): Promise<FileEntry> {
    return files.uploadAnonymously(this.ctx, folder, file, name, onProgress);
  }
  fileProof(file: FileEntry): Promise<FileProof | null> {
    return files.fileProof(this.ctx, file);
  }
  download(file: FileEntry, options?: DownloadOptions): Promise<Blob> {
    return files.download(this.ctx, file, options);
  }
  streamFolder(folder: Address, onProgress?: (fraction: number) => void) {
    return files.streamFolder(this.ctx, folder, onProgress);
  }
  downloadFolder(folder: Address, onProgress?: (fraction: number) => void): Promise<Map<string, Blob>> {
    return files.downloadFolder(this.ctx, folder, onProgress);
  }
  deleteFile(file: FileEntry): Promise<void> {
    return files.deleteFile(this.ctx, file);
  }

  // anonymous uploads (Z1)
  anonymousWriters(folder: Address): Promise<AnonymousWriters> {
    return anonymous.anonymousWriters(this.ctx, folder);
  }
  joinAnonymousWriters(folder: Address): Promise<AnonymousWriters> {
    return anonymous.joinAnonymousWriters(this.ctx, folder);
  }

  // public key directory (F1)
  lookupRecipient(input: string): Promise<{ ensName: string; canReceive: boolean }> {
    return keylog.lookupRecipient(this.ctx, input);
  }
  lookupKey(name: string): Promise<KeyInfo> {
    return keylog.lookupKey(this.ctx, name);
  }
  confirmKeyChange(name: string): Promise<void> {
    return keylog.confirmKeyChange(this.ctx, name);
  }
  listDevices(): Promise<DeviceInfo[]> {
    return keylog.listDevices(this.ctx);
  }
  revokeDevice(deviceId: string): Promise<void> {
    return keylog.revokeDevice(this.ctx, deviceId);
  }
  linkName(name: string, signTypedData: SignTypedData): Promise<KeyInfo> {
    return keylog.linkName(this.ctx, name, signTypedData);
  }

  // sharing
  share(folder: Address, recipient: string, opts: ShareOptions): Promise<Member> {
    return sharing.share(this.ctx, folder, recipient, opts);
  }
  removeMember(folder: Address, member: Address): Promise<void> {
    return sharing.removeMember(this.ctx, folder, member);
  }

  // members
  folderOwner(folder: Address): Promise<Address> {
    return members.folderOwner(this.ctx, folder);
  }
  listMembers(folder: Address): Promise<(Member & { rule?: string; inherited?: boolean })[]> {
    return members.listMembers(this.ctx, folder);
  }

  // team rules (F2)
  previewSubtree(parentEnsName: string): Promise<SubtreePreview> {
    return teams.previewSubtree(this.ctx, parentEnsName);
  }
  shareWithSubtree(folder: Address, parentEnsName: string, opts: ShareOptions): Promise<SubtreeRule> {
    return teams.shareWithSubtree(this.ctx, folder, parentEnsName, opts);
  }
  listSubtreeRules(folder: Address): Promise<SubtreeRule[]> {
    return teams.listSubtreeRules(this.ctx, folder);
  }
  syncSubtrees(folder: Address): Promise<void> {
    return teams.syncSubtrees(this.ctx, folder);
  }
  excludeFromSubtree(folder: Address, parentEnsName: string, memberEnsName: string): Promise<void> {
    return teams.excludeFromSubtree(this.ctx, folder, parentEnsName, memberEnsName);
  }
  removeSubtreeRule(folder: Address, parentEnsName: string): Promise<void> {
    return teams.removeSubtreeRule(this.ctx, folder, parentEnsName);
  }

  // live updates (F4)
  subscribe(folders: Address[], listener: (e: LiveEvent) => void, onStatus?: (s: LiveStatus) => void): () => void {
    return live.subscribe(this.ctx, folders, listener, onStatus);
  }

  // shared with me
  sharedWithMe(opts?: { since?: Timestamp }): Promise<IncomingShare[]> {
    return inbox.sharedWithMe(this.ctx, opts);
  }

  // housekeeping
  maintain(options?: { background?: boolean }): Promise<Receipt[]> {
    return maintain.maintain(this.ctx, options?.background);
  }

  // links and mounts
  createLink(file: FileEntry, expiresAt: Timestamp): Promise<ShareLink> {
    return links.createLink(this.ctx, file, expiresAt);
  }
  prepareLink(url: string): ReturnType<typeof links.prepareLink> {
    return links.prepareLink(this.ctx, url);
  }
  openLink(url: string): Promise<{ file: FileEntry; blob: Blob }> {
    return links.openLink(this.ctx, url);
  }
  mount(folder: Address, label: string): Promise<void> {
    return links.mount(this.ctx, folder, label);
  }

  // transparency
  publicView(folder: Address): Promise<PublicView> {
    return public_view.publicView(this.ctx, folder);
  }

  // receipts
  onReceipt(listener: (receipt: Receipt) => void): () => void {
    return this.ctx.receipts.on(listener);
  }
}

/** The one DriveClient. Every value it returns is read live from Sepolia, Arkiv and Swarm. */
export function createDriveClient(config: DriveConfig): HavenClient {
  return new Client(config);
}

// Re-exported for the e2e script.
export type { EpochKey };
