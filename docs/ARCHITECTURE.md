# Haven architecture

A folder is an ENSv2 registry. Sepolia records who may use it, Arkiv indexes file records and Swarm stores the
encrypted bytes. The browser holds the keys and checks the records before opening a file.

![How the sender, public networks and recipient exchange data](file-flow.svg)

## What each layer protects

| Problem | Answer | Where |
|---|---|---|
| A role grant names its holder onchain | Each share goes to a fresh **stealth address** derived from the recipient's public key | `packages/core/src/stealth.ts` |
| Access should end without anyone sending a transaction | `grantRolesUntil` stores an end date and `_getRoles` stops counting the role after it | `contracts/src/DriveRegistry.sol` |
| A removed member still holds old keys | Folder keys form a **hash chain** per epoch: you can derive past epochs, never future ones | `packages/core/src/epochs.ts` |
| Anyone can write to a public database | The client checks the author’s permission at the time of a signed file entry. Anonymous uploads use a group proof | `packages/core/src/validator.ts` |
| File sizes leak what a file is | Files are encrypted and **padded to fixed buckets** (64 KB … 32 MB) before upload | `packages/core/src/padding.ts` |
| RPC providers see who reads what | Optional **Anon-RPC** separates supported requests by room and stealth address. Activity identifies direct requests | `packages/core/src/transport.ts`, `packages/platform` |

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

## Request load and privacy

- The public home page renders without loading the wallet, restoring a session, or contacting chain providers. The static build computes padded sizes for the privacy example. Switching views, roles and expiry options only changes local display state.
- Only sign-in and Settings load the wallet connectors. File browsing uses the on-device drive session.
- The client merges identical pending reads within the batching window for each endpoint and isolation key. It caps concurrent HTTP reads at three per endpoint and key. Transport failures and provider rate limits move requests to the next configured endpoint. Oversized batches split into smaller ones.
- Sign-in reads public registrations before requesting signatures and rescans the last 12 blocks plus new blocks afterward. Live lookups still check the registry and published key. A failed lookup stops sign-in and can be retried.
- The API shares concurrent chain head requests and matching public registration reads. Each process keeps up to 32 successful 50,000-block pages of at most 256 KiB each for 60 seconds, excluding the recent 12-block window. Folder reads, membership checks and writes bypass this cache. Set `SEPOLIA_LOGS_RPC_URL` to a comma-separated list of providers that retain deployment history when the primary RPC limits log queries.
- ENS log scans shrink only when a provider rejects the query range or result size. Subregistry lookups use bounded Multicall payloads. The gateway limits JSON-RPC requests to 1 MiB and 50 calls, meters each valid call, and sets a deadline for each upstream request.
- The upload API verifies the folder against the ENS factory before checking the signer's current write permission. The browser keeps decrypted view caches and activity receipts in memory and deletes legacy plaintext entries when the app opens.
- A request sent through Anon-RPC stays on the selected private transport when an exit is unavailable. Local endpoints and file transfers that the configured transport cannot carry use the direct route described in receipts. If a private file transfer fails, a user can explicitly retry that one file through the storage gateway. The gateway sees the IP address and encrypted reference, and Haven still decrypts on the device.

## Registry versions

Haven freezes each folder’s permission code when it is created. Even someone who takes over a deployment
account cannot replace that code to rewrite access checks. The registry strips upgrade permissions, rejects
`upgradeToAndCall` and refuses upgrades into itself. The tradeoff is that a contract fix needs a new deployment.
Existing folders retain their address, rules and history. To move content, create a new folder, re-encrypt the
files and share it again. Old copies remain readable to anyone who kept the keys.

| Implementation | How membership changes |
| --- | --- |
| Original | Each grant or removal is a separate transaction. Anyone can call `sweep` on an expired grant. |
| Version 2 | Up to 14 grants or removals fit in one transaction. A grant batch can reclaim expired slots first. The contract checks expiry against block time and rolls the whole batch back if any grant fails. The expiry and interval counter share one storage slot. |

The owner uses one of 15 viewer slots. Every guest needs a viewer slot, including editors and managers.
Batching reduces transactions for a group and makes the grouping public. The limit stays at 14 guests.
The registry keeps the last eight permission intervals per address. Older queries outside that window return
false. A device can reuse previously validated, settled records from its local cache.

