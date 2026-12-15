"use client";

import type { HavenClient, LiveStatus } from "@haven/core";
import type { Address, DownloadOptions, FileEntry, Folder, Receipt, Timestamp } from "@haven/types";
import {
  Button,
  Dialog,
  ErrorNote,
  FileRows,
  FilePreview,
  FolderHeader,
  FolderRows,
  MembersPanel,
  NewFolderDialog,
  RefreshPendingBanner,
  saveBlob,
  ShareDialog,
  Skeleton,
  Ticket,
  UploadDropzone,
  formatDate,
  writeZip,
  zipBlob,
  nowSeconds,
  useNow,
  type UploadItem,
} from "@haven/ui";
import { ArrowLeft, Copy, ExternalLink, Eye, FolderDown, FolderPlus, Link2, MoreHorizontal, Share2, Timer, Upload, UserPlus, Users } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { config } from "@/lib/config";
import { FileTransferError } from "./FileTransferError";
import { LoadError } from "./LoadError";
import { useDrive, useLoad } from "@/lib/drive";
import { AnonymousUploads, ProofDialog } from "./AnonymousUploads";
import type { UploadMode } from "@/lib/upload-mode";

/** The padded size anyone can see for an upload, read from its Swarm receipt step. */
function paddedFor(receipts: Receipt[], ref: string): number | undefined {
  for (const r of receipts)
    if (r.steps.some((s) => s.kind === "swarm" && s.ref.toLowerCase() === ref.toLowerCase())) {
      return r.steps.reduce((total, s) => total + (s.kind === "swarm" ? s.paddedBytes : 0), 0);
    }
  return undefined;
}

function backHref(f: Folder): string {
  if (f.parent) return `/drive?f=${f.parent}`;
  return f.kind === "group" ? "/groups" : "/drive";
}

