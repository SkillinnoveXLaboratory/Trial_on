import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { useCameraPermissions } from 'expo-camera'
import { Image } from 'expo-image'
import { useVideoPlayer, VideoView } from 'expo-video'
import { WebView } from 'react-native-webview'
import * as Haptics from 'expo-haptics'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { Camera, Check, CircleAlert, Download, Server, Share2, Shirt, Sparkles, Video, X } from 'lucide-react-native'
import { absUrl, garmentThumb, request } from '../lib/api'
import { downloadToCache, saveDataUrl, saveToGallery, shareFile } from '../lib/media'
import { duration } from '../lib/format'
import { colors } from '../lib/theme'
import { Btn, Header, IconBtn, T } from '../components/ui'

const GPU_TEXT = {
  ready: ['Live server ready', 'ok'],
  busy: ['Live server busy, you are in the queue', 'amber'],
  starting: ['Starting GPU server…', 'amber'],
  off: ['GPU server is off, it starts when you open live try-on', 'amber'],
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

/* ---------------- live stream (camera → GPU → try-on, in real time) ----------------
   The server opens a live session, then the live page (API host, https) runs in a WebView:
   it streams the camera to the GPU and shows the try-on. It messages back close / balance / errors. */
export function LiveCamera({ garment, token, isOrg, unlimited, back, notify, onError, onBalance, costs }) {
  const insets = useSafeAreaInsets()
  const [perm, requestPerm] = useCameraPermissions()
  const [session, setSession] = useState(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => { if (perm && !perm.granted && perm.canAskAgain) requestPerm() }, [perm, requestPerm])

  useEffect(() => {
    if (!perm?.granted || !garment?._id) return undefined
    let alive = true
    setSession(null)
    setError('')
    request('/api/live', { method: 'POST', token, body: { productId: garment._id } })
      .then(out => { if (alive) setSession(out.session) })
      .catch(e => { if (!alive) return; setError(e.message); notify(e.message); onError?.(e) })
    return () => { alive = false }
  }, [perm?.granted, garment?._id, token, attempt, notify, onError])

  const onMessage = useCallback(ev => {
    let m
    try { m = JSON.parse(ev.nativeEvent.data) } catch { return }
    if (m.type === 'close') back()
    else if (m.type === 'again') setAttempt(a => a + 1)
    else if (m.type === 'balance' && typeof m.balance === 'number') onBalance?.(m.balance)
    else if (m.type === 'guest') notify(`${Math.max(0, m.limit - m.used)} of ${m.limit} free try-ons left today`)
    else if (m.type === 'started') Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {})
    else if (m.type === 'error' && m.code) onError?.({ code: m.code, message: m.message })
    else if (m.type === 'snapshot' && typeof m.data === 'string' && m.data.startsWith('data:image/jpeg;base64,')) {
      saveDataUrl(m.data)
        .then(() => { Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {}); notify('Photo saved to your gallery') })
        .catch(e => notify(e.message || 'Could not save the photo'))
    }
  }, [back, onBalance, notify, onError])

  if (!perm) return <View style={st.black} />
  if (!perm.granted) {
    return (
      <View style={[st.black, { alignItems: 'center', justifyContent: 'center', padding: 34, gap: 12 }]}>
        <Camera size={30} color="#fff" />
        <T w={800} size={20} color="#fff">Camera access needed</T>
        <T size={13} color="rgba(255,255,255,0.6)" style={{ textAlign: 'center' }}>Allow the camera to see yourself in the outfit, live.</T>
        {perm.canAskAgain ? <Btn title="Allow camera" kind="light" onPress={requestPerm} style={{ alignSelf: 'stretch' }} /> : null}
        <Btn title="Close" kind="ghostLight" onPress={back} />
      </View>
    )
  }
  if (!session) {
    return (
      <View style={[st.black, { alignItems: 'center', justifyContent: 'center', padding: 34, gap: 14 }]}>
        <View style={[st.top, { top: insets.top + 10 }]}><IconBtn icon={X} onPress={back} label="Close" dark size={42} /></View>
        {error ? <CircleAlert size={30} color={colors.red} /> : <ActivityIndicator color="#fff" size="large" />}
        <T w={800} size={18} color="#fff" style={{ textAlign: 'center' }}>{error ? 'Could not start the live try-on' : 'Opening live try-on…'}</T>
        <T size={13} color="rgba(255,255,255,0.6)" style={{ textAlign: 'center' }}>
          {error || (!isOrg ? 'Free guest try-on' : unlimited ? 'Unlimited plan · no credits used' : costs?.livePerHour ? `${costs.livePerHour} credits per hour, charged by the minute` : costs ? `Uses ${costs.video} credits when the stream starts` : 'Uses credits when the stream starts')}
        </T>
        {error ? <Btn title="Try again" kind="light" onPress={() => setAttempt(a => a + 1)} style={{ alignSelf: 'stretch' }} /> : null}
      </View>
    )
  }
  return (
    <View style={st.black}>
      <WebView
        key={session.id}
        source={{ uri: absUrl(session.path) }}
        style={st.black}
        originWhitelist={['https://*', 'http://*']}
        javaScriptEnabled
        domStorageEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        mediaCapturePermissionGrantType="grant"
        allowsFullscreenVideo={false}
        setSupportMultipleWindows={false}
        onMessage={onMessage}
        onError={() => { setSession(null); setError("Can't reach the live server. Check your internet connection.") }}
      />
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
