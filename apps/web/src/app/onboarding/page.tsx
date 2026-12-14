"use client";

import type { Address, DriveClient, Hex, Identity } from "@haven/types";
import { Button, ErrorNote, ReceiptSteps, inputClass } from "@haven/ui";
import { Check, LoaderCircle, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { useAccount, useSignMessage } from "wagmi";
import { ConnectWallet, useWalletKind } from "@/components/ConnectWallet";
import { config } from "@/lib/config";
import { useDrive } from "@/lib/drive";
import { HavenLogo } from "@/components/landing/Logo";

function Step({ n, title, done, active, children }: { n: number; title: string; done: boolean; active: boolean; children?: ReactNode }) {
  return (
    <li className="flex gap-3 py-4 first:pt-0 last:pb-0 sm:gap-4">
      <span
        className={`flex size-8 shrink-0 items-center justify-center rounded-full border text-xs font-semibold ${active || done ? "border-action bg-action text-white" : "border-line bg-paper text-muted"}`}
        aria-hidden
      >
        {done ? <Check size={14} /> : n}
      </span>
      <div className="min-w-0 flex-1 pt-1">
        <h2 className={`text-base font-medium ${active || done ? "text-ink" : "text-muted"}`}>
          {title}
          {done && <span className="sr-only"> (done)</span>}
          {active && !done && <span className="sr-only"> (current step)</span>}
        </h2>
        {children && <div className="mt-2">{children}</div>}
      </div>
    </li>
  );
}

/**
 * Signature step. The client says whether this address is new (no haven.key yet): then the wallet must sign the
 * same message twice, and both signatures must match, or the keys couldn't be rebuilt later.
 */
function SignStep({ address, client, onSignedIn }: { address: Address; client: DriveClient; onSignedIn: (i: Identity) => void }) {
  const { signMessageAsync } = useSignMessage();
  const [attempt, setAttempt] = useState(0);
  const [needed, setNeeded] = useState<number | null>(null);
  const [sigs, setSigs] = useState<Hex[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let live = true;
    client.needsSecondSignature(address).then(
      (two) => live && setNeeded(two ? 2 : 1),
      (problem) => live && setError(problem),
    );
    return () => {
      live = false;
    };
  }, [client, address, attempt]);

  if (needed === null) {
    if (!error) return <p role="status" className="text-sm text-muted">Checking for your Haven name on Sepolia…</p>;
    return (
      <div className="flex flex-col items-start gap-3 text-sm">
        <p role="alert">Haven couldn’t check this wallet’s registration on Sepolia. Try again in a moment.</p>
        <Button onClick={() => { setError(null); setAttempt((value) => value + 1); }}>Retry lookup</Button>
      </div>
    );
  }
  const message = client.signInMessage(address);
  const host = new URL(config.appOrigin).host;
  const mismatch = sigs.length === 2 && sigs[0] !== sigs[1];

  const have = sigs.length >= needed;
  const sign = async () => {
    setPending(true);
    setError(null);
    try {
      // Both signatures are in and only the key step failed: try again with them, without asking for a third.
      const next = have ? sigs : [...sigs, await signMessageAsync({ message })];
      setSigs(next);
      if (next.length === needed && !(next.length === 2 && next[0] !== next[1]))
        onSignedIn(await client.signIn({ kind: "wallet", address, signatures: next }));
    } catch (e) {
      setError(e);
    } finally {
      setPending(false);
    }
  };

  return (
    <div className="flex flex-col gap-3 text-sm">
      <p>
        {needed === 2
          ? "Sign twice so Haven can check that your wallet creates the same keys each time."
          : "Sign to unlock your keys on this device. This sends no transaction."}
      </p>
      <details>
        <summary className="cursor-pointer font-medium text-action">Review the message</summary>
        <pre className="mt-2 max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-xl border border-line bg-card p-3 text-xs">{message}</pre>
      </details>
      <p className="flex gap-2 rounded-xl bg-warn-soft px-3 py-2 text-warn">
        <TriangleAlert size={16} className="mt-0.5 shrink-0" aria-hidden />
        <span>
          Only sign on <strong>{host}</strong>. Anyone with this signature can unlock your files.
        </span>
      </p>
      {mismatch ? (
        <ErrorNote error={{ code: "WALLET_NOT_SUPPORTED" }} />
      ) : (
        <Button variant="primary" className="self-start" pending={pending} onClick={sign}>
          {have ? (pending ? "Creating your keys…" : "Try again") : sigs.length === 0 ? "Sign" : "Sign again"}
          {!have && needed === 2 && ` (${sigs.length + 1} of 2)`}
        </Button>
      )}
      {have && (error as { code?: string } | null)?.code === "NETWORK" ? (
        <p role="alert">Haven couldn’t finish checking your wallet on Sepolia. Try again here to reuse your signatures.</p>
      ) : <ErrorNote error={error} />}
    </div>
  );
}

