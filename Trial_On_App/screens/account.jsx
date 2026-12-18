import { useEffect, useState } from 'react'
import { Alert, FlatList, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { Image } from 'expo-image'
import Constants from 'expo-constants'
import { Building2, Coins, History, KeyRound, LogIn, LogOut, Mail, Phone, Play, Server, ShieldCheck, Shirt, Trash2, User, UserRound } from 'lucide-react-native'
import { garmentThumb, pingServer, request } from '../lib/api'
import { initials, shortDate } from '../lib/format'
import { colors } from '../lib/theme'
import { Btn, Empty, ErrorBox, Field, Group, Header, Pill, Row, Sheet, T, Toggle } from '../components/ui'

const GPU_STATE = { ready: 'ready', busy: 'busy', starting: 'starting', off: 'sleeping (starts on demand)', switched_off: 'switched off', unavailable: 'not set up' }

/* ---------------- looks (saved on this phone) ---------------- */
export function Looks({ history, setHistory, openLook, go, navPad }) {
  const clear = () => Alert.alert('Delete all looks?', 'Saved looks are removed from this phone.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Delete', style: 'destructive', onPress: () => setHistory([]) },
  ])
  return (
    <View style={{ flex: 1 }}>
      <Header title="My looks" right={history.length ? <Pressable onPress={clear} hitSlop={8}><T w={700} size={13} color={colors.red}>Clear</T></Pressable> : null} />
      <FlatList
        data={history}
        keyExtractor={h => h.id}
        numColumns={2}
        columnWrapperStyle={{ gap: 12 }}
        contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: navPad + 20, gap: 12 }}
        ListEmptyComponent={<Empty icon={History} title="No looks yet" text="Your try-on results are saved here on this phone." action={<Btn title="Browse garments" icon={Shirt} onPress={() => go('home')} />} />}
        renderItem={({ item }) => (
          <Pressable style={st.look} onPress={() => openLook(item)}>
            {item.kind === 'video' ? (
              <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center' }]}>
                <Image source={{ uri: garmentThumb(item.garment, 300) }} style={[StyleSheet.absoluteFill, { opacity: 0.45 }]} contentFit="cover" />
                <View style={st.play}><Play size={20} color={colors.ink} fill={colors.ink} /></View>
              </View>
            ) : null}
            <View style={st.lookFoot}>
              <T w={700} size={12} color="#fff" numberOfLines={1}>{item.garment?.name}</T>
              <T size={10.5} color="rgba(255,255,255,0.7)">{shortDate(item.at)}</T>
            </View>
          </Pressable>
        )}
      />
    </View>
  )
}

/* ---------------- profile ---------------- */
export function Profile({ session, setSession, isOrg, consent, setConsent, history, setHistory, signOut, go, notify, navPad }) {
  const user = session?.user
  const token = session?.token
  const [server, setServer] = useState({ state: 'checking' })
  const [edit, setEdit] = useState(false)
  const [pw, setPw] = useState(false)

  useEffect(() => { pingServer().then(setServer) }, [])

  const confirmSignOut = () => Alert.alert('Sign out?', 'You can sign in again any time.', [
    { text: 'Cancel', style: 'cancel' },
    { text: 'Sign out', style: 'destructive', onPress: signOut },
  ])
  const signOutAll = () => Alert.alert('Sign out of all devices?', 'Every phone signed in to this account will be signed out.', [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Sign out all', style: 'destructive', onPress: async () => {
        try { await request('/api/auth/logout-all', { method: 'POST', token }) } catch { /* sign out locally anyway */ }
        signOut()
      },
    },
  ])
  const serverLabel = { checking: ['Checking…', 'gray'], online: ['Online', 'ok'], unconfigured: ['AI not set up', 'amber'], offline: ['Offline', 'red'] }[server.state]

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: navPad + 20 }}>
      <Header title="Profile" />
      <View style={{ paddingHorizontal: 18 }}>
        <View style={st.card}>
          <View style={st.avatar}>{isOrg ? <T w={800} size={20} color={colors.lime}>{initials(user?.orgName || user?.name)}</T> : <UserRound size={24} color={colors.lime} />}</View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <T w={800} size={17} color="#fff" numberOfLines={1}>{isOrg ? user?.orgName || user?.name : 'Guest'}</T>
            <T size={12} color="rgba(255,255,255,0.6)" numberOfLines={1}>{isOrg ? user?.email : 'Browsing the demo catalogue'}</T>
          </View>
          {isOrg ? <Pill tone="lime">Organisation</Pill> : null}
        </View>

        {!isOrg ? (
          <View style={st.guestBox}>
            <T w={800} size={15}>Own a shop?</T>
            <T size={12.5} color={colors.muted} style={{ marginTop: 4, marginBottom: 12, lineHeight: 18 }}>Sign in as an organisation to add your own garments, use live video try-on and manage credits.</T>
            <Btn title="Organisation sign in" icon={LogIn} onPress={() => go('login')} />
            <Btn title="Create account" kind="ghost" onPress={() => go('signup')} style={{ marginTop: 4 }} />
          </View>
        ) : null}

        {isOrg ? (
          <Group title="Organisation">
            <Row icon={Coins} title="Credits" sub={user?.unlimitedCredits ? 'Unlimited' : `${user?.credits ?? 0} available`} onPress={() => go('credits')} />
            <Row icon={Shirt} title="My garments" onPress={() => go('garments')} />
            <Row icon={User} title="Account details" sub={user?.name} onPress={() => setEdit(true)} />
            <Row icon={KeyRound} title="Change password" onPress={() => setPw(true)} last />
          </Group>
        ) : null}

        <Group title="Privacy">
          <Row icon={ShieldCheck} title="Video consent" sub={consent ? 'Given. You can withdraw it any time' : 'Asked before your first try-on'} right={<Toggle value={!!consent} onChange={v => { setConsent(v); notify(v ? 'Consent saved' : 'Consent withdrawn') }} />} />
          <Row icon={Trash2} title="Delete saved looks" sub={`${history.length} on this phone`} danger onPress={() => {
            if (!history.length) return notify('No saved looks')
            Alert.alert('Delete all looks?', 'They are removed from this phone.', [{ text: 'Cancel', style: 'cancel' }, { text: 'Delete', style: 'destructive', onPress: () => { setHistory([]); notify('Looks deleted') } }])
          }} last />
        </Group>

        <Group title="App">
          <Row icon={Server} title="Server" sub={server.gpu ? `Live try-on GPU: ${GPU_STATE[server.gpu] || server.gpu}` : undefined} right={<Pill tone={serverLabel[1]}>{serverLabel[0]}</Pill>} onPress={() => { setServer({ state: 'checking' }); pingServer().then(setServer) }} />
          <Row icon={History} title="Version" right={<T size={13} color={colors.muted}>{Constants.expoConfig?.version || '1.0.0'}</T>} last />
        </Group>

        {isOrg ? (
          <>
            <Btn title="Sign out" kind="outline" icon={LogOut} onPress={confirmSignOut} style={{ marginTop: 8 }} />
            <Btn title="Sign out of all devices" kind="ghost" onPress={signOutAll} style={{ marginTop: 4 }} />
          </>
        ) : (
          <Btn title="Back to welcome" kind="ghost" onPress={signOut} style={{ marginTop: 8 }} />
        )}
      </View>

      {isOrg ? <EditAccount visible={edit} onClose={() => setEdit(false)} user={user} token={token} onSaved={u => { setSession(s => ({ ...s, user: { ...s.user, ...u } })); notify('Details saved') }} /> : null}
      {isOrg ? <ChangePassword visible={pw} onClose={() => setPw(false)} token={token} onSaved={t => { setSession(s => ({ ...s, token: t })); notify('Password changed. Other devices were signed out.') }} /> : null}
    </ScrollView>
  )
}

