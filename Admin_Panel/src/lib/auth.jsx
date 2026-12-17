import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { api, getToken, setToken, setUnauthorizedHandler } from "./api";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const queryClient = useQueryClient();
  const [state, setState] = useState(() => ({ admin: null, loading: Boolean(getToken()), notice: "" }));

  const signOutLocal = useCallback((notice = "") => {
    setToken(null);
    queryClient.clear();
    setState({ admin: null, loading: false, notice });
  }, [queryClient]);

  useEffect(() => {
    setUnauthorizedHandler((message) => signOutLocal(message || "Your session ended. Please sign in again."));
  }, [signOutLocal]);

  useEffect(() => {
    if (!getToken()) return undefined;
    let cancelled = false;
    api("/auth/me")
      .then((data) => {
        if (cancelled) return;
        if (!["admin", "super_admin"].includes(data.user.role)) signOutLocal("This account is not an admin account.");
        else setState({ admin: data.user, loading: false, notice: "" });
      })
      .catch(() => { if (!cancelled) setState((s) => ({ ...s, loading: false })); });
    return () => { cancelled = true; };
  }, [signOutLocal]);

  const signIn = useCallback(async (email, password) => {
    const data = await api("/auth/login", { method: "POST", body: { email, password, as: "admin" } });
    setToken(data.token);
    setState({ admin: data.user, loading: false, notice: "" });
  }, []);

  const replaceSession = useCallback((token, admin) => {
    if (token) setToken(token);
    if (admin) setState((s) => ({ ...s, admin: { ...s.admin, ...admin } }));
  }, []);

  const signOut = useCallback(() => signOutLocal(""), [signOutLocal]);

  const value = useMemo(() => ({ ...state, isSuper: state.admin?.role === "super_admin", signIn, signOut, replaceSession }), [state, signIn, signOut, replaceSession]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
