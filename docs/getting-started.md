# Using Haven

[Open Haven](https://havenethglobal.xyz) with a supported wallet. Use test files while the contracts are unaudited.
Check the site address before signing. A copy of the key-derivation signature can unlock your drive.

## Your first folder

1. **Sign in.** With a supported wallet, you sign a domain-bound message (SIWE). A new wallet signs the same message
   twice to check its signatures are stable. Haven derives your private keys on the device.
2. **Get a name.** Claim `you.haven.eth` for free (the API pays the gas and keeps no role on your new resolver or
   drive root), or link an ENSv2 name you control. Haven publishes a signed public key log for sharing. Claimed names
   also publish a `haven.key` resolver record.
3. **Make a folder.** Every folder is an ENS name whose subregistry is a `DriveRegistry`, our one contract. A folder is
   either in your drive (`f-….you.haven.eth`) or an unlinked room (`r-….rooms.haven.eth`).
4. **Upload.** Files are encrypted and padded to fixed size buckets in the browser, then stored on Swarm. Arkiv gets a
   sealed entry pointing at the ciphertext.
5. **Share.** Enter an ENS name, role and end date. Haven derives a fresh address, grants it access and leaves a
   sealed welcome note on Arkiv. Editors and managers also receive funds to send transactions.
6. **Access ends.** Each folder's key changes every epoch, and keys only chain backwards. Viewers and editors receive
   an epoch key limited by their end date. Their onchain role expires and their Arkiv key copy leaves the query surface.
   Managers receive the folder secret, so rotate the keys when removing one. Anyone can keep files they already opened.

## Teams
- Open **Groups**, create a group and add members by ENS name. Share a folder with the group to give each member access.
- When the group's owner changes its members, their access to the owner's shared folders is synced in the background
  (receipts show any failure). Team rules can also be synced by hand.
- A manager’s client must sync changes and refresh the keys to complete removal.

## Finding your way around

Use **Files** for your drive, **Shared** for incoming folders and **Activity** to see which requests went directly to a provider.
**Public view** shows the identifiers and records visible without your keys. Settings lets you choose a private network.
On supported phones, use your browser’s home-screen option. Android can also share files into Haven.

## Screenshots

These examples show an earlier layout. The current navigation and settings may differ.

<table>
  <tr>
    <td width="50%"><img src="screenshots/room.webp" width="100%" alt="A room with its files and members' tickets" /><br><sub>A room: padded files, and each member's ticket with its end date</sub></td>
    <td width="50%"><img src="screenshots/share.webp" width="100%" alt="Share dialog" /><br><sub>Share by ENS name, with a role and an end date</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="screenshots/receipts.webp" width="100%" alt="Receipts drawer" /><br><sub>Receipts: every step, private or direct, with explorer links</sub></td>
    <td width="50%"><img src="screenshots/new-folder.webp" width="100%" alt="New folder dialog" /><br><sub>An unlinked room, or a folder under your name</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="screenshots/folder.webp" width="100%" alt="A folder in the drive" /><br><sub>A folder: files encrypted on your device and padded to a standard size</sub></td>
    <td width="50%"><img src="screenshots/group.webp" width="100%" alt="A group" /><br><sub>Groups: share once, and access follows the members</sub></td>
  </tr>
  <tr>
    <td width="50%"><img src="screenshots/settings.webp" width="100%" alt="Settings: public key and devices" /><br><sub>Your public key's fingerprint, and every device you've signed in on</sub></td>
    <td width="50%"><img src="screenshots/network.webp" width="100%" alt="Private network settings" /><br><sub>Choose a network and check which requests it can route</sub></td>
  </tr>
</table>
