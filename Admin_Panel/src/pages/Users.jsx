import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { useAction, useApi } from "../lib/hooks";
import { ago, num, ROLE_LABEL } from "../lib/format";
import { Avatar, Badge, Card, ErrorState, Field, Modal, PageHeader, Pagination, SearchInput, Select, Spinner, Table, Tabs, useToast } from "../components/ui";
import CreditsModal, { Balance } from "../components/CreditsModal";

const PASSWORD_RULE = (p) => p.length >= 8 && /[a-z]/i.test(p) && /\d/.test(p);

export function UserFormModal({ open, onClose, user, onSaved }) {
  const { isSuper } = useAuth();
  const toast = useToast();
  const editing = !!user;
  const [f, setF] = useState(null);
  const [error, setError] = useState("");
  if (open && !f) {
    setF({ name: user?.name || "", email: user?.email || "", orgName: user?.orgName || "", phone: user?.phone || "", role: user?.role || "org", password: "", credits: "" });
  }
  const close = () => { setF(null); setError(""); onClose(); };
  const save = useAction(
    (body) => (editing ? api(`/admin/users/${user._id}`, { method: "PUT", body }) : api("/admin/users", { method: "POST", body })),
    {
      invalidate: ["/admin/users", "/admin/stats"],
      onSuccess: (out) => { toast(editing ? "User updated" : "User created"); onSaved?.(out.user); close(); },
      onError: (err) => setError(err.message),
    },
  );
  if (!open || !f) return null;
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const pwOk = editing ? !f.password || PASSWORD_RULE(f.password) : PASSWORD_RULE(f.password);
  const ok = f.name.trim().length > 1 && /\S+@\S+\.\S+/.test(f.email) && pwOk && (f.role !== "org" || f.orgName.trim().length > 1);
  const submit = (e) => {
    e.preventDefault();
    if (!ok) return;
    const body = { name: f.name.trim(), email: f.email.trim(), orgName: f.orgName.trim(), phone: f.phone.trim(), role: f.role };
    if (f.password) body.password = f.password;
    if (!editing && f.credits) body.credits = Number(f.credits);
    save.mutate(body);
  };
  return (
    <Modal
      open title={editing ? "Edit user" : "Add user"} onClose={close}
      footer={<><button type="button" className="btn-light" onClick={close}>Cancel</button><button type="submit" form="user-form" className="btn-primary" disabled={!ok || save.isPending}>{save.isPending && <i className="fa-solid fa-circle-notch fa-spin" />}{editing ? "Save changes" : "Create user"}</button></>}
    >
      <form id="user-form" onSubmit={submit} className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <Field label="Role">
          <select className="input" value={f.role} onChange={set("role")} disabled={editing && !isSuper && user?.role !== "org"}>
            <option value="org">Organisation</option>
            {isSuper && <option value="admin">Admin</option>}
            {isSuper && <option value="super_admin">Super Admin</option>}
          </select>
        </Field>
        <Field label="Full name"><input className="input" value={f.name} onChange={set("name")} maxLength={80} required /></Field>
        {f.role === "org" && <Field label="Organisation / shop name" className="sm:col-span-2"><input className="input" value={f.orgName} onChange={set("orgName")} maxLength={100} required /></Field>}
        <Field label="Email"><input className="input" type="email" value={f.email} onChange={set("email")} maxLength={120} required /></Field>
        <Field label="Phone"><input className="input" value={f.phone} onChange={set("phone")} maxLength={20} /></Field>
        <Field label={editing ? "New password (leave empty to keep)" : "Password"} hint="8+ characters with letters and numbers" error={f.password && !PASSWORD_RULE(f.password) ? "Too weak" : ""}>
          <input className="input" type="text" autoComplete="new-password" value={f.password} onChange={set("password")} />
        </Field>
        {!editing && f.role === "org" && <Field label="Starting credits" hint="Opening balance (optional)"><input className="input" type="number" min="0" value={f.credits} onChange={set("credits")} /></Field>}
        {error && <p className="sm:col-span-2 text-xs text-rose-500">{error}</p>}
      </form>
    </Modal>
  );
}

