import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { money } from "../lib/format";
import { Badge, Card, ConfirmDialog, EmptyState, ErrorState, Field, Modal, PageHeader, Pagination, SearchInput, Select, Spinner, Thumb, Toggle, useToast } from "../components/ui";

const CATEGORIES = ["Shirts", "Tees", "Outerwear", "Formal", "Women", "Kids", "Ethnic", "Other"];

function ProductModal({ product, onClose }) {
  const toast = useToast();
  const editing = !!product?._id;
  const orgs = useApi("/admin/users", { role: "org", limit: 100 });
  const [f, setF] = useState(() => ({
    name: product?.name || "", brand: product?.brand || "", category: product?.category || "Shirts", type: product?.type || "",
    price: product?.price ? String(product.price) : "", color: product?.color || "#111111", tag: product?.tag || "",
    fullOutfit: !!product?.fullOutfit, status: product?.status || "active", org: product?.org?._id || "", imageUrl: "",
  }));
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(product?.image || "");
  const [error, setError] = useState("");
  useEffect(() => {
    if (!file) return undefined;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.type === "checkbox" ? e.target.checked : e.target.value }));
  const save = useAction((form) => api(editing ? `/admin/products/${product._id}` : "/admin/products", { method: editing ? "PUT" : "POST", form, timeout: 90000 }), {
    invalidate: ["/admin/products", "/admin/stats"],
    onSuccess: () => { toast(editing ? "Garment updated" : "Garment added"); onClose(); },
    onError: (err) => setError(err.message),
  });
  const unsplashOk = /^https:\/\/images\.unsplash\.com\//.test(f.imageUrl.trim());
  const ok = f.name.trim().length > 1 && (editing || file || unsplashOk);
  const submit = (e) => {
    e.preventDefault();
    if (!ok) return;
    const form = new FormData();
    for (const k of ["name", "brand", "category", "type", "color", "tag", "status"]) form.append(k, f[k] || (k === "type" ? "garment" : ""));
    form.append("price", f.price || "0");
    form.append("fullOutfit", String(f.fullOutfit));
    if (!editing && f.org) form.append("org", f.org);
    if (file) form.append("image", file);
    else if (!editing && unsplashOk) form.append("imageUrl", f.imageUrl.trim());
    save.mutate(form);
  };
  return (
    <Modal
      open size="max-w-2xl" title={editing ? "Edit garment" : "Add garment"} onClose={onClose}
      footer={<><button type="button" className="btn-light" onClick={onClose}>Cancel</button><button type="submit" form="product-form" className="btn-primary" disabled={!ok || save.isPending}>{save.isPending && <i className="fa-solid fa-circle-notch fa-spin" />}{editing ? "Save changes" : "Add garment"}</button></>}
    >
      <form id="product-form" onSubmit={submit} className="grid grid-cols-1 sm:grid-cols-[180px_1fr] gap-5">
        <div>
          <Thumb src={preview || (unsplashOk ? f.imageUrl : "")} className="w-full aspect-[4/5]" />
          <label className="btn-light w-full mt-2 cursor-pointer">
            <i className="fa-solid fa-upload" /> {preview ? "Replace photo" : "Upload photo"}
            <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => setFile(e.target.files?.[0] || null)} />
          </label>
          <p className="text-[10px] text-gray-400 mt-1.5">JPG, PNG or WebP, up to 6 MB. Front view, plain background.</p>
        </div>
        <div className="grid grid-cols-2 gap-4 content-start">
          {!editing && (
            <Field label="Belongs to" className="col-span-2" hint="Public demo garments are shown to guests.">
              <select className="input" value={f.org} onChange={set("org")}>
                <option value="">Public demo catalogue</option>
                {(orgs.data?.users || []).map((o) => <option key={o._id} value={o._id}>{o.orgName || o.name}</option>)}
              </select>
            </Field>
          )}
          <Field label="Name" className="col-span-2"><input className="input" value={f.name} onChange={set("name")} maxLength={80} required /></Field>
          <Field label="Category"><select className="input" value={f.category} onChange={set("category")}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
          <Field label="Type (for the AI)"><input className="input" value={f.type} onChange={set("type")} placeholder="shirt, kurta, saree…" maxLength={80} /></Field>
          <Field label="Brand"><input className="input" value={f.brand} onChange={set("brand")} maxLength={60} /></Field>
          <Field label="Price (₹)"><input className="input" type="number" min="0" value={f.price} onChange={set("price")} /></Field>
          <Field label="Tag"><input className="input" value={f.tag} onChange={set("tag")} maxLength={20} placeholder="New" /></Field>
          <Field label="Colour"><div className="flex gap-2"><input type="color" value={f.color} onChange={set("color")} className="h-9 w-12 rounded border border-gray-200" /><input className="input" value={f.color} onChange={set("color")} /></div></Field>
          <label className="col-span-2 flex items-center gap-2 text-xs text-gray-600"><input type="checkbox" checked={f.fullOutfit} onChange={set("fullOutfit")} /> Full outfit (dress, gown): replace the whole outfit</label>
          <label className="col-span-2 flex items-center gap-2 text-xs text-gray-600"><input type="checkbox" checked={f.status === "active"} onChange={(e) => setF((x) => ({ ...x, status: e.target.checked ? "active" : "hidden" }))} /> Visible to customers</label>
          {!editing && !file && (
            <Field label="…or an Unsplash image URL" className="col-span-2" error={f.imageUrl && !unsplashOk ? "Only https://images.unsplash.com/… links are accepted" : ""}>
              <input className="input" value={f.imageUrl} onChange={set("imageUrl")} placeholder="https://images.unsplash.com/photo-…" />
            </Field>
          )}
          {error && <p className="col-span-2 text-xs text-rose-500">{error}</p>}
        </div>
      </form>
    </Modal>
  );
}

