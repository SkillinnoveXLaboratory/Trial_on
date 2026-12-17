import { useCallback, useEffect, useRef, useState } from 'react'
import { AppState, BackHandler, StyleSheet, View } from 'react-native'
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context'
import { StatusBar } from 'expo-status-bar'
import * as SplashScreen from 'expo-splash-screen'
import { Camera, Video } from 'lucide-react-native'
import { absUrl, request, setDeviceId, setSessionEndedHandler } from '../lib/api'
import { getDeviceId, useSession, useStored } from '../lib/store'
import { dataUrlToFile, thumbDataUrl } from '../lib/media'
import { colors } from '../lib/theme'
import { BottomNav, Btn, Sheet, T, Toast } from '../components/ui'
import { Login, Signup, Splash, Welcome } from '../screens/auth'
import { Home } from '../screens/home'
import { CameraScreen, Consent, Processing, Result, Review } from '../screens/tryon'
import { LiveCamera, LiveJob, VideoResult } from '../screens/live'
import { Credits, GarmentForm, Garments } from '../screens/org'
import { Looks, Profile } from '../screens/account'

const TABS = ['home', 'garments', 'looks', 'profile']
const FULL_BLEED = ['camera', 'review', 'processing', 'liveCamera'] // dark camera screens draw under the status bar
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
  const [photo, setPhoto] = useState(null)
  const [result, setResult] = useState(null)
  const [liveJob, setLiveJob] = useState(null)
  const [chooser, setChooser] = useState(null)
  const [costs, setCosts] = useState(null)
  const [toast, setToast] = useState('')
  const toastTimer = useRef(null)

  const isOrg = session?.user?.role === 'org'
  const token = isOrg ? session.token : undefined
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
  const saveLook = useCallback(async look => {
    const id = look.id || String(Date.now())
    let entry = { id, kind: look.kind || 'photo', garment: slimGarment(look.garment), at: look.at || Date.now() }
    try {
      if (entry.kind === 'video') entry = { ...entry, videoUrl: look.videoUrl }
      else {
        const after = await thumbDataUrl(await dataUrlToFile(look.image), 520)
        const before = look.photoUri ? await thumbDataUrl(look.photoUri, 520) : null
        entry = { ...entry, image: after, photo: before, model: look.model }
      }
    } catch {
      return // a failed thumbnail must not break the result screen
    }
    setHistory(h => [entry, ...h.filter(x => x.id !== id)].slice(0, MAX_LOOKS))
  }, [setHistory])

  const openLook = useCallback(look => {
    if (look.kind === 'video') { go('videoLook', look); return }
    setResult({ image: look.image, photo: look.photo || look.image, garment: look.garment, mode: 'ai', model: look.model })
    go('result')
  }, [go])

  /* ---------- live job keeps running when the user leaves its screen ---------- */
  useEffect(() => {
    if (!liveJob || !token || screen === 'liveJob') return undefined
    const id = setInterval(async () => {
      try {
        const out = await request(`/api/jobs/${liveJob.job._id}`, { token })
        if (out.job.status === 'done') {
          saveLook({ id: String(out.job._id), kind: 'video', videoUrl: absUrl(out.job.resultUrl), garment: liveJob.garment })
          notify('Your live try-on video is ready in Looks')
          setLiveJob(null)
        } else if (out.job.status === 'failed') {
          notify(`Live try-on failed${out.job.refunded ? '. Credits refunded' : ''}`)
          setLiveJob(null)
          refreshMe()
        }
      } catch { /* retry next tick */ }
    }, 5000)
    return () => clearInterval(id)
  }, [liveJob, token, screen, saveLook, notify, refreshMe])

  /* ---------- try-on entry points ---------- */
  const startTryOn = useCallback(g => {
    if (!g) { notify(isOrg ? 'Add a garment first' : 'Choose a garment first'); return }
    setGarment(g)
    setChooser(null)
    go(consent ? 'camera' : 'consent')
  }, [consent, go, notify, isOrg])
  const startLive = useCallback(g => {
    if (!g) { notify('Add a garment first'); return }
    if (!isOrg) { notify('Live try-on is for organisation accounts'); return }
    setGarment(g)
    setChooser(null)
    go(consent ? 'liveCamera' : 'consent', { next: 'liveCamera' })
  }, [consent, go, notify, isOrg])
  const onTry = useCallback(() => {
    const g = garment || catalog.products[0]
    if (!g) { notify(isOrg ? 'Add a garment first' : 'Choose a garment first'); return }
    if (isOrg) setChooser(g)
    else startTryOn(g)
  }, [garment, catalog.products, isOrg, startTryOn, notify])

  /* ---------- Android back ---------- */
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (chooser) { setChooser(null); return true }
      if (screen === 'processing') return true // the request is already running; wait for it
      if (stack.length > 1 || (TABS.includes(screen) && screen !== 'home')) { back(); return true }
      if (screen === 'login' || screen === 'signup') { reset(isOrg || mode === 'guest' ? 'home' : 'welcome'); return true }
      return false
    })
    return () => sub.remove()
  }, [stack.length, screen, chooser, back, reset, isOrg, mode])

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
          liked={liked} setLiked={setLiked} history={history} startTryOn={startTryOn} startLive={startLive} {...shared} />
      )
      case 'garments': return isOrg ? <Garments token={token} reloadCatalog={reloadCatalog} {...shared} /> : null
      case 'garmentForm': return <GarmentForm token={token} product={p} reloadCatalog={reloadCatalog} {...shared} />
      case 'credits': return <Credits token={token} user={session?.user} onBalance={onBalance} {...shared} />
      case 'looks': return <Looks history={history} setHistory={setHistory} openLook={openLook} {...shared} />
      case 'profile': return (
        <Profile session={session} setSession={setSession} isOrg={isOrg} consent={consent} setConsent={setConsent}
          history={history} setHistory={setHistory} signOut={signOut} {...shared} />
      )
      case 'consent': return <Consent garment={garment} back={back} onAgree={() => { setConsent(true); replace(p?.next || 'camera') }} />
      case 'camera': return <CameraScreen garment={garment} setPhoto={setPhoto} {...shared} />
      case 'review': return <Review photo={photo} garment={garment} isOrg={isOrg} costs={costs} {...shared} />
      case 'processing': return (
        <Processing photo={photo} garment={garment} token={token} setResult={setResult} saveLook={saveLook} onBalance={onBalance} {...shared} />
      )
      case 'result': return <Result result={result} setGarment={setGarment} isOrg={isOrg} {...shared} />
      case 'liveCamera': return (
        <LiveCamera garment={garment} token={token} costs={costs} goPhoto={() => replace(consent ? 'camera' : 'consent')}
          onJob={out => { const j = { ...out, garment }; setLiveJob(j); replace('liveJob', j) }} {...shared} />
      )
      case 'liveJob': return (
        <LiveJob job={p} token={token} saveLook={saveLook} onBalance={onBalance}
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
      <Sheet visible={!!chooser} onClose={() => setChooser(null)}>
        <T w={800} size={19}>How do you want to try it on?</T>
        <T size={12.5} color={colors.muted} style={{ marginTop: 4, marginBottom: 16 }} numberOfLines={1}>{chooser?.name}</T>
        <View style={{ gap: 10 }}>
          <Btn title={`Photo try-on${costs ? ` · ${costs.photo} credit${costs.photo === 1 ? '' : 's'}` : ''}`} icon={Camera} onPress={() => startTryOn(chooser)} />
          <Btn title={`Live video try-on${costs ? ` · ${costs.video} credits` : ''}`} kind="lime" icon={Video} onPress={() => startLive(chooser)} />
          <Btn title="Cancel" kind="ghost" onPress={() => setChooser(null)} />
        </View>
      </Sheet>
    </View>
  )
}

const st = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#fff' },
})