function LinkDialog({ client, file, onClose }: { client: HavenClient; file: FileEntry; onClose: () => void }) {
  const [hours, setHours] = useState(24);
  const [link, setLink] = useState<{ url: string; expiresAt: Timestamp } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [copied, setCopied] = useState(false);
  return (
    <Dialog open onClose={onClose} title={`Link to ${file.name}`}>
      {link ? (
        <div className="flex flex-col gap-3 text-sm">
          <p>Anyone with this link can open the file until {formatDate(link.expiresAt)}. The key is in the part after #, which is never sent to a server.</p>
          <div className="flex gap-2">
            <input readOnly value={link.url} className="w-full rounded-xl border border-line bg-paper px-3 py-2" onFocus={(e) => e.target.select()} />
            <Button
              onClick={() => navigator.clipboard.writeText(link.url).then(() => setCopied(true), setError)}
              aria-label="Copy link"
            >
              <Copy size={16} aria-hidden /> {copied ? "Copied" : "Copy"}
            </Button>
          </div>
          <ErrorNote error={error} />
        </div>
      ) : (
        <div className="flex flex-col gap-3 text-sm">
          <p>Anyone with the link can open this file until the link expires.</p>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Link works for">
            {[
              [1, "1 hour"],
              [24, "1 day"],
              [168, "1 week"],
            ].map(([h, label]) => (
              <button
                key={h}
                role="radio"
                aria-checked={hours === h}
                onClick={() => setHours(h as number)}
                className={`rounded-xl border px-2.5 py-1 ${hours === h ? "border-action bg-action text-white" : "border-line bg-card"}`}
              >
                {label}
              </button>
            ))}
          </div>
          <ErrorNote error={error} />
          <div className="flex justify-end">
            <Button
              variant="primary"
              pending={pending}
              onClick={async () => {
                setPending(true);
                setError(null);
                try {
                  const l = await client.createLink(file, nowSeconds() + hours * 3600);
                  setLink({ url: l.url, expiresAt: l.expiresAt });
                } catch (e) {
                  setError(e);
                } finally {
                  setPending(false);
                }
              }}
            >
              Make link
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

function VersionsDialog({ client, file, onClose }: { client: HavenClient; file: FileEntry; onClose: () => void }) {
  const versions = useLoad((c) => c.listVersions(file.folder, file.fileId), [file.folder, file.fileId]);
  const [failure, setFailure] = useState<{ file: FileEntry; error: unknown } | null>(null);
  const [downloading, setDownloading] = useState<string | null>(null);
  const download = async (entry: FileEntry, options?: DownloadOptions) => {
    setFailure(null);
    setDownloading(entry.arkivKey);
    try {
      saveBlob(await client.download(entry, options), entry.name ?? "file");
    } catch (error) {
      setFailure({ file: entry, error });
    } finally {
      setDownloading(null);
    }
  };
  return (
    <Dialog open onClose={onClose} title={`Versions of ${file.name}`}>
      {versions.loading && <Skeleton rows={2} />}
      <ErrorNote error={versions.error} />
      {versions.data && (
        <ul className="flex flex-col divide-y divide-line text-sm">
          {versions.data.map((v) => (
            <li key={`${v.fileId}-${v.version}`} className="flex items-center justify-between gap-3 py-2">
              <span>
                Version {v.version}, {formatDate(v.uploadedAt)}, by {v.uploadedBy.label}
                {!v.readable && <span className="text-muted"> (locked: added after your access ended)</span>}
              </span>
              {v.readable && (
                <Button
                  variant="quiet"
                  pending={downloading === v.arkivKey}
                  disabled={downloading !== null}
                  onClick={() => void download(v)}
                >
                  Download
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {failure && <FileTransferError error={failure.error} retry={(options) => void download(failure.file, options)} />}
    </Dialog>
  );
}

/** Add-on F4: whether this folder updates live (a Swarm subscription) or is re-read every 30 seconds. */
function LiveBadge({ status }: { status: LiveStatus | null }) {
  if (!status || status.mode === "off") return null;
  return status.mode === "live" ? (
    <span
      className="inline-flex items-center gap-1.5 rounded-full bg-private/10 px-2.5 py-1 text-xs font-semibold text-private"
      title="Swarm is connected. Haven checks updates against Arkiv and checks for missed files every two minutes."
    >
      <span className="relative flex size-2">
        <span className="absolute inline-flex size-full animate-ping rounded-full bg-private/60" />
        <span className="relative inline-flex size-2 rounded-full bg-private" />
      </span>
      Live
    </span>
  ) : (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-ink/5 px-2.5 py-1 text-xs font-medium text-muted" title={status.detail}>
      <Timer size={12} aria-hidden /> Checking every 30 s
    </span>
  );
}

function AccessPanel({ inline, onClose, children }: { inline: boolean; onClose: () => void; children: ReactNode }) {
  const content = <section className="flex flex-col gap-3">{children}</section>;
  return inline ? content : <Dialog open onClose={onClose} title="Manage access">{content}</Dialog>;
}

export function FolderView({ client, folder }: { client: HavenClient; folder: Address }) {
  const router = useRouter();
  const { receipts } = useDrive();
  const now = useNow(1000);
  const info = useLoad((c) => c.getFolder(folder), [folder]);
  const subfolders = useLoad<Folder[]>((c, show) => c.listFolders(folder, show), [folder], "subfolders");
  const files = useLoad((c) => c.listFiles(folder), [folder], "files");
  const [accessOpen, setAccessOpen] = useState(false);
  const showAccess = accessOpen || info.data?.kind === "group";
  const members = useLoad(showAccess ? (c) => c.listMembers(folder) : null, [folder, showAccess]);
  const groupOwner = useLoad(
    info.data?.kind === "group" ? async (c) => ({ folder, address: await c.folderOwner(folder) }) : null,
    [folder, info.data?.kind],
  );
  const rules = useLoad(showAccess ? (c) => c.listSubtreeRules(folder) : null, [folder, showAccess]);
  const [live, setLive] = useState<LiveStatus | null>(null);
  const reloaders = useRef({ files, members, info, rules });
  reloaders.current = { files, members, info, rules };
  /** Counts changes to who has access, so the upload mode is checked again after each. */
  const [accessChanges, setAccessChanges] = useState(0);
  useEffect(() => {
    setLive(null);
    return client.subscribe(
      [folder],
      (e) => {
        const r = reloaders.current;
        if (e.type === "file") r.files.reload();
        if (e.type === "member") (r.members.reload(), r.rules.reload());
        if (e.type === "rotation" || e.type === "refresh") (r.info.reload(), r.files.reload(), r.members.reload());
        if (e.type !== "file") setAccessChanges((n) => n + 1);
      },
      setLive,
    );
  }, [client, folder]);
  const [shareOpen, setShareOpen] = useState(false);
  const [shareTarget, setShareTarget] = useState<FileEntry | "folder" | null>(null);
  const [chooseFile, setChooseFile] = useState(false);
  const [uploadOptionsOpen, setUploadOptionsOpen] = useState(false);
  /** Files chosen but not queued yet: waiting for the upload mode, or for the user to agree to sign them. */
  const [chosen, setChosen] = useState<File[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const uploadQueue = useRef<Promise<void>>(Promise.resolve());
  const groups = useLoad(shareOpen ? (c) => c.listFolders("groups") : null, [shareOpen]);
  const [newOpen, setNewOpen] = useState(false);
  const [uploads, setUploads] = useState<(UploadItem & { ref?: string })[]>([]);
  const [preview, setPreview] = useState<{ file: FileEntry; blob: Blob | null; error: unknown } | null>(null);
  const [versionsOf, setVersionsOf] = useState<FileEntry | null>(null);
  const [linkFor, setLinkFor] = useState<FileEntry | null>(null);
  const [deleting, setDeleting] = useState<FileEntry | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<unknown>(null);
  const [zipProgress, setZipProgress] = useState<number | null>(null);
  const [zipError, setZipError] = useState<unknown>(null);
  const [fileFailure, setFileFailure] = useState<{ file: FileEntry; error: unknown } | null>(null);
  const downloadRequest = useRef(0);
  // Anonymous uploads are on by default; they apply once the folder has enough writers to hide among.
  const [anonymous, setAnonymous] = useState(true);
  const [uploadMode, setUploadMode] = useState<UploadMode | null>(null);
  const [proofOf, setProofOf] = useState<FileEntry | null>(null);
  const enqueueFiles = useCallback((list: File[], anonymously: boolean) => {
    const batch = list.map((file) => ({ id: crypto.randomUUID(), file }));
    setUploads((items) => [
      ...batch.map(({ id, file }) => ({ id, name: file.name, size: file.size, fraction: 0, state: "queued" as const })),
      ...items,
    ]);
    uploadQueue.current = uploadQueue.current.then(async () => {
      for (const { id, file } of batch) {
        setUploads((items) => items.map((x) => x.id === id ? { ...x, state: "uploading" } : x));
        const progress = (fraction: number) => setUploads((items) => items.map((x) => x.id === id ? { ...x, fraction } : x));
        try {
          const entry = anonymously
            ? await client.uploadAnonymously(folder, file, file.name, progress)
            : await client.upload(folder, file, file.name, progress);
          setUploads((items) => items.map((x) => x.id === id ? { ...x, fraction: 1, state: "done", ref: entry.swarmRef } : x));
        } catch (error) {
          setUploads((items) => items.map((x) => x.id === id ? { ...x, state: "failed", error } : x));
        }
      }
      reloaders.current.files.reload();
    });
  }, [client, folder]);

  const askToSign = chosen.length > 0 && anonymous && uploadMode === "too-few";
  useEffect(() => {
    if (!chosen.length || (anonymous && (uploadMode === null || uploadMode === "too-few"))) return;
    enqueueFiles(chosen, anonymous && uploadMode === "anonymous");
    setChosen([]);
  }, [chosen, anonymous, uploadMode, enqueueFiles]);

  const open = async (file: FileEntry, options?: DownloadOptions) => {
    const pending = { file, blob: null, error: null };
    setPreview(pending);
    try {
      const blob = await client.download(file, options);
      setPreview((current) => current === pending ? { file, blob, error: null } : current);
    } catch (error) {
      setPreview((current) => current === pending ? { file, blob: null, error } : current);
    }
  };

  const download = async (file: FileEntry, options?: DownloadOptions) => {
    const request = ++downloadRequest.current;
    setFileFailure(null);
    try {
      saveBlob(await client.download(file, options), file.name ?? "file");
    } catch (error) {
      if (request === downloadRequest.current) setFileFailure({ file, error });
    }
  };

  const f = info.data;
  if (!f) return info.error ? <LoadError title="This folder didn't load" error={info.error} retry={info.reload} /> : <Skeleton />;
  const role = f.myAccess?.role;
  const canWrite = role === "owner" || role === "manager" || role === "editor";
  const canManage = role === "owner" || role === "manager";
  const readable = (files.data ?? []).filter((x) => x.readable);
  const canLink = role === "owner";
  const canOfferLink = canLink && readable.length > 0;

  return (
    <div className="flex flex-col gap-6">
      <Link
        href={backHref(f)}
        className="-mb-2 inline-flex min-h-9 items-center gap-1.5 self-start rounded-lg py-1.5 pr-3.5 text-sm font-medium text-muted transition-colors hover:bg-white hover:text-ink"
      >
        <ArrowLeft size={16} aria-hidden /> Back
      </Link>

      {/* A refresh that fails leaves the folder as it was last read, rather than taking the page away. */}
      <LoadError error={info.error} retry={info.reload} />

      <FolderHeader folder={f} now={now}>
        {canWrite && f.kind !== "group" && (
          <Button variant="primary" disabled={f.refreshPending} onClick={() => picker.current?.click()}>
            <Upload size={16} aria-hidden /> Upload
          </Button>
        )}
        {canManage && (
          <Button variant={f.kind === "group" ? "primary" : undefined} onClick={() => f.kind === "group" ? setShareOpen(true) : setShareTarget("folder")}>
            <Share2 size={16} aria-hidden /> {f.kind === "group" ? "Add to group" : "Share"}
          </Button>
        )}
        <details className="relative" onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
        }}>
          <summary aria-label="Folder options" className="flex min-h-10 cursor-pointer list-none items-center rounded-[10px] border border-line bg-card px-3 hover:bg-action-soft [&::-webkit-details-marker]:hidden">
            <MoreHorizontal size={19} aria-hidden />
          </summary>
          <div className="absolute right-0 top-full z-20 mt-2 grid min-w-48 rounded-xl border border-line bg-card p-1.5 shadow-lg"
            onClick={(event) => {
              if ((event.target as HTMLElement).closest("a,button")) event.currentTarget.closest("details")!.open = false;
            }}>
            {canManage && f.kind !== "group" && (
              <button className="flex items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-action-soft" onClick={() => setNewOpen(true)}>
                <FolderPlus size={16} aria-hidden /> New folder
              </button>
            )}
            {canWrite && f.kind !== "group" && (
              <button className="flex items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-action-soft" onClick={() => setUploadOptionsOpen(true)}>
                <Upload size={16} aria-hidden /> Upload options
              </button>
            )}
            {readable.length > 0 && (
              <button className="flex items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-action-soft" disabled={zipProgress !== null} onClick={async () => {
                setZipError(null);
                setZipProgress(0);
                try {
                  const name = f.displayName.replace(/[\/]/g, "_") + ".zip";
                  const files = client.streamFolder(folder, setZipProgress);
                  const picker = window as Window & {
                    showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
                  };
                  if (picker.showSaveFilePicker) {
                    const handle = await picker.showSaveFilePicker({ suggestedName: name });
                    const sink = await handle.createWritable();
                    try {
                      await writeZip(files, (part) => sink.write(part as Uint8Array<ArrayBuffer>));
                      await sink.close();
                    } catch (error) {
                      await sink.abort().catch(() => {});
                      throw error;
                    }
                  } else {
                    saveBlob(await zipBlob(files), name);
                  }
                } catch (error) {
                  if (error instanceof DOMException && error.name === "AbortError") return;
                  setZipError(error);
                } finally {
                  setZipProgress(null);
                }
              }}>
                <FolderDown size={16} aria-hidden /> Download folder
              </button>
            )}
            <Link href={`/public?f=${folder}`} className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-action-soft">
              <Eye size={16} aria-hidden /> Public view
            </Link>
            <a href={`${config.explorerUrl}/address/${folder}`} target="_blank" rel="noreferrer noopener" className="flex items-center gap-2 rounded-lg px-3 py-2 text-sm hover:bg-action-soft">
              <ExternalLink size={16} aria-hidden /> View on Etherscan
            </a>
          </div>
        </details>
      </FolderHeader>
      <ErrorNote error={zipError} />
      {zipProgress !== null && <p role="status" className="text-sm text-muted">Downloading folder · {Math.round(zipProgress * 100)}%</p>}
      {f.refreshPending && <RefreshPendingBanner />}

      {canWrite && f.kind !== "group" && (
        <>
          <div hidden={!uploadOptionsOpen}>
            <AnonymousUploads key={accessChanges} client={client} folder={folder} on={anonymous} onChange={setAnonymous} onMode={setUploadMode} />
            <div className="mt-2 flex items-center justify-between"><LiveBadge status={live} /><Button variant="quiet" onClick={() => setUploadOptionsOpen(false)}>Close upload options</Button></div>
          </div>
          <UploadDropzone
            picker={picker}
            onFiles={(list) => setChosen((files) => [...files, ...list])}
            uploads={uploads.map((u) => ({ ...u, paddedBytes: u.ref ? paddedFor(receipts, u.ref) : undefined }))}
            disabled={f.refreshPending}
            disabledReason="Uploads are paused until the keys are refreshed."
          />
          {chosen.length > 0 && !askToSign && <p role="status" className="text-sm text-muted">Checking who can write here before uploading…</p>}
        </>
      )}

      {subfolders.data && subfolders.data.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-sm font-medium text-muted">Folders</h2>
          <FolderRows folders={subfolders.data} now={now} onOpen={(s) => router.push(`/drive?f=${s.registry}`)} />
        </section>
      )}

      {f.kind !== "group" && (
        <section className="flex flex-col gap-2">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Files{files.data ? ` · ${files.data.length}` : ""}</h2>
            <button type="button" className="inline-flex items-center gap-2 rounded-lg px-2 py-1 text-sm font-medium text-action hover:bg-action-soft" onClick={() => setAccessOpen(true)}>
              <Users size={16} aria-hidden /> {canManage ? "Manage access" : "View access"}
            </button>
          </div>
          {files.loading && !files.data && <Skeleton />}
          <ErrorNote error={files.error} />
          {fileFailure && (
            <FileTransferError
              label={fileFailure.file.name ?? "Download failed"}
              error={fileFailure.error}
              retry={(options) => void download(fileFailure.file, options)}
            />
          )}
          {files.data?.length === 0 && <p className="text-sm text-muted">No files yet.{canWrite ? " Drop some above." : ""}</p>}
          {files.data && (
            <FileRows
              files={files.data}
              now={now}
              accessUntil={f.myAccess?.until ?? null}
              onPreview={open}
              onDownload={(file) => void download(file)}
              onVersions={setVersionsOf}
              onLink={canManage ? setShareTarget : undefined}
              onDelete={canManage ? setDeleting : undefined}
              onProof={setProofOf}
            />
          )}
        </section>
      )}

      {showAccess && (
        <AccessPanel inline={f.kind === "group"} onClose={() => setAccessOpen(false)}>
          {f.kind === "group" && <h2 className="text-sm font-medium text-muted">In this group</h2>}
          {f.kind === "group" && groupOwner.data?.folder === folder && (
            <Ticket
              address={groupOwner.data.address}
              href={`${config.explorerUrl}/address/${groupOwner.data.address}`}
              title={f.ensName.split(".").slice(1).join(".") || "Group creator"}
              role="owner"
              until={null}
              now={now}
            />
          )}
          {members.loading && !members.data && <Skeleton rows={2} />}
          <ErrorNote error={members.error} />
          {f.kind === "group" && !!groupOwner.error && <ErrorNote error={groupOwner.error} />}
          {f.kind === "group" && members.data?.length === 0 ? (
            <p className="text-sm text-muted">No other members yet.</p>
          ) : members.data && (
            <MembersPanel
              addressUrl={(a) => `${config.explorerUrl}/address/${a}`}
              members={members.data}
              now={now}
              canManage={canManage}
              onRemove={async (m) => {
                await client.removeMember(folder, m.address);
                members.reload();
                info.reload();
              }}
              rules={rules.data ?? undefined}
              onExclude={async (parent, name) => {
                await client.excludeFromSubtree(folder, parent, name);
                members.reload();
                rules.reload();
                info.reload();
              }}
              onSync={async () => {
                await client.syncSubtrees(folder);
                members.reload();
                rules.reload();
                info.reload();
              }}
              onRemoveRule={async (parent) => {
                await client.removeSubtreeRule(folder, parent);
                members.reload();
                rules.reload();
                info.reload();
              }}
            />
          )}
        </AccessPanel>
      )}

      {shareTarget && (
        <Dialog open onClose={() => setShareTarget(null)} title={shareTarget === "folder" ? `Share ${f.displayName}` : `Share ${shareTarget.name}`}>
          <div className="grid gap-3">
            <button className="flex items-start gap-3 rounded-xl border border-line p-4 text-left hover:border-action hover:bg-action-soft" onClick={() => {
              setShareTarget(null);
              setShareOpen(true);
            }}>
              <UserPlus size={20} aria-hidden className="mt-0.5 shrink-0 text-action" />
              <span><strong className="block">Invite by ENS</strong><span className="text-sm text-muted">Give someone access to this folder.</span></span>
            </button>
            {canOfferLink && (
              <button className="flex items-start gap-3 rounded-xl border border-line p-4 text-left hover:border-action hover:bg-action-soft" onClick={() => {
                if (shareTarget === "folder") {
                  if (readable.length === 1) setLinkFor(readable[0]!);
                  else setChooseFile(true);
                } else setLinkFor(shareTarget);
                setShareTarget(null);
              }}>
                <Link2 size={20} aria-hidden className="mt-0.5 shrink-0 text-action" />
                <span><strong className="block">Copy expiring link</strong><span className="text-sm text-muted">Anyone with the link can open one file until it expires.</span></span>
              </button>
            )}
          </div>
        </Dialog>
      )}
      {chooseFile && (
        <Dialog open onClose={() => setChooseFile(false)} title="Choose a file to share">
          <ul className="max-h-72 divide-y divide-line overflow-auto">
            {readable.map((file) => <li key={file.fileId}>
              <button className="w-full rounded-lg px-3 py-2 text-left hover:bg-action-soft" onClick={() => {
                setChooseFile(false);
                setLinkFor(file);
              }}>{file.name}</button>
            </li>)}
          </ul>
        </Dialog>
      )}
      {askToSign && (
        <Dialog open onClose={() => setChosen([])} title="Anonymous upload unavailable">
          <p className="text-sm text-muted">Anonymous uploads need enough active writers. You can wait, or upload these files with your member address visible.</p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="quiet" onClick={() => setChosen([])}>Cancel</Button>
            <Button variant="primary" onClick={() => {
              enqueueFiles(chosen, false);
              setChosen([]);
            }}>Upload with my address</Button>
          </div>
        </Dialog>
      )}

      {shareOpen && (
        <ShareDialog
          open
          addressUrl={(a) => `${config.explorerUrl}/address/${a}`}
          onClose={() => setShareOpen(false)}
          folder={f}
          groups={(groups.data ?? []).filter((g) => g.registry !== folder)}
          demoMode={config.demoMode}
          lookupRecipient={client.lookupRecipient.bind(client)}
          onShare={async (recipient, opts) => {
            const m = await client.share(folder, recipient, opts);
            members.reload();
            setAccessChanges((n) => n + 1);
            return m;
          }}
          lookupKey={client.lookupKey.bind(client)}
          confirmKeyChange={client.confirmKeyChange.bind(client)}
          previewTeam={f.kind === "group" ? undefined : client.previewSubtree.bind(client)}
          onShareTeam={
            f.kind === "group"
              ? undefined
              : async (parent, opts) => {
                  const rule = await client.shareWithSubtree(folder, parent, opts);
                  members.reload();
                  rules.reload();
                  return { memberCount: rule.memberCount };
                }
          }
        />
      )}
      <NewFolderDialog
        open={newOpen}
        onClose={() => setNewOpen(false)}
        parent={f}
        onCreate={async (choice) => {
          if (choice.kind !== "subfolder") return;
          const sub = await client.createFolder(folder, choice.name, { inherit: choice.inherit });
          router.push(`/drive?f=${sub.registry}`);
        }}
      />
      {preview && (
        <Dialog open wide onClose={() => setPreview(null)} title={preview.file.name ?? "File"}>
          {!preview.blob && !preview.error && <Skeleton rows={4} />}
          <FileTransferError error={preview.error} retry={(options) => void open(preview.file, options)} />
          {preview.blob && (
            <FilePreview
              blob={preview.blob}
              name={preview.file.name ?? "file"}
              mime={preview.file.mime ?? preview.blob.type}
              onDownload={() => saveBlob(preview.blob!, preview.file.name ?? "file")}
            />
          )}
        </Dialog>
      )}
      {proofOf && <ProofDialog file={proofOf} onClose={() => setProofOf(null)} />}
      {versionsOf && <VersionsDialog client={client} file={versionsOf} onClose={() => setVersionsOf(null)} />}
      {linkFor && <LinkDialog client={client} file={linkFor} onClose={() => setLinkFor(null)} />}
      {deleting && (
        <Dialog open onClose={() => (setDeleting(null), setDeleteError(null))} title={`Delete ${deleting.name}?`}>
          <p className="text-sm">
            It disappears from this folder for everyone. People who already downloaded it keep their copy.
          </p>
          <ErrorNote error={deleteError} />
          <div className="flex justify-end gap-2">
            <Button variant="quiet" onClick={() => (setDeleting(null), setDeleteError(null))}>
              Cancel
            </Button>
            <Button
              variant="danger"
              pending={deletePending}
              onClick={async () => {
                setDeletePending(true);
                setDeleteError(null);
                try {
                  await client.deleteFile(deleting);
                  setDeleting(null);
                  files.reload();
                } catch (e) {
                  setDeleteError(e);
                } finally {
                  setDeletePending(false);
                }
              }}
            >
              Delete file
            </Button>
          </div>
        </Dialog>
      )}
    </div>
  );
}
