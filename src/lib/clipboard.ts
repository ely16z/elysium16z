"use client";

/**
 * Copy text to the clipboard, reporting whether it actually worked.
 *
 * `navigator.clipboard` rejects in plenty of ordinary situations — an insecure
 * context, a denied permission, an embedded/sandboxed view — and an unhandled
 * rejection there leaves the user with a button that silently does nothing.
 * Falls back to the legacy selection path before giving up.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "-1000px";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}
