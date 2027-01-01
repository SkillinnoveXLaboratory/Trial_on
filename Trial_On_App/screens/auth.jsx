import { useEffect, useRef, useState } from 'react'
import { Animated, Easing, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { ArrowLeft, Building2, Check, Lock, Mail, Phone, Shirt, Sparkles, User, Video } from 'lucide-react-native'
import { request } from '../lib/api'
import { colors } from '../lib/theme'
import { Btn, Field, IconBtn, Sheet, T } from '../components/ui'

/* ---------- splash ---------- */
export function Splash() {
  const pop = useRef(new Animated.Value(0.6)).current
  const bar = useRef(new Animated.Value(0)).current
  useEffect(() => {
    Animated.spring(pop, { toValue: 1, friction: 5, useNativeDriver: true }).start()
    Animated.loop(Animated.timing(bar, { toValue: 1, duration: 1200, easing: Easing.inOut(Easing.ease), useNativeDriver: true })).start()
  }, [pop, bar])
  return (
    <View style={st.splash}>
      <Animated.View style={[st.logo, { transform: [{ scale: pop }] }]}>
        <Shirt size={34} color={colors.ink} />
        <View style={st.logoDot} />
      </Animated.View>
      <T w={800} size={34} color="#fff" style={{ letterSpacing: -1 }}>TryonInteraktv</T>
      <T size={14} color="rgba(255,255,255,0.6)">AI Virtual Try-On</T>
      <View style={st.bar}>
        <Animated.View style={[st.barFill, { transform: [{ translateX: bar.interpolate({ inputRange: [0, 1], outputRange: [-60, 150] }) }] }]} />
      </View>
      <T size={11} color="rgba(255,255,255,0.4)" style={{ position: 'absolute', bottom: 40 }}>by SkillInnovex</T>
    </View>
  )
}

/* ---------- welcome: guest or organisation ---------- */
export function Welcome({ onGuest, onLogin, onSignup }) {
  return (
    <ScrollView contentContainerStyle={st.welcome} bounces={false}>
      <View style={st.welcomeLogo}><Shirt size={30} color="#fff" /><View style={[st.logoDot, { top: 8, right: 8 }]} /></View>
      <T w={800} size={30} style={{ textAlign: 'center', letterSpacing: -0.6, marginTop: 22 }}>See any outfit{'\n'}on you, instantly</T>
      <T size={13.5} color={colors.muted} style={{ textAlign: 'center', marginTop: 10, lineHeight: 20, marginHorizontal: 10 }}>
        Record a 5-second clip and watch yourself wearing the look.
      </T>
      <View style={st.features}>
        {[[Video, 'Live video try-on'], [Sparkles, 'The outfit moves with you'], [Shirt, 'Your shop’s own garments']].map(([Icon, label]) => (
          <View key={label} style={st.feature}><Icon size={17} color={colors.limeText} /><T w={600} size={13}>{label}</T></View>
        ))}
      </View>
      <View style={{ gap: 10, marginTop: 'auto' }}>
        <Btn title="Continue as guest" onPress={onGuest} />
        <Btn title="Organisation sign in" kind="outline" icon={Building2} onPress={onLogin} />
        <Pressable onPress={onSignup} style={{ alignSelf: 'center', padding: 12 }}>
          <T size={13} color={colors.muted}>New shop? <T w={800} size={13}>Create an organisation account</T></T>
        </Pressable>
      </View>
    </ScrollView>
  )
}

/* ---------- organisation login ---------- */
export function Login({ onBack, onSuccess, onSignup, notify }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const ok = /\S+@\S+\.\S+/.test(email.trim()) && password.length > 0
  const submit = async () => {
    if (!ok || busy) return
    setBusy(true)
    setError('')
    try {
      const out = await request('/api/auth/login', { method: 'POST', body: { email: email.trim(), password, as: 'org' } })
      onSuccess(out)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={st.auth} keyboardShouldPersistTaps="handled">
        <View style={st.authTop}><IconBtn icon={ArrowLeft} onPress={onBack} label="Back" /></View>
        <T w={800} size={28} style={st.h1}>Welcome Back</T>
        <T size={13} color={colors.muted} style={st.sub}>Sign in with your organisation account to try on your own garments.</T>
        <Field label="Email Address" icon={Mail} value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoComplete="email" textContentType="emailAddress" returnKeyType="next" />
        <Field label="Password" icon={Lock} value={password} onChangeText={setPassword} secure autoComplete="current-password" textContentType="password" returnKeyType="go" onSubmitEditing={submit} error={error} />
        <Pressable onPress={() => notify('Ask your TryonInteraktv admin to reset your password.')} style={{ alignSelf: 'flex-end', marginTop: 14, marginBottom: 22 }}>
          <T w={600} size={13}>Forgot Password?</T>
        </Pressable>
        <Btn title="Sign In" onPress={submit} busy={busy} disabled={!ok} />
        <Pressable onPress={onSignup} style={st.foot}>
          <T size={13} color={colors.muted}>Don’t have an account? <T w={800} size={13}>Sign Up</T></T>
        </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

/* ---------- organisation sign-up ---------- */
export function Signup({ onBack, onSuccess }) {
  const [f, setF] = useState({ name: '', orgName: '', email: '', phone: '', password: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(null)
  const set = k => v => setF(x => ({ ...x, [k]: v }))
  const pwOk = f.password.length >= 8 && /[A-Za-z]/.test(f.password) && /\d/.test(f.password)
  const ok = f.name.trim().length > 1 && f.orgName.trim().length > 1 && /\S+@\S+\.\S+/.test(f.email.trim()) && pwOk
  const submit = async () => {
    if (!ok || busy) return
    setBusy(true)
    setError('')
    try {
      const out = await request('/api/auth/register', { method: 'POST', body: { ...f, email: f.email.trim() } })
      setDone(out)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={st.auth} keyboardShouldPersistTaps="handled">
        <View style={st.authTop}><IconBtn icon={ArrowLeft} onPress={onBack} label="Back" /></View>
        <T w={800} size={28} style={st.h1}>Create your account</T>
        <T size={13} color={colors.muted} style={st.sub}>Register your shop or organisation. You can add your own garments after signing up.</T>
        <Field label="Full Name" icon={User} value={f.name} onChangeText={set('name')} placeholder="Your full name" autoComplete="name" />
        <Field label="Organisation / Shop Name" icon={Building2} value={f.orgName} onChangeText={set('orgName')} placeholder="e.g. Mehta Fashions" />
        <Field label="Email Address" icon={Mail} value={f.email} onChangeText={set('email')} placeholder="you@shop.com" keyboardType="email-address" autoCapitalize="none" autoComplete="email" />
        <Field label="Phone (optional)" icon={Phone} value={f.phone} onChangeText={set('phone')} placeholder="+91" keyboardType="phone-pad" />
        <Field label="Password" icon={Lock} value={f.password} onChangeText={set('password')} secure placeholder="8+ characters, letters and numbers" autoComplete="new-password"
          error={f.password && !pwOk ? 'Use at least 8 characters with letters and numbers' : ''} />
        {error ? <T size={12.5} color={colors.red} style={{ marginTop: 12, textAlign: 'center' }}>{error}</T> : null}
        <Btn title="Create Account" onPress={submit} busy={busy} disabled={!ok} style={{ marginTop: 22 }} />
        <Pressable onPress={onBack} style={st.foot}>
          <T size={13} color={colors.muted}>Already have an account? <T w={800} size={13}>Sign In</T></T>
        </Pressable>
      </ScrollView>
      <Sheet visible={!!done} onClose={() => onSuccess(done)}>
        <View style={st.okBadge}><Check size={30} strokeWidth={3} color="#fff" /></View>
        <T w={800} size={24} style={{ textAlign: 'center' }}>Successful!</T>
        <T size={14} color={colors.muted} style={{ textAlign: 'center', marginTop: 6, marginBottom: 26 }}>
          Your account has been created{done?.user?.credits ? ` with ${done.user.credits} free credits` : ''}.
        </T>
        <Btn title="Browse Home" onPress={() => onSuccess(done)} />
      </Sheet>
    </KeyboardAvoidingView>
  )
}

const st = StyleSheet.create({
  splash: { flex: 1, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center', gap: 6 },
  logo: { width: 78, height: 78, borderRadius: 24, backgroundColor: '#fff', alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  logoDot: { position: 'absolute', top: 10, right: 10, width: 10, height: 10, borderRadius: 5, backgroundColor: colors.lime },
  bar: { width: 120, height: 3, backgroundColor: 'rgba(255,255,255,0.15)', borderRadius: 3, marginTop: 26, overflow: 'hidden' },
  barFill: { width: 48, height: 3, backgroundColor: colors.lime, borderRadius: 3 },
  welcome: { flexGrow: 1, paddingHorizontal: 24, paddingTop: 40, paddingBottom: 24 },
  welcomeLogo: { width: 68, height: 68, borderRadius: 22, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center', alignSelf: 'center' },
  features: { marginVertical: 30, gap: 10 },
  feature: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, borderRadius: 16, padding: 14 },
  auth: { flexGrow: 1, paddingHorizontal: 24, paddingBottom: 30 },
  authTop: { height: 56, justifyContent: 'center' },
  h1: { textAlign: 'center', letterSpacing: -0.5, marginTop: 8 },
  sub: { textAlign: 'center', marginTop: 8, marginHorizontal: 12, marginBottom: 6, lineHeight: 19 },
  foot: { alignItems: 'center', marginTop: 'auto', paddingTop: 22 },
  okBadge: { width: 72, height: 72, borderRadius: 36, backgroundColor: colors.ok, alignItems: 'center', justifyContent: 'center', alignSelf: 'center', marginBottom: 18, borderWidth: 10, borderColor: 'rgba(34,197,94,0.14)' },
})
