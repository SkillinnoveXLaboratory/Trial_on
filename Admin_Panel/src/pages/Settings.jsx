import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { Card, ErrorState, Field, PageHeader, Spinner, Toggle, useToast } from "../components/ui";

const NUMBERS = [
  ["creditCostPhoto", "Credits per photo try-on", "Charged to the shop for each AI photo. Refunded if it fails.", 0, 1000],
  ["creditCostVideo", "Credits per live try-on", "Charged for each live video (GPU). Refunded if it fails.", 0, 1000],
  ["welcomeCredits", "Welcome credits", "Given to a new shop when it signs up in the app.", 0, 100000],
  ["guestDailyLimit", "Guest try-ons per day", "Per phone, for people using the app without signing in.", 0, 1000],
  ["maxVideoSeconds", "Max live clip length (seconds)", "Longer clips take longer on the GPU.", 2, 15],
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
          <p className="text-[11px] text-gray-400 mt-5 leading-relaxed">API keys (Kie.ai, Gemini, Vast.ai) and the worker token are set only as server environment variables on Render. They are never shown or editable here.</p>
        </Card>
      </form>
    </>
  );
}
