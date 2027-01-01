import { useState } from 'react'
import { Pressable, ScrollView, StyleSheet, View } from 'react-native'
import { Check, Clock, Server, ShieldCheck, Trash2, Video } from 'lucide-react-native'
import { colors } from '../lib/theme'
import { Btn, Header, T } from '../components/ui'

/* ---------------- consent before the first live try-on ---------------- */
export function Consent({ garment, onAgree, back }) {
  const [agree, setAgree] = useState(false)
  const items = [
    [Video, 'Live camera, no sound', 'Your camera is streamed live while the try-on is open. Stand back so your upper body is in view.'],
    [Server, 'Processed on our GPU server', 'The camera stream and the garment image go to a GPU server we rent from Vast.ai, which runs the WearAct try-on model only for TryonInteraktv.'],
    [Clock, 'Nothing is saved', 'Frames are processed as they arrive and are not stored. The stream ends when you close the try-on or the session time is up.'],
    [Trash2, 'You stay in control', 'Saved looks stay on this phone. Delete them or withdraw consent at any time from your Profile.'],
  ]
  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 30 }}>
      <Header title="Video consent" onBack={back} />
      <View style={{ paddingHorizontal: 18 }}>
        <View style={st.shield}><ShieldCheck size={34} color="#4d7c0f" /></View>
        <T w={800} size={24} style={{ letterSpacing: -0.4, marginBottom: 6 }}>Before we turn on the camera</T>
        <T size={13} color={colors.muted} style={{ lineHeight: 19 }}>To show <T w={700} size={13}>{garment?.name || 'the outfit'}</T> on you, we stream your camera to our try-on server.</T>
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
          <T w={600} size={13} style={{ flex: 1, lineHeight: 19 }}>I agree to send a short video of me to Drape’s server to make my try-on video.</T>
        </Pressable>
        <Btn title="Agree & open camera" disabled={!agree} onPress={onAgree} />
        <Btn title="Not now" kind="ghost" onPress={back} style={{ marginTop: 6 }} />
      </View>
    </ScrollView>
  )
}

const st = StyleSheet.create({
  shield: { width: 68, height: 68, borderRadius: 22, backgroundColor: colors.limeSoft, alignItems: 'center', justifyContent: 'center', marginTop: 8, marginBottom: 18 },
  bullet: { flexDirection: 'row', gap: 12, backgroundColor: colors.card, borderRadius: 16, padding: 14 },
  checkRow: { flexDirection: 'row', gap: 12, alignItems: 'flex-start', marginBottom: 18 },
  check: { width: 22, height: 22, borderRadius: 7, borderWidth: 2, borderColor: '#cfcfd5', alignItems: 'center', justifyContent: 'center', marginTop: 1 },
})
