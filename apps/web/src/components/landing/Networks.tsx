import { haven } from "@haven/core";
import { ArrowUpRight, Check } from "lucide-react";
import Image from "next/image";
import { config } from "@/lib/config";

/** What each open network does in Haven: two plain facts each, no more. */
const NETWORKS = [
  {
    name: "ENS",
    logo: "/ens.webp",
    lead: "Folder permissions on Sepolia.",
    points: ["Each folder has an ENSv2 registry", "Roles control who can view, edit or manage it"],
  },
  {
    name: "Arkiv",
    logo: "/arkive.png",
    lead: "Encrypted file records.",
    points: ["Clients check the writer’s role at upload time", "Signed key logs record key changes"],
  },
  {
    name: "Swarm",
    logo: "/swarm.png",
    lead: "Storage for encrypted files.",
    points: ["Padded uploads use six standard sizes", "Haven’s gateway forwards encrypted data"],
  },
  {
    name: "Anon-RPC",
    logo: "/eth.png",
    lead: "Optional private routing.",
    points: ["Separate routes for rooms and share addresses", "Receipts show direct requests"],
  },
];

/** The deployed contracts, from contracts/deployments/sepolia.json, each opened on Etherscan. */
const CONTRACTS = [
  { label: "haven.eth", note: "Where every name is claimed", address: haven.appRegistry, code: false },
  { label: "rooms.haven.eth", note: "Where data rooms are made", address: haven.roomsRegistry, code: false },
  { label: "DriveRegistry", note: "Folder permissions and batch updates", address: haven.driveRegistryV2Impl ?? haven.driveRegistryImpl, code: true },
].filter((c): c is { label: string; note: string; address: `0x${string}`; code: boolean } => !!c.address);

export function Networks() {
  return (
    <section id="networks" className="landing-section">
      <div className="section-intro">
        <div>
          <span className="section-label">Networks</span>
          <h2 className="display">How Haven stores files<br /><span>and checks access.</span></h2>
        </div>
        <p>Haven runs on test networks. Its API relays transactions, forwards blockchain queries and connects your browser to storage.</p>
      </div>
      <div className="network-grid">
        {NETWORKS.map((network) => (
          <article key={network.name}>
            <h3 className="flex items-center gap-3 text-xl font-semibold tracking-tight">
              <Image src={network.logo} width={29} height={29} alt="" className="size-7 object-contain" />
              {network.name}
            </h3>
            <p className="mt-7 mb-3 text-lg leading-snug font-medium">{network.lead}</p>
            <ul className="space-y-2 text-[15px] text-muted">
              {network.points.map((point) => (
                <li key={point} className="flex gap-2"><Check size={16} className="mt-1 shrink-0 text-action" aria-hidden />{point}</li>
              ))}
            </ul>
          </article>
        ))}
      </div>
      {!!CONTRACTS.length && (
        <div className="contracts">
          <h3 className="font-medium">Sepolia contracts</h3>
          {CONTRACTS.map(({ label, address, code, note }) => (
            <a key={label} title={note} target="_blank" rel="noopener noreferrer"
              href={`${config.explorerUrl}/address/${address}${code ? "#code" : ""}`}>
              {label}
              <span className="font-mono text-xs text-muted">{address.slice(0, 6)}…{address.slice(-4)}</span>
              <ArrowUpRight size={15} aria-hidden />
            </a>
          ))}
        </div>
      )}
    </section>
  );
}
