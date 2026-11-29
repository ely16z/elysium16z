"use client";
import type { InputHTMLAttributes, ReactNode } from "react";

type Props = InputHTMLAttributes<HTMLInputElement> & {
  label?: string;
  error?: string | null;
  hint?: string;
  /** Rendered inside the field, before the text (e.g. "@" on a username). */
  prefix?: ReactNode;
  suffix?: ReactNode;
  /** Overrides `hint` styling for a positive confirmation (e.g. "available"). */
  success?: string | null;
};

export function Field({ label, error, hint, success, prefix, suffix, className = "", ...rest }: Props) {
  return (
    <label className="block">
      {label && <span className="mb-1.5 block text-xs font-medium tracking-wide text-(--ink-dim)">{label}</span>}
      <span className="relative block">
        {prefix && (
          <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-sm text-(--ink-dim)">
            {prefix}
          </span>
        )}
        <input
          className={
            `w-full rounded-xl border bg-[rgba(255,255,255,0.04)] py-2.5 pr-3.5 text-sm text-(--ink) ` +
            `${prefix ? "pl-7" : "pl-3.5"} ` +
            `placeholder:text-(--ink-faint) transition-colors focus:bg-[rgba(255,255,255,0.06)] ` +
            `${error ? "border-[rgba(253,164,175,0.5)]" : "border-(--glass-border) focus:border-[rgba(94,234,212,0.5)]"} ` +
            className
          }
          {...rest}
        />
        {suffix && <span className="absolute inset-y-0 right-3 flex items-center text-xs text-(--ink-dim)">{suffix}</span>}
      </span>
      {error ? (
        <span className="mt-1 block text-xs text-(--danger)">{error}</span>
      ) : success ? (
        <span className="mt-1 block text-xs text-(--ok)">{success}</span>
      ) : hint ? (
        <span className="mt-1 block text-xs text-(--ink-faint)">{hint}</span>
      ) : null}
    </label>
  );
}
