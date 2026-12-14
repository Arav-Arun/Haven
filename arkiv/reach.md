# Reach

## Who it's for

People who share sensitive files with outsiders and don't want the platform, or the public, to learn who got them:

- Founders sending a data room to investors
- Lawyers exchanging drafts with clients
- Journalists receiving documents from sources
- DAOs sharing grant applications or security reports with reviewers

## Why they would use it

- **Share by name.** The grant lists a fresh address for each share. Other activity may still link addresses.
- **Access that ends on its own.** Roles expire on Sepolia, key copies expire on Arkiv, and files added later stay
  locked for the expired member.
- **Sponsored names.** The relayer pays the gas to register a name such as `you.haven.eth`.

## Try it today (testnets)

- Website: [havenethglobal.xyz](https://havenethglobal.xyz), signing in with a wallet
- On supported phones, use the browser’s home-screen option. Android also supports sharing files into Haven.
- New wallets sign twice to check that their signatures are consistent. Viewers send no transactions.

## Use so far

Live entities on Arkiv on 2026-11-07, from our own and testers' runs at the event. Expired entities no longer appear.

| Entity | Count | Distinct writers |
|---|---|---|
| Key log entries (`haven.keylog`) | 20 | relayed, signed by each name |
| Registered devices (`haven.device`) | 55 | relayed, signed by each name |
| Folder rosters (`haven.roster`) | 25 | 15 folder keys |
| Key schedules (`haven.rotation`) | 16 | 15 folder keys |
| Key copies (`haven.keycopy`) | 19 | 15 |
| Sealed file entries (`haven.file`) | 14 | 8 |
| Anonymous-writer joins (`haven.zkjoin`) | 11 | relayed, signed by each member |

These counts are a snapshot from the event. [Query examples](../docs/arkiv-examples.md) show how to inspect records that remain available.

## Useful beyond Haven

- **ENS key directory (`haven.keylog`).** Any chat, mail or file app that wants to encrypt to an ENS name can read
  that name's key and its signed history with one Arkiv query. No API key from us and no Haven code.
- **Release log (`haven.release`).** A public, signed record of each website build's file hashes, which anyone can
  check a build against.

## After Mumbai

- Passkey sign-in, so no wallet is needed
- Automatic key refresh when a group changes
- Move names and roles to Ethereum mainnet with ENSv2
