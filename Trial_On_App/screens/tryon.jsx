import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Animated, Easing, PanResponder, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { CameraView, useCameraPermissions } from 'expo-camera'
import * as ImagePicker from 'expo-image-picker'
import * as Haptics from 'expo-haptics'
import { Image } from 'expo-image'
import Svg, { Ellipse, Path } from 'react-native-svg'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Camera, Check, ChevronRight, CircleCheck, Coins, Download, Images, Info, Lock, RefreshCw, ScanFace, Share2, ShieldCheck, Shirt, Sparkles, SwitchCamera, Trash2, X, Zap } from 'lucide-react-native'
import { garmentThumb, request } from '../lib/api'
import { dataUrlToFile, saveToGallery, shareFile, toJpeg } from '../lib/media'
import { money } from '../lib/format'
import { colors, shadow } from '../lib/theme'
import { Btn, Header, IconBtn, T } from '../components/ui'

/* ---------------- consent ---------------- */
export function Consent({ garment, onAgree, back }) {
  const [agree, setAgree] = useState(false)
  const items = [
    [Camera, 'One front-camera photo', 'Face and shoulders, plain background works best.'],
    [Sparkles, 'Sent to an AI image service', 'Your photo and the garment image are sent to our AI partners (ByteDance Seedream via Kie.ai, or Google Gemini) only to create the preview. Their terms apply. Uploaded copies are deleted automatically within 24 hours.'],
    [Lock, 'Not stored on our servers', 'Our server passes the images on and keeps no copy. Saved looks stay on this phone only.'],
    [Trash2, 'You stay in control', 'Delete your looks or withdraw consent at any time from your Profile.'],
  ]
  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 30 }}>
      <Header title="Photo consent" onBack={back} />
      <View style={{ paddingHorizontal: 18 }}>
        <View style={st.shield}><ShieldCheck size={34} color="#4d7c0f" /></View>
        <T w={800} size={24} style={{ letterSpacing: -0.4, marginBottom: 6 }}>Before we take your photo</T>
        <T size={13} color={colors.muted} style={{ lineHeight: 19 }}>To show <T w={700} size={13}>{garment?.name || 'the outfit'}</T> on you, we need one photo of you.</T>
        <View style={{ gap: 10, marginVertical: 20 }}>
          {items.map(([Icon, title, text]) => (
            <View key={title} style={st.bullet}>
              <Icon size={18} color={colors.ink} style={{ marginTop: 2 }} />
              <View style={{ flex: 1 }}>
                <T w={700} size={13.5}>{title}</T>
                <T size={12} color={colors.muted} style={{ lineHeight: 18, marginTop: 2 }}>{text}</T>
              </View>
            </View>
          ))}
        </View>
        <Pressable style={st.checkRow} onPress={() => setAgree(a => !a)} accessibilityRole="checkbox" accessibilityState={{ checked: agree }}>
          <View style={[st.check, agree && { backgroundColor: colors.ink, borderColor: colors.ink }]}>{agree ? <Check size={13} strokeWidth={3} color="#fff" /> : null}</View>
          <T w={600} size={13} style={{ flex: 1, lineHeight: 19 }}>I agree to send my photo to the AI service to make my try-on preview.</T>
        </Pressable>
        <Btn title="Agree & open camera" disabled={!agree} onPress={onAgree} />
        <Btn title="Not now" kind="ghost" onPress={back} style={{ marginTop: 6 }} />
      </View>
    </ScrollView>
  )
}

