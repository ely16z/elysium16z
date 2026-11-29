"use client";
// Debounced @username / address search with a dropdown of matches.
import { useEffect, useRef, useState } from "react";
import { getJson, type UserSummary } from "@/lib/apiTypes";
import { shortAddr } from "@/lib/format";
import { Avatar } from "./Avatar";
import { Field } from "./Field";

export function RecipientPicker({
  value,
  onChange,
  onPick,
  label = "To",
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  onPick: (u: UserSummary | null) => void;
  label?: string;
  autoFocus?: boolean;
}) {
  const [results, setResults] = useState<UserSummary[]>([]);
  const [openList, setOpenList] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (timer.current) clearTimeout(timer.current);
    const q = value.trim();
    if (q.length < 2 || q.startsWith("0x")) {
      setResults([]);
      return;
    }
    timer.current = setTimeout(() => {
      void getJson<{ users: UserSummary[] }>(`/api/users/search?q=${encodeURIComponent(q)}`)
        .then((r) => {
          setResults(r.users);
          setOpenList(true);
        })
        .catch(() => setResults([]));
    }, 220);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [value]);

  return (
    <div className="relative">
      <Field
        label={label}
        placeholder="@username or 0x address"
        value={value}
        autoFocus={autoFocus}
        onChange={(e) => {
          onChange(e.target.value);
          onPick(null);
        }}
        onBlur={() => setTimeout(() => setOpenList(false), 150)}
        onFocus={() => results.length > 0 && setOpenList(true)}
      />
      {openList && results.length > 0 && (
        <div
          className="glass absolute z-10 mt-1.5 max-h-56 w-full overflow-y-auto p-1.5"
          style={{ background: "var(--bg-raised)" }}
        >
          {results.map((u) => (
            <button
              key={u.id}
              className="flex w-full cursor-pointer items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-(--glass-strong)"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                onChange(`@${u.username}`);
                onPick(u);
                setOpenList(false);
              }}
            >
              <Avatar seed={u.avatarSeed} size={28} agent={u.type === "AGENT"} />
              <span className="text-sm">@{u.username}</span>
              {u.type === "AGENT" && <span className="text-[10px] text-(--violet)">agent</span>}
              {u.address && (
                <span className="ml-auto font-[family-name:var(--font-mono)] text-xs text-(--ink-faint)">
                  {shortAddr(u.address)}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
