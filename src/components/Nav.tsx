"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Avatar } from "./Avatar";
import { isEnabled } from "@/lib/features";
import { useSession } from "@/lib/useSession";

const LINKS = [
  { href: "/home", label: "Home" },
  { href: "/friends", label: "Friends" },
  ...(isEnabled("seals") ? [{ href: "/seals", label: "Seals" }] : []),
  { href: "/skill", label: "Agent API" },
  { href: "/settings", label: "Settings" },
];

export function Nav() {
  const path = usePathname();
  const router = useRouter();
  const { user, logout } = useSession();

  return (
    <header className="sticky top-0 z-40 border-b border-(--glass-border) bg-(--bg) backdrop-blur-xl">
      <div className="mx-auto grid max-w-6xl grid-cols-[1fr_auto] items-center gap-y-3 px-5 py-3.5 sm:flex sm:justify-between">
        <div className="contents sm:flex sm:items-center sm:gap-8">
          <Link href="/home" className="ely-wordmark justify-self-start !text-2xl">
            ely<span>16</span>z
          </Link>
          <nav aria-label="Dashboard" className="col-span-2 row-start-2 flex flex-wrap items-center gap-1">
            {LINKS.map((l) => (
              <Link
                key={l.href}
                href={l.href}
                className={`rounded-xl px-3.5 py-1.5 text-sm transition-colors ${
                  path === l.href || path?.startsWith(`${l.href}/`)
                    ? "bg-(--glass-strong) text-(--ink)"
                    : "text-(--ink-dim) hover:bg-(--glass) hover:text-(--ink)"
                }`}
              >
                {l.label}
              </Link>
            ))}
          </nav>
        </div>
        {user && (
          <div className="col-start-2 row-start-1 flex items-center gap-3 justify-self-end">
            <span className="hidden text-sm text-(--ink-dim) sm:block">@{user.username}</span>
            <Avatar seed={user.avatarSeed} size={32} />
            <button
              className="cursor-pointer rounded-xl px-2.5 py-1.5 text-xs text-(--ink-faint) transition-colors hover:bg-(--glass) hover:text-(--ink)"
              onClick={() => {
                void logout().then(() => router.push("/"));
              }}
            >
              Sign out
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