function ClaimStep({ client, onClaimed }: { client: DriveClient; onClaimed: (i: Identity) => void }) {
  const { receipts } = useDrive();
  const [label, setLabel] = useState("");
  const [available, setAvailable] = useState<boolean | null>(null);
  const [checking, setChecking] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const valid = /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(label);

  useEffect(() => {
    setAvailable(null);
    if (!valid) return;
    let live = true;
    setChecking(true);
    const t = setTimeout(() => {
      client
        .isNameAvailable(label)
        .then((a) => live && setAvailable(a), (e) => live && setError(e))
        .finally(() => live && setChecking(false));
    }, 400);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [client, label, valid]);

  const progress = startedAt === null ? null : receipts.find((r) => r.startedAt >= startedAt);

  return (
    <form
      className="flex flex-col gap-3 text-sm"
      onSubmit={async (e) => {
        e.preventDefault();
        setPending(true);
        setError(null);
        setStartedAt(Math.floor(Date.now() / 1000) - 1);
        try {
          onClaimed(await client.claimName(label));
        } catch (err) {
          setError(err);
        } finally {
          setPending(false);
        }
      }}
    >
      <p>Choose the name people will use to share files with you.</p>
      <label className="flex flex-col gap-1.5">
        <span className="sr-only">Name</span>
        <span className="flex items-center gap-2">
          <input
            className={inputClass}
            value={label}
            onChange={(e) => setLabel(e.target.value.toLowerCase())}
            autoCapitalize="none"
            autoComplete="off"
            spellCheck={false}
            required
            aria-describedby="name-status"
          />
          <span className="shrink-0 text-muted">.{config.ensParent}</span>
        </span>
      </label>
      <p id="name-status" aria-live="polite" className="min-h-5 text-xs">
        {label && !valid && <span className="text-muted">3 to 32 letters, numbers or hyphens.</span>}
        {valid && checking && (
          <span className="inline-flex items-center gap-1 text-muted">
            <LoaderCircle size={12} className="animate-spin" aria-hidden /> Checking…
          </span>
        )}
        {valid && !checking && available === true && <span className="text-private">Available.</span>}
        {valid && !checking && available === false && <span className="text-danger">Taken. Try another.</span>}
      </p>
      <Button type="submit" variant="primary" className="self-start" pending={pending} disabled={!valid || available !== true}>
        Claim {valid ? `${label}.${config.ensParent}` : "name"}
      </Button>
      {progress && <ReceiptSteps receipt={progress} />}
      <ErrorNote error={error} />
    </form>
  );
}

export default function Onboarding() {
  const router = useRouter();
  const { client, unavailable, identity, setIdentity, restoring } = useDrive();
  const { address, isConnected } = useAccount();
  const kind = useWalletKind();

  const signedIn = !!identity;
  const named = !!identity?.ensName;
  const walletReady = isConnected && kind === "eoa";

  return (
    <div className="grid min-h-dvh bg-card lg:grid-cols-2">
      <aside className="relative m-4 hidden overflow-hidden rounded-2xl bg-[#e8eff5] bg-[url(/haven-folder.webp)] bg-cover bg-bottom lg:block">
        <div className="absolute inset-x-0 top-[18%] px-10 text-center">
          <h2 className="text-[clamp(40px,4.5vw,76px)] leading-[1.04] tracking-[-0.055em]">
            Share a folder.<br />Set an <em className="font-serif">end date.</em>
          </h2>
        </div>
      </aside>
      <main className="mx-auto w-full max-w-[510px] self-center px-6 py-6 sm:px-9">
        <Link href="/" aria-label="Haven home" className="inline-flex">
          <HavenLogo size={32} />
        </Link>
        <h1 className="mt-7 text-4xl font-medium tracking-[-0.045em] sm:text-[42px]">Sign in to Haven</h1>
        <p className="mt-3 text-base text-muted">Use your wallet to unlock your encrypted files on this device.</p>
        {!restoring && !client && (
          <div role="status" className="mt-7 rounded-xl border border-[#e6d8b7] bg-[#faf6eb] px-4 py-3 text-sm text-[#765922]">
            <p className="font-semibold">Haven isn&apos;t fully set up yet</p>
            <p className="mt-1 leading-relaxed">You can connect a wallet, but sign-in needs the app&apos;s services to be configured.</p>
            <details className="mt-2 text-xs"><summary className="cursor-pointer font-medium">Technical details</summary><p className="mt-2 break-words">{unavailable ?? "No client."}</p></details>
          </div>
        )}
        <section aria-label="Sign-in steps" className="mt-7 border-t border-line pt-5">
          <ol className="divide-y divide-line">
            <Step n={1} title="Connect your wallet" active={!signedIn && !walletReady} done={signedIn || walletReady}>
              {!signedIn && <ConnectWallet kind={kind} />}
            </Step>
            <Step n={2} title="Create your keys" active={!signedIn && walletReady} done={signedIn}>
              {!signedIn && client && walletReady && address && <SignStep key={address} address={address} client={client} onSignedIn={setIdentity} />}
            </Step>
            <Step n={3} title="Claim your name" active={signedIn && !named} done={named}>
              {signedIn && !named && client && <ClaimStep client={client} onClaimed={setIdentity} />}
              {named && (
                <div className="flex flex-col gap-3 text-sm">
                  <p>You&apos;re {identity!.ensName}. People can share with that name now.</p>
                  <Button variant="primary" className="self-start" onClick={() => router.push("/drive")}>
                    Open my drive
                  </Button>
                </div>
              )}
            </Step>
          </ol>
        </section>
      </main>
    </div>
  );
}
