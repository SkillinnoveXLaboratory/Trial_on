import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowLeft, Bell, Camera, Check, ChevronRight, CircleCheck, Copy, Download, ExternalLink, Eye, EyeOff, Heart,
  History, House, ImagePlus, Images, Info, Lock, LogOut, Mail, RefreshCw, ScanFace, Search, Server, Share2,
  ShieldCheck, Shirt, ShoppingBag, SlidersHorizontal, Sparkles, SwitchCamera, Trash2, Upload, User, X, Zap,
} from 'lucide-react'
import { CATEGORIES, DEMO_USER, GARMENTS, buildPrompt, garmentImg, money, PHOTOS } from './data.js'
import { API_URL, compositePreview, dataUrlToFile, fileToDataUrl, pingServer, shrinkDataUrl, tryOnRequest, urlToDataUrl } from './api.js'

/* ---------------- storage ---------------- */
function useStored(key, initial) {
  const [value, setValue] = useState(() => {
    try { return JSON.parse(localStorage.getItem(key) || 'null') ?? initial } catch { return initial }
  })
  useEffect(() => {
    try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* quota */ }
  }, [key, value])
  return [value, setValue]
}

const TABS = ['home', 'looks', 'profile']

/* ================================================================ */
export default function App() {
  const [user, setUser] = useStored('drape_user', null)
  const [consent, setConsent] = useStored('drape_consent', false)
  const [history, setHistory] = useStored('drape_history', [])
  const [liked, setLiked] = useStored('drape_liked', [])
  const [stack, setStack] = useState(['splash'])
  const [garment, setGarment] = useState(null)
  const [photo, setPhoto] = useState(null)
  const [result, setResult] = useState(null)
  const [toast, setToast] = useState('')
  const [server, setServer] = useState({ state: 'checking' })
  const toastTimer = useRef()

  const screen = stack[stack.length - 1]
  const notify = useCallback(m => {
    setToast(m); clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 2200)
  }, [])
  const go = useCallback(s => setStack(st => [...st, s]), [])
  const replace = useCallback(s => setStack(st => [...st.slice(0, -1), s]), [])
  const reset = useCallback(s => setStack([s]), [])
  const back = useCallback(() => setStack(st => (st.length > 1 ? st.slice(0, -1) : st)), [])

  // wake up the Render instance early (free tier sleeps)
  const checkServer = useCallback(async () => {
    setServer({ state: 'checking' })
    setServer(await pingServer())
  }, [])
  useEffect(() => { checkServer() }, [checkServer])

  useEffect(() => {
    if (screen !== 'splash') return
    const t = setTimeout(() => reset(user ? 'home' : 'login'), 1700)
    return () => clearTimeout(t)
  }, [screen, user, reset])

  const startTryOn = g => {
    if (g) setGarment(g)
    go(consent ? 'camera' : 'consent')
  }

  const saveLook = async res => {
    const thumb = await shrinkDataUrl(res.image, 520, 0.78)
    const before = await shrinkDataUrl(res.photo, 520, 0.78)
    setHistory(h => [{ id: Date.now(), image: thumb, photo: before, garmentId: res.garment.id, mode: res.mode, at: new Date().toISOString() }, ...h].slice(0, 12))
  }

  const ctx = { user, setUser, consent, setConsent, history, setHistory, liked, setLiked, garment, setGarment, photo, setPhoto, result, setResult, notify, go, back, replace, reset, startTryOn, saveLook, server, checkServer }
  const showNav = TABS.includes(screen)
  const dark = ['camera', 'review', 'processing', 'splash'].includes(screen)

  return (
    <div className="desktop">
      <aside className="pitch">
        <div className="brand-mark"><Shirt size={20} /></div>
        <h1>Drape</h1>
        <p className="lead">AI Virtual Try-On · Android prototype</p>
        <ol>
          <li><b>Sign in</b><span>Demo account is prefilled</span></li>
          <li><b>Choose a garment</b><span>Local catalogue, one tap</span></li>
          <li><b>Front camera auto-scan</b><span>Pose lock and auto capture</span></li>
          <li><b>AI generates the look</b><span>Seedream / Gemini image models</span></li>
          <li><b>Compare, save, share</b><span>Before/after slider</span></li>
        </ol>
        <div className={`srv ${server.state}`}><span className="dot" />API {server.state === 'online' ? `online · ${server.model || ''}` : server.state === 'checking' ? 'checking…' : server.state === 'unconfigured' ? 'online · key missing' : 'offline (demo preview)'}</div>
      </aside>

      <main className={`phone ${dark ? 'is-dark' : ''}`}>
        <StatusBar dark={dark} />
        <div className="screen" key={screen}>
          {screen === 'splash' && <Splash />}
          {screen === 'login' && <Login {...ctx} />}
          {screen === 'signup' && <Signup {...ctx} />}
          {screen === 'home' && <HomeScreen {...ctx} />}
          {screen === 'consent' && <Consent {...ctx} />}
          {screen === 'camera' && <CameraScreen {...ctx} />}
          {screen === 'review' && <Review {...ctx} />}
          {screen === 'processing' && <Processing {...ctx} />}
          {screen === 'result' && <Result {...ctx} />}
          {screen === 'handoff' && <Handoff {...ctx} />}
          {screen === 'looks' && <Looks {...ctx} />}
          {screen === 'profile' && <Profile {...ctx} />}
        </div>
        {showNav && <BottomNav screen={screen} reset={reset} onTry={() => startTryOn(garment || GARMENTS[0])} />}
        {toast && <div className="toast">{toast}</div>}
        <div className="gesture" />
      </main>
    </div>
  )
}

