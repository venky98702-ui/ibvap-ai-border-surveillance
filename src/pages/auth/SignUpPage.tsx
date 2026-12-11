import { Link } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import AuthLayout from "./AuthLayout";
import { AdminNote, AuthHeader } from "./authUi";

/**
 * Self-registration is not offered: accounts are provisioned by an ADMIN in Keycloak,
 * and a new identity has no roles until one is assigned (docs/architecture/roles-and-permissions.md).
 * The route stays so old links land somewhere useful.
 */
export default function SignUpPage() {
  return (
    <AuthLayout>
      <AuthHeader title="Request an account" subtitle="IBVAP accounts are created by a platform administrator, not from this screen." />
      <AdminNote>
        Ask your administrator to provision you in Keycloak and assign a role (Operator, Commander, Analyst or Administrator) and the sites you cover. Until a role is assigned, a new account can sign in but do nothing.
      </AdminNote>
      <Link to="/login" className="btn btn-neutral w-full h-11 mt-6"><ArrowLeft size={15} aria-hidden />Back to sign in</Link>
    </AuthLayout>
  );
}
