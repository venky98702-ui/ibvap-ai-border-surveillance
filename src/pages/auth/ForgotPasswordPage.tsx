import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import AuthLayout from "./AuthLayout";
import { AdminNote, AuthHeader } from "./authUi";

/** Password recovery lives in Keycloak account management; the console cannot reset passwords. */
export default function ForgotPasswordPage() {
  return (
    <AuthLayout>
      <AuthHeader title="Reset your password" subtitle="Password recovery is handled by Keycloak, the platform's identity service." />
      <AdminNote>
        Use your organisation's Keycloak account page to reset your password, or ask your administrator to send a reset. For security, this console never handles password recovery itself.
      </AdminNote>
      <Link to="/login" className="btn btn-neutral w-full h-11 mt-6"><ArrowLeft size={15} aria-hidden />Back to sign in</Link>
    </AuthLayout>
  );
}