/* ---------------- camera with auto-scan ---------------- */
export function CameraScreen({ garment, setPhoto, replace, back, notify }) {
  const insets = useSafeAreaInsets()
  const [perm, requestPerm] = useCameraPermissions()
  const cam = useRef(null)
  const [facing, setFacing] = useState('front')
  const [ready, setReady] = useState(false)
  const [auto, setAuto] = useState(true)
  const [progress, setProgress] = useState(0)
  const [count, setCount] = useState(null)
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState(false)
  const scan = useRef(new Animated.Value(0)).current
  const locked = count !== null

  useEffect(() => { if (perm && !perm.granted && perm.canAskAgain) requestPerm() }, [perm, requestPerm])
  useEffect(() => {
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(scan, { toValue: 1, duration: 2000, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
      Animated.timing(scan, { toValue: 0, duration: 2000, easing: Easing.inOut(Easing.ease), useNativeDriver: true }),
    ]))
    loop.start()
    return () => loop.stop()
  }, [scan])

  // Pose lock: the customer holds still inside the outline for ~2.5 s, then a 3-2-1 countdown.
  useEffect(() => {
    if (!ready || !auto || locked || busy) return undefined
    const id = setInterval(() => setProgress(p => Math.min(100, p + 4.5)), 110)
    return () => clearInterval(id)
  }, [ready, auto, locked, busy])
  useEffect(() => { if (progress >= 100 && !locked) { setCount(3); Haptics.selectionAsync().catch(() => {}) } }, [progress, locked])

  const capture = useCallback(async () => {
    if (!cam.current || busy) return
    setBusy(true)
    setFlash(true)
    setTimeout(() => setFlash(false), 280)
    try {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {})
      const pic = await cam.current.takePictureAsync({ quality: 0.9, skipProcessing: false })
      setPhoto(await toJpeg(pic.uri, { width: 960 }))
      replace('review')
    } catch {
      notify('Could not take the photo. Please try again.')
      setBusy(false)
      setCount(null)
      setProgress(0)
    }
  }, [busy, setPhoto, replace, notify])

  useEffect(() => {
    if (count === null) return undefined
    if (count === 0) { capture(); return undefined }
    const t = setTimeout(() => setCount(c => c - 1), 750)
    return () => clearTimeout(t)
  }, [count, capture])

  const pickFromGallery = async () => {
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.9 })
    if (res.canceled || !res.assets?.[0]) return
    try {
      setBusy(true)
      setPhoto(await toJpeg(res.assets[0].uri, { width: 960 }))
      replace('review')
    } catch {
      setBusy(false)
      notify('Could not read that image')
    }
  }

  const resetScan = () => { setProgress(0); setCount(null) }
  const hint = !ready ? 'Starting camera…' : locked ? `Perfect! Hold still · ${count}` : !auto ? 'Tap the shutter when ready'
    : progress < 35 ? 'Scanning… fit your face & shoulders in the outline' : progress < 75 ? 'Detecting body pose…' : 'Almost there. Hold still'

  if (!perm) return <View style={st.black} />
  if (!perm.granted) {
    return (
      <View style={[st.black, st.camError, { paddingTop: insets.top + 40 }]}>
        <View style={st.ceIcon}><Camera size={30} color="#fff" /></View>
        <T w={800} size={20} color="#fff">Camera not available</T>
        <T size={13} color="rgba(255,255,255,0.6)" style={{ textAlign: 'center', lineHeight: 19, marginBottom: 10 }}>Allow camera access, or continue with a photo from your gallery.</T>
        {perm.canAskAgain ? <Btn title="Allow camera" kind="light" icon={Camera} onPress={requestPerm} style={{ alignSelf: 'stretch' }} /> : null}
        <Btn title="Choose from gallery" kind="outlineLight" icon={Images} onPress={pickFromGallery} style={{ alignSelf: 'stretch' }} />
        <Btn title="Close" kind="ghostLight" onPress={back} />
      </View>
    )
  }

  return (
    <View style={st.black}>
      <CameraView ref={cam} style={StyleSheet.absoluteFill} facing={facing} mode="picture" mirror={facing === 'front'} onCameraReady={() => setReady(true)} />
      {flash ? <View style={[StyleSheet.absoluteFill, { backgroundColor: '#fff', zIndex: 30 }]} /> : null}

      <View style={[st.camTop, { top: insets.top + 10 }]}>
        <IconBtn icon={X} onPress={back} label="Close" dark size={42} />
        {garment ? (
          <View style={st.glassChip}>
            <Image source={{ uri: garmentThumb(garment, 80) }} style={st.chipImg} />
            <T w={700} size={12} color="#fff" numberOfLines={1} style={{ maxWidth: 150 }}>{garment.name}</T>
          </View>
        ) : null}
        <Pressable onPress={() => { setAuto(a => !a); resetScan() }} style={[st.round42, auto && { backgroundColor: colors.lime }]} accessibilityLabel="Auto scan">
          <Zap size={18} color={auto ? colors.ink : '#fff'} />
        </Pressable>
      </View>

      <View pointerEvents="none" style={st.guide}>
        <Svg viewBox="0 0 300 400" width="100%" height="100%">
          <Ellipse cx="150" cy="128" rx="62" ry="78" fill="none" stroke={locked ? colors.lime : 'rgba(255,255,255,0.85)'} strokeWidth={locked ? 3.5 : 2.5} strokeDasharray={locked ? undefined : '8 8'} />
          <Path d="M28 400 C 34 300, 70 262, 118 250 Q 150 262 182 250 C 230 262, 266 300, 272 400" fill="none" stroke={locked ? colors.lime : 'rgba(255,255,255,0.85)'} strokeWidth={locked ? 3.5 : 2.5} strokeDasharray={locked ? undefined : '8 8'} />
        </Svg>
        {ready && auto && !locked ? (
          <Animated.View style={[st.scanline, { transform: [{ translateY: scan.interpolate({ inputRange: [0, 1], outputRange: [-10, 330] }) }] }]} />
        ) : null}
        {count > 0 ? <View style={st.countWrap}><T w={800} size={96} color="#fff">{count}</T></View> : null}
      </View>

      <View style={[st.camBottom, { paddingBottom: insets.bottom + 22 }]}>
        <View style={st.hint}>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
            <ScanFace size={16} color={colors.lime} />
            <T w={700} size={13} color="#fff" style={{ flex: 1 }}>{hint}</T>
          </View>
          {auto ? <View style={st.meter}><View style={[st.meterFill, { width: `${locked ? 100 : progress}%` }]} /></View> : null}
          <T size={10.5} color="rgba(255,255,255,0.5)" style={{ marginTop: auto ? 0 : 6 }}>{auto ? 'Auto-scan · pose lock' : 'Manual capture'}</T>
        </View>
        <View style={st.shutterRow}>
          <Pressable style={st.round} onPress={pickFromGallery} accessibilityLabel="Gallery"><Images size={21} color="#fff" /></Pressable>
          <Pressable style={[st.shutter, (!ready || busy) && { opacity: 0.4 }]} disabled={!ready || busy} onPress={capture} accessibilityLabel="Take photo">
            {busy ? <ActivityIndicator color="#fff" /> : <View style={st.shutterIn} />}
          </Pressable>
          <Pressable style={st.round} onPress={() => { setFacing(f => (f === 'front' ? 'back' : 'front')); setReady(false); resetScan() }} accessibilityLabel="Flip camera">
            <SwitchCamera size={21} color="#fff" />
          </Pressable>
        </View>
      </View>
    </View>
  )
}

