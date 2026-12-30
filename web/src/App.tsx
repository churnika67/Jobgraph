import { ReactNode } from "react";
import { BrowserRouter, Navigate, Route, Routes, useLocation } from "react-router-dom";
import { AuthProvider, useSession } from "./auth";
import { Header } from "./components/Header";
import { Toasts } from "./components/Toasts";
import { JobsPage } from "./pages/JobsPage";
import { JobPage } from "./pages/JobPage";
import { CompanyPage } from "./pages/CompanyPage";
import { LoginPage, SignUpPage } from "./pages/AuthPages";
import { ProfilePage } from "./pages/ProfilePage";
import { ApplicationsPage } from "./pages/ApplicationsPage";
import { SavedPage } from "./pages/SavedPage";
import { ApplicantsPage, EmployerDashboard, PostJobPage } from "./pages/EmployerPages";

/** Everything except sign-in and sign-up needs an account: signed-out visitors go to sign-in, then back. */
function RequireAuth({ children }: { children: ReactNode }) {
  const { me, loading } = useSession();
  const loc = useLocation();
  if (loading) return <div className="boot" role="status">Loading your jobs…</div>;
  if (!me) {
    const next = loc.pathname + loc.search;
    return <Navigate to={next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`} replace />;
  }
  return <>{children}</>;
}
const gated = (el: ReactNode) => <RequireAuth>{el}</RequireAuth>;

export function AppRoutes() {
  return (
    <AuthProvider>
      <Header />
      <main className="page">
        <Routes>
          <Route path="/" element={gated(<JobsPage />)} />
          <Route path="/jobs/:id" element={gated(<JobPage />)} />
          <Route path="/companies/:slug" element={gated(<CompanyPage />)} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignUpPage />} />
          <Route path="/profile" element={gated(<ProfilePage />)} />
          <Route path="/applications" element={gated(<ApplicationsPage />)} />
          <Route path="/saved" element={gated(<SavedPage />)} />
          <Route path="/employer" element={gated(<EmployerDashboard />)} />
          <Route path="/employer/new" element={gated(<PostJobPage />)} />
          <Route path="/employer/jobs/:id" element={gated(<ApplicantsPage />)} />
          <Route path="*" element={<div className="narrow empty-state"><p>Page not found.</p></div>} />
        </Routes>
      </main>
      <Toasts />
    </AuthProvider>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}
