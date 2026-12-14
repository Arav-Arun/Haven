"use client";

import { hasInboxFiles } from "@haven/platform";
import type { Address } from "@haven/types";
import { Skeleton } from "@haven/ui";
import { HardDrive } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { FolderListPage } from "@/components/FolderListPage";
import { FolderView } from "@/components/FolderView";
import { RequireIdentity } from "@/components/Gate";
import { SharedInbox } from "@/components/SharedInbox";

function PendingShares() {
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    void hasInboxFiles().then(setWaiting).catch(() => undefined);
  }, []);
  return waiting ? (
    <Link href="/drive/?shared" className="mb-4 inline-block text-sm font-semibold text-action">
      Review files waiting on this device
    </Link>
  ) : null;
}

// One static page for the whole drive: the folder is in ?f=, so the same build works on Vercel and from Swarm,
// which can't rewrite paths.
function Drive() {
  const router = useRouter();
  const params = useSearchParams();
  const f = params.get("f") as Address | null;
  // Set by the service worker after files are shared into the app from Android's share sheet.
  const shared = params.has("shared");
  return (
    <RequireIdentity>
      {(client) =>
        shared ? (
          <SharedInbox client={client} onDone={() => router.replace("/drive")} />
        ) : f ? (
          <FolderView key={f} client={client} folder={f} />
        ) : (
          <>
            <PendingShares />
            <FolderListPage
              client={client}
              which="root"
              title="My drive"
              intro="Organize encrypted files and choose who gets access."
              empty={{
                icon: <HardDrive size={22} />,
                title: "No folders yet",
                body: "Make a folder, drop files in, and share it with an ENS name.",
              }}
              action="New folder"
            />
          </>
        )
      }
    </RequireIdentity>
  );
}

export default function DrivePage() {
  return (
    <Suspense fallback={<Skeleton />}>
      <Drive />
    </Suspense>
  );
}
