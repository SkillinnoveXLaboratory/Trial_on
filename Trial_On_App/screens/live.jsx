import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Animated, Easing, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { CameraView, useCameraPermissions } from 'expo-camera'
import { Image } from 'expo-image'
import { useVideoPlayer, VideoView } from 'expo-video'
import * as Haptics from 'expo-haptics'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Camera, Check, CircleAlert, Download, Server, Share2, Shirt, Sparkles, SwitchCamera, Video, X } from 'lucide-react-native'
import { absUrl, garmentThumb, request } from '../lib/api'
import { downloadToCache, saveToGallery, shareFile } from '../lib/media'
import { duration } from '../lib/format'
import { colors } from '../lib/theme'
import { Btn, Header, IconBtn, T } from '../components/ui'

const CLIP_SECONDS = 5

const GPU_TEXT = {
  ready: ['Live server ready', 'ok'],
  busy: ['Live server busy, you are in the queue', 'amber'],
  starting: ['Starting GPU server…', 'amber'],
  off: ['GPU server is off, it starts when you record', 'amber'],
  switched_off: ['Live try-on is switched off right now', 'red'],
  unavailable: ['Live try-on is not available right now', 'red'],
}

export function GpuBanner({ gpu, dark }) {
  if (!gpu) return null
  const [label, tone] = GPU_TEXT[gpu.state] || ['Checking live server…', 'amber']
  const dot = { ok: colors.ok, amber: '#f59e0b', red: colors.red }[tone]
  const eta = gpu.state === 'starting' || gpu.state === 'off' ? ` · about ${duration(gpu.etaSeconds || 200)}` : ''
  return (
    <View style={[st.banner, dark && st.bannerDark]}>
      <View style={[st.dot, { backgroundColor: dot }]} />
      <T w={700} size={12} color={dark ? '#fff' : colors.ink} style={{ flex: 1 }} numberOfLines={2}>{label}{eta}</T>
    </View>
  )
}

