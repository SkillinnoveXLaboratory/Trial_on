import { useMemo, useState } from 'react'
import { FlatList, ImageBackground, Pressable, RefreshControl, StyleSheet, TextInput, View } from 'react-native'
import { Image } from 'expo-image'
import { LinearGradient } from 'expo-linear-gradient'
import { Camera, Check, Coins, Heart, History, Plus, Search, Shirt, Sparkles, Video } from 'lucide-react-native'
import { garmentThumb } from '../lib/api'
import { money, greeting, initials } from '../lib/format'
import { colors, font, shadow } from '../lib/theme'
import { Btn, Chip, Empty, ErrorBox, Loading, T } from '../components/ui'

const HERO = 'https://images.unsplash.com/photo-1586790170083-2f9ceadc732d?auto=format&fit=crop&w=700&q=80'

export function Home({ user, isOrg, catalog, reloadCatalog, garment, setGarment, liked, setLiked, history, startTryOn, startLive, go, navPad }) {
  const [cat, setCat] = useState('All')
  const [q, setQ] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const products = catalog.products
  const cats = useMemo(() => ['All', ...[...new Set(products.map(p => p.category))]], [products])
  const list = products.filter(p => (cat === 'All' || p.category === cat) && p.name.toLowerCase().includes(q.trim().toLowerCase()))
  const toggleLike = id => setLiked(l => (l.includes(id) ? l.filter(x => x !== id) : [...l, id]))
  const first = (user?.name || '').split(' ')[0]
  const refresh = async () => { setRefreshing(true); await reloadCatalog(); setRefreshing(false) }

  const header = (
    <>
      <View style={st.top}>
        <View style={{ flex: 1 }}>
          <T size={13} color={colors.muted}>Good {greeting()},</T>
          <T w={800} size={24} style={{ letterSpacing: -0.4 }} numberOfLines={1}>{isOrg ? first || 'there' : 'Guest'} 👋</T>
          {isOrg && user?.orgName ? <T size={12} color={colors.soft} numberOfLines={1}>{user.orgName}</T> : null}
        </View>
        {isOrg ? (
          <Pressable onPress={() => go('credits')} style={st.credits} accessibilityLabel="Credits">
            <Coins size={15} color={colors.lime} />
            <T w={800} size={13} color="#fff">{user?.credits ?? 0}</T>
          </Pressable>
        ) : null}
        <Pressable onPress={() => go('profile')} style={st.avatar} accessibilityLabel="Profile">
          <T w={800} size={14} color={colors.ink}>{isOrg ? initials(user?.name) : 'G'}</T>
        </Pressable>
      </View>

      <View style={{ paddingHorizontal: 18 }}>
        <ImageBackground source={{ uri: HERO }} style={st.hero} imageStyle={{ borderRadius: 24 }}>
          <LinearGradient colors={['rgba(11,11,15,0.92)', 'rgba(11,11,15,0.25)']} start={{ x: 0.3, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={[StyleSheet.absoluteFill, { borderRadius: 24 }]} />
          <View style={st.heroPill}><Sparkles size={12} color={colors.ink} /><T w={800} size={11}>AI Try-On</T></View>
          <T w={800} size={22} color="#fff" style={{ marginTop: 12, lineHeight: 27 }}>See any outfit{'\n'}on you, instantly</T>
          <T size={12} color="rgba(255,255,255,0.7)" style={{ marginTop: 6, marginBottom: 14, maxWidth: 210 }}>Take a selfie and our AI dresses you in the look.</T>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Pressable style={st.heroBtn} onPress={() => startTryOn(garment || list[0])}><Camera size={16} color={colors.ink} /><T w={700} size={13}>Start try-on</T></Pressable>
            {isOrg ? <Pressable style={[st.heroBtn, { backgroundColor: colors.lime }]} onPress={() => startLive(garment || list[0])}><Video size={16} color={colors.ink} /><T w={700} size={13}>Live</T></Pressable> : null}
          </View>
        </ImageBackground>

        <View style={st.search}>
          <Search size={17} color={colors.soft} />
          <TextInput value={q} onChangeText={setQ} placeholder="Search shirts, jackets, dresses…" placeholderTextColor={colors.soft} style={st.searchInput} returnKeyType="search" />
        </View>

        <View style={st.secHead}>
          <T w={800} size={17}>Select clothes to try on</T>
          <T size={12} color={colors.muted}>{list.length} items</T>
        </View>
      </View>
      <FlatList horizontal data={cats} keyExtractor={c => c} showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: 18, gap: 8, marginBottom: 14 }}
        renderItem={({ item }) => <Chip label={item} on={cat === item} onPress={() => setCat(item)} />} />
      <View style={{ paddingHorizontal: 18 }}><ErrorBox message={catalog.error} onRetry={reloadCatalog} /></View>
    </>
  )

  const empty = catalog.loading ? <Loading label="Loading garments…" />
    : isOrg && !products.length ? (
      <Empty icon={Shirt} title="Add your first garment" text="Upload photos of your shop’s clothes. Customers can then try them on here."
        action={<Btn title="Add garment" icon={Plus} onPress={() => go('garmentForm')} />} />
    ) : <T size={13} color={colors.muted} style={{ textAlign: 'center', paddingVertical: 30 }}>{q ? `No items match “${q}”.` : 'No garments in this category.'}</T>

  return (
    <View style={{ flex: 1 }}>
      <FlatList
        data={list}
        keyExtractor={p => p._id}
        numColumns={2}
        ListHeaderComponent={header}
        ListEmptyComponent={empty}
        columnWrapperStyle={{ gap: 12, paddingHorizontal: 18 }}
        contentContainerStyle={{ paddingBottom: navPad + (garment ? 80 : 10), gap: 14 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.ink} />}
        ListFooterComponent={history.length ? (
          <View style={[st.note, { marginHorizontal: 18 }]}><History size={15} color={colors.muted} /><T size={12} color={colors.muted}>You have {history.length} saved look{history.length > 1 ? 's' : ''} in <T w={800} size={12}>Looks</T>.</T></View>
        ) : null}
        renderItem={({ item }) => (
          <GarmentCard g={item} selected={garment?._id === item._id} liked={liked.includes(item._id)}
            onPress={() => setGarment(garment?._id === item._id ? null : item)} onLike={() => toggleLike(item._id)} />
        )}
      />
      {garment ? (
        <View style={[st.cta, { bottom: navPad - 4 }]}>
          <Image source={{ uri: garmentThumb(garment, 120) }} style={st.ctaImg} contentFit="cover" />
          <View style={{ flex: 1, minWidth: 0 }}>
            <T size={11} color="rgba(255,255,255,0.55)">1 item selected</T>
            <T w={700} size={14} color="#fff" numberOfLines={1}>{garment.name}</T>
          </View>
          <Pressable style={st.ctaBtn} onPress={() => startTryOn(garment)}><Camera size={16} color={colors.ink} /><T w={700} size={13}>Try on</T></Pressable>
        </View>
      ) : null}
    </View>
  )
}

