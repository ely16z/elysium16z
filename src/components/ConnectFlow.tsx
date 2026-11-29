"use client";
// Onboarding: connect → (new wallet? pick a @username) → ONE signature → in.
// The username is chosen and checked for availability BEFORE the wallet is
// asked to sign anything, so signing in costs exactly one prompt and a taken
// name costs nothing.
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useSession } from "@/lib/useSession";
import { Button } from "./Button";
import { Field } from "./Field";
import { Modal } from "./Modal";
import { useToast } from "./Toast";

type Availability = "idle" | "checking" | "free" | "taken" | "invalid";

export function ConnectFlow({ big }: { big?: boolean }) {
  const router = useRouter();
  const { user, login, connectWallet, wallet } = useSession();
  const { toast } = useToast();
  const [busy, setBusy] = useState(false);
  const [signing, setSigning] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [usernameOpen, setUsernameOpen] = useState(false);
  const [username, setUsername] = useState("");
  const [availability, setAvailability] = useState<Availability>("idle");
  const [availabilityNote, setAvailabilityNote] = useState<string | null>(null);
  const [claimError, setClaimError] = useState<string | null>(null);
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Start clean each time the dialog opens — a half-typed name from a previous
  // attempt should not be waiting there.
  useEffect(() => {
    if (!usernameOpen) return;
    setUsername("");
    setAvailability("idle");
    setAvailabilityNote(null);
    setClaimError(null);
  }, [usernameOpen]);

  // Debounced, signature-free availability check as the user types.
  useEffect(() => {
    if (checkTimer.current) clearTimeout(checkTimer.current);
    const name = username.trim();
    if (!name) {
      setAvailability("idle");
      setAvailabilityNote(null);
      return;
    }
    setAvailability("checking");
    setAvailabilityNote(null);
    checkTimer.current = setTimeout(async () => {
      try {
        const res = await fetch(`/api/auth/status?username=${encodeURIComponent(name)}`);
        const body = (await res.json()) as { usernameAvailable?: boolean; usernameError?: string };
        if (body.usernameError) {
          setAvailability("invalid");
          setAvailabilityNote(body.usernameError);
        } else if (body.usernameAvailable) {
          setAvailability("free");
          setAvailabilityNote(`@${name} is available`);
        } else {
          setAvailability("taken");
          setAvailabilityNote(`@${name} is taken — try another`);
        }
      } catch {
        setAvailability("idle");
        setAvailabilityNote(null);
      }
    }, 280);
    return () => {
      if (checkTimer.current) clearTimeout(checkTimer.current);
    };
  }, [username]);

  async function start(rdns?: string) {
    setBusy(true);
    try {
      const connected = await connectWallet(rdns);
      if (!connected.ok) {
        // The wallet layer already toasts its own failures; only surface
        // anything it did not explain.
        if (connected.error !== "wallet connection failed") toast(connected.error, "err");
        return;
      }
      if (!connected.known) {
        setUsernameOpen(true); // new wallet: choose a name before signing
        return;
      }
      await signIn();
    } finally {
      setBusy(false);
    }
  }

  /** The single signature: authenticates and (for new users) claims the name. */
  async function signIn(name?: string) {
    setSigning(true);
    setClaimError(null);
    try {
      const r = await login(name);
      if (r.ok) {
        setUsernameOpen(false);
        router.push("/home");
      } else if (r.needsUsername) {
        setUsernameOpen(true);
      } else if (r.error) {
        if (usernameOpen) setClaimError(r.error);
        else toast(r.error, "err");
      }
    } finally {
      setSigning(false);
    }
  }

  if (user) {
    return (
      <Button className={big ? "px-8 py-3.5 text-base" : ""} onClick={() => router.push("/home")}>
        Open dashboard
      </Button>
    );
  }

  const canClaim = availability === "free" && !signing;

  return (
    <>
      <Button
        className={big ? "px-8 py-3.5 text-base" : ""}
        loading={busy || wallet.connecting}
        onClick={() => {
          if (wallet.wallets.length > 1) setPickerOpen(true);
          else void start();
        }}
      >
        Connect wallet
      </Button>

      <Modal open={pickerOpen} onClose={() => setPickerOpen(false)} title="Choose a wallet">
        <div className="space-y-2">
          {wallet.wallets.map((w) => (
            <button
              key={w.rdns}
              className="glass glass-hover w-full cursor-pointer px-4 py-3 text-left text-sm"
              onClick={() => {
                setPickerOpen(false);
                void start(w.rdns);
              }}
            >
              {w.name}
              <span className="ml-2 text-xs text-(--ink-faint)">{w.rdns}</span>
            </button>
          ))}
          {wallet.wallets.length === 0 && (
            <p className="text-sm text-(--ink-dim)">No wallet detected. Install MetaMask or Rabby, then reload.</p>
          )}
        </div>
      </Modal>

      <Modal open={usernameOpen} onClose={() => (signing ? undefined : setUsernameOpen(false))} title="Pick your @username">
        <p className="mb-4 text-sm text-(--ink-dim)">
          This is the name friends and agents will pay. You&apos;ll sign once to claim it — no password, no deposit.
        </p>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (canClaim) void signIn(username);
          }}
        >
          <Field
            label="Username"
            placeholder="yourname"
            value={username}
            onChange={(e) => {
              setUsername(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ""));
              setClaimError(null);
            }}
            prefix="@"
            error={claimError ?? (availability === "taken" || availability === "invalid" ? availabilityNote : null)}
            success={availability === "free" ? availabilityNote : null}
            hint={availability === "checking" ? "checking availability…" : "3–20 characters: a–z, 0–9, _"}
            disabled={signing}
            autoFocus
          />
          <Button type="submit" className="w-full" loading={signing} disabled={!canClaim}>
            {signing ? "Waiting for your wallet…" : `Claim @${username || "…"} & sign in`}
          </Button>
          {signing && (
            <p className="text-center text-xs text-(--cyan)">
              Open your wallet to approve the signature — it may be waiting behind this window.
            </p>
          )}
        </form>
      </Modal>
    </>
  );
}
