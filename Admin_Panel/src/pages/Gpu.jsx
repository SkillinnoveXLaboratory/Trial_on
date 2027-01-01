import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { ago, duration, num, usd } from "../lib/format";
import { Badge, Card, ConfirmDialog, EmptyState, ErrorState, Field, MiniStat, Modal, Notice, PageHeader, Spinner, Table, Toggle, useToast } from "../components/ui";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const POWER = [
  ["auto", "Auto", "fa-wand-magic-sparkles", "Starts a GPU for each customer who opens live try-on, up to the number of GPUs below, and stops them after the idle time. Inside the schedule all of them stay on."],
  ["on", "Always on", "fa-power-off", "Keeps every GPU in the pool running now, even with no customers. Costs money every hour for each GPU."],
  ["off", "Off", "fa-moon", "Stops every GPU. Try-on is unavailable in the app until you switch it back on."],
];
const STATE_TEXT = {
  ready: "Ready", busy: "Busy", starting: "Starting", off: "Stopped", offline: "Offline", destroyed: "Destroyed",
};

function StatusHero({ data }) {
  const s = data.status;
  const dot = { ready: "bg-emerald-500", busy: "bg-ink", starting: "bg-amber-500", off: "bg-ink-faint", switched_off: "bg-rose-500", unavailable: "bg-ink-faint" }[s.state] || "bg-ink-faint";
  const label = { ready: "Live try-on ready", busy: "Every GPU has a customer", starting: "GPU starting", off: "GPU sleeping", switched_off: "Switched off", unavailable: "Not set up" }[s.state] || s.state;
  const running = data.servers.filter((x) => ["running", "loading"].includes(x.vastStatus) && x.intendedStatus !== "stopped");
  const burn = running.reduce((sum, x) => sum + (x.pricePerHour || 0), 0);
  const live = data.servers.filter((x) => x.live).length;
  const credit = data.credit;
  const creditText = !credit ? "…" : credit.credit != null ? usd(credit.credit, 2) : "—";
  return (
    <div className="col-span-12 xl:col-span-7 card">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p className="card-label">WearAct GPU pool</p>
          <p className="text-[24px] font-semibold text-ink tracking-[-0.02em] mt-1 flex items-center gap-2.5">
            <span className={`w-2.5 h-2.5 rounded-full ${dot} ${s.state === "starting" ? "pulse-dot" : ""}`} />{label}
          </p>
          <p className="text-[13px] text-ink-muted mt-1">
            {s.state === "starting" ? `About ${duration(s.etaSeconds)} until ready · ` : ""}
            {s.state === "busy" && s.etaSeconds ? `Next GPU frees up in about ${duration(s.etaSeconds)} · ` : ""}
            {s.queue ? `${s.queue} customer${s.queue > 1 ? "s" : ""} waiting` : "No one waiting"}
          </p>
        </div>
        <div className="icon-tile w-14 h-14 text-ink flex-shrink-0"><i className="fa-solid fa-microchip text-xl" /></div>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 mt-5">
        {[
          ["Vast.ai credit", creditText, credit?.hoursLeft != null ? `about ${credit.hoursLeft} h left` : ""],
          ["GPUs", num(data.servers.length)],
          ["Running", num(running.length)],
          ["Customers live", num(live)],
          ["Cost now", `${usd(burn, 2)}/h`],
          ["Last check", ago(data.manager.lastTickAt)],
        ].map(([k, v, sub]) => (
          <div key={k} className="rounded-lg bg-gray-50 px-3 py-2.5"><p className="text-[11px] text-ink-muted">{k}</p><p className="text-[15px] font-semibold text-ink mt-0.5 truncate">{v}</p>{sub ? <p className="text-[10.5px] text-ink-faint truncate">{sub}</p> : null}</div>
        ))}
      </div>
      {data.manager.lastError && (
        <p className="text-[12px] text-rose-600 mt-3"><i className="fa-solid fa-triangle-exclamation" /> {data.manager.lastError}</p>
      )}
    </div>
  );
}

// GPU pool size: one live customer per GPU. "Add GPU" rents one more straight away (the cheapest inside the
// auto-rent rules, or the best available one when nothing matches); minus lowers the number to keep.
function PoolCard({ gpu, servers, canRent, renting }) {
  const toast = useToast();
  const size = gpu.poolSize || 1;
  const inv = ["/admin/gpu/overview", "/gpu/status", "/admin/stats"];
  const add = useAction(() => api("/admin/gpu/add", { method: "POST", timeout: 90000 }), {
    invalidate: inv,
    onSuccess: (out) => toast(out.fallback
      ? `Nothing matched your rules, so the best available GPU was added: ${out.server.gpuName} at ${usd(out.server.pricePerHour, 2)}/h. It sets itself up (about 10–20 min).`
      : `GPU added: ${out.server.gpuName} at ${usd(out.server.pricePerHour, 2)}/h. It sets itself up (about 10–20 min).`),
    onError: (err) => toast(err.message, "error"),
  });
  const setSize = useAction((n) => api("/admin/settings", { method: "PUT", body: { gpu: { poolSize: n } } }), {
    invalidate: inv,
    onSuccess: (_o, n) => toast(`Pool size ${n}. Idle GPUs above it are stopped.`),
    onError: (err) => toast(err.message, "error"),
  });
  const active = servers.filter((s) => s.enabled).length;
  const live = servers.filter((s) => s.live).length;
  const ready = servers.filter((s) => s.state === "ready" && !s.live).length;
  const starting = servers.filter((s) => s.state === "starting").length;
  const busy = add.isPending || renting;
  const off = gpu.power === "off";
  const lo = gpu.minPricePerHour ?? 0;
  const hi = gpu.maxPricePerHour;
  return (
    <div className="col-span-12 card">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-5">
        <div className="min-w-0">
          <h2 className="card-title">GPUs for live try-on</h2>
          <p className="text-[12px] text-ink-muted mt-1 max-w-2xl leading-relaxed">
            Each GPU serves one customer at a time at full speed (about 20–25 FPS, every frame enhanced). Add GPUs to serve more shops at the same time, up to 10.
            New GPUs follow your auto-rent rules ({(gpu.gpuNames || []).join(", ") || "any GPU"}, {usd(lo, 2)}–{usd(hi, 2)}/h); if none is free, the best available one up to {usd(gpu.fallbackMaxPrice || 1, 2)}/h is added.
          </p>
        </div>
        <div className="flex items-center gap-3 flex-shrink-0">
          <div className="flex items-center h-10 rounded-lg border border-line-strong bg-white shadow-card">
            <button type="button" className="w-10 h-full flex items-center justify-center text-ink-muted hover:text-ink disabled:opacity-40" aria-label="One GPU fewer" disabled={size <= 1 || setSize.isPending} onClick={() => setSize.mutate(size - 1)}><i className="fa-solid fa-minus text-[11px]" /></button>
            <div className="px-3 text-center border-x border-line min-w-[84px]"><p className="text-[18px] font-semibold text-ink leading-none">{size}</p><p className="text-[10px] text-ink-muted mt-0.5">GPU{size === 1 ? "" : "s"} max</p></div>
            <button type="button" className="w-10 h-full flex items-center justify-center text-ink-muted hover:text-ink disabled:opacity-40" aria-label="Allow one GPU more" disabled={size >= 10 || setSize.isPending} onClick={() => setSize.mutate(size + 1)}><i className="fa-solid fa-plus text-[11px]" /></button>
          </div>
          <button type="button" className="btn-primary h-10 px-4" disabled={!canRent || off || busy || active >= 10}
            title={!canRent ? "Add the Vast key in My account (and WORKER_TOKEN on the server) first" : off ? "Choose Auto or Always on first" : active >= 10 ? "10 GPUs is the maximum" : ""}
            onClick={() => add.mutate()}>
            <i className={`fa-solid ${busy ? "fa-circle-notch fa-spin" : "fa-plus"} text-[11px]`} /> {busy ? "Adding GPU…" : "Add GPU"}
          </button>
        </div>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mt-5">
        {[["In the pool", active], ["Free now", ready], ["Customer live", live], ["Setting up", starting]].map(([k, v]) => (
          <div key={k} className="rounded-lg bg-gray-50 px-3 py-2.5"><p className="text-[11px] text-ink-muted">{k}</p><p className="text-[15px] font-semibold text-ink mt-0.5">{num(v)}</p></div>
        ))}
      </div>
      {off && <p className="text-[12px] text-amber-700 mt-3"><i className="fa-solid fa-circle-info" /> Live try-on is switched off. Choose Auto or Always on above to add GPUs.</p>}
    </div>
  );
}