/* ---------------- record a short clip ---------------- */
export function LiveCamera({ garment, token, isOrg, unlimited, back, notify, onJob, onError, costs }) {
  const insets = useSafeAreaInsets()
  const [perm, requestPerm] = useCameraPermissions()
  const cam = useRef(null)
  const [facing, setFacing] = useState('front')
  const [ready, setReady] = useState(false)
  const [gpu, setGpu] = useState(null)
  const [phase, setPhase] = useState('idle') // idle | countdown | recording | uploading
  const [count, setCount] = useState(3)
  const progress = useRef(new Animated.Value(0)).current

  useEffect(() => { if (perm && !perm.granted && perm.canAskAgain) requestPerm() }, [perm, requestPerm])

  // Wake the GPU as soon as this screen opens, so it boots while the customer gets ready.
  useEffect(() => {
    let alive = true
    request('/api/gpu/wake', { method: 'POST', token }).then(g => alive && setGpu(g)).catch(() => {})
    const id = setInterval(() => request('/api/gpu/status').then(g => alive && setGpu(g)).catch(() => {}), 6000)
    return () => { alive = false; clearInterval(id) }
  }, [token])

  const upload = useCallback(async uri => {
    setPhase('uploading')
    try {
      const form = new FormData()
      form.append('productId', garment._id)
      form.append('video', { uri, name: 'clip.mp4', type: 'video/mp4' })
      const out = await request('/api/tryon/video', { method: 'POST', token, form, timeout: 180000 })
      if (out.guest) {
        const left = Math.max(0, out.guest.limit - out.guest.used)
        notify(`${left} of ${out.guest.limit} free try-ons left today`)
      }
      onJob(out)
    } catch (e) {
      setPhase('idle')
      notify(e.message)
      onError?.(e)
    }
  }, [garment, token, onJob, notify, onError])

  const record = useCallback(async () => {
    if (!cam.current) return
    setPhase('recording')
    progress.setValue(0)
    Animated.timing(progress, { toValue: 1, duration: CLIP_SECONDS * 1000, easing: Easing.linear, useNativeDriver: false }).start()
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {})
    try {
      const clip = await cam.current.recordAsync({ maxDuration: CLIP_SECONDS })
      if (!clip?.uri) throw new Error('no clip')
      await upload(clip.uri)
    } catch {
      setPhase('idle')
      notify('Recording failed. Please try again.')
    }
  }, [progress, upload, notify])

  useEffect(() => {
    if (phase !== 'countdown') return undefined
    if (count === 0) { record(); return undefined }
    const t = setTimeout(() => setCount(c => c - 1), 800)
    return () => clearTimeout(t)
  }, [phase, count, record])

  const start = () => { setCount(3); setPhase('countdown') }
  const stop = () => cam.current?.stopRecording()
  const blocked = gpu && (gpu.state === 'switched_off' || gpu.state === 'unavailable')

  if (!perm) return <View style={st.black} />
  if (!perm.granted) {
    return (
      <View style={[st.black, { alignItems: 'center', justifyContent: 'center', padding: 34, gap: 12 }]}>
        <Camera size={30} color="#fff" />
        <T w={800} size={20} color="#fff">Camera access needed</T>
        <T size={13} color="rgba(255,255,255,0.6)" style={{ textAlign: 'center' }}>Allow the camera to record a short try-on clip.</T>
        {perm.canAskAgain ? <Btn title="Allow camera" kind="light" onPress={requestPerm} style={{ alignSelf: 'stretch' }} /> : null}
        <Btn title="Close" kind="ghostLight" onPress={back} />
      </View>
    )
  }

  return (
    <View style={st.black}>
      <CameraView ref={cam} style={StyleSheet.absoluteFill} facing={facing} mode="video" mute videoQuality="720p" mirror={facing === 'front'} onCameraReady={() => setReady(true)} />
      <View style={[st.top, { top: insets.top + 10 }]}>
        <IconBtn icon={X} onPress={back} label="Close" dark size={42} />
        <View style={st.glassChip}>
          <Image source={{ uri: garmentThumb(garment, 80) }} style={st.chipImg} />
          <T w={700} size={12} color="#fff" numberOfLines={1} style={{ maxWidth: 150 }}>{garment?.name}</T>
        </View>
        <Pressable style={st.round42} disabled={phase !== 'idle'} onPress={() => { setFacing(f => (f === 'front' ? 'back' : 'front')); setReady(false) }} accessibilityLabel="Flip camera">
          <SwitchCamera size={18} color="#fff" />
        </Pressable>
      </View>
      <View style={{ position: 'absolute', left: 14, right: 14, top: insets.top + 62 }}><GpuBanner gpu={gpu} dark /></View>

      {phase === 'countdown' ? <View style={st.center}><T w={800} size={96} color="#fff">{count || ''}</T></View> : null}
      {phase === 'uploading' ? (
        <View style={st.center}><ActivityIndicator color="#fff" size="large" /><T w={700} size={14} color="#fff" style={{ marginTop: 12 }}>Uploading your clip…</T></View>
      ) : null}

      <View style={[st.bottom, { paddingBottom: insets.bottom + 22 }]}>
        <View style={st.hint}>
          <View style={{ flexDirection: 'row', gap: 8, alignItems: 'center' }}>
            <Video size={16} color={colors.lime} />
            <T w={700} size={13} color="#fff" style={{ flex: 1 }}>
              {phase === 'recording' ? 'Recording… turn slowly, move your arms' : blocked ? 'Live try-on is not available now' : `Stand back so your upper body is in view. We record ${CLIP_SECONDS} seconds.`}
            </T>
          </View>
          {phase === 'recording' ? (
            <View style={st.meter}><Animated.View style={[st.meterFill, { width: progress.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }) }]} /></View>
          ) : null}
          <T size={10.5} color="rgba(255,255,255,0.5)" style={{ marginTop: 6 }}>
            {!isOrg ? 'Free guest try-on · given back if it fails' : unlimited ? 'Unlimited plan · no credits used' : costs ? `Uses ${costs.video} credits · refunded if it fails` : 'Uses credits · refunded if it fails'}
          </T>
        </View>
        {blocked ? (
          <Btn title="Back" kind="light" onPress={back} />
        ) : (
          <View style={{ alignItems: 'center' }}>
            <Pressable
              style={[st.rec, (!ready || phase === 'uploading' || phase === 'countdown') && { opacity: 0.4 }]}
              disabled={!ready || phase === 'uploading' || phase === 'countdown'}
              onPress={phase === 'recording' ? stop : start}
              accessibilityLabel={phase === 'recording' ? 'Stop recording' : 'Start recording'}
            >
              <View style={[st.recIn, phase === 'recording' && st.recStop]} />
            </Pressable>
          </View>
        )}
      </View>
    </View>
  )
}

