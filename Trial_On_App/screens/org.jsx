import { useCallback, useEffect, useRef, useState } from 'react'
import { Alert, AppState, FlatList, Linking, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, StyleSheet, View } from 'react-native'
import { Image } from 'expo-image'
import * as ImagePicker from 'expo-image-picker'
import { Camera, Clock, Coins, CreditCard, ImagePlus, Images, Phone, Plus, Shirt, Tag, Trash2 } from 'lucide-react-native'
import { garmentThumb, request } from '../lib/api'
import { toJpeg } from '../lib/media'
import { dateTime, money, TX_LABEL } from '../lib/format'
import { colors, shadow } from '../lib/theme'
import { Btn, Chip, Empty, ErrorBox, Field, Header, IconBtn, Loading, Pill, T, Toggle } from '../components/ui'

const CATEGORIES = ['Shirts', 'Tees', 'Outerwear', 'Formal', 'Women', 'Kids', 'Ethnic', 'Other']
const COLORS = ['#111111', '#f4f4f2', '#9ca3af', '#5b6f8c', '#3d5a8a', '#1e3a8a', '#0f766e', '#4d7c0f', '#b8902f', '#b8643f', '#c21d2b', '#be185d', '#7c3aed', '#d9d0c1']

/* ---------------- my garments ---------------- */
export function Garments({ token, go, notify, reloadCatalog, navPad }) {
  const [items, setItems] = useState(null)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const load = useCallback(async () => {
    try {
      setError('')
      const out = await request('/api/products', { token })
      setItems(out.products)
    } catch (e) {
      setError(e.message)
      setItems(x => x || [])
    }
  }, [token])
  useEffect(() => { load() }, [load])

  const toggle = async p => {
    try {
      const form = new FormData()
      form.append('status', p.status === 'active' ? 'hidden' : 'active')
      const out = await request(`/api/products/${p._id}`, { method: 'PUT', token, form })
      setItems(list => list.map(x => (x._id === p._id ? out.product : x)))
      reloadCatalog()
      notify(out.product.status === 'active' ? 'Shown to customers' : 'Hidden from customers')
    } catch (e) { notify(e.message) }
  }
  const remove = p => Alert.alert('Delete garment?', `“${p.name}” will be removed from your catalogue.`, [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Delete', style: 'destructive', onPress: async () => {
        try {
          await request(`/api/products/${p._id}`, { method: 'DELETE', token })
          setItems(list => list.filter(x => x._id !== p._id))
          reloadCatalog()
          notify('Garment deleted')
        } catch (e) { notify(e.message) }
      },
    },
  ])

  return (
    <View style={{ flex: 1 }}>
      <Header title="My garments" right={<IconBtn icon={Plus} onPress={() => go('garmentForm')} label="Add garment" />} />
      <FlatList
        data={items || []}
        keyExtractor={p => p._id}
        contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: navPad + 80, gap: 10 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => { setRefreshing(true); await load(); setRefreshing(false) }} />}
        ListHeaderComponent={<ErrorBox message={error} onRetry={load} />}
        ListEmptyComponent={items === null ? <Loading label="Loading your garments…" /> : (
          <Empty icon={Shirt} title="No garments yet" text="Add photos of the clothes in your shop. Front-facing photos on a plain background work best."
            action={<Btn title="Add garment" icon={Plus} onPress={() => go('garmentForm')} />} />
        )}
        renderItem={({ item: p }) => (
          <Pressable style={st.row} onPress={() => go('garmentForm', p)}>
            <Image source={{ uri: garmentThumb(p, 160) }} style={[st.thumb, p.status !== 'active' && { opacity: 0.45 }]} contentFit="cover" />
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <T w={700} size={14} numberOfLines={1}>{p.name}</T>
              <T size={12} color={colors.muted} numberOfLines={1}>{[p.category, p.type, p.price ? money(p.price) : null].filter(Boolean).join(' · ')}</T>
              {p.status !== 'active' ? <Pill tone="amber">Hidden</Pill> : null}
            </View>
            <Toggle value={p.status === 'active'} onChange={() => toggle(p)} />
            <IconBtn icon={Trash2} onPress={() => remove(p)} label="Delete" size={34} color={colors.red} />
          </Pressable>
        )}
      />
      {items?.length ? (
        <Pressable style={[st.fab, { bottom: navPad + 10 }]} onPress={() => go('garmentForm')} accessibilityLabel="Add garment">
          <Plus size={20} color={colors.lime} /><T w={800} size={14} color="#fff">Add garment</T>
        </Pressable>
      ) : null}
    </View>
  )
}

