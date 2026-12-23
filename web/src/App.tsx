import { BrowserRouter, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./auth";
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

export function AppRoutes() {
  return (
    <AuthProvider>
      <Header />
      <main className="page">
        <Routes>
          <Route path="/" element={<JobsPage />} />
          <Route path="/jobs/:id" element={<JobPage />} />
          <Route path="/companies/:slug" element={<CompanyPage />} />
          <Route path="/login" element={<LoginPage />} />
          <Route path="/signup" element={<SignUpPage />} />
          <Route path="/profile" element={<ProfilePage />} />
          <Route path="/applications" element={<ApplicationsPage />} />
          <Route path="/saved" element={<SavedPage />} />
          <Route path="/employer" element={<EmployerDashboard />} />
          <Route path="/employer/new" element={<PostJobPage />} />
          <Route path="/employer/jobs/:id" element={<ApplicantsPage />} />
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
