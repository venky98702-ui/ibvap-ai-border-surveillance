import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { api, type MeResponse } from "../services/api";
import type { User } from "../types";

/** What each permission lets someone do, for "can't …" reasons on disabled controls. */
const PERMISSION_ACTIONS: Record<string, string> = {
  "alerts.ack": "acknowledge alerts",
  "alerts.broadcast": "broadcast alerts",
  "alerts.investigate": "start investigations on alerts",
  "alerts.resolve": "resolve alerts",
  "cameras.write": "add or change cameras",
  "evidence.download": "download evidence",
  "evidence.legal_hold": "place evidence on legal hold",
  "incidents.resolve": "close incidents",
  "incidents.update": "update incidents",
  "zones.write": "change virtual zones",
};

/**
 * Plain-language sign-in errors. Keycloak's own strings ("invalid_grant", HTTP codes) are not shown
 * as the message; recognised cases get what happened and what to do next.
 */
function signInMessage(status: number, code?: string, description?: string): string {
  const d = (description || "").toLowerCase();
  if (d.includes("disabled")) return "This account is disabled. Ask your administrator to re-enable it.";
  if (d.includes("not fully set up") || d.includes("required action")) return "This account needs setting up before it can sign in. Finish setup in Keycloak or ask your administrator.";
  if (status === 401 || code === "invalid_grant") return "Username or password is incorrect. Check both and try again.";
  if (status >= 500) return `The sign-in service had a problem (error ${status}). Try again in a minute; if it keeps happening, tell your administrator.`;
  return description ? `Sign-in failed: ${description}` : `Sign-in failed (error ${status}). Try again, or ask your administrator.`;
}

export const DEMO_USER: User = {
  id: "00000000-0000-4000-8000-000000000001",
  email: "operator@ibvap.demo",
  full_name: "Demo Operator",
  role: "OPERATOR",
  // The OPERATOR grant from the database (docs/architecture/roles-and-permissions.md), using its
  // authoritative names. Display only: demo has no server, and live sessions use GET /v1/me.
  permissions: [
    "alerts.ack", "alerts.broadcast", "alerts.create", "alerts.escalate", "alerts.investigate", "alerts.read", "alerts.resolve",
    "analytics.read", "cameras.control", "cameras.read", "evidence.read", "incidents.create", "incidents.note", "incidents.read",
    "incidents.update", "system.read", "tracks.read", "video.view", "zones.read",
  ],
  sites: ["00000000-0000-4000-8000-00000000a004"],
};

interface AuthContextType {
  user: User | null;
  loading: boolean;
  isDemo: boolean;
  signIn: (email: string, password: string) => Promise<{ error?: string }>;
  signUp: (email: string, password: string, name: string) => Promise<{ error?: string }>;
  signInWithGoogle: () => Promise<{ error?: string }>;
  signOut: () => Promise<void>;
  resetPassword: (email: string) => Promise<{ error?: string }>;
  enterDemo: () => void;
  refreshToken: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

const KEYCLOAK_BASE = import.meta.env.VITE_KEYCLOAK_URL || "http://localhost:8080";
const KEYCLOAK_REALM = import.meta.env.VITE_KEYCLOAK_REALM || "ibvap";
const KEYCLOAK_CLIENT_ID = import.meta.env.VITE_KEYCLOAK_CLIENT_ID || "ibvap-console";

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [isDemo, setIsDemo] = useState(() => localStorage.getItem("ibvap_mode") === "demo");

  // Restore session on mount
  useEffect(() => {
    async function initAuth() {
      const mode = localStorage.getItem("ibvap_mode");
      if (mode === "demo") {
        setUser(DEMO_USER);
        setIsDemo(true);
        setLoading(false);
        return;
      }

      const token = api.getToken();
      if (!token) {
        setLoading(false);
        return;
      }

      try {
        const me = await api.getMe();
        setUser({
          id: me.user.id,
          email: me.user.email,
          full_name: me.user.fullName,
          role: me.user.role,
          permissions: me.user.permissions,
          sites: me.user.sites,
        });
        setIsDemo(false);
      } catch (err) {
        console.warn("Session restore failed, clearing token:", err);
        api.setToken(null);
        setUser(null);
      } finally {
        setLoading(false);
      }
    }

    initAuth();
  }, []);

