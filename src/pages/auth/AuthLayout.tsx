import { BrandMark } from "../../components/ui";
import type { ReactNode } from "react";

interface Props {
  children: ReactNode;
}

// Product facts only (PRODUCT.md). No live-status claims: nothing is known before sign-in.
const FACTS = [
  "Person and vehicle detection on existing CCTV",
  "Virtual zones with explainable risk scoring",
  "Incidents with a chain-of-custody evidence trail",
  "No facial recognition or biometric identification",
];

/** Stylised sector map: concentric coverage rings, a perimeter line and two tracked contacts. */
function CoverageGraphic() {
  return (
    <svg viewBox="0 0 400 260" className="w-full h-auto" fill="none" aria-hidden>
      <defs>
        <radialGradient id="auth-sweep" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0%" stopColor="#2563eb" stopOpacity="0.1" />
          <stop offset="100%" stopColor="#2563eb" stopOpacity="0" />
        </radialGradient>
        <linearGradient id="auth-perimeter" x1="0" x2="1">
          <stop offset="0%" stopColor="#2563eb" stopOpacity="0" />
          <stop offset="50%" stopColor="#2563eb" stopOpacity="0.8" />
          <stop offset="100%" stopColor="#2563eb" stopOpacity="0" />
        </linearGradient>
      </defs>
      <circle cx="200" cy="130" r="120" fill="url(#auth-sweep)" />
      {[40, 80, 120].map(r => (
        <circle key={r} cx="200" cy="130" r={r} stroke="#2563eb" strokeOpacity="0.14" />
      ))}
      <line x1="80" y1="130" x2="320" y2="130" stroke="#2563eb" strokeOpacity="0.1" />
      <line x1="200" y1="10" x2="200" y2="250" stroke="#2563eb" strokeOpacity="0.1" />
      <path d="M10 175 C 90 150, 150 200, 220 170 S 340 140, 390 165" stroke="url(#auth-perimeter)" strokeWidth="1.5" strokeDasharray="4 4" />
      {/* Camera nodes */}
      {[[120, 168], [210, 172], [300, 152]].map(([x, y]) => (
        <g key={x}>
          <circle cx={x} cy={y} r="4" fill="#ffffff" stroke="#2563eb" strokeWidth="1.5" />
        </g>
      ))}
      {/* Contacts */}
      <g>
        <circle cx="248" cy="96" r="12" stroke="#ef4444" strokeOpacity="0.5" strokeDasharray="2 3" />
        <circle cx="248" cy="96" r="3.5" fill="#ef4444" />
        <rect x="262" y="82" width="68" height="18" rx="4" fill="#fef2f2" stroke="#ef4444" strokeOpacity="0.5" />
        <text x="270" y="94.5" fill="#b91c1c" fontSize="9" fontFamily="JetBrains Mono, monospace">P-021 · 94</text>
      </g>
      <g>
        <circle cx="150" cy="72" r="3" fill="#f59e0b" />
        <text x="158" y="75" fill="#a15c07" fontSize="9" fontFamily="JetBrains Mono, monospace">V-007</text>
      </g>
    </svg>
  );
}

export default function AuthLayout({ children }: Props) {
  return (
    <div className="min-h-screen flex" style={{ background: "var(--bg)" }}>
      {/* Product context, deliberately quieter than the form. */}
      <aside className="hidden lg:flex lg:w-[42%] max-w-[640px] flex-col justify-between p-10 xl:p-12 border-r border-slate-800" style={{ background: "var(--rail)" }}>
        <div className="flex items-center gap-3">
          <BrandMark size={40} />
          <div>
            <div className="text-title font-semibold text-slate-50 leading-tight">IBVAP</div>
            <div className="text-xs text-slate-400 leading-tight">Intelligent Border Video Analytics Platform</div>
          </div>
        </div>

        <div className="max-w-md">
          <div className="rounded-xl border border-slate-800 p-4 mb-8" style={{ background: "var(--surface)" }}>
            <CoverageGraphic />
          </div>
          <p className="text-title leading-relaxed text-slate-200">
            Decision support for border surveillance teams. AI detects, tracks and scores activity; operators decide what happens next.
          </p>
          <ul className="mt-5 space-y-2.5">
            {FACTS.map(f => (
              <li key={f} className="flex items-start gap-2.5 text-ui text-slate-400">
                <span aria-hidden className="mt-[7px] w-1 h-1 rounded-full bg-slate-500 shrink-0" />
                {f}
              </li>
            ))}
          </ul>
        </div>

        <p className="text-xs text-slate-500">Authorised personnel only. Sessions and evidence access are audited.</p>
      </aside>

      {/* Form */}
      <main className="flex-1 min-w-0 flex flex-col p-6 sm:p-10">
        <div className="lg:hidden flex items-center gap-2.5 mb-10">
          <BrandMark size={34} />
          <span className="text-sm font-semibold text-slate-50">IBVAP</span>
        </div>
        <div className="flex-1 flex items-center justify-center">
          <div className="w-full max-w-[380px] animate-fade-in">{children}</div>
        </div>
      </main>
    </div>
  );
}
