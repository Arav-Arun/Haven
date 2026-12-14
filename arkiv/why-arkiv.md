# Why Arkiv

Haven shares sensitive files without a central list of who got what. Arkiv is where that state lives instead of a
database we run.

## What users would lose with Postgres

- **Expiry enforced by the database, not by us.**
  - A guest's key copy and welcome note are written with an expiry equal to the end of their access.
  - Arkiv drops them at that block. With Postgres, users would have to trust our cleanup job.
- **No server watching reads.**
  - With Postgres, our server would log who opened which folder, when and how often.
  - With Arkiv, clients read a public database through Anon-RPC, with a separate isolation key per room and per share.
  - There is no Haven database to breach, subpoena or switch off.
- **Writes we can't forge.**
  - A signed file entry is created and paid for by the key that wrote it (an editor's stealth address, a room key).
    Every client checks its `$creator` against the folder's roles on Sepolia, so we can't add, change or hide one.
  - An anonymous upload (`haven.zkfile`) is relayed by our API, so its `$creator` is our relayer. It counts only with a
    valid zero-knowledge proof that its writer is in the folder's writer group, so we still can't forge one. We could
    refuse to relay one, and the writer can then upload signed instead.
- **Auditable storage.**
  - The Public view lists every record stored for a folder, each linked to the Arkiv explorer.
  - With Postgres, users would have to take our word for what we keep.

## What we keep off Arkiv

| Data | Where | Why |
|---|---|---|
| File contents | Swarm | Entities hold up to 128 KiB; Haven supports files up to 256 MiB. Arkiv holds the pointer and sealed metadata |
| Roles and role history | ENSv2 on Sepolia (`DriveRegistry`) | Permissions belong to the folder's ENS name; any app can call `wasAllowed(account, role, t)` |
| Private keys | The user's device | Derived in the browser from one wallet signature, never sent anywhere |
| Arkiv access key | Our API (`/arkiv-rpc`) | Arkiv's guidance is not to ship it in a browser bundle |

## Verify it

- Arkiv's public endpoint returns our entities with no access key. See the [curl command](../README.md#verify-the-arkiv-and-swarm-integration) and [SDK script](../docs/arkiv-examples.md).
- Example file entry:
  [`0x9277d0e0…f121de`](https://rabdi.explorer.arkiv.network/entity/0x9277d0e012d0596341591326baaea3e2c583f43b374a3baada6553daaff121de)
  shows its creator, expiry and sealed `meta`.
