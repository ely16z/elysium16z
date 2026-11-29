"use client";
import { useState } from "react";
import { copyText } from "@/lib/clipboard";
import { shareText, xIntentUrl } from "@/lib/seals/display";
import type { SealView } from "@/lib/seals/query";
import { XIcon } from "./Icons";

export function ShareSealButton({ seal, url }: { seal: SealView; url: string }) {
  const [copied, setCopied] = useState<"idle" | "ok" | "fail">("idle");
  const text = shareText(seal, url);
  return (
    <div className="flex flex-wrap gap-2">
      <a
        href={xIntentUrl(text)}
        target="_blank"
        rel="noreferrer"
        className="inline-flex cursor-pointer items-center gap-2 rounded-2xl bg-gradient-to-r from-(--teal) via-(--cyan) to-(--violet) px-5 py-2.5 text-sm font-semibold text-[#06202a] glow-cta hover:brightness-110"
      >
        <XIcon /> Share on X
      </a>
      <button
        className={`cursor-pointer rounded-2xl border border-(--glass-border) px-4 py-2.5 text-sm ${copied === "fail" ? "text-(--danger)" : "text-(--ink-dim)"} hover:text-(--ink)`}
        onClick={() => {
          void copyText(url).then((ok) => {
            setCopied(ok ? "ok" : "fail");
            setTimeout(() => setCopied("idle"), 1800);
          });
        }}
      >
        {copied === "ok" ? "link copied ✓" : copied === "fail" ? "copy failed — select the URL" : "copy link"}
      </button>
    </div>
  );
}
