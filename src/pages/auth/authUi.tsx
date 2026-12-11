import type { InputHTMLAttributes, ReactNode } from "react";
import { Info } from "lucide-react";

/** Heading block shared by every auth screen. */
export function AuthHeader({ title, subtitle }: { title: string; subtitle: string }) {
  return (
    <div className="mb-8">
      <h1 className="text-2xl leading-8 font-semibold tracking-tight text-slate-50 mb-2">{title}</h1>
      <p className="text-sm text-slate-400 leading-relaxed">{subtitle}</p>
    </div>
  );
}

export function AuthError({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="mb-5 px-3.5 py-2.5 rounded-lg border border-dashed text-ui text-sys-fault"
      style={{ borderColor: "var(--fault-border)", background: "var(--fault-tint)" }}
    >
      {children}
    </div>
  );
}

export function AuthField({ label, ...input }: { label: string } & InputHTMLAttributes<HTMLInputElement>) {
  return (
    <label className="block">
      <span className="field-label">{label}</span>
      <input {...input} className="field h-11 text-sm" />
    </label>
  );
}

/** States plainly who owns accounts and recovery (Keycloak, via an administrator). */
export function AdminNote({ children }: { children: ReactNode }) {
  return (
    <div className="flex gap-3 rounded-lg border border-slate-800 px-3.5 py-3 text-ui text-slate-300" style={{ background: "var(--rail)" }}>
      <Info size={16} strokeWidth={1.75} className="mt-0.5 shrink-0 text-slate-400" aria-hidden />
      <div>{children}</div>
    </div>
  );
}

export function PrimarySubmit({ loading, idle, busy }: { loading: boolean; idle: string; busy: string }) {
  return (
    <button type="submit" disabled={loading} className="btn btn-primary w-full h-11 text-sm font-semibold">
      {loading && <span aria-hidden className="w-3.5 h-3.5 rounded-full border-2 border-white/40 border-t-white animate-progress-spin" />}
      {loading ? busy : idle}
    </button>
  );
}