/* ---------------- chrome ---------------- */
function StatusBar({ dark }) {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 20000); return () => clearInterval(t) }, [])
  const time = now.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: false })
  return (
    <div className={`statusbar ${dark ? 'dark' : ''}`}>
      <span>{time}</span>
      <i className="punch" />
      <span className="sb-icons">
        <svg width="16" height="12" viewBox="0 0 16 12"><path d="M8 11.5 0.6 4.1a10.5 10.5 0 0 1 14.8 0z" fill="currentColor" /></svg>
        <svg width="14" height="12" viewBox="0 0 14 12"><path d="M13 1v10H1z" fill="currentColor" /></svg>
        <svg width="22" height="12" viewBox="0 0 22 12"><rect x=".5" y=".5" width="18" height="11" rx="3" fill="none" stroke="currentColor" opacity=".5" /><rect x="2" y="2" width="13" height="8" rx="1.5" fill="currentColor" /><rect x="19.5" y="4" width="2" height="4" rx="1" fill="currentColor" opacity=".5" /></svg>
      </span>
    </div>
  )
}

function BottomNav({ screen, reset, onTry }) {
  const items = [
    { id: 'home', icon: House, label: 'Home' },
    { id: 'try', icon: ScanFace, label: 'Try on' },
    { id: 'looks', icon: History, label: 'Looks' },
    { id: 'profile', icon: User, label: 'Profile' },
  ]
  return (
    <nav className="bottomnav">
      {items.map(({ id, icon: Icon, label }) => (
        <button key={id} className={`${screen === id ? 'on' : ''} ${id === 'try' ? 'try' : ''}`} onClick={() => (id === 'try' ? onTry() : reset(id))}>
          <Icon size={20} strokeWidth={screen === id ? 2.4 : 2} />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  )
}

function Header({ title, onBack, right }) {
  return (
    <header className="hdr">
      {onBack ? <button className="icon-btn" onClick={onBack} aria-label="Back"><ArrowLeft size={20} /></button> : <span className="w40" />}
      <b>{title}</b>
      {right || <span className="w40" />}
    </header>
  )
}

const GoogleLogo = () => (
  <svg width="18" height="18" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" /><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" /><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" /><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" /></svg>
)
const AppleLogo = () => (
  <svg width="17" height="17" viewBox="0 0 24 24"><path fill="currentColor" d="M16.4 12.6c0-2.6 2.1-3.8 2.2-3.9-1.2-1.8-3.1-2-3.7-2-1.6-.2-3.1.9-3.9.9-.8 0-2-.9-3.4-.9-1.7 0-3.3 1-4.2 2.6-1.8 3.1-.5 7.7 1.3 10.2.9 1.2 1.9 2.6 3.2 2.6 1.3-.1 1.8-.8 3.3-.8 1.6 0 2 .8 3.4.8 1.4 0 2.3-1.3 3.1-2.5 1-1.4 1.4-2.8 1.4-2.9 0 0-2.7-1-2.7-4.1zM13.9 5c.7-.9 1.2-2 1-3.2-1 0-2.3.7-3 1.6-.7.8-1.2 2-1.1 3.1 1.2.1 2.3-.6 3.1-1.5z" /></svg>
)

/* ---------------- splash ---------------- */
function Splash() {
  return (
    <div className="splash">
      <div className="splash-logo"><Shirt size={34} /></div>
      <h1>Drape</h1>
      <p>AI Virtual Try-On</p>
      <div className="splash-bar"><i /></div>
      <small>Powered by AI image generation</small>
    </div>
  )
}

/* ---------------- auth ---------------- */
function SocialRow({ onPick }) {
  return (
    <>
      <div className="social">
        <button onClick={() => onPick('Google')}><GoogleLogo /> Google</button>
        <button onClick={() => onPick('Apple')}><AppleLogo /> Apple</button>
      </div>
      <div className="or"><span>or</span></div>
    </>
  )
}

function Login({ setUser, reset, go, notify }) {
  const [email, setEmail] = useState(DEMO_USER.email)
  const [pw, setPw] = useState(DEMO_USER.password)
  const [show, setShow] = useState(false)
  const [remember, setRemember] = useState(true)
  const [busy, setBusy] = useState(false)
  const submit = e => {
    e?.preventDefault()
    if (email.trim().toLowerCase() !== DEMO_USER.email || pw !== DEMO_USER.password) {
      notify('Use the demo login shown above'); return
    }
    setBusy(true)
    setTimeout(() => { setUser({ name: DEMO_USER.name, email: DEMO_USER.email }); reset('home'); notify(`Welcome back, ${DEMO_USER.name.split(' ')[0]}`) }, 700)
  }
  const social = p => { setBusy(true); setTimeout(() => { setUser({ name: DEMO_USER.name, email: DEMO_USER.email, via: p }); reset('home'); notify(`Signed in with ${p} (demo)`) }, 700) }
  return (
    <form className="auth" onSubmit={submit}>
      <div className="auth-top"><span className="w40" /></div>
      <h1>Welcome Back</h1>
      <p className="sub">Sign in with your email and password to try on outfits with AI.</p>
      <div className="demo-chip"><Info size={14} /> Demo login: <b>{DEMO_USER.email}</b> / <b>{DEMO_USER.password}</b></div>
      <SocialRow onPick={social} />
      <label className="fld"><span>Email Address</span><div className="inp"><Mail size={16} /><input value={email} onChange={e => setEmail(e.target.value)} type="email" autoComplete="email" /></div></label>
      <label className="fld"><span>Password</span><div className="inp"><Lock size={16} /><input value={pw} onChange={e => setPw(e.target.value)} type={show ? 'text' : 'password'} autoComplete="current-password" /><button type="button" className="ghost" onClick={() => setShow(s => !s)} aria-label="Show password">{show ? <EyeOff size={17} /> : <Eye size={17} />}</button></div></label>
      <div className="split small-row">
        <label className="switch"><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)} /><i /> Remember me</label>
        <button type="button" className="link" onClick={() => notify('Password reset link sent (demo)')}>Forgot Password?</button>
      </div>
      <button className="btn-primary" disabled={busy}>{busy ? <span className="spin" /> : 'Sign In'}</button>
      <p className="foot">Don’t have an account? <button type="button" className="link b" onClick={() => go('signup')}>Sign Up</button></p>
    </form>
  )
}

function Signup({ setUser, reset, back }) {
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [pw, setPw] = useState('')
  const [done, setDone] = useState(false)
  const [busy, setBusy] = useState(false)
  const ok = name.trim().length > 1 && /\S+@\S+\.\S+/.test(email) && pw.length >= 6
  const submit = e => { e.preventDefault(); if (!ok) return; setBusy(true); setTimeout(() => { setBusy(false); setDone(true) }, 800) }
  return (
    <>
      <form className={`auth ${done ? 'dim' : ''}`} onSubmit={submit}>
        <div className="auth-top"><button type="button" className="icon-btn" onClick={back}><ArrowLeft size={20} /></button></div>
        <h1>Create your account</h1>
        <p className="sub">Add your name, email and a password to get started.</p>
        <SocialRow onPick={() => setDone(true)} />
        <label className="fld"><span>Full Name</span><div className="inp"><User size={16} /><input value={name} onChange={e => setName(e.target.value)} placeholder="Your full name" /></div></label>
        <label className="fld"><span>Email Address</span><div className="inp"><Mail size={16} /><input value={email} onChange={e => setEmail(e.target.value)} type="email" placeholder="you@example.com" /></div></label>
        <label className="fld"><span>Password</span><div className="inp"><Lock size={16} /><input value={pw} onChange={e => setPw(e.target.value)} type="password" placeholder="At least 6 characters" /></div></label>
        <button className="btn-primary" disabled={!ok || busy}>{busy ? <span className="spin" /> : 'Create Account'}</button>
        <p className="foot">Already have an account? <button type="button" className="link b" onClick={back}>Sign In</button></p>
      </form>
      {done && (
        <div className="sheet-wrap">
          <div className="sheet success">
            <div className="confetti">{Array.from({ length: 16 }).map((_, i) => <i key={i} style={{ '--a': `${i * 22.5}deg`, '--d': `${i % 3 * 90}ms` }} />)}</div>
            <div className="ok-badge"><Check size={30} strokeWidth={3} /></div>
            <h2>Successful!</h2>
            <p>Your account has been created.</p>
            <button className="btn-primary" onClick={() => { setUser({ name: name || DEMO_USER.name, email: email || DEMO_USER.email }); reset('home') }}>Browse Home</button>
          </div>
        </div>
      )}
    </>
  )
}

/* ---------------- home / catalogue ---------------- */
function HomeScreen({ user, garment, setGarment, startTryOn, liked, setLiked, history, notify }) {
  const [cat, setCat] = useState('All')
  const [q, setQ] = useState('')
  const list = GARMENTS.filter(g => (cat === 'All' || g.cat === cat) && g.name.toLowerCase().includes(q.trim().toLowerCase()))
  const toggleLike = id => setLiked(l => (l.includes(id) ? l.filter(x => x !== id) : [...l, id]))
  return (
    <div className="scroll with-nav">
      <div className="home-top">
        <div>
          <p>Good {greeting()},</p>
          <h1>{user?.name?.split(' ')[0] || 'there'} 👋</h1>
        </div>
        <div className="row">
          <button className="icon-btn" onClick={() => notify('No new notifications')}><Bell size={19} /></button>
          <img className="avatar" src={PHOTOS.avatar} alt="" />
        </div>
      </div>

      <div className="pad">
        <div className="hero" style={{ backgroundImage: `linear-gradient(100deg, rgba(11,11,15,.92) 30%, rgba(11,11,15,.25)), url(${PHOTOS.hero})` }}>
          <span className="pill"><Sparkles size={12} /> AI Try-On</span>
          <h2>See any outfit<br />on you, instantly</h2>
          <p>Take a selfie and our AI dresses you in the look.</p>
          <button onClick={() => startTryOn(garment || GARMENTS[0])}><Camera size={16} /> Start try-on</button>
        </div>

        <div className="searchbar"><Search size={17} /><input value={q} onChange={e => setQ(e.target.value)} placeholder="Search shirts, jackets, dresses…" /><button className="icon-btn sm" onClick={() => notify('Filters coming soon')}><SlidersHorizontal size={16} /></button></div>

        <div className="sec-head"><h2>Select clothes to try on</h2><span>{list.length} items</span></div>
        <div className="chips">
          {CATEGORIES.map(c => <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(c)}>{c}</button>)}
        </div>

        <div className="grid">
          {list.map(g => {
            const sel = garment?.id === g.id
            return (
              <article key={g.id} className={`gcard ${sel ? 'sel' : ''}`} onClick={() => setGarment(sel ? null : g)}>
                <div className="gimg">
                  <img src={garmentImg(g, 420)} alt={g.name} loading="lazy" />
                  <span className={`radio ${sel ? 'on' : ''}`}>{sel && <Check size={13} strokeWidth={3} />}</span>
                  <button className={`like ${liked.includes(g.id) ? 'on' : ''}`} onClick={e => { e.stopPropagation(); toggleLike(g.id) }} aria-label="Like"><Heart size={15} /></button>
                  {g.tag && <span className="tag">{g.tag}</span>}
                </div>
                <div className="gbody">
                  <small>{g.brand}</small>
                  <h3>{g.name}</h3>
                  <div className="split"><b>{money(g.price)}</b><span className="swatch" style={{ background: g.color }} /></div>
                </div>
              </article>
            )
          })}
          {!list.length && <p className="empty">No items match “{q}”.</p>}
        </div>

        {history.length > 0 && (
          <div className="recent-note"><History size={15} /> You have {history.length} saved look{history.length > 1 ? 's' : ''} in <b>Looks</b>.</div>
        )}
      </div>

      {garment && (
        <div className="cta-bar">
          <img src={garmentImg(garment, 120)} alt="" />
          <div className="grow"><small>1 item selected</small><b>{garment.name}</b></div>
          <button className="btn-primary sm" onClick={() => startTryOn(garment)}><Camera size={16} /> Try on</button>
        </div>
      )}
    </div>
  )
}
const greeting = () => { const h = new Date().getHours(); return h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening' }

/* ---------------- consent ---------------- */
function Consent({ setConsent, replace, back, garment }) {
  const [agree, setAgree] = useState(false)
  return (
    <div className="scroll">
      <Header title="Photo consent" onBack={back} />
      <div className="pad consent">
        <div className="shield"><ShieldCheck size={34} /></div>
        <h1>Before we take your photo</h1>
        <p className="sub">To show <b>{garment?.name || 'the outfit'}</b> on you, we need one photo of you.</p>
        <ul className="bullets">
          <li><Camera size={18} /><div><b>One front-camera photo</b><span>Face and shoulders, plain background works best.</span></div></li>
          <li><Sparkles size={18} /><div><b>Sent to an AI image service</b><span>Your photo and the garment image are sent to our AI partners (ByteDance Seedream via Kie.ai, or Google Gemini) only to create the preview. Their terms apply. Uploaded copies are deleted automatically within 24 hours.</span></div></li>
          <li><Lock size={18} /><div><b>Not stored on our servers</b><span>Our server passes the images on and keeps no copy. Saved looks stay on this phone only.</span></div></li>
          <li><Trash2 size={18} /><div><b>You stay in control</b><span>Delete your looks or withdraw consent at any time from your Profile.</span></div></li>
        </ul>
        <label className="check-row"><input type="checkbox" checked={agree} onChange={e => setAgree(e.target.checked)} /><i>{agree && <Check size={13} strokeWidth={3} />}</i>I agree to send my photo to the AI service to make my try-on preview.</label>
        <button className="btn-primary" disabled={!agree} onClick={() => { setConsent(true); replace('camera') }}>Agree &amp; open camera</button>
        <button className="btn-ghost" onClick={back}>Not now</button>
      </div>
    </div>
  )
}

/* ---------------- camera with auto-scan ---------------- */
function CameraScreen({ garment, setPhoto, replace, back, notify }) {
  const videoRef = useRef(null)
  const streamRef = useRef(null)
  const fileRef = useRef(null)
  const [facing, setFacing] = useState('user')
  const [phase, setPhase] = useState('starting') // starting | scanning | locked | error
  const [progress, setProgress] = useState(0)
  const [face, setFace] = useState(true)
  const [count, setCount] = useState(null)
  const [auto, setAuto] = useState(true)
  const [flash, setFlash] = useState(false)
  const [usingDetector, setUsingDetector] = useState(false)

  useEffect(() => {
    let cancelled = false
    setPhase('starting'); setProgress(0); setCount(null)
    ;(async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('unsupported')
        const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 1280 } }, audio: false })
        if (cancelled) { s.getTracks().forEach(t => t.stop()); return }
        streamRef.current = s
        const v = videoRef.current
        v.srcObject = s
        await v.play().catch(() => {})
        setPhase('scanning')
      } catch {
        if (!cancelled) setPhase('error')
      }
    })()
    return () => {
      cancelled = true
      streamRef.current?.getTracks().forEach(t => t.stop())
      streamRef.current = null
    }
  }, [facing])

  // auto scan: real FaceDetector where the browser has it, otherwise a timed pose lock
  useEffect(() => {
    if (phase !== 'scanning' || !auto) return
    let detector = null
    try { if ('FaceDetector' in window) detector = new window.FaceDetector({ fastMode: true, maxDetectedFaces: 1 }) } catch { detector = null }
    setUsingDetector(!!detector)
    let busy = false
    const id = setInterval(async () => {
      if (busy) return
      busy = true
      let found = true
      const v = videoRef.current
      if (detector && v && v.readyState >= 2) {
        try { found = (await detector.detect(v)).length > 0 } catch { detector = null }
      }
      setFace(found)
      setProgress(p => (found ? Math.min(100, p + 4.5) : Math.max(0, p - 8)))
      busy = false
    }, 110)
    return () => clearInterval(id)
  }, [phase, auto])

  const capture = useCallback(() => {
    const v = videoRef.current
    if (!v || !v.videoWidth) return
    const max = 1024
    const scale = Math.min(1, max / Math.max(v.videoWidth, v.videoHeight))
    const c = document.createElement('canvas')
    c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale)
    const g = c.getContext('2d')
    if (facing === 'user') { g.translate(c.width, 0); g.scale(-1, 1) }
    g.drawImage(v, 0, 0, c.width, c.height)
    setFlash(true)
    setTimeout(() => { setPhoto(c.toDataURL('image/jpeg', 0.9)); replace('review') }, 260)
  }, [facing, setPhoto, replace])

  useEffect(() => { if (progress >= 100 && phase === 'scanning') { setPhase('locked'); setCount(3) } }, [progress, phase])
  useEffect(() => {
    if (count === null) return
    if (count === 0) { capture(); return }
    const t = setTimeout(() => setCount(c => c - 1), 750)
    return () => clearTimeout(t)
  }, [count, capture])

  const onFile = async e => {
    const f = e.target.files?.[0]; if (!f) return
    try { setPhoto(await fileToDataUrl(f, 1024)); replace('review') } catch { notify('Could not read that image') }
  }
  const useDemo = async () => {
    try { notify('Loading demo model photo…'); setPhoto(await urlToDataUrl(PHOTOS.demoPerson, 1024)); replace('review') } catch { notify('Could not load demo photo') }
  }

  const hint = phase === 'starting' ? 'Starting camera…'
    : phase === 'locked' ? `Perfect! Hold still · ${count}`
      : !auto ? 'Tap the shutter when ready'
        : !face ? 'No face found. Move into the frame'
          : progress < 35 ? 'Scanning… fit your face & shoulders in the outline'
            : progress < 75 ? 'Detecting body pose…' : 'Almost there. Hold still'

  return (
    <div className="cam">
      <video ref={videoRef} playsInline muted className={facing === 'user' ? 'mirror' : ''} />
      {flash && <div className="flash" />}

      <div className="cam-top">
        <button className="glass" onClick={back} aria-label="Close"><X size={20} /></button>
        {garment && <div className="glass chip"><img src={garmentImg(garment, 80)} alt="" /><span>{garment.name}</span></div>}
        <button className={`glass ${auto ? 'lime' : ''}`} onClick={() => { setAuto(a => !a); setProgress(0); setCount(null); if (phase === 'locked') setPhase('scanning') }} aria-label="Auto scan"><Zap size={18} /></button>
      </div>

      {phase !== 'error' && (
        <div className={`guide ${phase === 'locked' ? 'locked' : ''}`}>
          <svg viewBox="0 0 300 400" preserveAspectRatio="xMidYMid meet">
            <ellipse cx="150" cy="128" rx="62" ry="78" />
            <path d="M28 400 C 34 300, 70 262, 118 250 Q 150 262 182 250 C 230 262, 266 300, 272 400" />
          </svg>
          {phase === 'scanning' && auto && <div className="scanline" />}
          {[0, 1, 2, 3].map(i => <i key={i} className={`corner c${i}`} />)}
          {count > 0 && <div className="count">{count}</div>}
        </div>
      )}

      {phase === 'error' && (
        <div className="cam-error">
          <div className="ce-icon"><Camera size={30} /></div>
          <h2>Camera not available</h2>
          <p>Allow camera access in your browser, or continue with a photo from your gallery.</p>
          <button className="btn-light" onClick={() => fileRef.current?.click()}><Upload size={17} /> Upload a photo</button>
          <button className="btn-outline-light" onClick={useDemo}><User size={17} /> Use demo model photo</button>
        </div>
      )}

      <div className="cam-bottom">
        {phase !== 'error' && (
          <div className="hint">
            <div className="hint-row"><ScanFace size={16} /> <span>{hint}</span></div>
            {auto && <div className="meter"><i style={{ width: `${phase === 'locked' ? 100 : progress}%` }} /></div>}
            <small>{auto ? (usingDetector ? 'Auto-scan · on-device face detection' : 'Auto-scan · pose lock') : 'Manual capture'}</small>
          </div>
        )}
        <div className="shutter-row">
          <button className="round" onClick={() => fileRef.current?.click()} aria-label="Gallery"><Images size={21} /></button>
          <button className="shutter" disabled={phase !== 'scanning' && phase !== 'locked'} onClick={capture} aria-label="Capture"><i /></button>
          <button className="round" onClick={() => setFacing(f => (f === 'user' ? 'environment' : 'user'))} aria-label="Flip camera"><SwitchCamera size={21} /></button>
        </div>
        <button className="demo-link" onClick={useDemo}>No camera? Use a demo model photo</button>
      </div>
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={onFile} />
    </div>
  )
}