  const signIn = async (username: string, password: string) => {
    try {
      const tokenUrl = `${KEYCLOAK_BASE}/realms/${KEYCLOAK_REALM}/protocol/openid-connect/token`;
      const body = new URLSearchParams({
        grant_type: "password",
        client_id: KEYCLOAK_CLIENT_ID,
        username,
        password,
        scope: "openid profile email",
      });

      const res = await fetch(tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        return { error: signInMessage(res.status, data.error, data.error_description) };
      }

      const tokens = await res.json();
      api.setToken(tokens.access_token);
      localStorage.setItem("ibvap_mode", "live");
      setIsDemo(false);

      // Roles always come from the database (GET /v1/me), never from the token claims
      const me: MeResponse = await api.getMe();
      setUser({
        id: me.user.id,
        email: me.user.email,
        full_name: me.user.fullName,
        role: me.user.role,
        permissions: me.user.permissions,
        sites: me.user.sites,
      });

      return {};
    } catch (err: any) {
      // The token request never reached Keycloak (network, CORS, server down). Keep the detail for support.
      console.warn("Sign-in request failed:", err?.message);
      return { error: "Can't reach the sign-in service. Check your network connection; if it is fine, ask your administrator whether Keycloak is running." };
    }
  };

  const signUp = async (_email: string, _password: string, _name: string) => {
    return { error: "User registration is managed by system administrators in Keycloak." };
  };

  const signInWithGoogle = async () => {
    return { error: "Identity federation is handled via Keycloak identity brokering." };
  };

  const signOut = async () => {
    api.setToken(null);
    localStorage.removeItem("ibvap_mode");
    setUser(null);
    setIsDemo(false);
  };

  const resetPassword = async (_email: string) => {
    return { error: "Password resets are managed via Keycloak account recovery." };
  };

  const enterDemo = () => {
    api.setToken(null);
    localStorage.setItem("ibvap_mode", "demo");
    setUser(DEMO_USER);
    setIsDemo(true);
  };

  const refreshToken = async () => {
    if (isDemo || !user) return;
    try {
      const me = await api.getMe();
      setUser({
        id: me.user.id,
        email: me.user.email,
        full_name: me.user.fullName,
        role: me.user.role,
        permissions: me.user.permissions,
        sites: me.user.sites,
      });
    } catch (err) {
      console.warn("Failed to refresh user profile:", err);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        isDemo,
        signIn,
        signUp,
        signInWithGoogle,
        signOut,
        resetPassword,
        enterDemo,
        refreshToken,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}

/**
 * Permission check for UI affordances only; the API and database remain the authority.
 * Live mode: the permissions returned by GET /v1/me. Demo mode has no server, so the
 * demo session is unrestricted and every action stays available for the walkthrough.
 */
export function usePermission() {
  const { user, isDemo } = useAuth();
  const granted = new Set(user?.permissions ?? []);
  const can = (permission: string) => isDemo || granted.has(permission);
  /** Tooltip / description text for a control the role cannot use, or undefined when allowed. */
  const reason = (permission: string) => {
    if (can(permission)) return undefined;
    const role = user?.role ? user.role.charAt(0) + user.role.slice(1).toLowerCase() : "Your";
    const action = PERMISSION_ACTIONS[permission] ?? "do this";
    // Plain sentence first; the permission ID stays so an administrator knows exactly what to grant.
    return `${role === "Your" ? "Your role" : `The ${role} role`} can't ${action}. Ask an administrator to grant ${permission}.`;
  };
  return { can, reason };
}