function PowerCard({ gpu }) {
  const toast = useToast();
  const power = useAction((p) => api("/admin/gpu/power", { method: "POST", body: { power: p } }), {
    invalidate: ["/admin/gpu/overview", "/gpu/status", "/admin/stats"],
    onSuccess: (out) => toast(out.power === "off" ? "All GPUs are being stopped" : out.power === "on" ? "Starting a GPU now" : "Auto mode on"),
    onError: (err) => toast(err.message, "error"),
  });
  const current = power.isPending ? power.variables : gpu.power;
  return (
    <div className="col-span-12 xl:col-span-5 card">
      <div className="flex items-center justify-between mb-1">
        <h2 className="card-title">Working hours switch</h2>
        {power.isPending && <i className="fa-solid fa-circle-notch fa-spin text-gray-400" />}
      </div>
      <p className="text-xs text-gray-400 mb-4">The master switch for live try-on.</p>
      <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="GPU power">
        {POWER.map(([id, label, icon]) => (
          <button
            key={id} type="button" role="radio" aria-checked={current === id} disabled={power.isPending}
            onClick={() => current !== id && power.mutate(id)}
            className={`rounded-xl border px-3 py-3 text-left transition-colors ${current === id ? (id === "off" ? "border-rose-400 ring-1 ring-rose-400 bg-rose-50/40" : "border-ink ring-1 ring-ink bg-white") : "border-gray-200 hover:bg-slate-50"}`}
          >
            <i className={`fa-solid ${icon} ${current === id ? (id === "off" ? "text-rose-600" : "text-ink") : "text-gray-400"}`} />
            <p className="text-xs font-bold text-gray-800 mt-1.5">{label}</p>
          </button>
        ))}
      </div>
      <p className="text-[11px] text-gray-500 mt-3 leading-relaxed">{POWER.find((p) => p[0] === current)?.[3]}</p>
    </div>
  );
}

function AutoCard({ gpu }) {
  const toast = useToast();
  const [f, setF] = useState(null);
  // Reset the form only when the saved values change (the overview refetches every 10 s).
  const sig = JSON.stringify({ autoStart: gpu.autoStart, idleMinutes: gpu.idleMinutes, schedule: gpu.schedule });
  useEffect(() => {
    const g = JSON.parse(sig);
    setF({ autoStart: g.autoStart, idleMinutes: String(g.idleMinutes), schedule: { ...g.schedule, days: [...(g.schedule?.days || [])] } });
  }, [sig]);
  const save = useAction((body) => api("/admin/settings", { method: "PUT", body: { gpu: body } }), {
    invalidate: ["/admin/gpu/overview", "/admin/settings"],
    onSuccess: () => toast("GPU timing saved"),
    onError: (err) => toast(err.message, "error"),
  });
  if (!f) return null;
  const sch = f.schedule;
  const setSch = (patch) => setF((x) => ({ ...x, schedule: { ...x.schedule, ...patch } }));
  const idle = parseInt(f.idleMinutes, 10);
  const lead = parseInt(sch.leadMinutes ?? 20, 10);
  const leadOk = lead >= 0 && lead <= 90;
  const dirty = f.autoStart !== gpu.autoStart || idle !== gpu.idleMinutes || JSON.stringify(sch) !== JSON.stringify({ ...gpu.schedule, days: [...(gpu.schedule?.days || [])] });
  return (
    <Card title="Auto start & stop" className="col-span-12 lg:col-span-6" actions={<button type="button" className="btn-primary" disabled={!dirty || !(idle >= 1 && idle <= 240) || !leadOk || save.isPending} onClick={() => save.mutate({ autoStart: f.autoStart, idleMinutes: idle, schedule: { enabled: sch.enabled, days: sch.days, start: sch.start, end: sch.end, timezone: sch.timezone, rentAndDestroy: !!sch.rentAndDestroy, leadMinutes: lead } })}>{save.isPending && <i className="fa-solid fa-circle-notch fa-spin" />}Save</button>}>
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div><p className="text-xs font-bold text-gray-700">Start automatically on a request</p><p className="text-[11px] text-gray-400">A live try-on shows “Starting the GPU…” while it boots (about 3 min; a newly rented GPU about 15 min).</p></div>
          <Toggle checked={f.autoStart} onChange={(v) => setF((x) => ({ ...x, autoStart: v }))} label="Auto start" />
        </div>
        <Field label="Stop after no requests for (minutes)" hint="2 minutes saves the most money. Each restart takes about 3 minutes.">
          <input className="input w-32" type="number" min="1" max="240" value={f.idleMinutes} onChange={(e) => setF((x) => ({ ...x, idleMinutes: e.target.value }))} />
        </Field>
        <div className="border-t border-gray-100 pt-4">
          <div className="flex items-center justify-between gap-4 mb-3">
            <div><p className="text-xs font-bold text-gray-700">Shop hours schedule</p><p className="text-[11px] text-gray-400">In Auto mode, keep a GPU on during these hours so customers never wait.</p></div>
            <Toggle checked={!!sch.enabled} onChange={(v) => setSch({ enabled: v })} label="Schedule" />
          </div>
          <div className={`space-y-3 ${sch.enabled ? "" : "opacity-50 pointer-events-none"}`}>
            <div className="flex flex-wrap gap-1.5">
              {DAYS.map((d, i) => {
                const on = sch.days.includes(i);
                return <button key={d} type="button" onClick={() => setSch({ days: on ? sch.days.filter((x) => x !== i) : [...sch.days, i].sort() })} className={`w-11 py-1.5 rounded-lg text-xs font-bold border ${on ? "bg-blue-600 border-blue-600 text-white" : "bg-white border-gray-200 text-gray-500"}`}>{d}</button>;
              })}
            </div>
            <div className="grid grid-cols-3 gap-3">
              <Field label="Opens"><input className="input" type="time" value={sch.start} onChange={(e) => setSch({ start: e.target.value })} /></Field>
              <Field label="Closes"><input className="input" type="time" value={sch.end} onChange={(e) => setSch({ end: e.target.value })} /></Field>
              <Field label="Time zone"><input className="input" value={sch.timezone} onChange={(e) => setSch({ timezone: e.target.value })} /></Field>
            </div>
            <div className="rounded-xl border border-line p-3.5 space-y-3">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <p className="text-xs font-bold text-gray-700">Rent at opening, destroy at closing</p>
                  <p className="text-[11px] text-gray-400 leading-relaxed">Rents the GPUs (“GPUs max” above, your GPU tier) before the shop opens and destroys them after it closes, once no customer is streaming. Nothing is billed overnight. Needs the switch on Auto.</p>
                </div>
                <Toggle checked={!!sch.rentAndDestroy} onChange={(v) => setSch({ rentAndDestroy: v })} label="Rent and destroy" />
              </div>
              {sch.rentAndDestroy && (
                <Field label="Rent early by (minutes)" hint="A new GPU needs about 15–20 minutes to set up, so 20 means it is ready when the shop opens." error={leadOk ? "" : "Between 0 and 90"}>
                  <input className="input w-32" type="number" min="0" max="90" value={sch.leadMinutes ?? 20} onChange={(e) => setSch({ leadMinutes: e.target.value })} />
                </Field>
              )}
            </div>
          </div>
        </div>
      </div>
    </Card>
  );
}

