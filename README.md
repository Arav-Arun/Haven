<h1 align="center">
  <img src="apps/web/public/favicon.png" width="48" alt="" /><br>
  Haven
</h1>

<p align="center"><strong>Share encrypted folders by ENS name. Choose when access ends.</strong></p>

<p align="center">
  <a href="https://ethglobal.com/showcase/haven-n0kr8"><img src="apps/web/public/ethglobal-mumbai-2026.png" width="24" align="absmiddle" alt="" /> ETHGlobal Mumbai 2026 · Arkiv + Swarm bonus (from scratch) · Winner</a>
</p>

<p align="center">
  <a href="https://havenethglobal.xyz"><strong>Open Haven</strong></a> ·
  <a href="#run-locally">Run locally</a> ·
  <a href="docs/ARCHITECTURE.md">Architecture</a> ·
  <a href="https://ethglobal.com/showcase/haven-n0kr8">ETHGlobal showcase</a> ·
  <a href="LICENSE">MIT license</a>
</p>

## Project description

Imagine sharing a fundraising deck with three reviewers for a week. They need the latest files, but a public list of their names could reveal who’s evaluating the company.

Haven encrypts the files on your device. You enter a reviewer’s ENS name, choose a role and set an end date. Haven grants permission to a fresh address for that share. Anyone can inspect the grant on Sepolia without seeing the reviewer’s ENS name in it.

> **Testnet project.** Use sample files and a separate wallet. Haven runs on Sepolia and Arkiv Rabdi. The contracts are unaudited.

## Try a private share

1. Connect a wallet and claim a name under `haven.eth`. A new wallet signs the same message twice so Haven can check that it produces consistent keys.
2. Create a folder in **Files** or a separate room with its own key. Upload a sample document.
3. Select **Share**, enter another Haven user’s ENS name and give them viewer access for an hour.
4. Ask them to open **Shared**. Compare the file they can read with **Public view**, then open **Activity** to inspect the network requests.

<table>
  <tr>
    <td width="50%"><a href="docs/screenshots/folder.webp"><img src="docs/screenshots/folder.webp" width="100%" alt="Haven folder containing an uploaded PDF" /></a><br><sub>Upload a file to an encrypted folder</sub></td>
    <td width="50%"><a href="docs/screenshots/share.webp"><img src="docs/screenshots/share.webp" width="100%" alt="Share dialog with an ENS name field, three roles and expiry options" /></a><br><sub>Choose a recipient, role and end date</sub></td>
  </tr>
  <tr>
    <td><a href="docs/screenshots/room.webp"><img src="docs/screenshots/room.webp" width="100%" alt="Room showing files and the expiry of viewer and editor grants" /></a><br><sub>Review who has access to a room</sub></td>
    <td><a href="docs/screenshots/receipts.webp"><img src="docs/screenshots/receipts.webp" width="100%" alt="Activity receipts showing direct and privately routed requests" /></a><br><sub>Check how each request was routed</sub></td>
  </tr>
</table>

These screenshots show the November interface. Select an image to enlarge it or [see the full walkthrough](docs/getting-started.md).

## How it’s made

![How a file travels from the sender through Bee, Swarm, Arkiv and Sepolia to the recipient](docs/file-flow.svg)

| Layer | What it does |
| --- | --- |
| [Browser](packages/core/src/client/files.ts) | Pads each file to a standard size, then encrypts it with a fresh AES-256-GCM key. The file name, exact size, type and key are sealed together. |
| [Swarm](arkiv/swarm.md) | The Haven API checks write permission before sending encrypted bytes to a private Bee node. Bee returns a content reference. |
| [Arkiv](arkiv/schema.md) | A `haven.file` record pairs the public `swarmRef` with sealed metadata. The app queries these records to build the file list. Arkiv also stores invitations, key copies and encrypted rosters. |
| [ENSv2 on Sepolia](contracts/src/DriveRegistry.sol) | Each folder has a registry. Fluidkey derives a fresh address for each share. The client checks a writer’s role at upload time before accepting a file record. |
| [Anon-RPC](packages/platform/src/anon.ts) | Separates supported requests by room or share address. Activity identifies direct requests, including transfers the selected network cannot carry. |

**When access ends**, a viewer or editor can’t derive keys for later periods. Early removal requires a successful revoke and key rotation. Managers hold the folder secret, so rotate it when they leave. Readers can keep files and keys they already received.

[Architecture and scaling](docs/ARCHITECTURE.md) · [Key and permission protocol](docs/protocol.md) · [Sepolia deployments](contracts/deployments/sepolia.json)

## Verify the Arkiv and Swarm integration

Read a file record from the Mumbai demo. This query needs only curl and makes no transaction.

```bash
curl -fsS https://rpc.rabdi.db-chain.testnet.arkiv.network \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"arkiv_getEntity","params":["0x9277d0e012d0596341591326baaea3e2c583f43b374a3baada6553daaff121de"]}'
```

