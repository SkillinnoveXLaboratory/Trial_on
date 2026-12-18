import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, BackHandler, StyleSheet, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import * as SplashScreen from 'expo-splash-screen'
import { absUrl, request, setDeviceId, setSessionEndedHandler } from '../lib/api'
import { getDeviceId, useSession, useStored } from '../lib/store'
import { colors } from '../lib/theme'
import { BottomNav, Toast } from '../components/ui'
import { Login, Signup, Splash, Welcome } from '../screens/auth'
import { Home } from '../screens/home'
import { Consent } from '../screens/tryon'
import { LiveCamera, LiveJob, VideoResult } from '../screens/live'
import { Credits, GarmentForm, Garments } from '../screens/org'
import { Looks, Profile } from '../screens/account'

const TABS = ['home', 'garments', 'looks', 'profile']
const FULL_BLEED = ['liveCamera'] // dark camera screens draw under the status bar
const MAX_LOOKS = 12

// Only the fields a saved look needs, so AsyncStorage stays small.
const slimGarment = g => (g ? { _id: g._id, name: g.name, brand: g.brand, category: g.category, image: g.image, price: g.price } : null)

export default function Index() {
  const insets = useSafeAreaInsets()
  const [session, setSession, sessionReady] = useSession()
  const [mode, setMode, modeReady] = useStored('drape_mode', null) // 'guest' once chosen; org mode comes from the session
  const [consent, setConsent, consentReady] = useStored('drape_consent', false)
  const [history, setHistory, historyReady] = useStored('drape_looks', [])
  const [liked, setLiked] = useStored('drape_liked', [])
  const [booted, setBooted] = useState(false)
  const [stack, setStack] = useState([{ name: 'splash' }])
  const [catalog, setCatalog] = useState({ products: [], loading: true, error: '' })
  const [garment, setGarment] = useState(null)
  const [liveJob, setLiveJob] = useState(null)
  const [costs, setCosts] = useState(null)
  const [toast, setToast] = useState('')
  const toastTimer = useRef(null)

  const isOrg = session?.user?.role === 'org'
  const token = isOrg ? session.token : undefined
  const looks = history.filter(h => h.kind === 'video') // photo looks from older versions are hidden
  const top = stack[stack.length - 1]
  const screen = top.name

  /* ---------- helpers ---------- */
  const notify = useCallback(msg => {
    clearTimeout(toastTimer.current)
    setToast(msg)
    toastTimer.current = setTimeout(() => setToast(''), 2800)
  }, [])
  const go = useCallback((name, params) => setStack(s => [...s, { name, params }]), [])
  const replace = useCallback((name, params) => setStack(s => [...s.slice(0, -1), { name, params }]), [])
  const reset = useCallback((name, params) => setStack([{ name, params }]), [])
  const back = useCallback(() => setStack(s => (s.length > 1 ? s.slice(0, -1) : s[0].name !== 'home' && TABS.includes(s[0].name) ? [{ name: 'home' }] : s)), [])
  const onTab = useCallback(name => reset(name), [reset])

  const onBalance = useCallback(balance => {
    setSession(s => (s && s.user && s.user.credits !== balance ? { ...s, user: { ...s.user, credits: balance } } : s))
  }, [setSession])

  const signOut = useCallback(() => {
    setSession(null)
    setMode(null)
    setLiveJob(null)
    setGarment(null)
    reset('welcome')
  }, [setSession, setMode, reset])

  /* ---------- boot ---------- */
  useEffect(() => {
    getDeviceId().then(setDeviceId)
    SplashScreen.hideAsync().catch(() => {})
    const t = setTimeout(() => setBooted(true), 1300)
    return () => clearTimeout(t)
  }, [])
  const storesReady = sessionReady && modeReady && consentReady && historyReady
  useEffect(() => {
    if (!booted || !storesReady || screen !== 'splash') return
    // Signed-in organisations and returning guests open straight on Home; first launch sees Welcome.
    reset(session?.user?.role === 'org' || mode === 'guest' ? 'home' : 'welcome')
  }, [booted, storesReady, screen, session, mode, reset])

  // The server says the session is no longer valid (expired, password changed, suspended).
  useEffect(() => {
    setSessionEndedHandler(err => {
      setSession(null)
      setMode('guest')
      reset('home')
      notify(err?.message || 'You were signed out. Please sign in again.')
    })
    return () => setSessionEndedHandler(null)
  }, [setSession, setMode, reset, notify])

  /* ---------- account + catalogue ---------- */
  const refreshMe = useCallback(async () => {
    if (!token) return
    try {
      const out = await request('/api/auth/me', { token })
      setSession(s => (s ? { ...s, user: out.user } : s))
    } catch { /* offline: keep cached user */ }
    request('/api/credits', { token }).then(c => setCosts(c.costs)).catch(() => {})
  }, [token, setSession])
  useEffect(() => { refreshMe() }, [refreshMe])
  useEffect(() => {
    const sub = AppState.addEventListener('change', st => { if (st === 'active') refreshMe() })
    return () => sub.remove()
  }, [refreshMe])

  const inApp = screen !== 'splash' && screen !== 'welcome'
  const reloadCatalog = useCallback(async () => {
    setCatalog(c => ({ ...c, loading: true, error: '' }))
    try {
      const out = token ? await request('/api/products?status=active', { token }) : await request('/api/products/public')
      setCatalog({ products: out.products, loading: false, error: '' })
      setGarment(g => (g && out.products.some(p => p._id === g._id) ? out.products.find(p => p._id === g._id) : null))
    } catch (e) {
      setCatalog(c => ({ ...c, loading: false, error: e.message }))
    }
  }, [token])
  useEffect(() => { if (inApp) reloadCatalog() }, [inApp, reloadCatalog])

  /* ---------- looks (kept on this phone) ---------- */
  const saveLook = useCallback(look => {
    const id = look.id || String(Date.now())
    const entry = { id, kind: 'video', videoUrl: look.videoUrl, garment: slimGarment(look.garment), at: look.at || Date.now() }
    setHistory(h => [entry, ...h.filter(x => x.id !== id && x.kind === 'video')].slice(0, MAX_LOOKS))
  }, [setHistory])
  const setLooks = useCallback(next => setHistory(h => (typeof next === 'function' ? next(h.filter(x => x.kind === 'video')) : next)), [setHistory])
  const openLook = useCallback(look => go('videoLook', look), [go])

  /* ---------- live job keeps running when the user leaves its screen ---------- */
  useEffect(() => {
    if (!liveJob || screen === 'liveJob') return undefined
    const id = setInterval(async () => {
      try {
        const out = await request(`/api/jobs/${liveJob.job._id}`, { token })
        if (out.job.status === 'done') {
          saveLook({ id: String(out.job._id), videoUrl: absUrl(out.job.resultUrl), garment: liveJob.garment })
          notify('Your try-on video is ready in Looks')
          setLiveJob(null)
        } else if (out.job.status === 'failed') {
          notify(`Try-on failed${out.job.refunded ? (token ? '. Credits refunded' : '. Your free try-on was given back') : ''}`)
          setLiveJob(null)
          refreshMe()
        }
      } catch { /* retry next tick */ }
    }, 5000)
    return () => clearInterval(id)
  }, [liveJob, token, screen, saveLook, notify, refreshMe])

  /* ---------- try-on: live video for everyone ---------- */
  const startTryOn = useCallback(g => {
    if (!g) { notify(isOrg ? 'Add a garment first' : 'Choose a garment first'); return }
    setGarment(g)
    go(consent ? 'liveCamera' : 'consent')
  }, [consent, go, notify, isOrg])
  const onTry = useCallback(() => startTryOn(garment || catalog.products[0]), [garment, catalog.products, startTryOn])
  const onTryError = useCallback(e => {
    if (e?.code === 'INSUFFICIENT_CREDITS') replace('credits')
    else if (e?.code === 'GUEST_LIMIT' || e?.code === 'GUEST_DISABLED') replace('login')
  }, [replace])

  /* ---------- Android back ---------- */
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (stack.length > 1 || (TABS.includes(screen) && screen !== 'home')) { back(); return true }
      if (screen === 'login' || screen === 'signup') { reset(isOrg || mode === 'guest' ? 'home' : 'welcome'); return true }
      return false
    })
    return () => sub.remove()
  }, [stack.length, screen, back, reset, isOrg, mode])

  /* ---------- auth callbacks ---------- */
  const onSignedIn = useCallback(out => {
    if (!out?.token || out.user?.role !== 'org') { notify('Please use an organisation account'); return }
    setSession({ token: out.token, user: out.user })
    setMode('guest') // after sign-out the app falls back to guest mode instead of the welcome screen
    setGarment(null)
    reset('home')
    notify(`Welcome, ${out.user.orgName || out.user.name}`)
  }, [setSession, setMode, reset, notify])

  /* ---------- render ---------- */
  const navPad = 78 + insets.bottom
  const shared = { notify, go, back, replace, reset, navPad }
  const p = top.params

  const content = (() => {
    switch (screen) {
      case 'splash': return <Splash />
      case 'welcome': return <Welcome onGuest={() => { setMode('guest'); reset('home') }} onLogin={() => go('login')} onSignup={() => go('signup')} />
      case 'login': return <Login onBack={back} onSuccess={onSignedIn} onSignup={() => replace('signup')} notify={notify} />
      case 'signup': return <Signup onBack={back} onSuccess={onSignedIn} />
      case 'home': return (
        <Home user={session?.user} isOrg={isOrg} catalog={catalog} reloadCatalog={reloadCatalog} garment={garment} setGarment={setGarment}
          liked={liked} setLiked={setLiked} history={looks} startTryOn={startTryOn} {...shared} />
      )
      case 'garments': return isOrg ? <Garments token={token} reloadCatalog={reloadCatalog} {...shared} /> : null
      case 'garmentForm': return <GarmentForm token={token} product={p} reloadCatalog={reloadCatalog} {...shared} />
      case 'credits': return <Credits token={token} user={session?.user} onBalance={onBalance} {...shared} />
      case 'looks': return <Looks history={looks} setHistory={setLooks} openLook={openLook} {...shared} />
      case 'profile': return (
        <Profile session={session} setSession={setSession} isOrg={isOrg} consent={consent} setConsent={setConsent}
          history={looks} setHistory={setLooks} signOut={signOut} {...shared} />
      )
      case 'consent': return <Consent garment={garment} back={back} onAgree={() => { setConsent(true); replace('liveCamera') }} />
      case 'liveCamera': return (
        <LiveCamera garment={garment} token={token} isOrg={isOrg} unlimited={!!session?.user?.unlimitedCredits} costs={costs} onError={onTryError}
          onJob={out => { const j = { ...out, garment }; setLiveJob(j); replace('liveJob', j) }} {...shared} />
      )
      case 'liveJob': return (
        <LiveJob job={p} token={token} isOrg={isOrg} saveLook={saveLook} onBalance={onBalance}
          again={() => replace('liveCamera')} onFinished={() => setLiveJob(null)} {...shared} />
      )
      case 'videoLook': return <VideoResult url={p.videoUrl} garment={p.garment} reset={reset} onBack={back} notify={notify} />
      default: return null
    }
  })()

  const fullBleed = FULL_BLEED.includes(screen)
  const dark = fullBleed || screen === 'splash'
  const showNav = TABS.includes(screen)
  return (
    <View style={[st.root, dark && { backgroundColor: screen === 'splash' ? colors.ink : '#000' }]}>
      <StatusBar style={dark ? 'light' : 'dark'} />
      {fullBleed || screen === 'splash' ? content : (
        <SafeAreaView style={{ flex: 1 }} edges={showNav ? ['top'] : ['top', 'bottom']}>{content}</SafeAreaView>
      )}
      {showNav ? <BottomNav screen={screen} onTab={onTab} onTry={onTry} isOrg={isOrg} /> : null}
      <Toast message={toast} bottom={showNav ? navPad + 12 : insets.bottom + 30} />
    </View>
  )
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#fff' },
})
