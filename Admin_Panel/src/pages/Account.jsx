import { useState } from "react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { ROLE_LABEL, dateTime } from "../lib/format";
import { Avatar, Card, DetailList, Field, PageHeader, useToast } from "../components/ui";

export default function Account() {
  const { admin, replaceSession, signOut } = useAuth();
  const toast = useToast();
  const [name, setName] = useState(admin?.name || "");
  const [phone, setPhone] = useState(admin?.phone || "");
  const [cur, setCur] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState("");
  const strong = next.length >= 8 && /[a-z]/i.test(next) && /\d/.test(next);

  const saveProfile = async (e) => {
    e.preventDefault();
    setBusy("profile");
    try {
      const out = await api("/auth/me", { method: "PUT", body: { name: name.trim(), phone: phone.trim() } });
      replaceSession(null, out.user);
      toast("Profile saved");
    } catch (err) { toast(err.message, "error"); } finally { setBusy(""); }
  };
  const changePassword = async (e) => {
    e.preventDefault();
    setBusy("password");
    try {
      const out = await api("/auth/change-password", { method: "POST", body: { currentPassword: cur, newPassword: next } });
      replaceSession(out.token);
      setCur(""); setNext("");
      toast("Password changed. Other devices were signed out.");
    } catch (err) { toast(err.message, "error"); } finally { setBusy(""); }
  };
  const logoutAll = async () => {
    try { await api("/auth/logout-all", { method: "POST" }); } catch (err) { toast(err.message, "error"); }
    signOut();
  };

  return (
    <>
      <PageHeader title="My account" crumbs={[{ label: "System" }, { label: "My account" }]} />
      <div className="grid grid-cols-12 gap-6">
        <Card className="col-span-12 lg:col-span-4">
          <div className="flex items-center gap-3 mb-4">
            <Avatar name={admin?.name} size="w-12 h-12" dark />
            <div className="min-w-0"><p className="font-bold text-gray-800 truncate">{admin?.name}</p><p className="text-xs text-gray-400 truncate">{admin?.email}</p></div>
          </div>
          <DetailList items={[["Role", ROLE_LABEL[admin?.role]], ["Member since", dateTime(admin?.createdAt)]]} />
          <button type="button" className="btn-light w-full mt-4" onClick={logoutAll}><i className="fa-solid fa-laptop" /> Sign out of all devices</button>
        </Card>
        <div className="col-span-12 lg:col-span-8 space-y-6">
          <Card title="Profile">
            <form onSubmit={saveProfile} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Name"><input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} /></Field>
              <Field label="Phone"><input className="input" value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={20} /></Field>
              <div className="sm:col-span-2"><button type="submit" className="btn-primary" disabled={name.trim().length < 2 || busy === "profile"}>{busy === "profile" && <i className="fa-solid fa-circle-notch fa-spin" />}Save profile</button></div>
            </form>
          </Card>
          <Card title="Change password">
            <form onSubmit={changePassword} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Field label="Current password"><input className="input" type="password" autoComplete="current-password" value={cur} onChange={(e) => setCur(e.target.value)} /></Field>
              <Field label="New password" hint="8+ characters with letters and numbers" error={next && !strong ? "Too weak" : ""}><input className="input" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} /></Field>
              <div className="sm:col-span-2"><button type="submit" className="btn-primary" disabled={!cur || !strong || busy === "password"}>{busy === "password" && <i className="fa-solid fa-circle-notch fa-spin" />}Change password</button></div>
            </form>
          </Card>
        </div>
      </div>
    </>
  );
}