Compare the [Arkiv entity](https://rabdi.explorer.arkiv.network/entity/0x9277d0e012d0596341591326baaea3e2c583f43b374a3baada6553daaff121de) with its [Sepolia folder](https://sepolia.etherscan.io/address/0x5Ac1BF80cFC369EdAE45f4a5c4Ca6F095E365490). The `swarmRef` points to [4 MiB of encrypted bytes](https://havenethglobal-api.fly.dev/bytes/dec00d5f4228bae57f34c30f2f6c3bc385ebc9f5bbb8ee21f547c8032df0ad6b). The file key stays inside `meta`. Testnet records can expire.

### Arkiv writer wallets

| Writer | Address on Rabdi |
| --- | --- |
| File record above | [`0x7fe468316a6cd07c67383a1d5cbd47149c5bf2b4`](https://rabdi.explorer.arkiv.network/address/0x7fe468316a6cd07c67383a1d5cbd47149c5bf2b4) |
| Haven relayer for signed key logs, device records and writer registrations | [`0xc09b72D5DceF2eE9716b91CEfb14Bd06D2856969`](https://rabdi.explorer.arkiv.network/address/0xc09b72D5DceF2eE9716b91CEfb14Bd06D2856969) |
| Website releases | [`0xBFc132fda5A9119dCE4C9b5bb5470255A586B50e`](https://rabdi.explorer.arkiv.network/address/0xBFc132fda5A9119dCE4C9b5bb5470255A586B50e) |

Other records use individual drive, room or member keys. [Query a folder with the SDK](docs/arkiv-examples.md) or [reproduce an upload and download](arkiv/swarm.md#run-one-upload-and-one-read).

**Mumbai submission notes** · [Schema](arkiv/schema.md) · [Why Arkiv](arkiv/why-arkiv.md) · [Queries and expiry](arkiv/how-you-use-arkiv.md) · [Reach](arkiv/reach.md) · [Developer feedback](arkiv/friction.md) · [Swarm integration](arkiv/swarm.md)

## CROPS

- **Censorship resistance.** The hosted site, relayer, RPC providers and Bee gateway can refuse requests. Losing the API interrupts sponsored names and uploads. Operators can [run their own services](docs/setup.md).
- **Open source.** The [MIT-licensed](LICENSE) repository includes the website, API, client libraries, contract and Bee configuration. Running the full service requires network credentials, gas and Swarm postage.
- **Privacy.** Sepolia reveals addresses, roles, timing and expiry. Arkiv exposes references. The API sees queries and upload authorizations, and direct connections can reveal an IP. Haven uses no analytics trackers.
- **Security.** The browser encrypts local records and checks file authors against onchain history. Malicious browser code or extensions can still use unlocked keys. [Privacy and trust model](docs/privacy.md)

## Run locally

Install Node.js 22+, pnpm 11 and Foundry. These commands start the web client against the hosted testnet services.

```bash
git clone --recurse-submodules https://github.com/Arav-Arun/Haven.git
cd Haven
pnpm install --frozen-lockfile
(cd contracts && forge build)
```

Create `apps/web/.env.local` with the public settings below. Keep private keys out of browser configuration.

```dotenv
NEXT_PUBLIC_APP_ORIGIN=http://localhost:3000
NEXT_PUBLIC_API_URL=https://havenethglobal-api.fly.dev
NEXT_PUBLIC_BEE_URL=https://havenethglobal-api.fly.dev
NEXT_PUBLIC_ARKIV_RPC_URL=https://havenethglobal-api.fly.dev/arkiv-rpc
NEXT_PUBLIC_SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
NEXT_PUBLIC_PRIVATE_NETWORK=nox
```

Run `pnpm --filter @haven/web dev` and open [localhost:3000](http://localhost:3000/). Wallet signatures depend on the site origin. Use a fresh test wallet for localhost.

[Tests and deployment](docs/setup.md) · [API configuration](apps/api/README.md) · [Bee node](infra/bee/)

## Team and credits

**Team Deploy For Good** built Haven at [ETHGlobal Mumbai 2026](https://ethglobal.com/showcase/haven-n0kr8). The [November build](https://github.com/Arav-Arun/Haven/tree/f5eb5ee6593bf9e1cebfc666cacfd9b7ea0b95a4) includes the original ENS permissions, Arkiv index and Swarm storage. Later work added bounded downloads, RPC improvements and [batch permissions for future deployments](docs/ARCHITECTURE.md#registry-versions).

[ENS Drive](https://github.com/krishnan74/eth-tokyo-2026) inspired the project. The team used Claude Code for planning, implementation, tests and documentation during the event. Codex assisted with subsequent development. [AI usage and team responsibilities](AI_USAGE.md)
