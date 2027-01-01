import { useEffect, useState } from "react";
import { useAuth } from "../lib/auth";

const FEATURES = [
  ["fa-regular fa-building", "Organisations", "Shops, credits and status"],
  ["fa-solid fa-shirt", "Garments", "The live try-on catalogue"],
  ["fa-solid fa-microchip", "GPU pool", "Add GPUs as you grow"],
];

export default function Login() {
  const { signIn, notice } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { document.title = "Sign in · TryonInteraktv Admin"; }, []);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await signIn(email.trim(), password);
    } catch (err) {
      setError(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex bg-canvas p-2">
      <div className="hidden lg:flex w-[46%] flex-col justify-between p-10">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-ink text-white flex items-center justify-center"><i className="fa-solid fa-shirt text-[12px]" /></div>
          <span className="text-[17px] font-semibold text-ink tracking-[-0.01em]">TryonInteraktv</span>
        </div>
        <div>
          <h1 className="text-[40px] leading-[1.1] font-semibold text-ink tracking-[-0.03em]">AI virtual try-on,<br />run from one place.</h1>
          <p className="text-ink-muted mt-4 max-w-md text-[15px] leading-relaxed">Manage shops and their credits, review garments, and run the WearAct GPUs for working hours.</p>
          <div className="grid grid-cols-3 gap-3 mt-10 max-w-lg">
            {FEATURES.map(([icon, label, text]) => (
              <div key={label} className="bg-white border border-line rounded-xl p-4 shadow-card">
                <div className="icon-tile w-9 h-9 text-ink"><i className={`${icon} text-[13px]`} /></div>
                <p className="text-[13px] mt-3 text-ink font-semibold">{label}</p>
                <p className="text-[12px] text-ink-muted mt-0.5 leading-snug">{text}</p>
              </div>
            ))}
          </div>
        </div>
        <p className="text-[12px] text-ink-faint">© {new Date().getFullYear()} SkillInnovex</p>
      </div>

      <div className="flex-1 flex items-center justify-center p-6 bg-white rounded-xl border border-line shadow-card">
        <form onSubmit={submit} className="w-full max-w-[360px]">
          <div className="lg:hidden flex items-center gap-2.5 mb-8">
            <div className="w-8 h-8 rounded-lg bg-ink text-white flex items-center justify-center"><i className="fa-solid fa-shirt text-[12px]" /></div>
            <span className="text-[17px] font-semibold text-ink">TryonInteraktv Admin</span>
          </div>
          <h2 className="text-[26px] font-semibold text-ink tracking-[-0.02em]">Welcome back</h2>
          <p className="text-[13px] text-ink-muted mt-1 mb-7">Sign in with your admin account.</p>
          {notice && <div className="mb-4 text-[12px] bg-amber-50 border border-amber-200/70 text-amber-800 rounded-lg px-3 py-2">{notice}</div>}
          <label className="block mb-4">
            <span className="label">Email</span>
            <input className="input h-10" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" required autoFocus />
          </label>
          <label className="block">
            <span className="label">Password</span>
            <div className="relative">
              <input className="input h-10 pr-10" type={show ? "text" : "password"} autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" required />
              <button type="button" onClick={() => setShow((s) => !s)} className="absolute inset-y-0 right-0 px-3 text-ink-faint hover:text-ink" aria-label={show ? "Hide password" : "Show password"}>
                <i className={`fa-regular ${show ? "fa-eye-slash" : "fa-eye"} text-[13px]`} />
              </button>
            </div>
          </label>
          {error && <p className="text-[12px] text-rose-600 mt-3">{error}</p>}
          <button type="submit" className="btn-primary w-full h-10 mt-6" disabled={busy || !email || !password}>
            {busy && <i className="fa-solid fa-circle-notch fa-spin" />} Sign in
          </button>
          <p className="text-[12px] text-ink-faint mt-6 leading-relaxed">First admin? Run <code className="bg-gray-100 text-ink-soft px-1.5 py-0.5 rounded-md">npm run create-admin</code> in the server folder.</p>
        </form>
      </div>
    </div>
  );
}
