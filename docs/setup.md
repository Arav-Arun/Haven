# Development and deployment

## Build and test locally

Needs Node 22+, pnpm 11 and Foundry.

```bash
git clone --recurse-submodules https://github.com/Arav-Arun/Haven.git && cd Haven
pnpm install
cd contracts && forge build && cd ..
pnpm test
pnpm typecheck
(cd contracts && forge test --no-match-path 'test/*.fork.t.sol')
pnpm --filter @haven/web build
```

The package tests use local Anvil instances. The Solidity command excludes live Sepolia fork tests.
Use the web package build command so the exported pages include the per-page script hashes.
The local development server leaves hot reloading enabled.

## Run the app

For a frontend against an existing deployment, start with the website instructions below.
Keep secrets in ignored environment files. Only public configuration belongs in `NEXT_PUBLIC_*`.
The checked-in [deployment file](../contracts/deployments/sepolia.json) points to the existing Haven namespace.
Running your own registrar requires control of its names and the matching keys.

### API

1. Copy `apps/api/.env.example` to `apps/api/.env` and fill it in. The relayer needs Sepolia ETH and tGLM.
2. Run `HOST=127.0.0.1 pnpm --filter @haven/api start` for local development, or deploy to Fly.io from the repo root:
   ```bash
   fly deploy --config apps/api/fly.toml --dockerfile apps/api/Dockerfile .
   ```

### Website

1. Copy the public settings from `.env.example` into `apps/web/.env.local`. Use `http://localhost:3000` for
   `NEXT_PUBLIC_APP_ORIGIN` in development. Signatures depend on this origin. Use a separate test wallet.
2. Set `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_BEE_URL` to the API URL and `NEXT_PUBLIC_ARKIV_RPC_URL`
   to `<API URL>/arkiv-rpc`. Configure Sepolia RPC and the private network as shown in the example.
3. For WalletConnect, set `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` to your project ID.
4. Run `pnpm --filter @haven/web dev`. For Vercel use `apps/web` as the root and its checked-in build configuration.

Open [localhost](http://localhost:3000/) after starting the development server.

## Network setup for operators

These steps send transactions and require funded testnet keys.

1. Configure `SEPOLIA_RPC_URL`, `DEPLOYER_PRIVATE_KEY` and `RELAYER_PRIVATE_KEY` in the repo-root `.env`.
   Use dedicated testnet accounts funded with Sepolia ETH. Add `ETHERSCAN_API_KEY` for verification.
2. Rehearse on a fork before running the bootstrap on Sepolia.

   ```bash
   pnpm --filter @haven/core rehearse    # optional: the same steps on a local fork of Sepolia first
   pnpm --filter @haven/core bootstrap
   ```

Bootstrap checks the recorded deployment, creates missing registries, grants the relayer registrar rights on
`haven.eth` and `rooms.haven.eth`, and writes addresses to `contracts/deployments/sepolia.json`.

### New folder implementation

Existing proxies permanently retain their implementation. A normal bootstrap preserves a recorded deployment.
For an authorized deployment of the new implementation, the operator can use `pnpm --filter @haven/core bootstrap --deploy-v2`.
This runs the full bootstrap, including registrar checks. It records `driveRegistryV2Impl`, keeps the original address
and first scan block, and regenerates the ABI. Review the deployment file and rebuild both the API and web client.
Roll out the API first so it recognizes both implementations before new folders appear.

## Signed releases and end-to-end checks

### Publish a signed website

1. Commit, then run `pnpm --filter @haven/web build`.
2. Set `RELEASE_PRIVATE_KEY`, `DEPLOYER_PRIVATE_KEY`, `BEE_URL` and `POSTAGE_BATCH_ID`, then run
   `pnpm --filter @haven/core release publish <version>`.

This uploads the site to Swarm, writes `haven.release` on Arkiv and points `haven.eth` at the Swarm copy. Anyone can
rebuild a commit and run `release rebuild <rootHash>`, or check a live deployment with no key at all:

```bash
RELEASE_SIGNER=0xBFc132fda5A9119dCE4C9b5bb5470255A586B50e BEE_URL=https://havenethglobal-api.fly.dev \
ARKIV_RPC_URL=https://rpc.rabdi.db-chain.testnet.arkiv.network ARKIV_ACCESS_KEY= \
pnpm --filter @haven/core release verify https://havenethglobal.xyz
```

### End-to-end test

With the API running and `API_URL` set, run `pnpm --filter @haven/core e2e`. Three test identities create a
room, upload a file, try expiring shares and early removal, then check the public view. The script appends
transaction links to `docs/evidence.md`.