/* ---------------- add / edit garment ---------------- */
export function GarmentForm({ token, product, back, notify, reloadCatalog }) {
  const editing = !!product
  const [f, setF] = useState({
    name: product?.name || '', brand: product?.brand || '', category: product?.category || 'Shirts', type: product?.type || '',
    price: product?.price ? String(product.price) : '', color: product?.color || '#111111', tag: product?.tag || '',
    fullOutfit: !!product?.fullOutfit, status: product?.status || 'active',
  })
  const [image, setImage] = useState(null) // new local photo { uri }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = k => v => setF(x => ({ ...x, [k]: v }))

  const pick = async fromCamera => {
    const perm = fromCamera ? await ImagePicker.requestCameraPermissionsAsync() : { granted: true }
    if (!perm.granted) { notify('Allow camera access to take a photo'); return }
    const opts = { mediaTypes: ['images'], quality: 0.9, allowsEditing: true, aspect: [4, 5] }
    const res = fromCamera ? await ImagePicker.launchCameraAsync(opts) : await ImagePicker.launchImageLibraryAsync(opts)
    if (res.canceled || !res.assets?.[0]) return
    try { setImage(await toJpeg(res.assets[0].uri, { width: 1100, quality: 0.86 })) } catch { notify('Could not read that photo') }
  }

  const ok = f.name.trim().length > 1 && (editing || image) && (!f.price || /^\d{1,8}$/.test(f.price))
  const save = async () => {
    if (!ok || busy) return
    setBusy(true)
    setError('')
    try {
      const form = new FormData()
      for (const [k, v] of Object.entries(f)) form.append(k, String(k === 'type' ? v || 'garment' : k === 'price' ? v || '0' : v))
      if (image) form.append('image', { uri: image.uri, name: 'garment.jpg', type: 'image/jpeg' })
      await request(editing ? `/api/products/${product._id}` : '/api/products', { method: editing ? 'PUT' : 'POST', token, form, timeout: 90000 })
      reloadCatalog()
      notify(editing ? 'Garment updated' : 'Garment added')
      back()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }
  const preview = image?.uri || (product ? garmentThumb(product, 600) : null)

  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Header title={editing ? 'Edit garment' : 'Add garment'} onBack={back} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 40 }} keyboardShouldPersistTaps="handled">
        <Pressable style={st.photo} onPress={() => pick(false)}>
          {preview ? <Image source={{ uri: preview }} style={StyleSheet.absoluteFill} contentFit="cover" /> : (
            <View style={{ alignItems: 'center', gap: 8 }}><ImagePlus size={30} color={colors.soft} /><T w={600} size={13} color={colors.muted}>Add a garment photo</T></View>
          )}
        </Pressable>
        <View style={{ flexDirection: 'row', gap: 10, marginTop: 12 }}>
          <Btn title="Camera" kind="outline" icon={Camera} onPress={() => pick(true)} small style={{ flex: 1, alignSelf: 'auto' }} />
          <Btn title="Gallery" kind="outline" icon={Images} onPress={() => pick(false)} small style={{ flex: 1, alignSelf: 'auto' }} />
        </View>
        <T size={11.5} color={colors.soft} style={{ marginTop: 8, lineHeight: 16 }}>Tip: photograph the garment flat or on a hanger, front side, plain background, good light.</T>

        <Field label="Garment name" icon={Shirt} value={f.name} onChangeText={set('name')} placeholder="e.g. Indigo Linen Shirt" maxLength={80} />
        <T w={600} size={13} style={{ marginTop: 14, marginBottom: 8 }}>Category</T>
        <View style={st.wrap}>{CATEGORIES.map(c => <Chip key={c} label={c} on={f.category === c} onPress={() => set('category')(c)} />)}</View>
        <Field label="Type (helps the AI)" value={f.type} onChangeText={set('type')} placeholder="e.g. shirt, kurta, saree, blazer" maxLength={80} />
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Field label="Brand" value={f.brand} onChangeText={set('brand')} placeholder="Optional" style={{ flex: 1 }} maxLength={60} />
          <Field label="Price (₹)" value={f.price} onChangeText={v => set('price')(v.replace(/\D/g, ''))} keyboardType="number-pad" placeholder="0" style={{ flex: 1 }} />
        </View>
        <Field label="Tag" icon={Tag} value={f.tag} onChangeText={set('tag')} placeholder="e.g. New, Bestseller" maxLength={20} />
        <T w={600} size={13} style={{ marginTop: 14, marginBottom: 8 }}>Main colour</T>
        <View style={st.wrap}>
          {COLORS.map(c => (
            <Pressable key={c} onPress={() => set('color')(c)} style={[st.swatch, { backgroundColor: c }, f.color === c && st.swatchOn]} accessibilityLabel={`Colour ${c}`} />
          ))}
        </View>
        <View style={st.switchCard}>
          <View style={{ flex: 1 }}><T w={700} size={13.5}>Full outfit (dress / gown)</T><T size={11.5} color={colors.muted}>Replace the whole outfit, not only the top</T></View>
          <Toggle value={f.fullOutfit} onChange={set('fullOutfit')} />
        </View>
        <View style={st.switchCard}>
          <View style={{ flex: 1 }}><T w={700} size={13.5}>Show to customers</T><T size={11.5} color={colors.muted}>Hidden garments stay in your list only</T></View>
          <Toggle value={f.status === 'active'} onChange={v => set('status')(v ? 'active' : 'hidden')} />
        </View>
        <ErrorBox message={error} />
        <Btn title={editing ? 'Save changes' : 'Add garment'} onPress={save} busy={busy} disabled={!ok} style={{ marginTop: 20 }} />
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