export function GarmentCard({ g, selected, liked, onPress, onLike }) {
  return (
    <Pressable style={{ flex: 1, maxWidth: '50%' }} onPress={onPress} accessibilityLabel={g.name}>
      <View style={[st.gimg, selected && { borderColor: colors.ink }]}>
        <Image source={{ uri: garmentThumb(g, 420) }} style={StyleSheet.absoluteFill} contentFit="cover" transition={200} />
        <View style={[st.radio, selected && { backgroundColor: colors.ink, borderColor: colors.ink }]}>{selected ? <Check size={13} strokeWidth={3} color="#fff" /> : null}</View>
        {onLike ? (
          <Pressable style={st.like} onPress={onLike} hitSlop={6} accessibilityLabel="Like">
            <Heart size={15} color={liked ? colors.red : colors.ink} fill={liked ? colors.red : 'transparent'} />
          </Pressable>
        ) : null}
        {g.tag ? <View style={st.tag}><T w={800} size={10}>{g.tag}</T></View> : null}
      </View>
      <View style={{ paddingTop: 9, paddingHorizontal: 4 }}>
        <T w={600} size={11} color={colors.soft} numberOfLines={1}>{g.brand || g.category}</T>
        <T w={700} size={13.5} numberOfLines={1} style={{ marginTop: 1, marginBottom: 4 }}>{g.name}</T>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <T w={800} size={14}>{g.price ? money(g.price) : ' '}</T>
          <View style={[st.swatch, { backgroundColor: g.color }]} />
        </View>
      </View>
    </Pressable>
  )
}

const st = StyleSheet.create({
  top: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 18, paddingTop: 10, paddingBottom: 14 },
  avatar: { width: 40, height: 40, borderRadius: 20, backgroundColor: colors.lime, alignItems: 'center', justifyContent: 'center' },
  credits: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: colors.ink, height: 36, paddingHorizontal: 12, borderRadius: 99 },
  hero: { borderRadius: 24, padding: 20, minHeight: 190, alignItems: 'flex-start', overflow: 'hidden' },
  heroPill: { flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: colors.lime, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 99 },
  heroBtn: { flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: '#fff', height: 40, paddingHorizontal: 16, borderRadius: 99 },
  search: { height: 50, borderRadius: 99, backgroundColor: colors.card, flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 18, marginTop: 16, marginBottom: 4 },
  searchInput: { flex: 1, fontFamily: font[500], fontSize: 13, color: colors.ink, paddingVertical: 0 },
  secHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginTop: 20, marginBottom: 12 },
  gimg: { aspectRatio: 4 / 5, borderRadius: 20, overflow: 'hidden', backgroundColor: colors.card, borderWidth: 2, borderColor: 'transparent' },
  radio: { position: 'absolute', top: 10, left: 10, width: 24, height: 24, borderRadius: 12, borderWidth: 2, borderColor: '#fff', backgroundColor: 'rgba(0,0,0,0.15)', alignItems: 'center', justifyContent: 'center' },
  like: { position: 'absolute', top: 8, right: 8, width: 32, height: 32, borderRadius: 16, backgroundColor: 'rgba(255,255,255,0.9)', alignItems: 'center', justifyContent: 'center' },
  tag: { position: 'absolute', left: 10, bottom: 10, backgroundColor: '#fff', paddingHorizontal: 8, paddingVertical: 4, borderRadius: 99 },
  swatch: { width: 14, height: 14, borderRadius: 7, borderWidth: 1, borderColor: 'rgba(0,0,0,0.12)' },
  note: { marginTop: 4, backgroundColor: colors.card, borderRadius: 14, padding: 12, flexDirection: 'row', gap: 8, alignItems: 'center' },
  cta: { position: 'absolute', left: 12, right: 12, backgroundColor: colors.ink, borderRadius: 22, padding: 8, flexDirection: 'row', alignItems: 'center', gap: 12, ...shadow },
  ctaImg: { width: 46, height: 46, borderRadius: 14 },
  ctaBtn: { flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: colors.lime, height: 40, paddingHorizontal: 16, borderRadius: 99 },
})
