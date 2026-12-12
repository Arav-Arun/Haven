# Haven architecture

A guide to the code: where each piece lives, and what happens, step by step, in each user action. For the protocol
itself (key derivation, epochs, entity formats) see [`protocol.md`](protocol.md).

## The one idea

Haven treats an **ENS name as a folder** and **ENSv2 roles as file permissions**. Everything else exists to keep that
private:

| Problem | Answer | Where |
|---|---|---|
| A role grant names its holder onchain | Each share goes to a fresh **stealth address** derived from the recipient's public key | `packages/core/src/stealth.ts` |
| Access should end without anyone sending a transaction | `grantRolesUntil` stores an end date; `_getRoles` stops counting the role after it | `contracts/src/DriveRegistry.sol` |
| A removed member still holds old keys | Folder keys form a **hash chain** per epoch: you can derive past epochs, never future ones | `packages/core/src/epochs.ts` |
| Anyone can write to a public database | Every Arkiv entity is **validated against the onchain access history** (`wasAllowed`) before it counts | `packages/core/src/validator.ts` |
| File sizes leak what a file is | Files are encrypted and **padded to fixed buckets** (64 KB … 32 MB) before upload | `packages/core/src/padding.ts` |
| RPC providers see who reads what | Every read goes through **Anon-RPC**, with a separate isolation key per room and stealth address | `packages/core/src/transport.ts`, `packages/platform` |

## Packages

```
contracts/          DriveRegistry.sol: an ENSv2 UserRegistry with roles that end, access history, a frozen upgrade path
packages/types/     the frozen DriveClient interface every client codes against
packages/core/      the protocol: keys, epochs, stealth shares, ENS, Arkiv, Swarm, validator, and the client
packages/platform/  browser-only pieces: the Anon-RPC worker, encrypted IndexedDB
packages/ui/        shared React components (ShareDialog, MembersPanel, ReceiptsDrawer, ...)
apps/web/           Next.js static export: the website and the installable phone app
apps/api/           Hono relayer: free names, rooms, gas drips, signed uploads, Arkiv pass-through, Swarm gateway
```

Dependencies only point down: `apps/*` → `packages/ui`, `packages/platform` → `packages/core` → `packages/types`.

## The client (`packages/core/src/client/`)

`createDriveClient(config)` returns the `DriveClient` every app uses. It is split by topic. `index.ts` is only the public
surface: each method hands off to the module that does the work, so it reads as a map.

```
index.ts         the public API: one line per method, grouped by module
core.ts          ClientCore: session state, caches, and every network transport (Sepolia, Arkiv, Haven API)
shared.ts        constants (gas amounts, storage keys), small helpers, shared types, epochKeyFrom
holdings.ts      which key I hold for a folder: own drive K, room key K_room[n], or a share's stealth key S
folder-state.ts  read a folder's records, validate them, open my key copies; write a new key version
gas.ts           make sure a key can pay before it sends; top keys up ahead of time
session.ts       sign in, restore, sign out, claim a free name
keylog.ts        F1, the public key directory: key logs, devices, checks before sharing
folders.ts       list and create folders, groups and rooms
files.ts         list, upload, download, delete
anonymous.ts     Z1, anonymous uploads with Semaphore proofs
members.ts       add people (stealth address, grant, gas, welcome note, key copy, roster), list, remove
sharing.ts       share with one person or a group; remove one person
inherit.ts       subfolders that follow their parent's members
teams.ts         F2, "everyone under acme.eth" rules and group sync
live.ts          F4, Swarm doorbells for live updates, with polling as the fallback
inbox.ts         Shared with me: find the welcome notes addressed to my keys
renewal.ts       renew what must outlive Arkiv's ~182-day limit, never a guest's time-limited records
maintain.ts      housekeeping, run in the background when the app opens
links.ts         expiring share links and mounts
public-view.ts   everything anyone can see about a folder, with no keys
```

Every module function takes `ctx: ClientCore` first. Shared state lives in exactly one place; a module never reaches
into another module's state, only calls its functions. The import graph has no cycles; each layer imports only from
the layers above it:

```
0  shared, core
1  holdings, gas, keylog, anonymous
2  folder-state, session
3  live, inbox, renewal
4  members, files
5  inherit, links, public-view
6  folders
7  teams
8  sharing, maintain
```

### Who signs what

| Key | Comes from | Signs |
|---|---|---|
| W (main wallet) | the user's wallet | the sign-in message, once; holds the dangerous roles on their drive |
| K (drive key) | derived from the sign-in signature | own folders, groups, links, mounts; receives API gas drips |
| K_room[n] | derived from the seed, index n | one unlinked room each; nothing ties it to K or W |
| S (stealth) | derived per share from the recipient's public key | the member's own writes in that folder; funded by the sharer |