[V2](https://sepolia.etherscan.io/address/0x4067c573F15DA831e91622691512ea54D74Ba807#code) was deployed at Sepolia block 12,338,303.
The web client selects it for new folders only when the API advertises the same address as the
[deployment file](../contracts/deployments/sepolia.json). Older APIs keep using the original registry.
The API checks the ENS factory against the configured addresses. When version 2 is configured, the client
checks the factory before batching. It keeps single writes for original folders. A failed batch is never replayed
as a series of independent writes. See [deployment steps](setup.md#new-folder-implementation).

## Storage and live updates

- Files up to 25 MiB use one padded object. Larger files, up to 256 MiB, use encrypted parts and an encrypted index. Older clients cannot open multipart files. Each part needs its own upload authorization or anonymous proof. Large transfers can take longer and the gateway can estimate size from request counts.
- The browser checks each part before writing it. ZIP export streams to disk when the browser supports a save picker. Other browsers assemble a ZIP in memory. ZIP archives must stay below 4 GiB. Whole-folder exports request every distinct root, including unreadable files. Only readable indexes reveal their part references.
- Operators can run multiple [read gateways](../apps/api/README.md#read-replicas) without relayer keys. Each tries up to four trusted Bee endpoints. A failed read can switch nodes before the response starts. Uploads and notifications still use the primary node.
- The browser encrypts IndexedDB values using a non-extractable AES-GCM key. An insert-only operation resolves simultaneous first visits from multiple tabs. New records authenticate the database name, entry name and format version. Legacy values are upgraded on write. Sign-out clears session records, including the encrypted maintenance schedule. See [device risks](privacy.md#devices-and-releases).
- A Swarm notification triggers a fresh Arkiv check. The app waits for all required sockets to open, then reconciles every two minutes. If connection setup stalls for ten seconds or a socket drops, it polls every 30 seconds. The API counts pending handshakes toward its connection limit. A connected socket alone cannot confirm end-to-end delivery.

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
| W (main wallet) | the user's wallet | sign-in message, twice on first use to check repeatability. Holds administrative roles on named drives |
| K (drive key) | derived from the sign-in signature | own folders, groups, links, mounts; receives API gas drips |
| K_room[n] | derived from the seed, index n | one room each, without publishing the main wallet as its owner |
| S (stealth) | derived per share from the recipient's public key | the member's own writes in that folder; funded by the sharer |

## Flows

### Share a folder with `bob.eth`

`sharing.share` → `members.addMembers`

1. **Trust the key** (`keylog.requireTrustedKey`). Read `bob.eth`'s key log on Arkiv. It must be a valid signed chain,
   agree with the `haven.key` ENS record, and not have changed since you last shared with Bob unless you confirmed it.
2. **Gas** (`gas.ensureGas`). This starts in parallel with the folder read, so it's usually ready by step 4.
3. **Fresh address** (`stealth.createWelcome`). An ECDH with Bob's public key gives a stealth address S that only Bob can
   find, plus a member key to seal his copies with.
4. **Grant access** (`ens.changeAccess`). The registry records the role and expiry for S. Editors and managers
   also receive funds for transactions.
5. **Arkiv writes**, batched at most 16 per transaction:
   - a welcome note, so Bob's inbox can find the share;
   - a key copy: the epoch key E[j] for the last epoch that ends by his end date (managers get the folder secret);
   - the new sealed roster, last.
6. **Follow-ups**:
   - inheriting subfolders follow (`inherit.propagate`);
   - members' apps get a doorbell (`live.ring`);
   - if the folder is a group, every folder shared with that group syncs (`teams.syncGroupFollowers`).

The grant exposes its sender, recipient address, role, time and expiry. Other activity can link addresses.

### Upload a file

`files.upload` → `files.put`

1. Read the folder and check the write rule: the latest key version, the current epoch, and no open refresh unless
   you're a manager.
2. Pad to a bucket and encrypt under a random file key (`padding.encryptPadded`).
3. Upload the ciphertext (`swarm.uploadEncrypted`). The API verifies the folder registry via the ENS factory and checks
   that the signer can write now (`wasAllowed`) before it stamps the upload to Swarm.
4. Seal the metadata (name, type, size, file key) under the epoch key, then write a `haven.file` entity.

With anonymous uploads (`anonymous.ts`), steps 3 and 4 go through the API with a Semaphore proof instead of a signer.

### Open a folder

`folder-state.readFolder`

1. Request rotations, refreshes and key copies. The full view also requests files, tombstones, anonymous
   files and joins in parallel. Membership operations use the summary and skip those four queries.
2. The validator groups identical role checks by registry, role, address and time. It batches distinct checks
   with `wasAllowedMany` and rejects incomplete responses. It walks the sorted file and rotation histories
   together and only asks about manager status for files uploaded during a pending refresh.
3. Open my key copies. File keys come from `epochKeyFrom`, which keeps one `EpochKeyChain` per copy, so a folder of N
   files hashes the chain about once instead of N times.
4. The result is cached for 15 s, because the page and the action after it need the same records.

### Remove a member

`members.removeMembers`

1. Revoke onchain.
2. Check remaining members against live roles, exclude revoked and expired addresses, and shorten deadlines
   when necessary. Write a new folder secret, roster and key copies (`folder-state.writeVersion`).
3. Ring the old doorbell topic, the one members are still listening on.

Protection for future uploads depends on the rotation completing. The removed member keeps any old keys and files.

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

[Publishing and verification](setup.md#signed-releases-and-end-to-end-checks) are separate steps.
A web deployment alone does not sign a release or publish the frontend on Swarm.

## Tests

| Suite | What it covers |
|---|---|
| `contracts/test` (Foundry) | unit, fuzz and invariant tests; fork tests against the live Sepolia ENSv2 |
| `packages/core/test` (Vitest) | keys, epochs (property tests), stealth, padding, validator, key log, ZK, transport |
| `apps/api/test` | every refusal path, upload limits, the Arkiv fallback |
| `packages/core/scripts/e2e.ts` | the whole story live on Sepolia, Arkiv and Swarm with three fresh identities |
