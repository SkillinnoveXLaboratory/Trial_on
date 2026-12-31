import { Navigate, Route, Routes } from "react-router-dom";
import { useAuth } from "./lib/auth";
import Layout from "./components/Layout";
import { Spinner } from "./components/ui";
import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";
import Users from "./pages/Users";
import UserDetail from "./pages/UserDetail";
import CreditRequests from "./pages/CreditRequests";
import Transactions from "./pages/Transactions";
import Payments from "./pages/Payments";
import Products from "./pages/Products";
import Jobs from "./pages/Jobs";
import Gpu from "./pages/Gpu";
import Settings from "./pages/Settings";
import Audit from "./pages/Audit";
import Account from "./pages/Account";

export default function App() {
  const { admin, loading } = useAuth();
  if (loading) return <div className="min-h-screen flex items-center justify-center"><Spinner label="Checking your session…" /></div>;
  if (!admin) return <Login />;
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Dashboard />} />
        <Route path="users" element={<Users />} />
        <Route path="users/:id" element={<UserDetail />} />
        <Route path="credit-requests" element={<CreditRequests />} />
        <Route path="transactions" element={<Transactions />} />
        <Route path="payments" element={<Payments />} />
        <Route path="products" element={<Products />} />
        <Route path="jobs" element={<Jobs />} />
        <Route path="gpu" element={<Gpu />} />
        <Route path="settings" element={<Settings />} />
        <Route path="audit" element={<Audit />} />
        <Route path="account" element={<Account />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