/* ---------------- review ---------------- */
export function Review({ photo, garment, replace, isOrg, costs }) {
  const insets = useSafeAreaInsets()
  if (!photo) return null
  return (
    <View style={st.black}>
      <Image source={{ uri: photo.uri }} style={StyleSheet.absoluteFill} contentFit="cover" />
      <View style={[st.reviewTop, { top: insets.top + 12 }]}>
        <View style={[st.glassChip, { paddingHorizontal: 14 }]}><CircleCheck size={15} color={colors.lime} /><T w={700} size={12} color={colors.lime}>Photo captured</T></View>
      </View>
      <View style={[st.panel, { bottom: insets.bottom + 26 }]}>
        <View style={st.pair}>
          <View style={{ alignItems: 'center' }}><Image source={{ uri: photo.uri }} style={st.pairImg} /><T w={600} size={11} color="rgba(255,255,255,0.75)">You</T></View>
          <T w={800} size={22} color={colors.lime}>+</T>
          <View style={{ alignItems: 'center' }}><Image source={{ uri: garmentThumb(garment, 160) }} style={st.pairImg} /><T w={600} size={11} color="rgba(255,255,255,0.75)" numberOfLines={1} style={{ maxWidth: 110 }}>{garment?.name}</T></View>
        </View>
        {isOrg && costs ? <T size={11.5} color="rgba(255,255,255,0.55)" style={{ textAlign: 'center', marginBottom: 12 }}>Uses {costs.photo} credit{costs.photo === 1 ? '' : 's'}</T> : null}
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Btn title="Retake" kind="outlineLight" icon={RefreshCw} onPress={() => replace('camera')} style={{ flex: 1, height: 48 }} />
          <Btn title="Generate look" kind="light" icon={Sparkles} onPress={() => replace('processing')} style={{ flex: 1, height: 48 }} />
        </View>
      </View>
    </View>
  )
}