const STEPS = [
  [2, "Best quality", "2 steps · about 17–19 FPS"],
  [1, "Fastest", "1 step + FP8 · about 20–25 FPS · recommended"],
];

const VIA = [
  ["auto", "Auto", "WebRTC if the VPS relay is set up, else Cloudflare, else our server"],
  ["webrtc", "WebRTC", "H.264 video through the VPS relay: smoothest; falls back if it fails"],
  ["relay", "Our server", "Always through our VPS: reliable, uses its bandwidth"],
  ["tunnel", "Cloudflare only", "Direct and fastest, fails when Cloudflare blocks"],
];

function SpeedCard({ gpu }) {
  const toast = useToast();
  const save = useAction((n) => api("/admin/settings", { method: "PUT", body: { gpu: { denoiseSteps: n } } }), {
    invalidate: ["/admin/gpu/overview", "/admin/settings"],
    onSuccess: () => toast("Saved. Running GPUs switch by themselves when nobody is streaming (model reload about 2–3 min)."),
    onError: (err) => toast(err.message, "error"),
  });
  const current = save.isPending ? save.variables : (gpu.denoiseSteps === 1 ? 1 : 2);
  const saveVia = useAction((v) => api("/admin/settings", { method: "PUT", body: { gpu: { streamVia: v } } }), { invalidate: ["/admin/gpu/overview", "/admin/settings"], onSuccess: () => toast("Video route saved (applies to new sessions)"), onError: (err) => toast(err.message, "error") });
  const via = saveVia.isPending ? saveVia.variables : (gpu.streamVia || "auto");
  return (
    <Card title="Live speed vs quality" className="col-span-12 lg:col-span-6">
      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Generation steps">
        {STEPS.map(([n, label, hint]) => (
          <button key={n} type="button" role="radio" aria-checked={current === n} disabled={save.isPending} onClick={() => current !== n && save.mutate(n)}
            className={`rounded-xl border px-3 py-3 text-left ${current === n ? "border-ink ring-1 ring-ink bg-white" : "border-gray-200 hover:bg-slate-50"}`}>
            <p className="text-xs font-bold text-gray-800">{label}</p>
            <p className="text-[11px] text-gray-500 mt-0.5">{hint}</p>
          </button>
        ))}
      </div>
      <p className="text-[11px] text-gray-400 mt-3">Measured on an RTX 5090 with Real-ESRGAN on every frame. The phone’s upload speed can lower it.</p>
      <p className="text-xs font-bold text-gray-700 mt-4 mb-2">Video route (phone ↔ GPU)</p>
      <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Video route">
        {VIA.map(([id, label, hint]) => (
          <button key={id} type="button" role="radio" aria-checked={via === id} disabled={saveVia.isPending} onClick={() => via !== id && saveVia.mutate(id)}
            className={`rounded-xl border px-3 py-2 text-left ${via === id ? "border-ink ring-1 ring-ink bg-white" : "border-gray-200 hover:bg-slate-50"}`}>
            <p className="text-xs font-bold text-gray-800">{label}</p>
            <p className="text-[10px] text-gray-500 mt-0.5">{hint}</p>
          </button>
        ))}
      </div>
    </Card>
  );
}

// GPU tiers: one click sets the auto-rent GPU model and price range. Only GPUs rented from then on follow it.
const TIERS = [
  { id: "low", name: "Low", price: "up to $0.30/h", text: "RTX 5090 at the lowest prices · 20–25 FPS · fewer offers, renting can take longer", gpuNames: ["RTX 5090"], min: 0, max: 0.3 },
  { id: "medium", name: "Medium", price: "$0.30–0.70/h", text: "RTX 5090 · 20–25 FPS · usually available · recommended", gpuNames: ["RTX 5090"], min: 0.3, max: 0.7 },
  { id: "high", name: "High", price: "$1.60–2.50/h", text: "H100 · faster, roughly 30+ FPS (estimate) · same picture quality", gpuNames: ["H100 SXM", "H100 PCIE", "H100 NVL"], min: 1.6, max: 2.5 },
];
const nameKey = (list) => [...(list || [])].map((n) => n.trim().toLowerCase()).sort().join(",");
function tierOf(gpu) {
  return TIERS.find((t) => nameKey(t.gpuNames) === nameKey(gpu.gpuNames) && Number(gpu.minPricePerHour || 0) === t.min && Number(gpu.maxPricePerHour) === t.max)?.id || "custom";
}