export default function Products() {
  const toast = useToast();
  const [params, setParams] = useSearchParams();
  const owner = params.get("org") || "";
  const status = params.get("status") || "";
  const q = params.get("q") || "";
  const page = Number(params.get("page") || 1);
  const [editing, setEditing] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const set = (patch) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k);
    if (!("page" in patch)) next.delete("page");
    setParams(next, { replace: true });
  };
  const query = useApi("/admin/products", { org: owner, status, q, page, limit: 24 }, { keepPrevious: true });
  const toggle = useAction(({ id, status: s }) => { const form = new FormData(); form.append("status", s); return api(`/admin/products/${id}`, { method: "PUT", form }); }, {
    invalidate: ["/admin/products"],
    onSuccess: (out) => toast(out.product.status === "active" ? "Shown to customers" : "Hidden from customers"),
    onError: (err) => toast(err.message, "error"),
  });
  const remove = useAction((id) => api(`/admin/products/${id}`, { method: "DELETE" }), {
    invalidate: ["/admin/products", "/admin/stats"],
    onSuccess: () => { toast("Garment deleted"); setDeleting(null); },
    onError: (err) => toast(err.message, "error"),
  });

  return (
    <>
      <PageHeader title="Products" crumbs={[{ label: "Catalogue" }, { label: "Products" }]} actions={<button type="button" className="btn-primary" onClick={() => setEditing({})}><i className="fa-solid fa-plus" /> Add garment</button>} />
      <Card>
        <div className="flex flex-wrap gap-3 mb-5">
          <SearchInput value={q} onChange={(v) => set({ q: v })} placeholder="Search garments" />
          <Select value={owner === "public" ? "public" : owner ? "org" : ""} onChange={(v) => set({ org: v === "public" ? "public" : "" })} options={[["", "All owners"], ["public", "Public demo catalogue"], ...(owner && owner !== "public" ? [["org", "One organisation"]] : [])]} />
          <Select value={status} onChange={(v) => set({ status: v })} options={[["", "Visible + hidden"], ["active", "Visible"], ["hidden", "Hidden"]]} />
        </div>
        {query.isPending ? <Spinner /> : query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : !query.data.products.length ? (
          <EmptyState icon="fa-solid fa-shirt" title="No garments found" />
        ) : (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 2xl:grid-cols-6 gap-4">
              {query.data.products.map((p) => (
                <div key={p._id} className={`border border-gray-100 rounded-xl overflow-hidden flex flex-col ${p.status !== "active" ? "opacity-60" : ""}`}>
                  <div className="relative">
                    <Thumb src={p.image} alt={p.name} className="w-full aspect-[4/5] rounded-none" />
                    {p.tag && <span className="absolute top-2 left-2 bg-[#1e1f29] text-[#c8f169] text-[10px] font-bold px-2 py-0.5 rounded-full">{p.tag}</span>}
                  </div>
                  <div className="p-3 flex-1 flex flex-col gap-1">
                    <p className="text-xs font-bold text-gray-800 truncate" title={p.name}>{p.name}</p>
                    <p className="text-[11px] text-gray-400 truncate">{p.category}{p.price ? ` · ${money(p.price)}` : ""}</p>
                    <p className="text-[11px] truncate">{p.org ? <Link to={`/users/${p.org._id}`} className="text-blue-600 hover:underline">{p.org.orgName || p.org.name}</Link> : <Badge tone="dark">Public demo</Badge>}</p>
                    <div className="flex items-center justify-between mt-auto pt-2 border-t border-gray-50">
                      <Toggle checked={p.status === "active"} label="Visible" onChange={(v) => toggle.mutate({ id: p._id, status: v ? "active" : "hidden" })} />
                      <div className="flex gap-1">
                        <button type="button" className="p-1.5 text-gray-400 hover:text-blue-600" onClick={() => setEditing(p)} aria-label="Edit"><i className="fa-solid fa-pen text-xs" /></button>
                        <button type="button" className="p-1.5 text-gray-400 hover:text-rose-500" onClick={() => setDeleting(p)} aria-label="Delete"><i className="fa-solid fa-trash text-xs" /></button>
                      </div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <Pagination page={page} limit={query.data.limit} total={query.data.total} onPage={(p) => set({ page: String(p) })} />
          </>
        )}
      </Card>
      {editing && <ProductModal product={editing._id ? editing : null} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={!!deleting} title="Delete garment?" tone="danger" busy={remove.isPending} confirmLabel="Delete"
        message={<>“{deleting?.name}” is removed{deleting?.org ? ` from ${deleting.org.orgName || deleting.org.name}'s catalogue` : " from the public demo catalogue"}. This can’t be undone.</>}
        onConfirm={() => remove.mutate(deleting._id)} onClose={() => setDeleting(null)}
      />
    </>
  );
}
