// The night sky: fixed full-viewport layer with three drifting, blurred
// gradient ribbons behind an organic wave mask. Pure CSS motion; frozen
// entirely under prefers-reduced-motion.
export function AuroraBackground() {
  return (
    <div className="aurora-layer" aria-hidden>
      <div className="aurora-ribbon r1" />
      <div className="aurora-ribbon r2" />
      <div className="aurora-ribbon r3" />
      <svg
        className="absolute inset-x-0 bottom-0 w-full opacity-[0.05]"
        viewBox="0 0 1440 200"
        preserveAspectRatio="none"
        style={{ height: "26vh" }}
      >
        <path
          d="M0,120 C240,40 420,180 720,110 C1020,40 1200,160 1440,90 L1440,200 L0,200 Z"
          fill="url(#signet-wave)"
        />
        <defs>
          <linearGradient id="signet-wave" x1="0" x2="1">
            <stop offset="0" stopColor="#5eead4" />
            <stop offset="0.5" stopColor="#a78bfa" />
            <stop offset="1" stopColor="#f0abfc" />
          </linearGradient>
        </defs>
      </svg>
    </div>
  );
}