function AutoRentCard({ gpu, renting }) {
  const toast = useToast();
  const [f, setF] = useState(null);
  const sig = JSON.stringify([gpu.autoRent, gpu.gpuNames, gpu.minPricePerHour, gpu.maxPricePerHour, gpu.fallbackMaxPrice]);
  useEffect(() => {
    const [autoRent, gpuNames, minPricePerHour, maxPricePerHour, fallbackMaxPrice] = JSON.parse(sig);
    setF({ autoRent: !!autoRent, gpuNames: (gpuNames || []).join(", "), minPricePerHour: String(minPricePerHour ?? 0), maxPricePerHour: String(maxPricePerHour), fallbackMaxPrice: String(fallbackMaxPrice ?? 1) });
  }, [sig]);
  const save = useAction((body) => api("/admin/settings", { method: "PUT", body: { gpu: body } }), {
    invalidate: ["/admin/gpu/overview", "/admin/settings"],
    onSuccess: () => toast("Auto-rent saved"),
    onError: (err) => toast(err.message, "error"),
  });
  const pick = useAction((t) => api("/admin/settings", { method: "PUT", body: { gpu: { gpuNames: t.gpuNames.join(", "), minPricePerHour: t.min, maxPricePerHour: t.max } } }), {
    invalidate: ["/admin/gpu/overview", "/admin/settings"],
    onSuccess: (_d, t) => toast(`${t.name} tier saved: new GPUs are ${t.id === "high" ? "H100" : "RTX 5090"}, ${t.price}`),
    onError: (err) => toast(err.message, "error"),
  });
  if (!f) return null;
  const tier = tierOf(gpu);
  const lo = Number(f.minPricePerHour);
  const hi = Number(f.maxPricePerHour);
  const cap = Number(f.fallbackMaxPrice);
  const valid = f.minPricePerHour !== "" && f.maxPricePerHour !== "" && lo >= 0 && hi >= 0.05 && lo <= hi && cap >= 0.1 && cap <= 5;
  return (
    <Card title="Auto-rent a GPU" className="col-span-12 lg:col-span-6" actions={<button type="button" className="btn-primary" disabled={!valid || save.isPending} onClick={() => save.mutate({ autoRent: f.autoRent, gpuNames: f.gpuNames, minPricePerHour: lo, maxPricePerHour: hi, fallbackMaxPrice: cap })}>{save.isPending && <i className="fa-solid fa-circle-notch fa-spin" />}Save</button>}>
      <div className="space-y-4">
        <div>
          <div className="flex items-center justify-between gap-3 mb-2">
            <p className="text-xs font-bold text-gray-700">GPU tier</p>
            {tier === "custom" && <Badge tone="gray">Custom</Badge>}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" role="radiogroup" aria-label="GPU tier">
            {TIERS.map((t) => {
              const on = tier === t.id;
              return (
                <button key={t.id} type="button" role="radio" aria-checked={on} disabled={pick.isPending} onClick={() => !on && pick.mutate(t)}
                  className={`text-left rounded-xl border p-3 transition bg-white ${on ? "border-ink ring-1 ring-ink" : "border-line hover:border-line-strong"}`}>
                  <div className="flex items-center justify-between"><span className="text-[13px] font-semibold text-ink">{t.name}</span>{on && <i className="fa-solid fa-circle-check text-ink text-xs" />}</div>
                  <p className="text-[12px] font-medium text-ink-soft mt-0.5">{t.price}</p>
                  <p className="text-[11px] text-ink-muted mt-1 leading-snug">{t.text}</p>
                </button>
              );
            })}
          </div>
          <p className="text-[11px] text-ink-faint mt-2">Applies to GPUs rented from now on (Add GPU and auto-rent). GPUs already in the pool keep running; delete them to switch. Editing the fields below makes it Custom.</p>
        </div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="text-xs font-bold text-gray-700">Find and rent a GPU automatically</p>
            <p className="text-[11px] text-gray-400">In Auto mode: when a customer opens live try-on and no GPU in the pool can start (none yet, or its machine was taken while stopped), the cheapest matching offer is rented and set up (about 15 min). A failed auto GPU is destroyed and replaced. A machine that failed is skipped for 6 hours, so the next rent picks a different one.</p>
          </div>
          <Toggle checked={f.autoRent} onChange={(v) => setF((x) => ({ ...x, autoRent: v }))} label="Auto-rent" />
        </div>
        <div className={`grid grid-cols-2 sm:grid-cols-3 gap-3 ${f.autoRent ? "" : "opacity-50"}`}>
          <Field label="GPU models" className="col-span-2 sm:col-span-3" hint="Comma separated, exactly as Vast.ai names them. Empty = any GPU that meets the rules."><input className="input" value={f.gpuNames} onChange={(e) => setF((x) => ({ ...x, gpuNames: e.target.value }))} placeholder="RTX 5090" /></Field>
          <Field label="Min $ / hour"><input className="input" type="number" step="0.01" min="0" value={f.minPricePerHour} onChange={(e) => setF((x) => ({ ...x, minPricePerHour: e.target.value }))} /></Field>
          <Field label="Max $ / hour"><input className="input" type="number" step="0.01" min="0.05" value={f.maxPricePerHour} onChange={(e) => setF((x) => ({ ...x, maxPricePerHour: e.target.value }))} /></Field>
          <Field label="Best-available cap $/h" hint="Add GPU, when nothing matches"><input className="input" type="number" step="0.05" min="0.1" max="5" value={f.fallbackMaxPrice} onChange={(e) => setF((x) => ({ ...x, fallbackMaxPrice: e.target.value }))} /></Field>
        </div>
        {!valid && <p className="text-[11px] text-rose-600">Min price must be 0 or more and not above the max price; the best-available cap must be between $0.10 and $5.</p>}
        {renting && <p className="text-[11px] text-blue-600"><i className="fa-solid fa-circle-notch fa-spin" /> Renting a GPU now…</p>}
      </div>
    </Card>
  );
}