/* ---------------- processing (calls the API) ---------------- */
const STEPS = ['Scanning face & body pose', 'Reading garment shape & fabric', 'Generating your look with AI', 'Matching light & finishing']

export function Processing({ photo, garment, token, setResult, replace, back, saveLook, onBalance, go }) {
  const insets = useSafeAreaInsets()
  const [step, setStep] = useState(0)
  const [error, setError] = useState(null)
  const [elapsed, setElapsed] = useState(0)
  const alive = useRef(true)
  const started = useRef(false)
  const shimmer = useRef(new Animated.Value(0)).current

  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    const loop = Animated.loop(Animated.timing(shimmer, { toValue: 1, duration: 2200, easing: Easing.linear, useNativeDriver: true }))
    loop.start()
    return () => loop.stop()
  }, [shimmer])

  const run = useCallback(async () => {
    setError(null)
    setStep(0)
    setElapsed(0)
    try {
      const out = await request('/api/tryon/photo', { method: 'POST', token, body: { personImage: photo.dataUrl, productId: garment._id }, timeout: 130000 })
      if (!alive.current) return
      if (typeof out.balance === 'number') onBalance(out.balance)
      setStep(STEPS.length)
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
      const res = { id: String(out.jobId || Date.now()), kind: 'photo', image: out.image, photo: photo.dataUrl, photoUri: photo.uri, garment, mode: 'ai', model: out.model, guest: out.guest, at: Date.now() }
      setTimeout(() => {
        if (!alive.current) return
        setResult(res)
        saveLook(res)
        replace('result')
      }, 450)
    } catch (e) {
      if (alive.current) setError(e)
    }
  }, [photo, garment, token, onBalance, setResult, saveLook, replace])

  useEffect(() => {
    if (started.current) return
    started.current = true
    run()
  }, [run])

  useEffect(() => {
    if (error) return undefined
    const t = setInterval(() => {
      setElapsed(s => s + 1.6)
      setStep(s => Math.min(s + (Math.random() > 0.55 ? 1 : 0), STEPS.length - 1))
    }, 1600)
    return () => clearInterval(t)
  }, [error])

  const noCredits = error?.code === 'INSUFFICIENT_CREDITS'
  const guestLimit = error?.code === 'GUEST_LIMIT' || error?.code === 'GUEST_DISABLED'
  return (
    <View style={st.black}>
      <Image source={{ uri: photo?.uri }} style={[StyleSheet.absoluteFill, { opacity: 0.7 }]} contentFit="cover" />
      {!error ? (
        <Animated.View pointerEvents="none" style={[st.shimmer, { transform: [{ translateX: shimmer.interpolate({ inputRange: [0, 1], outputRange: [-400, 400] }) }, { rotate: '20deg' }] }]} />
      ) : null}
      <View style={[st.float, { top: insets.top + 20 }]}><Image source={{ uri: garmentThumb(garment, 160) }} style={{ width: '100%', height: '100%' }} /></View>
      <View style={[st.panel, { bottom: insets.bottom + 26, gap: 10 }]}>
        {!error ? (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><Sparkles size={18} color={colors.lime} /><T w={800} size={19} color="#fff">Creating your look</T></View>
            <T size={13} color="rgba(255,255,255,0.6)">{elapsed > 14 ? 'The server may be waking up. This can take up to a minute.' : 'This usually takes 10–25 seconds.'}</T>
            <View style={{ gap: 10, marginTop: 6 }}>
              {STEPS.map((label, i) => (
                <View key={label} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                  <View style={[st.stepDot, i < step && { backgroundColor: colors.lime, borderColor: colors.lime }]}>
                    {i < step ? <Check size={13} strokeWidth={3} color={colors.ink} /> : i === step ? <ActivityIndicator size="small" color="#fff" style={{ transform: [{ scale: 0.6 }] }} /> : null}
                  </View>
                  <T w={600} size={13} color={i === step ? '#fff' : i < step ? 'rgba(255,255,255,0.75)' : 'rgba(255,255,255,0.4)'}>{label}</T>
                </View>
              ))}
            </View>
            <Btn title="Cancel" kind="ghostLight" onPress={back} />
          </>
        ) : (
          <>
            <T w={800} size={19} color="#ffb4b4">{noCredits ? 'Not enough credits' : guestLimit ? 'Guest limit reached' : 'Couldn’t generate the look'}</T>
            <T size={13} color="rgba(255,255,255,0.65)" style={{ lineHeight: 19 }}>{error.message}</T>
            {noCredits ? <Btn title="Get credits" kind="lime" icon={Coins} onPress={() => replace('credits')} />
              : guestLimit ? <Btn title="Organisation sign in" kind="light" onPress={() => go('login')} />
                : <Btn title="Try again" kind="light" icon={RefreshCw} onPress={run} />}
            <Btn title="Back" kind="outlineLight" onPress={back} style={{ height: 48 }} />
          </>
        )}
      </View>
    </View>
  )
}

