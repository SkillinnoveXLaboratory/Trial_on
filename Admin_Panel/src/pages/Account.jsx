import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useApi } from "../lib/hooks";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { ROLE_LABEL, dateTime } from "../lib/format";
import { Avatar, Badge, Card, DetailList, Field, PageHeader, useToast } from "../components/ui";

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
          <VastKeyCard />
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

// Vast.ai API key: the server keeps it encrypted; this card only sees where it comes from and its last 4 characters.
function VastKeyCard() {
  const toast = useToast();
  const qc = useQueryClient();
  const { data, refetch } = useApi("/admin/gpu/key");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState("");
  const [blocked, setBlocked] = useState("");
  const valid = /^[A-Za-z0-9_-]{20,128}$/.test(key.trim());
  const done = () => { refetch(); qc.invalidateQueries({ queryKey: ["/admin/gpu/overview"] }); qc.invalidateQueries({ queryKey: ["/admin/gpu/credit"] }); };

  const save = async (force = false) => {
    setBusy("save");
    try {
      const out = await api("/admin/gpu/key", { method: "PUT", body: { key: key.trim(), force } });
      setKey(""); setBlocked("");
      toast(out.unchanged ? "That key is already in use" : `Vast key saved${out.credit != null ? ` · credit $${out.credit}` : ""}`);
      done();
    } catch (err) {
      if (err.code === "GPUS_ACTIVE") setBlocked(err.message); else toast(err.message, "error");
    } finally { setBusy(""); }
  };
  const useEnv = async () => {
    setBusy("env");
    try { await api("/admin/gpu/key", { method: "DELETE" }); toast("Now using the key from the server .env"); done(); }
    catch (err) { toast(err.message, "error"); } finally { setBusy(""); }
  };

  const source = data?.source;
  const status = !data ? null
    : data.broken ? <Badge tone="rose">Saved key can’t be read, enter it again</Badge>
    : source === "panel" ? <Badge tone="green">Set here · ends in {data.hint}</Badge>
    : source === "env" ? <Badge tone="blue">From server .env · ends in {data.hint}</Badge>
    : <Badge tone="amber">Not set</Badge>;

  return (
    <Card title="Vast.ai account" subtitle="The API key used to rent, start and destroy GPUs" actions={status}>
      <form onSubmit={(e) => { e.preventDefault(); save(false); }} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label={data?.set ? "New API key" : "API key"} hint="Vast → Account → Keys. Checked with Vast before saving." className="sm:col-span-2">
          <input className="input font-mono" type="password" autoComplete="off" spellCheck={false} placeholder={data?.set ? "•••• " + data.hint : "Paste the key"} value={key} onChange={(e) => { setKey(e.target.value); setBlocked(""); }} />
        </Field>
        {blocked && (
          <div className="sm:col-span-2 rounded-lg bg-amber-50 ring-1 ring-amber-200 p-3 text-sm text-amber-800">
            <p className="font-medium"><i className="fa-solid fa-triangle-exclamation" /> {blocked}</p>
            <button type="button" className="btn-light mt-2" disabled={busy === "save"} onClick={() => save(true)}>Switch anyway</button>
          </div>
        )}
        <div className="sm:col-span-2 flex flex-wrap gap-2">
          <button type="submit" className="btn-primary" disabled={!valid || !!busy}>{busy === "save" && <i className="fa-solid fa-circle-notch fa-spin" />}{data?.set ? "Change key" : "Save key"}</button>
          {source === "panel" && data?.envSet && <button type="button" className="btn-light" disabled={!!busy} onClick={useEnv}>Use the server .env key</button>}
          {source === "panel" && !data?.envSet && <button type="button" className="btn-light" disabled={!!busy} onClick={useEnv}>Remove key</button>}
        </div>
      </form>
    </Card>
  );
}