function RulesCard({ gpu }) {
  const toast = useToast();
  const [f, setF] = useState(null);
  const sig = JSON.stringify([gpu.maxPricePerHour, gpu.minGpuRamGb, gpu.minCpuRamGb, gpu.minReliability, gpu.minCuda, gpu.diskGb, gpu.excludeCountries, gpu.image, gpu.onstartUrl, gpu.workerPort, gpu.templateHash]);
  useEffect(() => {
    const [maxPricePerHour, minGpuRamGb, minCpuRamGb, minReliability, minCuda, diskGb, excludeCountries, image, onstartUrl, workerPort, templateHash] = JSON.parse(sig);
    const gpu = { maxPricePerHour, minGpuRamGb, minCpuRamGb, minReliability, minCuda, diskGb, excludeCountries, image, onstartUrl, workerPort };
    setF({
      maxPricePerHour: String(gpu.maxPricePerHour), minGpuRamGb: String(gpu.minGpuRamGb), minCpuRamGb: String(gpu.minCpuRamGb),
      minReliability: String(gpu.minReliability), minCuda: String(gpu.minCuda), diskGb: String(gpu.diskGb),
      excludeCountries: (gpu.excludeCountries || []).join(", "), image: gpu.image, onstartUrl: gpu.onstartUrl, workerPort: String(gpu.workerPort), templateHash: templateHash || "",
    });
  }, [sig]);
  const save = useAction((body) => api("/admin/settings", { method: "PUT", body: { gpu: body } }), {
    invalidate: ["/admin/gpu/overview", "/admin/settings"],
    onSuccess: () => toast("Rental rules saved"),
    onError: (err) => toast(err.message, "error"),
  });
  if (!f) return null;
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));
  const submit = () => save.mutate({
    maxPricePerHour: Number(f.maxPricePerHour), minGpuRamGb: Number(f.minGpuRamGb), minCpuRamGb: Number(f.minCpuRamGb), minReliability: Number(f.minReliability),
    minCuda: Number(f.minCuda), diskGb: Number(f.diskGb), excludeCountries: f.excludeCountries, image: f.image.trim(), onstartUrl: f.onstartUrl.trim(), workerPort: Number(f.workerPort), templateHash: f.templateHash.trim(),
  });
  return (
    <Card title="WearAct rental rules" className="col-span-12 lg:col-span-6" actions={<button type="button" className="btn-primary" disabled={save.isPending} onClick={submit}>{save.isPending && <i className="fa-solid fa-circle-notch fa-spin" />}Save</button>}>
      <p className="text-[11px] text-gray-400 -mt-2 mb-4">Only GPUs that meet every rule are listed or auto-rented. The live setup is tested on an RTX 5090 (32 GB VRAM, 31 GB RAM): about 22–28 FPS at 480p.</p>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        <Field label="Max $ / hour"><input className="input" type="number" step="0.05" value={f.maxPricePerHour} onChange={set("maxPricePerHour")} /></Field>
        <Field label="Min GPU memory (GB)"><input className="input" type="number" value={f.minGpuRamGb} onChange={set("minGpuRamGb")} /></Field>
        <Field label="Min system RAM (GB)"><input className="input" type="number" value={f.minCpuRamGb} onChange={set("minCpuRamGb")} /></Field>
        <Field label="Min reliability"><input className="input" type="number" step="0.01" value={f.minReliability} onChange={set("minReliability")} /></Field>
        <Field label="Min CUDA"><input className="input" type="number" step="0.1" value={f.minCuda} onChange={set("minCuda")} /></Field>
        <Field label="Disk (GB)"><input className="input" type="number" value={f.diskGb} onChange={set("diskGb")} /></Field>
        <Field label="Skip countries" className="col-span-2 sm:col-span-3" hint="2-letter codes, comma separated"><input className="input" value={f.excludeCountries} onChange={set("excludeCountries")} /></Field>
        <Field label="Vast template (optional)" className="col-span-2 sm:col-span-3" hint="Paste your template link or hash id from Vast → Templates. New GPUs are rented with it (the TryonInteraktv setup and key are added automatically). Empty = use the Docker image below."><input className="input" value={f.templateHash} onChange={set("templateHash")} placeholder="e.g. https://cloud.vast.ai/?template_id=…" /></Field>
        <Field label="Docker image" className="col-span-2"><input className="input" value={f.image} onChange={set("image")} /></Field>
        <Field label="Worker port"><input className="input" type="number" value={f.workerPort} onChange={set("workerPort")} /></Field>
        <Field label="Start script URL (onstart.sh)" className="col-span-2 sm:col-span-3"><input className="input" value={f.onstartUrl} onChange={set("onstartUrl")} /></Field>
      </div>
    </Card>
  );
}

const OFFER_TYPES = [
  ["ondemand", "On-demand", "Pay per running hour. Stop and start any time, which suits the 5-minute auto-stop."],
  ["reserved", "Reserved", "The same machines with a discount (up to about 40%) when you prepay 1–3 months for one instance in the Vast.ai console. Best for a GPU that runs all shop hours."],
];