function EditAccount({ visible, onClose, user, token, onSaved }) {
  const [f, setF] = useState({ name: '', orgName: '', phone: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (visible) { setF({ name: user?.name || '', orgName: user?.orgName || '', phone: user?.phone || '' }); setError('') } }, [visible, user])
  const save = async () => {
    setBusy(true)
    setError('')
    try {
      const out = await request('/api/auth/me', { method: 'PUT', token, body: f })
      onSaved(out.user)
      onClose()
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  return (
    <Sheet visible={visible} onClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <T w={800} size={19}>Account details</T>
        <Field label="Your name" icon={User} value={f.name} onChangeText={v => setF(x => ({ ...x, name: v }))} maxLength={80} />
        <Field label="Organisation" icon={Building2} value={f.orgName} onChangeText={v => setF(x => ({ ...x, orgName: v }))} maxLength={100} />
        <Field label="Phone" icon={Phone} value={f.phone} onChangeText={v => setF(x => ({ ...x, phone: v }))} keyboardType="phone-pad" maxLength={20} />
        <Field label="Email" icon={Mail} value={user?.email || ''} editable={false} />
        <ErrorBox message={error} />
        <Btn title="Save" onPress={save} busy={busy} style={{ marginTop: 18 }} />
      </KeyboardAvoidingView>
    </Sheet>
  )
}

function ChangePassword({ visible, onClose, token, onSaved }) {
  const [cur, setCur] = useState('')
  const [next, setNext] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => { if (visible) { setCur(''); setNext(''); setError('') } }, [visible])
  const strong = next.length >= 8 && /[a-z]/i.test(next) && /\d/.test(next)
  const save = async () => {
    setBusy(true)
    setError('')
    try {
      const out = await request('/api/auth/change-password', { method: 'POST', token, body: { currentPassword: cur, newPassword: next } })
      onSaved(out.token)
      onClose()
    } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  return (
    <Sheet visible={visible} onClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <T w={800} size={19}>Change password</T>
        <Field label="Current password" icon={KeyRound} secure value={cur} onChangeText={setCur} autoCapitalize="none" />
        <Field label="New password" icon={KeyRound} secure value={next} onChangeText={setNext} autoCapitalize="none" error={next && !strong ? 'At least 8 characters with letters and numbers' : ''} />
        <ErrorBox message={error} />
        <Btn title="Change password" onPress={save} busy={busy} disabled={!cur || !strong} style={{ marginTop: 18 }} />
      </KeyboardAvoidingView>
    </Sheet>
  )
}

const st = StyleSheet.create({
  look: { flex: 1, aspectRatio: 3 / 4, borderRadius: 20, overflow: 'hidden', backgroundColor: colors.card, maxWidth: '48.5%' },
  lookFoot: { position: 'absolute', left: 0, right: 0, bottom: 0, padding: 10, backgroundColor: 'rgba(0,0,0,0.45)' },
  play: { width: 46, height: 46, borderRadius: 23, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
  card: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: colors.ink, borderRadius: 24, padding: 16, marginBottom: 16 },
  avatar: { width: 54, height: 54, borderRadius: 18, backgroundColor: colors.ink2, alignItems: 'center', justifyContent: 'center' },
  guestBox: { backgroundColor: colors.limeSoft, borderRadius: 22, padding: 16, marginBottom: 16 },
})
