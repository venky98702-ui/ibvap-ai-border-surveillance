import { lazy, Suspense } from "react";
import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider, useAuth } from "./hooks/useAuth";
import Layout from "./components/Layout";
import LoginPage from "./pages/auth/LoginPage";
import CommandCenter from "./pages/CommandCenter";

/*
 * Route-level code splitting. The sign-in screen and the Command Center (the
 * landing page after sign-in) ship in the main bundle; every other page loads
 * on first visit. Recharts (~430 kB with its d3/redux deps) is only pulled in by
 * Analytics and System Health, so it no longer blocks the first paint.
 */
const SignUpPage = lazy(() => import("./pages/auth/SignUpPage"));
const ForgotPasswordPage = lazy(() => import("./pages/auth/ForgotPasswordPage"));
const LiveSurveillance = lazy(() => import("./pages/LiveSurveillance"));
const ThreatIntelligence = lazy(() => import("./pages/ThreatIntelligence"));
const Incidents = lazy(() => import("./pages/Incidents"));
const EvidenceVault = lazy(() => import("./pages/EvidenceVault"));
const CameraNetwork = lazy(() => import("./pages/CameraNetwork"));
const Analytics = lazy(() => import("./pages/Analytics"));
const VirtualZones = lazy(() => import("./pages/VirtualZones"));
const BorderMap = lazy(() => import("./pages/BorderMap"));
const SystemHealth = lazy(() => import("./pages/SystemHealth"));
const Settings = lazy(() => import("./pages/Settings"));
const WallView = lazy(() => import("./pages/WallView"));

function AuthPageLoading() {
  return (
    <div role="status" className="fixed inset-0 flex items-center justify-center text-ui text-slate-400" style={{ background: "var(--bg)" }}>
      Loading…
    </div>
  );
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();

  if (loading) {
    return (
      <div role="status" className="fixed inset-0 flex items-center justify-center" style={{ background: "var(--bg)" }}>
        <div className="flex items-center gap-3">
          <div aria-hidden className="w-9 h-9 rounded-lg flex items-center justify-center text-white text-xs font-bold bg-cyan-600 animate-pulse-cyan">IB</div>
          <span className="text-ui text-slate-400">Starting IBVAP…</span>
        </div>
      </div>
    );
  }

  if (!user) return <Navigate to="/login" replace />;
  return <>{children}</>;
}

function AppRoutes() {
  const { user } = useAuth();

  return (
    <Routes>
      {/* Auth routes */}
      <Route path="/login" element={user ? <Navigate to="/" replace /> : <LoginPage />} />
      <Route path="/signup" element={user ? <Navigate to="/" replace /> : <Suspense fallback={<AuthPageLoading />}><SignUpPage /></Suspense>} />
      <Route path="/forgot-password" element={<Suspense fallback={<AuthPageLoading />}><ForgotPasswordPage /></Suspense>} />

      {/* Protected dashboard routes */}
      <Route element={<ProtectedRoute><Layout /></ProtectedRoute>}>
        <Route path="/" element={<CommandCenter />} />
        <Route path="/surveillance" element={<LiveSurveillance />} />
        <Route path="/threat-intelligence" element={<ThreatIntelligence />} />
        <Route path="/incidents" element={<Incidents />} />
        <Route path="/evidence" element={<EvidenceVault />} />
        <Route path="/cameras" element={<CameraNetwork />} />
        <Route path="/analytics" element={<Analytics />} />
        <Route path="/zones" element={<VirtualZones />} />
        <Route path="/map" element={<BorderMap />} />
        <Route path="/health" element={<SystemHealth />} />
        <Route path="/settings" element={<Settings />} />
      </Route>

      {/* Wall view: read-only, full screen, outside the console shell */}
      <Route path="/wall" element={<ProtectedRoute><Suspense fallback={<AuthPageLoading />}><WallView /></Suspense></ProtectedRoute>} />

      {/* Catch-all */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </BrowserRouter>
  );
}
