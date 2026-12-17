import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Animated, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ArrowLeft, Eye, EyeOff, House, History, ScanFace, Shirt, User } from 'lucide-react-native'
import { colors, font, shadow } from '../lib/theme'

/* ---------- text ---------- */
export function T({ w = 500, size = 14, color = colors.ink, style, children, ...rest }) {
  return <Text {...rest} style={[{ fontFamily: font[w], fontSize: size, color }, style]}>{children}</Text>
}

/* ---------- buttons ---------- */
export function Btn({ title, onPress, kind = 'primary', icon: Icon, disabled, busy, small, style }) {
  const k = BTN[kind]
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled || busy}
      style={({ pressed }) => [s.btn, small && s.btnSm, k.box, (disabled || busy) && { opacity: kind === 'primary' ? 0.35 : 0.5 }, pressed && { transform: [{ scale: 0.98 }] }, style]}
      accessibilityRole="button"
      accessibilityLabel={title}
    >
      {busy ? <ActivityIndicator color={k.text} /> : (
        <>
          {Icon ? <Icon size={small ? 16 : 18} color={k.text} /> : null}
          <T w={700} size={small ? 13 : 15} color={k.text}>{title}</T>
        </>
      )}
    </Pressable>
  )
}
const BTN = {
  primary: { box: { backgroundColor: colors.ink }, text: '#fff' },
  lime: { box: { backgroundColor: colors.lime }, text: colors.ink },
  light: { box: { backgroundColor: '#fff' }, text: colors.ink },
  outline: { box: { backgroundColor: '#fff', borderWidth: 1.5, borderColor: colors.line }, text: colors.ink },
  outlineLight: { box: { borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.35)' }, text: '#fff' },
  danger: { box: { backgroundColor: '#fff', borderWidth: 1.5, borderColor: colors.line }, text: colors.red },
  ghost: { box: {}, text: colors.muted },
  ghostLight: { box: {}, text: 'rgba(255,255,255,0.6)' },
}

export function IconBtn({ icon: Icon, onPress, label, size = 40, dark, style, color }) {
  return (
    <Pressable onPress={onPress} accessibilityLabel={label} hitSlop={6}
      style={({ pressed }) => [s.iconBtn, { width: size, height: size }, dark && s.glass, pressed && { opacity: 0.7 }, style]}>
      <Icon size={size > 36 ? 19 : 16} color={color || (dark ? '#fff' : colors.ink)} />
    </Pressable>
  )
}

/* ---------- layout ---------- */
export function Header({ title, onBack, right }) {
  return (
    <View style={s.hdr}>
      {onBack ? <IconBtn icon={ArrowLeft} onPress={onBack} label="Back" /> : <View style={{ width: 40 }} />}
      <T w={700} size={16} numberOfLines={1} style={{ flex: 1, textAlign: 'center', marginHorizontal: 8 }}>{title}</T>
      {right || <View style={{ width: 40 }} />}
    </View>
  )
}

export function SectionTitle({ children, right }) {
  return (
    <View style={s.secHead}>
      <T w={800} size={17}>{children}</T>
      {right ? <T size={12} color={colors.muted}>{right}</T> : null}
    </View>
  )
}

export function Group({ title, children }) {
  return (
    <>
      <T w={700} size={12} color={colors.soft} style={s.groupTitle}>{title.toUpperCase()}</T>
      <View style={s.list}>{children}</View>
    </>
  )
}

export function Row({ icon: Icon, title, sub, right, onPress, last, danger }) {
  const body = (
    <>
      {Icon ? <Icon size={18} color={danger ? colors.red : colors.ink} /> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <T w={700} size={13.5} color={danger ? colors.red : colors.ink}>{title}</T>
        {sub ? <T size={11.5} color={colors.muted} style={{ marginTop: 1 }} numberOfLines={2}>{sub}</T> : null}
      </View>
      {right}
    </>
  )
  const style = [s.li, last && { borderBottomWidth: 0 }]
  return onPress ? <Pressable onPress={onPress} style={({ pressed }) => [style, pressed && { backgroundColor: '#efeff1' }]}>{body}</Pressable> : <View style={style}>{body}</View>
}

/* ---------- inputs ---------- */
export function Field({ label, icon: Icon, secure, error, style, ...input }) {
  const [focus, setFocus] = useState(false)
  const [show, setShow] = useState(false)
  return (
    <View style={[{ marginTop: 12 }, style]}>
      {label ? <T w={600} size={13} style={{ marginBottom: 7 }}>{label}</T> : null}
      <View style={[s.inp, focus && s.inpFocus, error && { borderColor: colors.red }]}>
        {Icon ? <Icon size={16} color={colors.soft} /> : null}
        <TextInput
          placeholderTextColor={colors.soft}
          style={s.input}
          secureTextEntry={secure && !show}
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
          autoCorrect={false}
          {...input}
        />
        {secure ? (
          <Pressable onPress={() => setShow(v => !v)} hitSlop={10} accessibilityLabel="Show password">
            {show ? <EyeOff size={17} color={colors.soft} /> : <Eye size={17} color={colors.soft} />}
          </Pressable>
        ) : null}
      </View>
      {error ? <T size={11.5} color={colors.red} style={{ marginTop: 5, marginLeft: 14 }}>{error}</T> : null}
    </View>
  )
}

export function Toggle({ value, onChange, label }) {
  const x = useRef(new Animated.Value(value ? 1 : 0)).current
  useEffect(() => { Animated.timing(x, { toValue: value ? 1 : 0, duration: 180, useNativeDriver: false }).start() }, [value, x])
  return (
    <Pressable onPress={() => onChange(!value)} style={s.switchRow} accessibilityRole="switch" accessibilityState={{ checked: value }} hitSlop={8}>
      <Animated.View style={[s.switch, { backgroundColor: x.interpolate({ inputRange: [0, 1], outputRange: ['#e2e2e6', colors.ink] }) }]}>
        <Animated.View style={[s.knob, { transform: [{ translateX: x.interpolate({ inputRange: [0, 1], outputRange: [0, 16] }) }] }]} />
      </Animated.View>
      {label ? <T w={600} size={13} color={colors.muted}>{label}</T> : null}
    </Pressable>
  )
}

export function Chip({ label, on, onPress }) {
  return (
    <Pressable onPress={onPress} style={[s.chip, on && { backgroundColor: colors.ink }]}>
      <T w={600} size={13} color={on ? '#fff' : colors.muted}>{label}</T>
    </Pressable>
  )
}

export function Pill({ children, tone = 'gray' }) {
  const t = { gray: ['#eee', colors.ink], ok: [colors.okSoft, colors.okText], amber: [colors.amberSoft, colors.amberText], red: [colors.redSoft, colors.red], lime: [colors.lime, colors.ink], dark: [colors.ink, colors.lime] }[tone]
  return <View style={[s.pill, { backgroundColor: t[0] }]}><T w={700} size={11} color={t[1]}>{children}</T></View>
}

/* ---------- feedback ---------- */
export function Toast({ message, bottom = 104 }) {
  if (!message) return null
  return (
    <View pointerEvents="none" style={[s.toast, { bottom }]}>
      <T w={600} size={13} color="#fff" numberOfLines={3} style={{ textAlign: 'center' }}>{message}</T>
    </View>
  )
}

export function Empty({ icon: Icon, title, text, action }) {
  return (
    <View style={{ alignItems: 'center', paddingVertical: 70, paddingHorizontal: 20 }}>
      <View style={s.emptyIcon}><Icon size={28} color={colors.ink} /></View>
      <T w={800} size={18}>{title}</T>
      {text ? <T size={13} color={colors.muted} style={{ marginTop: 6, textAlign: 'center', lineHeight: 19 }}>{text}</T> : null}
      {action ? <View style={{ marginTop: 18, alignSelf: 'stretch' }}>{action}</View> : null}
    </View>
  )
}

export function Loading({ label }) {
  return (
    <View style={{ alignItems: 'center', paddingVertical: 50, gap: 10 }}>
      <ActivityIndicator color={colors.ink} />
      {label ? <T size={12} color={colors.muted}>{label}</T> : null}
    </View>
  )
}

export function ErrorBox({ message, onRetry }) {
  if (!message) return null
  return (
    <View style={s.errBox}>
      <T size={12.5} color={colors.red} style={{ flex: 1 }}>{message}</T>
      {onRetry ? <Pressable onPress={onRetry} hitSlop={8}><T w={800} size={12.5}>Retry</T></Pressable> : null}
    </View>
  )
}

// Bottom sheet modal (success, choices, confirmations).
export function Sheet({ visible, onClose, children }) {
  const insets = useSafeAreaInsets()
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
      <Pressable style={s.sheetWrap} onPress={onClose}>
        <Pressable style={[s.sheet, { paddingBottom: 28 + insets.bottom }]} onPress={() => {}}>{children}</Pressable>
      </Pressable>
    </Modal>
  )
}

/* ---------- bottom nav ---------- */
export function BottomNav({ screen, onTab, onTry, isOrg }) {
  const insets = useSafeAreaInsets()
  const items = isOrg
    ? [['home', House, 'Home'], ['garments', Shirt, 'Garments'], ['try', ScanFace, 'Try on'], ['looks', History, 'Looks'], ['profile', User, 'Profile']]
    : [['home', House, 'Home'], ['try', ScanFace, 'Try on'], ['looks', History, 'Looks'], ['profile', User, 'Profile']]
  return (
    <View style={[s.nav, { paddingBottom: 10 + insets.bottom }]}>
      {items.map(([id, Icon, label]) => {
        const on = screen === id
        const isTry = id === 'try'
        return (
          <Pressable key={id} style={s.navItem} onPress={() => (isTry ? onTry() : onTab(id))} accessibilityLabel={label} accessibilityState={{ selected: on }}>
            {isTry ? (
              <View style={s.tryIcon}><Icon size={20} color={colors.lime} /></View>
            ) : (
              <Icon size={20} color={on ? colors.ink : colors.soft} strokeWidth={on ? 2.4 : 2} />
            )}
            <T w={on || isTry ? 800 : 600} size={11} color={on || isTry ? colors.ink : colors.soft}>{label}</T>
          </Pressable>
        )
      })}
    </View>
  )
}

export const s = StyleSheet.create({
  btn: { height: 52, borderRadius: 999, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingHorizontal: 18 },
  btnSm: { height: 40, paddingHorizontal: 16, alignSelf: 'flex-start' },
  iconBtn: { borderRadius: 999, alignItems: 'center', justifyContent: 'center', backgroundColor: '#fff', borderWidth: 1, borderColor: colors.line },
  glass: { backgroundColor: 'rgba(20,20,24,0.45)', borderColor: 'rgba(255,255,255,0.12)' },
  hdr: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14, paddingTop: 8, paddingBottom: 10, backgroundColor: '#fff' },
  secHead: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', marginTop: 20, marginBottom: 12 },
  groupTitle: { letterSpacing: 0.6, marginTop: 20, marginBottom: 8, marginHorizontal: 4 },
  list: { backgroundColor: colors.card, borderRadius: 20, overflow: 'hidden' },
  li: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14, borderBottomWidth: 1, borderBottomColor: colors.line },
  inp: { height: 52, borderRadius: 999, backgroundColor: colors.card, borderWidth: 1.5, borderColor: 'transparent', flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 18 },
  inpFocus: { borderColor: colors.ink, backgroundColor: '#fff' },
  input: { flex: 1, minWidth: 0, fontFamily: font[600], fontSize: 14, color: colors.ink, paddingVertical: 0 },
  switchRow: { flexDirection: 'row', alignItems: 'center', gap: 9 },
  switch: { width: 38, height: 22, borderRadius: 99, padding: 3 },
  knob: { width: 16, height: 16, borderRadius: 8, backgroundColor: '#fff', ...shadow, shadowOpacity: 0.2, shadowRadius: 2, elevation: 2 },
  chip: { height: 36, paddingHorizontal: 16, borderRadius: 99, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center' },
  pill: { paddingHorizontal: 9, paddingVertical: 4, borderRadius: 99, alignSelf: 'flex-start' },
  toast: { position: 'absolute', alignSelf: 'center', maxWidth: '88%', backgroundColor: colors.ink, paddingHorizontal: 18, paddingVertical: 11, borderRadius: 22, zIndex: 100, ...shadow },
  emptyIcon: { width: 64, height: 64, borderRadius: 22, backgroundColor: colors.card, alignItems: 'center', justifyContent: 'center', marginBottom: 14 },
  errBox: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.redSoft, borderRadius: 14, padding: 12, marginTop: 12 },
  sheetWrap: { flex: 1, backgroundColor: 'rgba(0,0,0,0.3)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 34, borderTopRightRadius: 34, paddingTop: 30, paddingHorizontal: 24 },
  nav: { position: 'absolute', left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(255,255,255,0.97)', borderTopWidth: 1, borderTopColor: colors.line, flexDirection: 'row', paddingTop: 8, paddingHorizontal: 8 },
  navItem: { flex: 1, alignItems: 'center', gap: 3, paddingVertical: 4 },
  tryIcon: { backgroundColor: colors.ink, width: 44, height: 30, borderRadius: 99, alignItems: 'center', justifyContent: 'center' },
})