/* ---------------- job progress → video result ---------------- */
const STEPS = [
  ['uploaded', 'Clip uploaded'],
  ['gpu', 'Starting the GPU server'],
  ['processing', 'Making your try-on video'],
  ['done', 'Ready'],
]

export function LiveJob({ job: initial, token, isOrg, back, reset, notify, saveLook, onBalance, again, onFinished }) {
  const [job, setJob] = useState(initial.job)
  const [gpu, setGpu] = useState(initial.gpu)
  const [position, setPosition] = useState(0)
  const [elapsed, setElapsed] = useState(0)
  const saved = useRef(false)

  useEffect(() => { if (typeof initial.balance === 'number') onBalance(initial.balance) }, [initial.balance, onBalance])

  useEffect(() => {
    if (job.status === 'done' || job.status === 'failed') return undefined
    let alive = true
    const poll = async () => {
      try {
        const out = await request(`/api/jobs/${job._id}`, { token })
        if (!alive) return
        setJob(out.job)
        if (out.gpu) setGpu(out.gpu)
        setPosition(out.position || 0)
      } catch { /* keep polling */ }
    }
    const id = setInterval(poll, 3000)
    const tick = setInterval(() => setElapsed(e => e + 1), 1000)
    return () => { alive = false; clearInterval(id); clearInterval(tick) }
  }, [job._id, job.status, token])

  useEffect(() => {
    if (job.status === 'done' && !saved.current) {
      saved.current = true
      onFinished?.()
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
      saveLook({ id: String(job._id), videoUrl: absUrl(job.resultUrl), garment: initial.garment, at: Date.now() })
    }
    if (job.status === 'failed' && !saved.current) {
      saved.current = true
      onFinished?.()
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {})
      if (token) request('/api/credits', { token }).then(c => onBalance(c.balance)).catch(() => {})
    }
  }, [job.status, job.resultUrl, job._id, initial.garment, saveLook, onBalance, token, onFinished])

  if (job.status === 'done') return <VideoResult url={absUrl(job.resultUrl)} garment={initial.garment} reset={reset} again={again} notify={notify} />

  const stage = job.status === 'processing' ? 2 : job.status === 'starting_gpu' || job.status === 'queued' ? 1 : 0
  const failed = job.status === 'failed'
  const gpuLine = gpu?.state === 'starting' || gpu?.state === 'off'
    ? `About ${duration(gpu.etaSeconds || 200)} left. The first start of the day takes longest.`
    : gpu?.state === 'busy' ? `${position || 1} try-on${position === 1 ? '' : 's'} ahead of you.` : 'The GPU is ready.'
  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 30 }}>
      <Header title="Live try-on" onBack={back} />
      <View style={{ paddingHorizontal: 18 }}>
        <View style={st.jobCard}>
          <Image source={{ uri: garmentThumb(initial.garment, 200) }} style={st.jobImg} />
          <View style={{ flex: 1 }}>
            <T size={11} color="rgba(255,255,255,0.55)">Trying on</T>
            <T w={800} size={16} color="#fff" numberOfLines={2}>{initial.garment?.name}</T>
            <T size={11.5} color="rgba(255,255,255,0.55)" style={{ marginTop: 4 }}>{failed ? 'Stopped' : `Elapsed ${duration(elapsed)}`}</T>
          </View>
        </View>

        {failed ? (
          <View style={st.failBox}>
            <CircleAlert size={22} color={colors.red} />
            <View style={{ flex: 1 }}>
              <T w={800} size={15}>Couldn’t make the video</T>
              <T size={12.5} color={colors.muted} style={{ marginTop: 4, lineHeight: 18 }}>{job.error || 'Something went wrong.'}{job.refunded ? (isOrg ? ' Your credits were refunded.' : ' Your free try-on was given back.') : ''}</T>
            </View>
          </View>
        ) : (
          <View style={{ gap: 14, marginTop: 18 }}>
            {STEPS.map(([id, label], i) => (
              <View key={id} style={{ flexDirection: 'row', gap: 12 }}>
                <View style={[st.stepDot, i < stage && st.stepDone, i === stage && st.stepNow]}>
                  {i < stage ? <Check size={14} strokeWidth={3} color={colors.ink} /> : i === stage ? <ActivityIndicator size="small" color="#fff" style={{ transform: [{ scale: 0.7 }] }} /> : null}
                </View>
                <View style={{ flex: 1 }}>
                  <T w={700} size={14} color={i <= stage ? colors.ink : colors.soft}>{label}</T>
                  {i === 1 && stage === 1 ? <T size={12} color={colors.muted} style={{ marginTop: 2 }}>{gpuLine}</T> : null}
                  {i === 2 && stage === 2 ? <T size={12} color={colors.muted} style={{ marginTop: 2 }}>Usually 30–60 seconds.</T> : null}
                </View>
              </View>
            ))}
            <View style={st.tip}><Server size={16} color={colors.muted} /><T size={12} color={colors.muted} style={{ flex: 1, lineHeight: 17 }}>You can leave this screen. The video is saved in Looks when it is ready.</T></View>
          </View>
        )}
        <View style={{ gap: 10, marginTop: 22 }}>
          {failed ? <Btn title="Record again" icon={Video} onPress={again} /> : null}
          <Btn title={failed ? 'Back to home' : 'Continue in background'} kind="outline" onPress={() => reset('home')} />
        </View>
      </View>
    </ScrollView>
  )
}

