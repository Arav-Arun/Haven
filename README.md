# Haven

Share encrypted folders by ENS name. Choose who can read or edit, set an end date, and check the public record of each grant.

[Open Haven](https://havenethglobal.xyz) · [First folder and screenshots](docs/getting-started.md) · [Run locally](docs/setup.md) · [MIT license](LICENSE)

> **Testnet software.** Haven uses Sepolia, Arkiv Rabdi and Swarm. The contracts are unaudited. Use test files.

## How a file travels

![Haven file flow from the sender through Bee, Swarm, Arkiv, Anon-RPC and ENSv2 to the recipient](docs/file-flow.svg)

When you share with `bob.eth`, Haven grants a fresh address access and leaves an encrypted welcome note and key copy
on Arkiv. Bob’s device checks the writer’s permission at upload time before opening the file.

**Privacy limits** · Grant timing, expiry and ciphertext references are public. Removing a member and rotating keys protects future uploads. Recipients can keep anything they already opened.

## Documentation

| Guide | What you’ll find |
| --- | --- |
| [Architecture](docs/ARCHITECTURE.md) | Data flow, RPC routing, contract versions and scaling |
| [Privacy and trust](docs/privacy.md) | Who sees what, expiry, device security and release verification |
| [Protocol](docs/protocol.md) | Keys, epochs, signed records and validation |
| [Arkiv queries](docs/arkiv-examples.md) · [Schema](arkiv/schema.md) | Inspect records and identify writers |
| [Storage](arkiv/swarm.md) · [Design choices](arkiv/why-arkiv.md) | Why file bytes and metadata live on different networks |
| [Setup and deployment](docs/setup.md) | Build, test, run the API and publish a signed site |

Built by **Team Deploy For Good** at ETHGlobal Mumbai 2026 with ENSv2, Fluidkey, Arkiv, Swarm and Anon-RPC.
[ENS Drive](https://github.com/krishnan74/eth-tokyo-2026) inspired the project.