export default function Users() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const [adding, setAdding] = useState(false);
  const role = params.get("role") || "";
  const status = params.get("status") || "";
  const q = params.get("q") || "";
  const page = Number(params.get("page") || 1);
  const update = (patch) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
    if (!("page" in patch)) next.delete("page");
    setParams(next, { replace: true });
  };
  const query = useApi("/admin/users", { role, status, q, page, limit: 20 }, { keepPrevious: true });
  const [creditsFor, setCreditsFor] = useState(null);
  const creditsUser = query.data?.users.find((x) => x._id === creditsFor);

  const columns = [
    {
      key: "name", label: "User", render: (u) => (
        <div className="flex items-center gap-3 min-w-0">
          <Avatar name={u.orgName || u.name} dark={u.role !== "org"} />
          <div className="min-w-0">
            <p className="font-bold text-gray-800 truncate">{u.role === "org" ? u.orgName || u.name : u.name}</p>
            <p className="text-[11px] text-gray-400 truncate">{u.role === "org" ? `${u.name} · ` : ""}{u.email}</p>
          </div>
        </div>
      ),
    },
    { key: "role", label: "Role", render: (u) => <Badge tone={u.role === "org" ? "blue" : u.role === "super_admin" ? "dark" : "indigo"}>{ROLE_LABEL[u.role]}</Badge> },
    {
      key: "credits", label: "Balance", render: (u) => (u.role === "org" ? (
        <div className="flex items-center gap-2">
          <Balance user={u} />
          <button type="button" className="w-7 h-7 rounded-md text-gray-400 hover:text-blue-600 hover:bg-blue-50" title="Edit credits" onClick={(e) => { e.stopPropagation(); setCreditsFor(u._id); }}><i className="fa-solid fa-pen text-[11px]" /></button>
        </div>
      ) : <span className="text-gray-300">—</span>),
    },
    { key: "products", label: "Garments", render: (u) => (u.role === "org" ? num(u.products) : "—") },
    { key: "status", label: "Status", render: (u) => <Badge status={u.status} /> },
    { key: "lastLoginAt", label: "Last sign in", render: (u) => ago(u.lastLoginAt) },
    { key: "go", label: "", className: "text-right", render: () => <i className="fa-solid fa-chevron-right text-gray-300" /> },
  ];

  return (
    <>
      <PageHeader title="Users" crumbs={[{ label: "Operations" }, { label: "Users" }]} actions={<button type="button" className="btn-primary" onClick={() => setAdding(true)}><i className="fa-solid fa-plus" /> Add user</button>} />
      <Card>
        <Tabs value={role} onChange={(v) => update({ role: v })} tabs={[["", "All"], ["org", "Organisations"], ["admin", "Admins"], ["super_admin", "Super admins"]]} />
        <div className="flex flex-wrap gap-3 mb-4">
          <SearchInput value={q} onChange={(v) => update({ q: v })} placeholder="Search name, shop, email, phone" className="w-full sm:w-80" />
          <Select value={status} onChange={(v) => update({ status: v })} options={[["", "Any status"], ["active", "Active"], ["suspended", "Suspended"]]} />
        </div>
        {query.isPending ? <Spinner /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : (
          <>
            <Table columns={columns} rows={query.data.users} onRowClick={(u) => navigate(`/users/${u._id}`)} />
            <Pagination page={page} limit={query.data.limit} total={query.data.total} onPage={(p) => update({ page: String(p) })} />
          </>
        )}
      </Card>
      <UserFormModal open={adding} onClose={() => setAdding(false)} onSaved={(u) => navigate(`/users/${u._id}`)} />
      {creditsUser && <CreditsModal open onClose={() => setCreditsFor(null)} user={creditsUser} />}
    </>
  );
}
