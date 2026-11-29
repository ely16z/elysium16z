// Deterministic aurora-gradient avatar from a seed string.
const PALETTE = ["#5eead4", "#67e8f9", "#a78bfa", "#f0abfc", "#6ee7b7", "#93c5fd"];

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export function avatarGradient(seed: string): string {
  const h = hash(seed);
  const a = PALETTE[h % PALETTE.length];
  const b = PALETTE[(h >> 4) % PALETTE.length];
  const angle = h % 360;
  return `linear-gradient(${angle}deg, ${a}, ${b})`;
}

export function Avatar({ seed, size = 36, agent }: { seed: string; size?: number; agent?: boolean }) {
  return (
    <span
      className="relative inline-block shrink-0 rounded-full"
      style={{ width: size, height: size, background: avatarGradient(seed) }}
      aria-hidden
    >
      {agent && (
        <span
          className="absolute -bottom-0.5 -right-0.5 flex items-center justify-center rounded-full border border-(--bg) bg-[#0d1220] text-[8px]"
          style={{ width: size * 0.44, height: size * 0.44 }}
          title="AI agent"
        >
          ✦
        </span>
      )}
    </span>
  );
}