## Flows

### Share a folder with `bob.eth`

`sharing.share` → `members.addMembers`

1. **Trust the key** (`keylog.requireTrustedKey`). Read `bob.eth`'s key log on Arkiv. It must be a valid signed chain,
   agree with the `haven.key` ENS record, and not have changed since you last shared with Bob unless you confirmed it.
2. **Gas** (`gas.ensureGas`). This starts in parallel with the folder read, so it's usually ready by step 4.
3. **Fresh address** (`stealth.createWelcome`). An ECDH with Bob's public key gives a stealth address S that only Bob can
   find, plus a member key to seal his copies with.
4. **Grant** (`ens.grantRoleUntil`). `grantRolesUntil(role, S, until)` on the folder's DriveRegistry. Editors and
   managers also get gas sent to S, in parallel.
5. **Arkiv writes**, batched at most 16 per transaction:
   - a welcome note, so Bob's inbox can find the share;
   - a key copy: the epoch key E[j] for the last epoch that ends by his end date (managers get the folder secret);
   - the new sealed roster, last.
6. **Follow-ups**:
   - inheriting subfolders follow (`inherit.propagate`);
   - members' apps get a doorbell (`live.ring`);
   - if the folder is a group, every folder shared with that group syncs (`teams.syncGroupFollowers`).

Onchain, all anyone sees is "a new address got viewer access until Friday".

### Upload a file

`files.upload` → `files.put`

1. Read the folder and check the write rule: the latest key version, the current epoch, and no open refresh unless
   you're a manager.
2. Encrypt under a random file key and pad to a bucket (`padding.encryptPadded`).
3. Upload the ciphertext (`swarm.uploadEncrypted`). The API checks the signer can write now (`wasAllowed`) before it
   stamps the upload to Swarm.
4. Seal the metadata (name, type, size, file key) under the epoch key, then write a `haven.file` entity.

With anonymous uploads (`anonymous.ts`), steps 3 and 4 go through the API with a Semaphore proof instead of a signer.

### Open a folder

`folder-state.readFolder`

1. Seven Arkiv queries in parallel: rotations, refreshes, files, tombs, my key copies, and the anonymous files and joins.
2. The **validator** drops every entity whose creator didn't hold the right role at its creation time. That's one
   batched `wasAllowedMany` view call, cached on the device once passed.
3. Open my key copies. File keys come from `epochKeyFrom`, which keeps one `EpochKeyChain` per copy, so a folder of N
   files hashes the chain about once instead of N times.
4. The result is cached for 15 s, because the page and the action after it need the same records.

### Remove a member

`members.removeMembers`

1. Revoke onchain.
2. Write a **new key version** for everyone left (`folder-state.writeVersion`): a new folder secret, new roster, new
   key copies.
3. Ring the old doorbell topic, the one members are still listening on.

The removed member keeps what they already opened, and can't derive anything written after.

## The API (`apps/api/src/app.ts`)

A relayer that holds no user keys and logs nothing about users. Each route checks everything it can before spending
anything:

| Route | Guard |
|---|---|
| `/claim` | signed by the new drive key, one per key per day, a daily total |
| `/room` | proof of work, one per key |
| `/drip` | only a Haven registry's owner key, per-key and daily caps |
| `/upload` | signed by a key with WRITE right now, body capped at the largest padded file |
| `/arkiv-rpc` | method allowlist, adds the access key server-side, falls back on an exhausted key |
| `/keylog` | the entry must be signed by the name's controller and extend the chain |

## Checking a deployed site

The release tooling signs each website build on Arkiv (`haven.release`). Anyone can check a deployment against it,
with no key:

```bash
RELEASE_SIGNER=0xBFc132fda5A9119dCE4C9b5bb5470255A586B50e \
BEE_URL=https://havenethglobal-api.fly.dev \
ARKIV_RPC_URL=https://rpc.rabdi.db-chain.testnet.arkiv.network ARKIV_ACCESS_KEY= \
pnpm --filter @haven/core release verify https://havenethglobal.xyz
```

It fetches the signed manifest from Swarm, checks it against the signed root hash, then hashes every file the site
serves.

## Tests

| Suite | What it covers |
|---|---|
| `contracts/test` (Foundry) | unit, fuzz and invariant tests; fork tests against the live Sepolia ENSv2 |
| `packages/core/test` (Vitest) | keys, epochs (property tests), stealth, padding, validator, key log, ZK, transport |
| `apps/api/test` | every refusal path, upload limits, the Arkiv fallback |
| `packages/core/scripts/e2e.ts` | the whole story live on Sepolia, Arkiv and Swarm with three fresh identities |