function OffersCard({ canRent, onRented }) {
  const toast = useToast();
  const [search, setSearch] = useState(null);
  const [type, setType] = useState("ondemand");
  const [scope, setScope] = useState("wearact");
  const [maxPrice, setMaxPrice] = useState("");
  const [gpuName, setGpuName] = useState("");
  const [renting, setRenting] = useState(null);
  const [label, setLabel] = useState("");
  const offers = useApi(search ? "/admin/gpu/offers" : null, search || undefined, { enabled: !!search });
  const rent = useAction((body) => api("/admin/gpu/rent", { method: "POST", body, timeout: 90000 }), {
    invalidate: ["/admin/gpu/overview", "/gpu/status"],
    onSuccess: (out) => { toast(`Rented ${out.server.gpuName}. It is installing WearAct now (about 25–50 min the first time).`); setRenting(null); onRented?.(); },
    onError: (err) => toast(err.message, "error"),
  });
  const find = (next = {}) => {
    const t = next.type ?? type;
    const sc = next.scope ?? scope;
    setSearch({ type: t, all: sc === "all" ? 1 : undefined, maxPrice: sc === "all" ? undefined : maxPrice || undefined, gpu: gpuName || undefined, ts: Date.now() });
  };
  const pickType = (t) => { setType(t); if (search) find({ type: t }); };
  const pickScope = (sc) => { setScope(sc); if (search) find({ scope: sc }); };
  const rules = offers.data?.rules;
  const reserved = type === "reserved";
  const list = offers.data?.offers || [];
  const ready = list.filter((o) => o.wearact).length;

  return (
    <Card
      title={scope === "all" ? "All available GPUs on Vast.ai" : "Available GPUs that can run WearAct"} className="col-span-12"
      actions={<>
        <input className="input w-32" placeholder="GPU name" value={gpuName} onChange={(e) => setGpuName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && find()} />
        {scope !== "all" && <input className="input w-28" type="number" step="0.05" placeholder="Max $/h" value={maxPrice} onChange={(e) => setMaxPrice(e.target.value)} />}
        <button type="button" className="btn-primary" onClick={() => find()} disabled={offers.isFetching}><i className={`fa-solid ${offers.isFetching ? "fa-circle-notch fa-spin" : "fa-magnifying-glass"}`} /> {search ? "Search again" : "Find GPUs"}</button>
      </>}
    >
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <div className="inline-flex rounded-lg bg-gray-100 p-1">
          {OFFER_TYPES.map(([id, name]) => (
            <button key={id} type="button" onClick={() => pickType(id)} className={`px-4 py-1.5 rounded-md text-xs font-bold transition ${type === id ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-800"}`}>{name}</button>
          ))}
        </div>
        <div className="inline-flex rounded-lg bg-gray-100 p-1">
          {[["wearact", "WearAct-ready only"], ["all", "All GPUs"]].map(([id, name]) => (
            <button key={id} type="button" onClick={() => pickScope(id)} className={`px-4 py-1.5 rounded-md text-xs font-bold transition ${scope === id ? "bg-white text-gray-900 shadow-sm" : "text-gray-500 hover:text-gray-800"}`}>{name}</button>
          ))}
        </div>
      </div>
      <p className="text-[11px] text-gray-500 mb-3"><i className="fa-solid fa-circle-info text-gray-400" /> {OFFER_TYPES.find((t) => t[0] === type)[2]}</p>

      {!search ? (
        <EmptyState icon="fa-solid fa-server" title="Search the Vast.ai market" text="Choose on-demand or reserved, and WearAct-ready or all GPUs, then press Find GPUs. Cheapest first; prices change every minute." />
      ) : offers.isPending ? <Spinner label="Asking Vast.ai…" /> : offers.isError ? <ErrorState error={offers.error} onRetry={() => offers.refetch()} /> : (
        <>
          {rules && scope !== "all" && <p className="text-[11px] text-gray-400 mb-3">Rules: {rules.minGpuRamGb}+ GB VRAM · {rules.minCpuRamGb}+ GB RAM · reliability ≥ {rules.minReliability} · CUDA ≥ {rules.minCuda} · up to {usd(rules.maxPricePerHour, 2)}/h · {rules.diskGb} GB disk{rules.excludeCountries?.length ? ` · skipping ${rules.excludeCountries.join(", ")}` : ""}</p>}
          {scope === "all" && <p className="text-[11px] text-gray-400 mb-3">{num(list.length)} GPUs · {num(ready)} can run WearAct. Only WearAct-ready GPUs can be rented from here.</p>}
          <Table
            rows={list}
            empty={<EmptyState icon="fa-solid fa-filter-circle-xmark" title={scope === "all" ? "No GPUs returned" : "No GPU meets the rules right now"} text={scope === "all" ? "Try again in a minute." : "Try a higher max price, switch to All GPUs, or relax the rental rules."} />}
            columns={[
              { key: "gpu", label: "GPU", render: (o) => <div><p className="font-bold text-gray-800">{o.numGpus > 1 ? `${o.numGpus}× ` : ""}{o.gpuName}</p><p className="text-[11px] text-gray-400">{o.gpuRamGb} GB VRAM · {o.cpuRamGb} GB RAM</p></div> },
              { key: "wearact", label: "WearAct", render: (o) => (o.wearact ? <Badge tone="green">Ready</Badge> : <span title={o.wearactProblem}><Badge tone="gray">No</Badge><span className="block text-[10px] text-gray-400 mt-0.5 max-w-[11rem] truncate">{o.wearactProblem}</span></span>) },
              { key: "location", label: "Location", render: (o) => <span>{o.location || "—"}{o.datacenter && <Badge tone="indigo"> DC</Badge>}</span> },
              { key: "reliability", label: "Reliability", render: (o) => `${(o.reliability * 100).toFixed(1)}%` },
              { key: "cuda", label: "CUDA", render: (o) => o.cuda || "—" },
              { key: "net", label: "Download", render: (o) => `${num(o.inetDownMbps)} Mbps` },
              {
                key: "price", label: reserved ? "Reserved price" : "Price",
                render: (o) => (reserved && o.reservedPricePerHour ? (
                  <div>
                    <b className="text-emerald-600">{usd(o.reservedPricePerHour)}/h</b>
                    <p className="text-[10px] text-gray-400"><s>{usd(o.pricePerHour)}</s> on-demand · −{Math.round((1 - o.reservedPricePerHour / o.pricePerHour) * 100)}%</p>
                  </div>
                ) : <b className="text-gray-800">{usd(o.pricePerHour)}/h</b>),
              },
              {
                key: "rent", label: "", className: "text-right",
                render: (o) => (
                  <button type="button" className="btn-success" disabled={!canRent || !o.wearact}
                    title={!o.wearact ? `Cannot run WearAct: ${o.wearactProblem}` : canRent ? "" : "Add the Vast key in My account (and WORKER_TOKEN on the server) first"}
                    onClick={() => { setRenting(o); setLabel(""); }}><i className="fa-solid fa-plus" /> Rent</button>
                ),
              },
            ]}
          />
        </>
      )}
      <Modal
        open={!!renting} title="Rent this GPU?" onClose={() => setRenting(null)}
        footer={<><button type="button" className="btn-light" onClick={() => setRenting(null)}>Cancel</button><button type="button" className="btn-success" disabled={rent.isPending} onClick={() => rent.mutate({ offerId: renting.id, label: label.trim() || undefined, gpuName: renting.gpuName, gpuRamGb: renting.gpuRamGb, pricePerHour: renting.pricePerHour, location: renting.location })}>{rent.isPending && <i className="fa-solid fa-circle-notch fa-spin" />}Rent for {usd(renting?.pricePerHour)}/h</button></>}
      >
        {renting && (
          <div className="space-y-3 text-sm text-gray-600">
            <p><b>{renting.gpuName}</b> in {renting.location || "an unknown location"} · {renting.gpuRamGb} GB VRAM · {renting.cpuRamGb} GB RAM.</p>
            <Notice tone="amber">Vast.ai bills your account from now: about <b>{usd(renting.pricePerHour, 2)} per running hour</b>, plus a small storage fee while it is stopped. The first start downloads WearAct (about 25–50 min). Later starts take 3–4 min.</Notice>
            {renting.type === "reserved" && (
              <Notice tone="blue">This starts as an on-demand rental. To get the reserved price{renting.reservedPricePerHour ? ` (about ${usd(renting.reservedPricePerHour, 2)}/h)` : ""}, prepay credit for this instance in the Vast.ai console (Instances → the instance → Reserve). Prepaid credit is locked to this one machine and is not refunded if you destroy it.</Notice>
            )}
            <Field label="Name (optional)"><input className="input" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} placeholder="e.g. main-gpu" /></Field>
          </div>
        )}
      </Modal>
    </Card>
  );
}