/* ---------------- credits ---------------- */
const AMOUNTS = [50, 100, 250, 500]

export function Credits({ token, back, notify, onBalance, user }) {
  const [data, setData] = useState(null)
  const [requests, setRequests] = useState([])
  const [error, setError] = useState('')
  const [amount, setAmount] = useState('100')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [pack, setPack] = useState(null)
  const [phone, setPhone] = useState(user?.phone || '')
  const [paying, setPaying] = useState(false)
  const pendingOrder = useRef(null)
  const load = useCallback(async () => {
    try {
      setError('')
      const [c, r] = await Promise.all([request('/api/credits', { token }), request('/api/credits/requests', { token })])
      setData(c)
      setRequests(r.requests)
      onBalance(c.balance)
    } catch (e) { setError(e.message) }
  }, [token, onBalance])
  useEffect(() => { load() }, [load])
  useEffect(() => { if (data?.payments?.packs?.length && pack === null) setPack(data.payments.packs[Math.min(1, data.payments.packs.length - 1)]) }, [data, pack])

  // Back from the Cashfree page in the browser: check the order (credits are added as soon as it is paid).
  const checkOrder = useCallback(async () => {
    const id = pendingOrder.current
    if (!id) return
    try {
      const o = await request(`/api/payments/orders/${id}`, { token })
      if (o.status === 'paid') { pendingOrder.current = null; onBalance(o.balance); notify(`Payment received: ${o.credits} credits added`) }
      else if (o.status === 'failed' || o.status === 'expired') { pendingOrder.current = null; notify('The payment did not go through. No credits were added.') }
      else notify('Payment not finished yet. If you paid, credits appear within a few minutes.')
      load()
    } catch (e) { notify(e.message) }
  }, [token, onBalance, notify, load])
  useEffect(() => {
    const sub = AppState.addEventListener('change', st => { if (st === 'active') checkOrder() })
    return () => sub.remove()
  }, [checkOrder])

  const buy = async () => {
    if (!pack) return
    const digits = phone.replace(/\D/g, '').replace(/^91(?=\d{10}$)/, '')
    if (!/^[6-9]\d{9}$/.test(digits)) { notify('Enter your 10-digit mobile number'); return }
    setPaying(true)
    try {
      const o = await request('/api/payments/orders', { method: 'POST', token, body: { amount: pack, phone: digits } })
      pendingOrder.current = o.orderId
      await Linking.openURL(o.payUrl)
    } catch (e) { notify(e.message) } finally { setPaying(false) }
  }

  const send = async () => {
    const n = Number(amount)
    if (!Number.isInteger(n) || n < 1) { notify('Enter how many credits you need'); return }
    setBusy(true)
    try {
      await request('/api/credits/requests', { method: 'POST', token, body: { amount: n, note } })
      setNote('')
      notify('Request sent. The admin will add your credits after approval.')
      load()
    } catch (e) { notify(e.message) } finally { setBusy(false) }
  }
  const cancel = async id => {
    try { await request(`/api/credits/requests/${id}`, { method: 'DELETE', token }); load() } catch (e) { notify(e.message) }
  }

  const balance = data?.balance ?? user?.credits ?? 0
  const unlimited = data ? !!data.unlimited : !!user?.unlimitedCredits
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Header title="Credits" onBack={back} />
      <ScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 40 }} keyboardShouldPersistTaps="handled"
        refreshControl={<RefreshControl refreshing={false} onRefresh={load} />}>
        <View style={st.balance}>
          <View style={st.coin}><Coins size={22} color={colors.ink} /></View>
          <View style={{ flex: 1 }}>
            <T size={12} color="rgba(255,255,255,0.6)">{unlimited ? 'Your plan' : 'Available credits'}</T>
            <T w={800} size={32} color="#fff">{unlimited ? 'Unlimited' : balance}</T>
            {unlimited ? <T size={11.5} color="rgba(255,255,255,0.6)">Try-ons are not charged</T> : null}
          </View>
        </View>
        {data ? (
          <View style={st.costs}>
            {data.costs.livePerHour ? (
              <>
                <View style={st.cost}><T w={800} size={18}>{data.costs.livePerHour}</T><T size={11} color={colors.muted}>credits per hour live</T></View>
                <View style={st.cost}><T w={800} size={18}>{Math.ceil(data.costs.livePerHour / 60)}</T><T size={11} color={colors.muted}>per started minute</T></View>
              </>
            ) : <View style={st.cost}><T w={800} size={18}>{data.costs.video}</T><T size={11} color={colors.muted}>per live try-on</T></View>}
          </View>
        ) : null}
        <ErrorBox message={error} onRetry={load} />

        {data?.payments?.enabled && !unlimited ? (
          <>
            <T w={800} size={17} style={{ marginTop: 22 }}>Buy credits</T>
            <T size={12.5} color={colors.muted} style={{ marginTop: 4, lineHeight: 18 }}>Pay with UPI, card or net banking (Cashfree). 1 credit = ₹1. Credits are added as soon as the payment is done.</T>
            <View style={st.packs}>
              {data.payments.packs.map(a => {
                const on = pack === a
                const hours = data.costs.livePerHour ? a / data.costs.livePerHour : 0
                return (
                  <Pressable key={a} onPress={() => setPack(a)} style={[st.pack, on && st.packOn]} accessibilityRole="radio" accessibilityState={{ checked: on }}>
                    <T w={800} size={18} color={on ? '#fff' : colors.ink}>{money(a)}</T>
                    <T size={11.5} color={on ? 'rgba(255,255,255,0.7)' : colors.muted}>{a.toLocaleString('en-IN')} credits</T>
                    {hours ? <T size={11} color={on ? 'rgba(255,255,255,0.6)' : colors.muted} style={{ marginTop: 2 }}>≈ {hours >= 1 ? `${+hours.toFixed(1)} h` : `${Math.round(hours * 60)} min`} live</T> : null}
                  </Pressable>
                )
              })}
            </View>
            <Field label="Mobile number (for the receipt)" icon={Phone} value={phone} onChangeText={v => setPhone(v.replace(/[^\d+ ]/g, '').slice(0, 16))} keyboardType="phone-pad" placeholder="98765 43210" />
            <Btn title={pack ? `Pay ${money(pack)}` : 'Choose a pack'} icon={CreditCard} onPress={buy} busy={paying} disabled={!pack} style={{ marginTop: 14 }} />
          </>
        ) : null}

        <T w={800} size={17} style={{ marginTop: 22 }}>{data?.payments?.enabled ? 'Or request credits' : 'Request more credits'}</T>
        <T size={12.5} color={colors.muted} style={{ marginTop: 4, lineHeight: 18 }}>Send a request to the TryonInteraktv admin. Credits are added to your balance once it is approved.</T>
        <View style={[st.wrap, { marginTop: 12 }]}>
          {AMOUNTS.map(a => <Chip key={a} label={`${a}`} on={amount === String(a)} onPress={() => setAmount(String(a))} />)}
        </View>
        <Field label="Credits" icon={Coins} value={amount} onChangeText={v => setAmount(v.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" />
        <Field label="Note for the admin (optional)" value={note} onChangeText={setNote} placeholder="e.g. Paid by UPI, ref 1234" maxLength={300} />
        <Btn title="Send request" onPress={send} busy={busy} style={{ marginTop: 16 }} disabled={data?.pendingRequests >= 3} />
        {data?.pendingRequests >= 3 ? <T size={11.5} color={colors.amberText} style={{ marginTop: 8, textAlign: 'center' }}>You have 3 requests waiting for review.</T> : null}

        {requests.length ? <T w={800} size={17} style={{ marginTop: 26, marginBottom: 10 }}>Your requests</T> : null}
        {requests.map(r => (
          <View key={r._id} style={st.req}>
            <Clock size={16} color={colors.muted} />
            <View style={{ flex: 1 }}>
              <T w={700} size={13.5}>{r.status === 'approved' && r.approvedAmount !== r.amount ? `${r.approvedAmount} of ${r.amount}` : r.amount} credits</T>
              <T size={11.5} color={colors.muted}>{dateTime(r.createdAt)}{r.adminNote ? ` · ${r.adminNote}` : ''}</T>
            </View>
            <Pill tone={r.status === 'approved' ? 'ok' : r.status === 'rejected' ? 'red' : 'amber'}>{r.status[0].toUpperCase() + r.status.slice(1)}</Pill>
            {r.status === 'pending' ? <Pressable onPress={() => cancel(r._id)} hitSlop={8}><T w={700} size={12} color={colors.red}>Cancel</T></Pressable> : null}
          </View>
        ))}

        {data?.transactions?.length ? <T w={800} size={17} style={{ marginTop: 26, marginBottom: 10 }}>History</T> : null}
        <View style={{ backgroundColor: colors.card, borderRadius: 20, overflow: 'hidden' }}>
          {(data?.transactions || []).map((t, i, arr) => (
            <View key={t._id} style={[st.tx, i === arr.length - 1 && { borderBottomWidth: 0 }]}>
              <View style={{ flex: 1 }}>
                <T w={700} size={13}>{TX_LABEL[t.kind] || t.kind}</T>
                <T size={11} color={colors.muted}>{dateTime(t.createdAt)}{t.note ? ` · ${t.note}` : ''}</T>
              </View>
              <T w={800} size={14} color={t.delta > 0 ? colors.okText : colors.ink}>{t.delta > 0 ? `+${t.delta}` : t.delta}</T>
            </View>
          ))}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

const st = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, borderRadius: 20, padding: 10 },
  thumb: { width: 56, height: 70, borderRadius: 14, backgroundColor: '#eee' },
  fab: { position: 'absolute', right: 18, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: colors.ink, height: 50, paddingHorizontal: 20, borderRadius: 99, ...shadow },
  photo: { aspectRatio: 4 / 5, maxHeight: 360, borderRadius: 24, backgroundColor: colors.card, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderStyle: 'dashed', borderColor: colors.line },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  swatch: { width: 34, height: 34, borderRadius: 17, borderWidth: 1, borderColor: 'rgba(0,0,0,0.12)' },
  swatchOn: { borderWidth: 3, borderColor: colors.lime, transform: [{ scale: 1.08 }] },
  switchCard: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.card, borderRadius: 18, padding: 14, marginTop: 12 },
  balance: { flexDirection: 'row', alignItems: 'center', gap: 14, backgroundColor: colors.ink, borderRadius: 24, padding: 18 },
  coin: { width: 48, height: 48, borderRadius: 16, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
  costs: { flexDirection: 'row', gap: 10, marginTop: 12 },
  cost: { flex: 1, backgroundColor: colors.card, borderRadius: 18, padding: 12, alignItems: 'center' },
  packs: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginTop: 12 },
  pack: { width: '47.5%', flexGrow: 1, backgroundColor: colors.card, borderRadius: 18, padding: 14, borderWidth: 1.5, borderColor: 'transparent' },
  packOn: { backgroundColor: colors.ink, borderColor: colors.ink },
  req: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.card, borderRadius: 16, padding: 12, marginBottom: 8 },
  tx: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderBottomWidth: 1, borderBottomColor: colors.line },
})