export function VideoResult({ url, garment, reset, again, notify, onBack }) {
  const player = useVideoPlayer(url, p => { p.loop = true; p.muted = true; p.play() })
  const [busy, setBusy] = useState(false)
  const withFile = async fn => {
    try { setBusy(true); await fn(await downloadToCache(url, 'mp4')) } catch (e) { notify(e.message || 'Could not download the video') } finally { setBusy(false) }
  }
  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 30 }}>
      <Header title="Your live look" onBack={onBack || (() => reset('home'))} />
      <View style={{ paddingHorizontal: 18 }}>
        <View style={st.videoFrame}>
          <VideoView player={player} style={StyleSheet.absoluteFill} contentFit="cover" nativeControls={false} />
          <View style={st.mode}><Sparkles size={12} color={colors.lime} /><T w={700} size={11} color={colors.lime}>Live try-on</T></View>
        </View>
        <View style={st.itemCard}>
          <Image source={{ uri: garmentThumb(garment, 160) }} style={{ width: 54, height: 64, borderRadius: 14 }} />
          <View style={{ flex: 1 }}><T size={11} color={colors.soft}>{garment?.brand || garment?.category}</T><T w={700} size={14} numberOfLines={1}>{garment?.name}</T></View>
        </View>
        <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14 }}>
          {[[Download, 'Save', () => withFile(async u => { await saveToGallery(u); notify('Saved to your gallery') })], [Share2, 'Share', () => withFile(u => shareFile(u, 'video/mp4'))], [Video, 'Again', again]].filter(x => x[2]).map(([Icon, label, fn]) => (
            <Pressable key={label} style={st.action} onPress={fn} disabled={busy}><Icon size={19} color={colors.ink} /><T w={700} size={11.5}>{label}</T></Pressable>
          ))}
        </View>
        <Btn title="Try another outfit" icon={Shirt} onPress={() => reset('home')} />
        <T size={11} color={colors.soft} style={{ marginTop: 14, lineHeight: 16 }}>Videos are kept on our server for 24 hours. Save it to keep it.</T>
      </View>
    </ScrollView>
  )
}