export default function Gpu() {
  const toast = useToast();
  const query = useApi("/admin/gpu/overview", null, { refetchInterval: 10000 });
  const [importing, setImporting] = useState(false);
  const [imp, setImp] = useState({ vastId: "", label: "" });
  const [destroy, setDestroy] = useState(null);
  const [forceStop, setForceStop] = useState(null);
  const [setup, setSetup] = useState(null);
  const inv = ["/admin/gpu/overview", "/gpu/status", "/admin/stats"];

  const refresh = useAction(() => api("/admin/gpu/refresh", { method: "POST", timeout: 90000 }), { invalidate: inv, onSuccess: () => toast("Synced with Vast.ai"), onError: (err) => toast(err.message, "error") });
  const start = useAction((s) => api(`/admin/gpu/servers/${s._id}/start`, { method: "POST" }), { invalidate: inv, onSuccess: (out) => toast(`Starting ${out.server.label}`), onError: (err) => toast(err.message, "error") });
  const stop = useAction(({ s, force }) => api(`/admin/gpu/servers/${s._id}/stop`, { method: "POST", body: { force: !!force } }), {
    invalidate: inv,
    onSuccess: (out) => { toast(`Stopping ${out.server.label}`); setForceStop(null); },
    onError: (err, vars) => (err.code === "GPU_BUSY" ? setForceStop(vars.s) : toast(err.message, "error")),
  });
  const showSetup = useAction((s) => api(`/admin/gpu/servers/${s._id}/setup`), { onSuccess: (out, s) => setSetup({ label: s.label, command: out.setup }), onError: (err) => toast(err.message, "error") });
  const runSetup = useAction((s) => api(`/admin/gpu/servers/${s._id}/setup/run`, { method: "POST", timeout: 120000 }), { invalidate: inv, onSuccess: (out) => toast(out.ok ? "Setup started on the GPU" : "Could not start the setup. See the status line.", out.ok ? "success" : "error"), onError: (err) => toast(err.message, "error") });
  const update = useAction(({ s, body }) => api(`/admin/gpu/servers/${s._id}`, { method: "PUT", body }), { invalidate: inv, onError: (err) => toast(err.message, "error") });
  const remove = useAction((s) => api(`/admin/gpu/servers/${s._id}`, { method: "DELETE", body: { confirm: s.vastId } }), {
    invalidate: inv, onSuccess: () => { toast("Instance destroyed on Vast.ai"); setDestroy(null); }, onError: (err) => toast(err.message, "error"),
  });
  const addTop = useAction(() => api("/admin/gpu/add", { method: "POST", timeout: 90000 }), {
    invalidate: inv,
    onSuccess: (out) => toast(`${out.fallback ? "Best available GPU added" : "GPU added"}: ${out.server.gpuName} at ${usd(out.server.pricePerHour, 2)}/h. It sets itself up (about 10–20 min).`),
    onError: (err) => toast(err.message, "error"),
  });
  const headerCanAdd = !!(query.data && query.data.configured && query.data.workerTokenSet && query.data.gpu.power !== "off" && !query.data.manager.renting);
  const doImport = useAction((body) => api("/admin/gpu/import", { method: "POST", body }), {
    invalidate: inv, onSuccess: () => { toast("GPU added. The setup starts by itself; watch its progress in the pool."); setImporting(false); setImp({ vastId: "", label: "" }); }, onError: (err) => toast(err.message, "error"),
  });

  const header = (
    <PageHeader
      title="GPU servers" crumbs={[{ label: "Infrastructure" }, { label: "GPU servers" }]}
      actions={<>
        <button type="button" className="btn-light" onClick={() => refresh.mutate()} disabled={refresh.isPending}><i className={`fa-solid fa-rotate ${refresh.isPending ? "fa-spin" : ""}`} /> Sync with Vast.ai</button>
        <button type="button" className="btn-light" onClick={() => setImporting(true)}><i className="fa-solid fa-file-import" /> Import instance</button>
        <button type="button" className="btn-primary" disabled={!headerCanAdd || addTop.isPending} onClick={() => addTop.mutate()}><i className={`fa-solid ${addTop.isPending ? "fa-circle-notch fa-spin" : "fa-plus"} text-[11px]`} /> Add GPU</button>
      </>}
    />
  );
  if (query.isPending) return <>{header}<Spinner /></>;
  if (query.isError) return <>{header}<ErrorState error={query.error} onRetry={() => query.refetch()} /></>;
  const d = query.data;
  const canRent = d.configured && d.workerTokenSet;
  const sorted = [...d.servers].sort((a, b) => a.priority - b.priority);
  const move = (s, dir) => {
    const i = sorted.findIndex((x) => x._id === s._id);
    const other = sorted[i + dir];
    if (!other) return;
    update.mutate({ s, body: { priority: other.priority } });
    update.mutate({ s: other, body: { priority: s.priority } });
  };

  return (
    <>
      {header}
      <div className="space-y-4 mb-6">
        {!d.configured && <Notice tone="rose" icon="fa-solid fa-key">No Vast.ai API key yet. Add it in My account (top-right menu → My account). Never paste it in the app or on GitHub.</Notice>}
        {!d.workerTokenSet && <Notice tone="amber" icon="fa-solid fa-shield-halved">WORKER_TOKEN is not set. Add a random 24+ character value on the server before renting a GPU. The server and the GPU worker use it to trust each other.</Notice>}
      </div>
      <div className="grid grid-cols-12 gap-6">
        <StatusHero data={d} />
        <PowerCard gpu={d.gpu} />
        <PoolCard gpu={d.gpu} servers={d.servers} canRent={canRent} renting={d.manager.renting} />

        <Card title="Server pool" subtitle="One customer per GPU. A GPU that fails or goes offline is replaced automatically." className="col-span-12">
          <Table
            rows={sorted}
            empty={<EmptyState icon="fa-solid fa-microchip" title="No GPU servers yet" text="Rent a GPU below, or import one you rented in the Vast.ai console." />}
            columns={[
              {
                key: "order", label: "#", render: (s) => (
                  <div className="flex flex-col items-center leading-none">
                    <button type="button" className="text-gray-300 hover:text-blue-600 disabled:opacity-30" onClick={() => move(s, -1)} disabled={sorted[0]._id === s._id} aria-label="Move up"><i className="fa-solid fa-caret-up" /></button>
                    <span className="text-[11px] font-bold text-gray-500">{s.priority}</span>
                    <button type="button" className="text-gray-300 hover:text-blue-600 disabled:opacity-30" onClick={() => move(s, 1)} disabled={sorted[sorted.length - 1]._id === s._id} aria-label="Move down"><i className="fa-solid fa-caret-down" /></button>
                  </div>
                ),
              },
              { key: "label", label: "Server", render: (s) => <div><p className="font-bold text-gray-800">{s.label}{s.auto && <span className="ml-1.5 align-middle text-[9px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-blue-50 text-blue-600">auto</span>}</p><p className="text-[11px] text-gray-400">Vast #{s.vastId} · {s.location || "—"}</p></div> },
              { key: "gpu", label: "GPU", render: (s) => <div><p className="font-semibold text-gray-700">{s.numGpus > 1 ? `${s.numGpus}× ` : ""}{s.gpuName || "—"}</p><p className="text-[11px] text-gray-400">{s.gpuRamGb ? `${s.gpuRamGb} GB` : ""}{s.cpuRamGb ? ` · ${s.cpuRamGb} GB RAM` : ""}</p></div> },
              { key: "price", label: "Price", render: (s) => (s.pricePerHour ? `${usd(s.pricePerHour)}/h` : "—") },
              {
                key: "state", label: "Status", render: (s) => (
                  <div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Badge status={s.state}>{STATE_TEXT[s.state] || s.state}</Badge>
                      {s.live && <Badge tone="dark">Customer live</Badge>}
                    </div>
                    {s.setupStage?.startsWith("Setup failed") && (
                      <p className="mt-1.5 max-w-56 text-xs text-rose-600">{s.setupStage}</p>
                    )}
                    {s.state !== "ready" && s.state !== "off" && s.setupStage && !s.setupStage.startsWith("Setup failed") && (
                      <div className="mt-1.5 w-44" title={s.setupStage}>
                        <div className="h-1.5 rounded-full bg-gray-200 overflow-hidden"><div className="h-full bg-ink transition-all" style={{ width: `${Math.max(3, s.setupPercent)}%` }} /></div>
                        <p className="text-[10px] mt-0.5 text-blue-600">{s.setupPercent}% · {s.setupStage}</p>
                      </div>
                    )}
                    {s.instanceKey && s.state !== "ready" && !s.setupStage && s.setupState && (
                      <p className={`text-[10px] mt-1 max-w-[14rem] truncate ${s.setupState.startsWith("failed") ? "text-rose-500" : "text-blue-600"}`} title={s.setupState}>
                        {s.setupState === "connecting" ? "Connecting to start the setup…" : s.setupState === "started" ? "Setup started, waiting for the GPU to report…" : `Setup ${s.setupState}`}
                      </p>
                    )}
                    <p className="text-[10px] text-gray-400 mt-1 max-w-[14rem] truncate" title={s.statusMsg}>Vast: {s.vastStatus || "—"}{s.liveUrl ? " · live link up" : ""}{s.busyJob ? " · job running" : ""}{s.failures ? ` · ${s.failures} failure${s.failures > 1 ? "s" : ""}` : ""}</p>
                  </div>
                ),
              },
              { key: "seen", label: "Last healthy", render: (s) => ago(s.lastHealthyAt) },
              { key: "enabled", label: "In pool", render: (s) => <Toggle checked={s.enabled} label="Use this server" onChange={(v) => update.mutate({ s, body: { enabled: v } })} /> },
              {
                key: "power", label: "Power", render: (s) => {
                  const on = s.intendedStatus === "running" && s.state !== "off";
                  return (
                    <div className="flex items-center gap-2">
                      <Toggle size="lg" checked={on} label={on ? "Stop server" : "Start server"} disabled={start.isPending || stop.isPending} onChange={(v) => (v ? start.mutate(s) : stop.mutate({ s }))} />
                      <span className="text-[11px] text-gray-400">{on ? "On" : "Off"}</span>
                    </div>
                  );
                },
              },
              {
                key: "more", label: "", className: "text-right", render: (s) => (
                  <div className="flex justify-end gap-1">
                    {s.failures > 0 && <button type="button" className="p-1.5 text-gray-400 hover:text-blue-600" title="Reset failures" onClick={() => update.mutate({ s, body: { resetFailures: true } })}><i className="fa-solid fa-heart-pulse text-xs" /></button>}
                    {s.instanceKey && <button type="button" className="p-1.5 text-gray-400 hover:text-blue-600 disabled:opacity-40" title="Run the setup on this GPU now" disabled={runSetup.isPending} onClick={() => runSetup.mutate(s)}><i className={`fa-solid ${runSetup.isPending && runSetup.variables?._id === s._id ? "fa-circle-notch fa-spin" : "fa-download"} text-xs`} /></button>}
                    {s.instanceKey && <button type="button" className="p-1.5 text-gray-400 hover:text-blue-600" title="Setup command" onClick={() => showSetup.mutate(s)}><i className="fa-solid fa-terminal text-xs" /></button>}
                    <button type="button" className="p-1.5 text-gray-400 hover:text-rose-500" title="Destroy on Vast.ai" onClick={() => setDestroy(s)}><i className="fa-solid fa-trash text-xs" /></button>
                  </div>
                ),
              },
            ]}
          />
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 mt-5 pt-4 border-t border-gray-100">
            <MiniStat label="Auto stop" value={`${d.gpu.idleMinutes} min idle`} icon="fa-solid fa-hourglass-half" tone="text-amber-500" />
            <MiniStat label="Auto start" value={d.gpu.autoStart ? "On request" : "Manual"} icon="fa-solid fa-bolt" tone="text-blue-500" />
            <MiniStat label="Schedule" value={d.gpu.schedule?.enabled ? `${d.gpu.schedule.start}–${d.gpu.schedule.end}` : "Off"} icon="fa-regular fa-calendar" tone="text-emerald-500" />
            <MiniStat label="Customers live" value={num(d.servers.filter((x) => x.live).length)} icon="fa-solid fa-video" />
          </div>
        </Card>

        <AutoCard gpu={d.gpu} />
        <AutoRentCard gpu={d.gpu} renting={d.manager.renting} />
        <SpeedCard gpu={d.gpu} />
        <RulesCard gpu={d.gpu} />
        <OffersCard canRent={canRent} />
      </div>

      <Modal
        open={importing} title="Import a Vast.ai instance" onClose={() => setImporting(false)}
        footer={<><button type="button" className="btn-light" onClick={() => setImporting(false)}>Cancel</button><button type="button" className="btn-primary" disabled={!/^\d+$/.test(imp.vastId) || doImport.isPending} onClick={() => doImport.mutate({ vastId: Number(imp.vastId), label: imp.label.trim() || undefined })}>{doImport.isPending && <i className="fa-solid fa-circle-notch fa-spin" />}Import</button></>}
      >
        <p className="text-xs text-gray-500 mb-4 leading-relaxed">For a GPU you rented in the Vast.ai console (any template). After importing, the server connects to it and starts the setup by itself: it installs the TryonInteraktv worker and WearAct (about 20 min the first time) and you can watch the progress in the pool. If it cannot connect, the terminal button shows a one-line command to paste in the GPU’s terminal instead. No open port is needed.</p>
        <Field label="Instance id"><input className="input" value={imp.vastId} onChange={(e) => setImp((x) => ({ ...x, vastId: e.target.value.replace(/\D/g, "") }))} placeholder="e.g. 66188907" /></Field>
        <Field label="Name (optional)" className="mt-3"><input className="input" value={imp.label} onChange={(e) => setImp((x) => ({ ...x, label: e.target.value }))} maxLength={60} /></Field>
      </Modal>
      <Modal
        open={!!setup} title={`Set up ${setup?.label || "the GPU"}`} onClose={() => setSetup(null)}
        footer={<><button type="button" className="btn-light" onClick={() => setSetup(null)}>Close</button><button type="button" className="btn-primary" onClick={() => navigator.clipboard.writeText(setup.command).then(() => toast("Copied"), () => toast("Copy failed: select the text and copy it", "error"))}><i className="fa-regular fa-copy" /> Copy</button></>}
      >
        <ol className="text-xs text-gray-600 space-y-1 mb-3 list-decimal pl-4">
          <li>In the Vast.ai console, press <b>Open</b> on this instance, then open a <b>Terminal</b> (or connect with SSH).</li>
          <li>Paste this one line and press Enter. It runs in the background.</li>
          <li>Wait about 20 minutes (first time). The status here turns <b>Ready</b> with “live link up”.</li>
        </ol>
        <textarea readOnly className="input font-mono text-[11px] h-32" value={setup?.command || ""} onFocus={(e) => e.target.select()} />
        <p className="text-[11px] text-amber-600 mt-2"><i className="fa-solid fa-shield-halved" /> Contains this GPU’s own key. Do not share it.</p>
      </Modal>
      <ConfirmDialog
        open={!!destroy} title="Destroy this GPU instance?" tone="danger" busy={remove.isPending} typeToConfirm={destroy?.vastId}
        message={<>This deletes <b>{destroy?.label}</b> (Vast #{destroy?.vastId}) and its disk on Vast.ai. The downloaded WearAct model is lost, so a new GPU needs the 25–50 min install again. To save money but keep the model, switch it <b>off</b> instead.</>}
        confirmLabel="Destroy" onConfirm={() => remove.mutate(destroy)} onClose={() => setDestroy(null)}
      />
      <ConfirmDialog
        open={!!forceStop} title="Stop a busy GPU?" tone="danger" busy={stop.isPending}
        message="This GPU is making a try-on video right now. Stopping it fails that try-on (the shop's credits are refunded)."
        confirmLabel="Stop anyway" onConfirm={() => stop.mutate({ s: forceStop, force: true })} onClose={() => setForceStop(null)}
      />
    </>
  );
}
