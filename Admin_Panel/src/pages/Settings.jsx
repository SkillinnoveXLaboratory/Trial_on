import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { Badge, Card, ErrorState, Field, PageHeader, Segmented, Spinner, Toggle, useToast } from "../components/ui";

const NUMBERS = [
  ["liveCreditsPerHour", "Live try-on credits per hour", "Charged per started minute while a shop streams (100 = 2 credits a minute). 1 credit = ₹1.", 0, 100000],
  ["creditCostVideo", "Flat credits per live try-on", "Used only when credits per hour is 0: charged once when a session starts.", 0, 1000],
  ["welcomeCredits", "Welcome credits", "Given to a new shop when it signs up in the app.", 0, 100000],
  ["guestDailyLimit", "Guest try-ons per day", "Per phone, for people using the app without signing in.", 0, 1000],
  ["liveMinutes", "Live try-on length (minutes)", "How long one paid live session lasts before the stream ends.", 1, 60],
];

export default function Settings() {
  const toast = useToast();
  const query = useApi("/admin/settings");
  const [f, setF] = useState(null);
  useEffect(() => {
    if (!query.data) return;
    const s = query.data.settings;
    setF({ ...Object.fromEntries(NUMBERS.map(([k]) => [k, String(s[k] ?? "")])), guestEnabled: s.guestEnabled !== false });
  }, [query.data]);
  const save = useAction((body) => api("/admin/settings", { method: "PUT", body }), {
    invalidate: ["/admin/settings"],
    onSuccess: () => toast("Settings saved"),
    onError: (err) => toast(err.message, "error"),
  });

  if (query.isPending || (!f && !query.isError)) return <><PageHeader title="Settings" crumbs={[{ label: "Settings" }]} /><Spinner /></>;
  if (query.isError) return <><PageHeader title="Settings" crumbs={[{ label: "Settings" }]} /><ErrorState error={query.error} onRetry={() => query.refetch()} /></>;

  const valid = NUMBERS.every(([k, , , min, max]) => /^\d+$/.test(f[k]) && Number(f[k]) >= min && Number(f[k]) <= max);
  const submit = (e) => {
    e.preventDefault();
    if (!valid) return;
    save.mutate({ ...Object.fromEntries(NUMBERS.map(([k]) => [k, Number(f[k])])), guestEnabled: f.guestEnabled });
  };

  return (
    <>
      <PageHeader title="Settings" crumbs={[{ label: "Infrastructure" }, { label: "Settings" }]} />
      <form onSubmit={submit} className="grid grid-cols-12 gap-6">
        <Card title="Credits & limits" className="col-span-12 lg:col-span-8" actions={<button type="submit" className="btn-primary" disabled={!valid || save.isPending}>{save.isPending && <i className="fa-solid fa-circle-notch fa-spin" />}Save settings</button>}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            {NUMBERS.map(([k, label, hint, min, max]) => (
              <Field key={k} label={label} hint={hint} error={f[k] !== "" && !(/^\d+$/.test(f[k]) && Number(f[k]) >= min && Number(f[k]) <= max) ? `Between ${min} and ${max}` : ""}>
                <input className="input" type="number" min={min} max={max} value={f[k]} onChange={(e) => setF((x) => ({ ...x, [k]: e.target.value }))} />
              </Field>
            ))}
            <div className="flex items-start justify-between gap-4 sm:col-span-2 border-t border-gray-100 pt-4">
              <div><p className="text-xs font-bold text-gray-700">Guest mode</p><p className="text-[11px] text-gray-400">Let anyone try the public demo catalogue without an account.</p></div>
              <Toggle checked={f.guestEnabled} onChange={(v) => setF((x) => ({ ...x, guestEnabled: v }))} label="Guest mode" />
            </div>
          </div>
        </Card>
        <Card title="Elsewhere" className="col-span-12 lg:col-span-4">
          <ul className="space-y-3 text-xs">
            <li><Link to="/gpu" className="text-blue-600 hover:underline font-semibold"><i className="fa-solid fa-microchip w-5" />GPU timing, schedule and rental rules</Link></li>
            <li><Link to="/products?org=public" className="text-blue-600 hover:underline font-semibold"><i className="fa-solid fa-shirt w-5" />Public demo catalogue</Link></li>
            <li><Link to="/audit" className="text-blue-600 hover:underline font-semibold"><i className="fa-solid fa-clock-rotate-left w-5" />Who changed what</Link></li>
          </ul>
          <p className="text-[11px] text-gray-400 mt-5 leading-relaxed">API keys (Kie.ai, Gemini, Vast.ai) and the worker token are set only as server environment variables (the .env file on the VPS). They are never shown or editable here.</p>
        </Card>
      </form>
      <PaymentsCard payments={query.data.settings.payments || {}} />
    </>
  );
}