const st = StyleSheet.create({
  black: { flex: 1, backgroundColor: '#000' },
  top: { position: 'absolute', left: 14, right: 14, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, zIndex: 10 },
  glassChip: { flexDirection: 'row', alignItems: 'center', gap: 8, height: 42, paddingLeft: 5, paddingRight: 14, borderRadius: 99, backgroundColor: 'rgba(20,20,24,0.45)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)' },
  chipImg: { width: 32, height: 32, borderRadius: 16 },
  round42: { width: 42, height: 42, borderRadius: 21, backgroundColor: 'rgba(20,20,24,0.45)', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'rgba(255,255,255,0.12)' },
  banner: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.card, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10 },
  bannerDark: { backgroundColor: 'rgba(20,20,24,0.55)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  center: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', zIndex: 8 },
  bottom: { position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: 18, paddingTop: 30, backgroundColor: 'rgba(0,0,0,0.35)', zIndex: 10 },
  hint: { backgroundColor: 'rgba(20,20,24,0.55)', borderRadius: 18, padding: 14, marginBottom: 20, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  meter: { height: 4, backgroundColor: 'rgba(255,255,255,0.18)', borderRadius: 4, marginTop: 10, overflow: 'hidden' },
  meterFill: { height: 4, backgroundColor: colors.red, borderRadius: 4 },
  rec: { width: 78, height: 78, borderRadius: 39, borderWidth: 4, borderColor: '#fff', alignItems: 'center', justifyContent: 'center' },
  recIn: { width: 58, height: 58, borderRadius: 29, backgroundColor: colors.red },
  recStop: { width: 28, height: 28, borderRadius: 6 },
  jobCard: { flexDirection: 'row', gap: 14, alignItems: 'center', backgroundColor: colors.ink, borderRadius: 24, padding: 14 },
  jobImg: { width: 64, height: 80, borderRadius: 16 },
  stepDot: { width: 26, height: 26, borderRadius: 13, borderWidth: 1.5, borderColor: colors.line, alignItems: 'center', justifyContent: 'center' },
  stepDone: { backgroundColor: colors.lime, borderColor: colors.lime },
  stepNow: { backgroundColor: colors.ink, borderColor: colors.ink },
  tip: { flexDirection: 'row', gap: 10, alignItems: 'center', backgroundColor: colors.card, borderRadius: 14, padding: 12, marginTop: 4 },
  failBox: { flexDirection: 'row', gap: 12, backgroundColor: colors.redSoft, borderRadius: 18, padding: 16, marginTop: 18 },
  videoFrame: { borderRadius: 24, overflow: 'hidden', backgroundColor: '#000', aspectRatio: 9 / 16, maxHeight: 560 },
  mode: { position: 'absolute', bottom: 12, left: 12, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 99, backgroundColor: colors.ink },
  itemCard: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, borderRadius: 20, padding: 10, marginVertical: 14 },
  action: { flex: 1, alignItems: 'center', gap: 6, paddingVertical: 12, borderRadius: 18, borderWidth: 1.5, borderColor: colors.line, ...{} },
})