/* ---------------- result with before/after ---------------- */
function Compare({ before, after }) {
  const [pos, setPos] = useState(0.5)
  const [width, setWidth] = useState(0)
  const box = useRef({ x: 0, w: 1 })
  const view = useRef(null)
  const update = pageX => setPos(Math.max(0, Math.min(1, (pageX - box.current.x) / box.current.w)))
  const pan = useRef(PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: e => update(e.nativeEvent.pageX),
    onPanResponderMove: e => update(e.nativeEvent.pageX),
  })).current
  const measure = () => view.current?.measureInWindow((x, _y, w) => { box.current = { x, w: w || 1 } })
  return (
    <View ref={view} onLayout={e => { setWidth(e.nativeEvent.layout.width); measure() }} style={StyleSheet.absoluteFill} {...pan.panHandlers}>
      <Image source={{ uri: after }} style={StyleSheet.absoluteFill} contentFit="cover" />
      <View style={[StyleSheet.absoluteFill, { width: `${pos * 100}%`, overflow: 'hidden' }]}>
        <Image source={{ uri: before }} style={{ position: 'absolute', top: 0, bottom: 0, left: 0, width }} contentFit="cover" />
      </View>
      <View style={[st.lbl, { left: 12 }]}><T w={700} size={11} color="#fff">Before</T></View>
      <View style={[st.lbl, { right: 12 }]}><T w={700} size={11} color="#fff">After</T></View>
      <View style={[st.handle, { left: `${pos * 100}%` }]}>
        <View style={st.handleKnob}><ChevronRight size={14} color={colors.ink} style={{ transform: [{ scaleX: -1 }], marginRight: -4 }} /><ChevronRight size={14} color={colors.ink} /></View>
      </View>
    </View>
  )
}

