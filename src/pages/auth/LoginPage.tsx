import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { MonitorPlay } from "lucide-react";
import { useAuth } from "../../hooks/useAuth";
import AuthLayout from "./AuthLayout";
import { AdminNote, AuthError, AuthField, AuthHeader, PrimarySubmit } from "./authUi";

export default function LoginPage() {
  const { signIn, enterDemo } = useAuth();
  const nav = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    const result = await signIn(username, password);
    setLoading(false);
    if (result.error) setError(result.error);
    else nav("/");
  };

  const handleDemo = () => {
    enterDemo();
    nav("/");
  };

  return (
    <AuthLayout>
      <AuthHeader title="Sign in to IBVAP" subtitle="Use your organisation account. Your role and site access come from the platform, not from this device." />

      {error && <AuthError>{error}</AuthError>}

      <form onSubmit={handleSubmit} className="space-y-4" aria-describedby={error ? undefined : "auth-admin-note"}>
        <AuthField label="Username or email" type="text" autoComplete="username" value={username} onChange={e => setUsername(e.target.value)} required aria-invalid={error ? true : undefined} />
        <AuthField label="Password" type="password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} required aria-invalid={error ? true : undefined} />
        <PrimarySubmit loading={loading} idle="Sign in" busy="Signing in…" />
      </form>

      <div id="auth-admin-note" className="mt-4">
        <AdminNote>
          Accounts, password resets and role changes are handled by your administrator in Keycloak. This console cannot create or recover accounts.
        </AdminNote>
      </div>

      <div className="mt-8 pt-6 border-t border-slate-800">
        <button type="button" onClick={handleDemo} className="btn btn-ghost w-full h-11 justify-start gap-3 border-dashed! border-slate-700! hover:border-slate-500!">
          <MonitorPlay size={18} strokeWidth={1.75} className="text-slate-300" aria-hidden />
          <span className="text-left">
            <span className="block text-ui font-medium text-slate-100">Explore demo mode</span>
          </span>
          <span className="ml-auto text-xs text-slate-400 font-normal">Simulated data · no account</span>
        </button>
      </div>
    </AuthLayout>
  );
}
