"use client";
import type { ButtonHTMLAttributes } from "react";

type Props = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "ghost" | "danger";
  loading?: boolean;
};

const styles: Record<NonNullable<Props["variant"]>, string> = {
  primary:
    "font-semibold glow-cta " +
    "hover:brightness-110 active:brightness-95",
  ghost:
    "bg-(--glass) border border-(--glass-border) text-(--ink) hover:border-(--glass-border-bright) " +
    "hover:bg-(--glass-strong)",
  danger:
    "bg-[rgba(253,164,175,0.12)] border border-[rgba(253,164,175,0.35)] text-(--danger) " +
    "hover:bg-[rgba(253,164,175,0.2)]",
};

export function Button({ variant = "primary", loading, className = "", children, disabled, ...rest }: Props) {
  return (
    <button
      className={
        `inline-flex items-center justify-center gap-2 rounded-sm px-5 py-2.5 text-sm transition-all ` +
        `duration-200 disabled:opacity-45 disabled:cursor-not-allowed cursor-pointer ${styles[variant]} ${className}`
      }
      disabled={disabled || loading}
      {...rest}
    >
      {loading && (
        <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
      )}
      {children}
    </button>
  );
}