export function Result({ result, reset, replace, notify, setGarment, isOrg, navPad }) {
  const [view, setView] = useState('compare')
  const [saving, setSaving] = useState(false)
  if (!result) return null
  const g = result.garment
  const withFile = async fn => {
    try { setSaving(true); await fn(await dataUrlToFile(result.image)) } catch (e) { notify(e.message || 'Could not save the image') } finally { setSaving(false) }
  }
  const save = () => withFile(async uri => { await saveToGallery(uri); notify('Saved to your gallery') })
  const share = () => withFile(uri => shareFile(uri, 'image/jpeg'))
  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 30 }}>
      <Header title="Virtual try on" onBack={() => reset('home')} right={<IconBtn icon={Share2} onPress={share} label="Share" />} />
      <View style={{ paddingHorizontal: 18 }}>
        <Pressable style={st.clothesRow} onPress={() => { setGarment(g); reset('home') }}>
          <Shirt size={18} color={colors.ink} /><T w={600} size={14} style={{ flex: 1 }}>Clothes</T><T w={700} size={14}>1 item</T><ChevronRight size={16} color={colors.ink} />
        </Pressable>
        <View style={st.seg}>
          {[['compare', 'Before / After'], ['after', 'Result']].map(([id, label]) => (
            <Pressable key={id} style={[st.segBtn, view === id && st.segOn]} onPress={() => setView(id)}><T w={700} size={12.5} color={view === id ? colors.ink : colors.muted}>{label}</T></Pressable>
          ))}
        </View>
        <View style={st.frame}>
          {view === 'compare' ? <Compare before={result.photo} after={result.image} /> : <Image source={{ uri: result.image }} style={StyleSheet.absoluteFill} contentFit="cover" />}
          <View style={[st.mode, result.mode === 'ai' && { backgroundColor: colors.ink }]}>
            {result.mode === 'ai' ? <Sparkles size={12} color={colors.lime} /> : <Info size={12} color={colors.ink} />}
            <T w={700} size={11} color={result.mode === 'ai' ? colors.lime : colors.ink}>{result.mode === 'ai' ? `Generated with AI${result.model ? ` · ${result.model.split(' ')[0]}` : ''}` : 'Preview'}</T>
          </View>
        </View>
        <View style={st.itemCard}>
          <Image source={{ uri: garmentThumb(g, 160) }} style={{ width: 54, height: 64, borderRadius: 14 }} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <T size={11} color={colors.soft}>{g.brand || g.category}</T>
            <T w={700} size={14} numberOfLines={1}>{g.name}</T>
            {g.price ? <T w={800} size={13}>{money(g.price)}</T> : null}
          </View>
        </View>
        <View style={st.actions}>
          {[[Download, 'Save', save], [Share2, 'Share', share], [Camera, 'Retake', () => replace('camera')]].map(([Icon, label, fn]) => (
            <Pressable key={label} style={st.action} onPress={fn} disabled={saving}><Icon size={19} color={colors.ink} /><T w={700} size={11.5}>{label}</T></Pressable>
          ))}
        </View>
        <Btn title="Try another outfit" icon={Shirt} onPress={() => reset('home')} />
        {result.guest ? <T w={600} size={12} color={colors.muted} style={{ marginTop: 14, textAlign: 'center' }}>{Math.max(0, result.guest.limit - result.guest.used)} of {result.guest.limit} free guest try-ons left today</T> : null}
        <T size={11} color={colors.soft} style={{ marginTop: 14, lineHeight: 16 }}>AI previews are for guidance only. Fit, colour and fabric may differ from the real garment.</T>
      </View>
    </ScrollView>
  )
}