// Cashfree keys for shops buying credits in the app. The secret is write-only: the server stores it encrypted
// and only says whether it is set (and its last 4 characters).
function PaymentsCard({ payments }) {
  const toast = useToast();
  const [f, setF] = useState(null);
  const sig = JSON.stringify([payments.enabled, payments.mode, payments.appId, payments.packs, payments.secretSet]);
  useEffect(() => {
    const [enabled, mode, appId, packs] = JSON.parse(sig);
    setF({ enabled: !!enabled, mode: mode || "sandbox", appId: appId || "", secret: "", packs: (packs || []).join(", ") });
  }, [sig]);
  const save = useAction((body) => api("/admin/settings", { method: "PUT", body: { payments: body } }), {
    invalidate: ["/admin/settings"],
    onSuccess: () => { toast("Payment settings saved"); setF((x) => ({ ...x, secret: "" })); },
    onError: (err) => toast(err.message, "error"),
  });
  const test = useAction(() => api("/admin/payments/test", { method: "POST" }), {
    onSuccess: () => toast("Cashfree keys work"),
    onError: (err) => toast(err.message, "error"),
  });
  if (!f) return null;
  const packs = f.packs.split(",").map((x) => x.trim()).filter(Boolean);
  const packsOk = packs.length >= 1 && packs.length <= 8 && packs.every((x) => /^\d+$/.test(x) && Number(x) >= 10 && Number(x) <= 500000);
  const appOk = !f.appId || /^[A-Za-z0-9_-]{6,120}$/.test(f.appId.trim());
  const secretOk = !f.secret || /^[A-Za-z0-9_-]{10,200}$/.test(f.secret.trim());
  const canEnable = (f.appId.trim() && (payments.secretSet || f.secret.trim()));
  const valid = packsOk && appOk && secretOk && (!f.enabled || canEnable);
  const body = () => ({ enabled: f.enabled, mode: f.mode, appId: f.appId.trim(), packs: packs.map(Number), ...(f.secret.trim() ? { secret: f.secret.trim() } : {}) });
  return (
    <div className="grid grid-cols-12 gap-6 mt-6">
      <Card title="Online payments (Cashfree)" subtitle="Shops buy credits in the app with UPI, card or net banking. 1 credit = ₹1." className="col-span-12 lg:col-span-8"
        actions={<div className="flex gap-2">
          <button type="button" className="btn-light" disabled={!payments.secretSet || test.isPending} onClick={() => test.mutate()}>{test.isPending && <i className="fa-solid fa-circle-notch fa-spin" />}Test keys</button>
          <button type="button" className="btn-primary" disabled={!valid || save.isPending} onClick={() => save.mutate(body())}>{save.isPending && <i className="fa-solid fa-circle-notch fa-spin" />}Save</button>
        </div>}>
        <div className="space-y-5">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-bold text-gray-700 flex items-center gap-2">Buy credits in the app {payments.enabled ? <Badge tone="green">On</Badge> : <Badge tone="gray">Off</Badge>}</p>
              <p className="text-[11px] text-gray-400">When off, shops can still send credit requests for you to approve.</p>
            </div>
            <Toggle checked={f.enabled} onChange={(v) => setF((x) => ({ ...x, enabled: v }))} label="Payments" />
          </div>
          <div>
            <p className="label">Mode</p>
            <Segmented label="Cashfree mode" value={f.mode} onChange={(v) => setF((x) => ({ ...x, mode: v }))} options={[["sandbox", "Test (sandbox)"], ["production", "Live (real money)"]]} />
            <p className="text-[11px] text-ink-faint mt-1.5">Test keys start with TEST / cfsk_ma_test and only work in Test mode. Use your production keys with Live.</p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <Field label="App ID (client id)" error={appOk ? "" : "Letters, numbers, _ and - only"}>
              <input className="input font-mono" value={f.appId} onChange={(e) => setF((x) => ({ ...x, appId: e.target.value }))} placeholder="TEST10…" autoComplete="off" />
            </Field>
            <Field label="Secret key" hint={payments.secretSet ? `Saved (ends in …${payments.secretHint}). Leave empty to keep it.` : "Not saved yet."} error={secretOk ? (payments.secretBroken ? "The saved key can’t be read (the server’s JWT_SECRET changed). Enter it again." : "") : "Letters, numbers, _ and - only"}>
              <input className="input font-mono" type="password" value={f.secret} onChange={(e) => setF((x) => ({ ...x, secret: e.target.value }))} placeholder={payments.secretSet ? "••••••••••••" : "cfsk_ma_…"} autoComplete="new-password" />
            </Field>
            <Field label="Credit packs (₹, comma separated)" className="sm:col-span-2" hint="What shops can buy, e.g. 500, 2000, 5000, 10000. ₹500 = 500 credits = 5 hours of live try-on at 100/hour." error={packsOk ? "" : "1 to 8 whole amounts between 10 and 500000"}>
              <input className="input" value={f.packs} onChange={(e) => setF((x) => ({ ...x, packs: e.target.value }))} />
            </Field>
          </div>
          {f.enabled && !canEnable && <p className="text-[11px] text-rose-600">Add the App ID and secret key before turning payments on.</p>}
        </div>
      </Card>
      <Card title="Cashfree setup" className="col-span-12 lg:col-span-4">
        <ol className="list-decimal pl-4 space-y-2 text-[12px] text-ink-soft leading-relaxed">
          <li>In the Cashfree dashboard, open Developers → API keys and copy the App ID and secret key.</li>
          <li>Paste them here, choose the mode, Save, then press Test keys.</li>
          <li>Add a webhook in Cashfree (Developers → Webhooks, Payments) to <span className="font-mono text-[11px] break-all">https://drape.skillinnovex.in/api/payments/cashfree/webhook</span></li>
          <li>Turn on “Buy credits in the app”.</li>
        </ol>
        <p className="text-[11px] text-ink-faint mt-4">The secret key is stored encrypted on the server and never shown again. Paid orders appear under Payments.</p>
      </Card>
    </div>
  );
}