/* ---------------- review ---------------- */
function Review({ photo, garment, replace }) {
  if (!photo) return null
  return (
    <div className="review">
      <img src={photo} alt="Your photo" />
      <div className="review-top"><span className="glass chip"><CircleCheck size={15} /> Photo captured</span></div>
      <div className="review-panel">
        <div className="pair">
          <div><img src={photo} alt="" /><span>You</span></div>
          <div className="plus">+</div>
          <div><img src={garmentImg(garment, 160)} alt="" /><span>{garment?.name}</span></div>
        </div>
        <div className="row gap">
          <button className="btn-outline-light" onClick={() => replace('camera')}><RefreshCw size={17} /> Retake</button>
          <button className="btn-light" onClick={() => replace('processing')}><Sparkles size={17} /> Generate look</button>
        </div>
      </div>
    </div>
  )
}

/* ---------------- processing (calls the API) ---------------- */
const STEPS = ['Scanning face & body pose', 'Reading garment shape & fabric', 'Generating your look with AI', 'Matching light & finishing']

function Processing({ photo, garment, setResult, replace, back, saveLook, notify }) {
  const [step, setStep] = useState(0)
  const [error, setError] = useState(null)
  const [elapsed, setElapsed] = useState(0)
  const alive = useRef(true)
  const started = useRef(false)

  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const finish = useCallback(async (image, mode, model) => {
    const res = { image, photo, garment, mode, model, at: Date.now() }
    setResult(res)
    saveLook(res)
    replace('result')
  }, [photo, garment, setResult, saveLook, replace])

  const run = useCallback(async () => {
    setError(null); setStep(0); setElapsed(0)
    try {
      const garmentData = await urlToDataUrl(garmentImg(garment, 900, true), 900)
      const out = await tryOnRequest({ personImage: photo, garmentImage: garmentData, garment })
      if (!alive.current) return
      setStep(STEPS.length)
      setTimeout(() => alive.current && finish(out.image, 'ai', out.model), 450)
    } catch (e) {
      if (alive.current) setError(e.message || 'Something went wrong')
    }
  }, [photo, garment, finish])

  useEffect(() => {
    if (started.current) return
    started.current = true
    run()
  }, [run])

  useEffect(() => {
    if (error) return
    const t = setInterval(() => {
      setElapsed(s => s + 1)
      setStep(s => Math.min(s + (Math.random() > 0.55 ? 1 : 0), STEPS.length - 1))
    }, 1600)
    return () => clearInterval(t)
  }, [error])

  const offline = async () => {
    try { finish(await compositePreview(photo, garmentImg(garment, 900, true)), 'offline') } catch { notify('Could not build preview') }
  }

  return (
    <div className="proc">
      <div className="proc-img">
        <img src={photo} alt="" />
        {!error && <><div className="shimmer" /><div className="mesh" /></>}
        <div className="garment-float"><img src={garmentImg(garment, 160)} alt="" /></div>
      </div>
      <div className="proc-panel">
        {!error ? (
          <>
            <h2><Sparkles size={18} /> Creating your look</h2>
            <p className="sub">{elapsed > 12 ? 'The server may be waking up. This can take up to a minute.' : 'This usually takes 10–25 seconds.'}</p>
            <ul className="steps">
              {STEPS.map((s, i) => (
                <li key={s} className={i < step ? 'done' : i === step ? 'now' : ''}>
                  <span>{i < step ? <Check size={13} strokeWidth={3} /> : i === step ? <i className="spin sm" /> : null}</span>{s}
                </li>
              ))}
            </ul>
            <button className="btn-ghost light" onClick={back}>Cancel</button>
          </>
        ) : (
          <>
            <h2 className="err">Couldn’t generate the look</h2>
            <p className="sub">{error}</p>
            <button className="btn-light" onClick={run}><RefreshCw size={17} /> Try again</button>
            <div className="row gap">
              <button className="btn-outline-light" onClick={offline}><Eye size={16} /> Offline preview</button>
              <button className="btn-outline-light" onClick={() => replace('handoff')}><ExternalLink size={16} /> Google Flow</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

/* ---------------- result with before/after ---------------- */
function Compare({ before, after }) {
  const [pos, setPos] = useState(50)
  const ref = useRef(null)
  const drag = useRef(false)
  const move = e => {
    if (!drag.current || !ref.current) return
    const r = ref.current.getBoundingClientRect()
    setPos(Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100)))
  }
  return (
    <div
      className="compare" ref={ref}
      onPointerDown={e => { drag.current = true; e.currentTarget.setPointerCapture(e.pointerId); move(e) }}
      onPointerMove={move}
      onPointerUp={() => { drag.current = false }}
    >
      <img src={after} alt="After" />
      <img src={before} alt="Before" style={{ clipPath: `inset(0 ${100 - pos}% 0 0)` }} />
      <span className="lbl l">Before</span><span className="lbl r">After</span>
      <div className="handle" style={{ left: `${pos}%` }}><i><ChevronRight size={14} className="flip" /><ChevronRight size={14} /></i></div>
    </div>
  )
}

function Result({ result, reset, replace, go, notify, setGarment }) {
  const [view, setView] = useState('compare')
  if (!result) return null
  const g = result.garment
  const save = () => {
    const a = document.createElement('a')
    a.href = result.image; a.download = `drape-${g.id}-${Date.now()}.png`; a.click()
    notify('Saved to Downloads')
  }
  const share = async () => {
    try {
      const file = await dataUrlToFile(result.image, `drape-${g.id}.png`)
      if (navigator.canShare?.({ files: [file] })) await navigator.share({ files: [file], title: 'My Drape look', text: `Trying on ${g.name}` })
      else { save(); notify('Sharing not supported here. Image saved instead') }
    } catch { /* cancelled */ }
  }
  return (
    <div className="scroll">
      <Header title="Virtual try on" onBack={() => reset('home')} right={<button className="icon-btn" onClick={share}><Share2 size={18} /></button>} />
      <div className="pad tight">
        <button className="clothes-row" onClick={() => { setGarment(g); reset('home') }}>
          <Shirt size={18} /><span>Clothes</span><b>1 item</b><ChevronRight size={16} />
        </button>

        <div className="seg">
          <button className={view === 'compare' ? 'on' : ''} onClick={() => setView('compare')}>Before / After</button>
          <button className={view === 'after' ? 'on' : ''} onClick={() => setView('after')}>Result</button>
        </div>

        <div className="result-frame">
          {view === 'compare' ? <Compare before={result.photo} after={result.image} /> : <img className="full" src={result.image} alt="Try-on result" />}
          <span className={`mode ${result.mode}`}>
            {result.mode === 'ai' ? <><Sparkles size={12} /> Generated with AI{result.model ? ` · ${result.model.split(' ')[0]}` : ''}</> : result.mode === 'flow' ? <><ExternalLink size={12} /> Imported from Google Flow</> : <><Info size={12} /> Offline demo preview</>}
          </span>
        </div>

        <div className="item-card">
          <img src={garmentImg(g, 160)} alt="" />
          <div className="grow"><small>{g.brand}</small><b>{g.name}</b><span>{money(g.price)}</span></div>
          <button className="btn-primary sm" onClick={() => notify('Added to bag')}><ShoppingBag size={15} /> Add</button>
        </div>

        <div className="actions">
          <button onClick={save}><Download size={19} /><span>Save</span></button>
          <button onClick={share}><Share2 size={19} /><span>Share</span></button>
          <button onClick={() => replace('camera')}><Camera size={19} /><span>Retake</span></button>
          <button onClick={() => go('handoff')}><ExternalLink size={19} /><span>Flow</span></button>
        </div>
        <button className="btn-primary" onClick={() => reset('home')}><Shirt size={17} /> Try another outfit</button>
        <p className="fine">AI previews are for guidance only. Fit, colour and fabric may differ from the real garment.</p>
      </div>
    </div>
  )
}

/* ---------------- manual Google Flow handoff (operator mode) ---------------- */
function Handoff({ photo, garment, back, setResult, replace, saveLook, notify }) {
  const fileRef = useRef(null)
  const prompt = buildPrompt(garment)
  const copy = async () => { try { await navigator.clipboard.writeText(prompt); notify('Prompt copied') } catch { notify('Copy failed. Select the text manually') } }
  const dl = (src, name) => { const a = document.createElement('a'); a.href = src; a.download = name; a.target = '_blank'; a.click() }
  const onImport = async e => {
    const f = e.target.files?.[0]; if (!f) return
    const image = await fileToDataUrl(f, 1400)
    const res = { image, photo, garment, mode: 'flow', at: Date.now() }
    setResult(res); saveLook(res); replace('result')
  }
  return (
    <div className="scroll">
      <Header title="Google Flow handoff" onBack={back} />
      <div className="pad">
        <p className="sub">Studio mode: an operator creates the look by hand in the official Google Flow app, then imports the result here.</p>
        <div className="step-card">
          <span className="num">1</span>
          <div className="grow">
            <b>Save both images</b>
            <div className="pair sm">
              {photo ? <button onClick={() => dl(photo, 'customer.jpg')}><img src={photo} alt="" /><span><Download size={12} /> Customer</span></button> : <div className="ph">No photo yet</div>}
              {garment && <button onClick={() => dl(garmentImg(garment, 1200, true), `${garment.id}.jpg`)}><img src={garmentImg(garment, 160)} alt="" /><span><Download size={12} /> Garment</span></button>}
            </div>
          </div>
        </div>
        <div className="step-card">
          <span className="num">2</span>
          <div className="grow">
            <b>Copy the try-on prompt</b>
            <pre className="prompt">{prompt}</pre>
            <button className="btn-outline sm" onClick={copy}><Copy size={15} /> Copy prompt</button>
          </div>
        </div>
        <div className="step-card">
          <span className="num">3</span>
          <div className="grow">
            <b>Generate in Google Flow</b>
            <p className="sub sm">Attach both images, paste the prompt and generate.</p>
            <a className="btn-outline sm" href="https://labs.google/fx/tools/flow" target="_blank" rel="noreferrer"><ExternalLink size={15} /> Open Google Flow</a>
          </div>
        </div>
        <div className="step-card">
          <span className="num">4</span>
          <div className="grow">
            <b>Import the result</b>
            <button className="btn-primary sm" onClick={() => fileRef.current?.click()}><ImagePlus size={15} /> Import generated image</button>
          </div>
        </div>
        <input ref={fileRef} type="file" accept="image/*" hidden onChange={onImport} />
      </div>
    </div>
  )
}

/* ---------------- looks (history) ---------------- */
function Looks({ history, setHistory, setResult, go, notify }) {
  const open = h => {
    const g = GARMENTS.find(x => x.id === h.garmentId) || GARMENTS[0]
    setResult({ image: h.image, photo: h.photo, garment: g, mode: h.mode, at: h.at }); go('result')
  }
  return (
    <div className="scroll with-nav">
      <Header title="My looks" right={history.length ? <button className="icon-btn" onClick={() => { setHistory([]); notify('Looks cleared') }}><Trash2 size={18} /></button> : null} />
      <div className="pad">
        {!history.length ? (
          <div className="empty-state">
            <div className="ce-icon dark"><Images size={28} /></div>
            <h2>No looks yet</h2>
            <p>Your try-on results are saved here on this phone.</p>
          </div>
        ) : (
          <div className="grid looks">
            {history.map(h => {
              const g = GARMENTS.find(x => x.id === h.garmentId)
              return (
                <button key={h.id} className="look" onClick={() => open(h)}>
                  <img src={h.image} alt="" />
                  <div><b>{g?.name || 'Look'}</b><small>{new Date(h.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} · {h.mode === 'ai' ? 'AI' : h.mode === 'flow' ? 'Flow' : 'Preview'}</small></div>
                </button>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}

/* ---------------- profile ---------------- */
function Profile({ user, setUser, consent, setConsent, history, setHistory, liked, reset, notify, server, checkServer }) {
  const label = { online: 'Online', checking: 'Checking…', offline: 'Unreachable', unconfigured: 'Missing API key' }[server.state]
  return (
    <div className="scroll with-nav">
      <Header title="Profile" />
      <div className="pad">
        <div className="profile-card">
          <img src={PHOTOS.avatar} alt="" />
          <div><b>{user?.name}</b><small>{user?.email}</small></div>
        </div>
        <div className="stats">
          <div><b>{history.length}</b><span>Looks</span></div>
          <div><b>{liked.length}</b><span>Liked</span></div>
          <div><b>{GARMENTS.length}</b><span>Catalogue</span></div>
        </div>

        <h3 className="group">AI service</h3>
        <div className="list">
          <div className="li"><Server size={18} /><div className="grow"><b>Try-on server</b><small className="mono">{API_URL}</small></div><span className={`state ${server.state}`}>{label}</span></div>
          {server.model && <div className="li"><Sparkles size={18} /><div className="grow"><b>Image model</b><small>{server.model}</small></div></div>}
          <button className="li" onClick={checkServer}><RefreshCw size={18} /><div className="grow"><b>Check connection</b></div><ChevronRight size={16} /></button>
        </div>

        <h3 className="group">Privacy</h3>
        <div className="list">
          <div className="li"><ShieldCheck size={18} /><div className="grow"><b>Photo consent</b><small>{consent ? 'Given. Photos may be sent to the AI service' : 'Not given'}</small></div>
            <label className="switch"><input type="checkbox" checked={consent} onChange={e => { setConsent(e.target.checked); notify(e.target.checked ? 'Consent given' : 'Consent withdrawn') }} /><i /></label></div>
          <button className="li" onClick={() => { setHistory([]); notify('All looks deleted') }}><Trash2 size={18} /><div className="grow"><b>Delete my looks</b><small>Removes all saved results from this phone</small></div><ChevronRight size={16} /></button>
        </div>

        <button className="btn-outline danger" onClick={() => { setUser(null); reset('login') }}><LogOut size={17} /> Log out</button>
        <p className="fine center">Drape prototype v1.0 · Android</p>
      </div>
    </div>
  )
}