const st = StyleSheet.create({
  black: { flex: 1, backgroundColor: '#000' },
  shield: { width: 68, height: 68, borderRadius: 22, backgroundColor: colors.limeSoft, alignItems: 'center', justifyContent: 'center', marginTop: 8, marginBottom: 18 },
  bullet: { flexDirection: 'row', gap: 12, backgroundColor: colors.card, borderRadius: 16, padding: 14 },
  checkRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start', marginBottom: 18 },
  check: { width: 22, height: 22, borderRadius: 7, borderWidth: 2, borderColor: '#cfcfd5', alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  camError: { alignItems: 'center', paddingHorizontal: 34, gap: 10 },
  ceIcon: { width: 64, height: 64, borderRadius: 22, backgroundColor: 'rgba(255,255,255,0.1)', alignItems: 'center', justifyContent: 'center', marginBottom: 6 },
  camTop: { position: 'absolute', left: 14, right: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, zIndex: 10 },
  glassChip: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 42, paddingLeft: 5, paddingRight: 14, borderRadius: 99, backgroundColor: 'rgba(20,20,24,0.45)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)' },
  chipImg: { width: 32, height: 32, borderRadius: 16 },
  round42: { width: 42, height: 42, borderRadius: 21, backgroundColor: 'rgba(20,20,24,0.45)', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)' },
  guide: { position: 'absolute', left: '11%', width: '78%', top: '16%', aspectRatio: 3 / 4, zIndex: 5 },
  scanline: { position: 'absolute', left: 0, right: 0, height: 4, backgroundColor: colors.lime, borderRadius: 4, opacity: 0.85, shadowColor: colors.lime, shadowOpacity: 0.9, shadowRadius: 12, elevation: 4 },
  countWrap: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center' },
  camBottom: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 18, paddingTop: 40, backgroundColor: 'rgba(0,0,0,0.35)', zIndex: 10 },
  hint: { backgroundColor: 'rgba(20,20,24,0.55)', borderRadius: 18, padding: 14, marginBottom: 20, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  meter: { height: 4, backgroundColor: 'rgba(255,255,255,0.18)', borderRadius: 4, marginTop: 10, marginBottom: 7, overflow: 'hidden' },
  meterFill: { height: 4, backgroundColor: colors.lime, borderRadius: 4 },
  shutterRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 22 },
  round: { width: 50, height: 50, borderRadius: 25, backgroundColor: 'rgba(255,255,255,0.16)', alignItems: 'center', justifyContent: 'center' },
  shutter: { width: 78, height: 78, borderRadius: 39, borderWidth: 4, borderColor: '#fff', padding: 5, alignItems: 'center', justifyContent: 'center' },
  shutterIn: { width: '100%', height: '100%', borderRadius: 40, backgroundColor: '#fff' },
  reviewTop: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
  panel: { position: 'absolute', left: 12, right: 12, backgroundColor: 'rgba(15,15,18,0.82)', borderRadius: 28, padding: 18, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  pair: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 14, marginBottom: 16 },
  pairImg: { width: 74, height: 92, borderRadius: 16, marginBottom: 6, backgroundColor: '#fff' },
  shimmer: { position: 'absolute', top: -200, bottom: -200, width: 160, backgroundColor: 'rgba(200,241,105,0.22)' },
  float: { position: 'absolute', right: 18, width: 84, height: 104, borderRadius: 18, overflow: 'hidden', borderWidth: 3, borderColor: '#fff', ...shadow },
  stepDot: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.2)', alignItems: 'center', justifyContent: 'center' },
  clothesRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 2, borderBottomWidth: 1, borderBottomColor: colors.line, marginBottom: 12 },
  seg: { flexDirection: 'row', backgroundColor: colors.card, padding: 4, borderRadius: 99, marginBottom: 12 },
  segBtn: { flex: 1, height: 34, borderRadius: 99, alignItems: 'center', justifyContent: 'center' },
  segOn: { backgroundColor: '#fff', ...shadow, shadowOpacity: 0.06, shadowRadius: 4, elevation: 1 },
  frame: { borderRadius: 24, overflow: 'hidden', backgroundColor: colors.card, aspectRatio: 3 / 4 },
  lbl: { position: 'absolute', top: 12, backgroundColor: 'rgba(0,0,0,0.5)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 99 },
  handle: { position: 'absolute', top: 0, bottom: 0, width: 3, marginLeft: -1.5, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  handleKnob: { width: 40, height: 40, borderRadius: 20, backgroundColor: '#fff', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', ...shadow },
  mode: { position: 'absolute', bottom: 12, left: 12, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 99, backgroundColor: 'rgba(255,255,255,0.92)' },
  itemCard: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, borderRadius: 20, padding: 10, marginVertical: 14 },
  actions: { flexDirection: 'row', gap: 8, marginBottom: 14 },
  action: { flex: 1, alignItems: 'center', gap: 6, paddingVertical: 12, borderRadius: 18, borderWidth: 1.5, borderColor: colors.line },
})
