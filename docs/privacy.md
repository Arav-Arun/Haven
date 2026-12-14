# Privacy and trust

Haven encrypts file contents, names and file keys on the sender’s device. A holder of the appropriate key can
decrypt them. Anyone with the ciphertext reference can fetch the encrypted bytes.

## What remains visible

| Observer | What they can see |
| --- | --- |
| Sepolia observers | Folder addresses, role grants, expiry, timing, and links from named folders to their owners. Fresh addresses omit a recipient’s ENS label. A batch also makes the grouping of grants public. |
| Arkiv readers | Public key logs, random IDs, creator addresses, versions, timestamps, expiry and Swarm references. File metadata and rosters are sealed. |
| Swarm and gateways | Ciphertext, its size bucket, request timing and potentially the requester’s IP. |
| Owners and managers | The sealed roster connects member names to their addresses. Other members can inspect public grants. |
| Haven API | Name claims, public keys, queries, upload authorization and requested references. Direct connections can expose an IP. |
| RPC providers and routing exits | Request contents and network metadata available to the provider. |
| Website host and wallet service | Page visits and, when used, wallet relay session information. |

Use a separate room to reduce links to your named drive. Anon-RPC separates routes by room or member address
when supported. Timing, direct requests and correlated activity can still reveal relationships. Check **Activity**
for the route used. The WebSocket for Swarm notifications connects directly to the API.

## Expiry and removal

- Viewers and editors receive keys through the last full epoch ending by their deadline. An early removal needs both an onchain revoke and a successful key rotation. It cannot retract saved files or keys.
- Managers receive the folder secret. Rotate it when a manager leaves, even after the onchain role expires.
- A team change needs an owner or manager’s client to sync. Check Activity for failed changes.
- The owner occupies one of 15 ENSv2 slots per role. Split larger teams across folders. The new registry can reclaim expired slots while granting access. See [registry versions](ARCHITECTURE.md#registry-versions).

## Devices and releases

The browser encrypts stored values under a non-extractable WebCrypto key. The production export restricts inline
scripts to build-time hashes. A malicious extension, compromised build or code running inside an unlocked origin
can still use your keys. Use a trusted browser, verify the origin before signing and sign out on shared devices.
Treat the wallet signature and recovery seed as secrets.

Android files shared into Haven wait in a device inbox until you upload or discard them. New copies and
their names are encrypted under per-file keys stored in the same browser profile. Older shares migrate when
you open the inbox. The inbox belongs to the profile and survives sign-out. Discard pending copies before
letting someone else use that profile.

The website, relayer, Bee node and RPC endpoints are availability dependencies. The relayer sponsors names and
gas, handles uploads and runs the default gateways. Operators can [self-host](setup.md) with their own keys
and infrastructure. Signed releases publish a manifest on Swarm and a signature on Arkiv. A regular web
deployment does not publish a signed release. Verify the signer and manifest independently.

## Who changes state

| Transition | Caller | If nobody calls |
|---|---|---|
| Claim name / create room | API registrar key (we sponsor onboarding) | Bring your own `.eth`; rooms wait |
| Create folder, share (`grantRolesUntil` + gas for editors) | The owner creates folders. Owners and managers can share | – |
| Access ends | Nobody | Onchain role and Arkiv record expire; viewer/editor keys limit future epochs. Managers have the folder secret until a key refresh |
| Early removal + key refresh | A manager | Access lasts until its end date |
| `sweep` (frees an expired member's slot) | Anyone | The grant stays stored but inactive |
| Key log entry | The user signs; the API relays | Nobody can share with that name until the app writes it (it retries on every open) |
| Team or group sync | An owner's or manager's app | A removed name keeps access until the next sync; rotation protects later uploads |
| Arkiv writes and renewals | Writers; the owner's or a manager's app renews folder records and each user's app renews their key log, within 30 days of expiry | Entries expire after about 182 days |
