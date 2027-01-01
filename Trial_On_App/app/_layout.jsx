import { Stack } from 'expo-router'
import * as SplashScreen from 'expo-splash-screen'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { useFonts, Lato_400Regular, Lato_700Bold, Lato_900Black } from '@expo-google-fonts/lato'

// Keep the native splash until fonts are loaded and the animated splash (screens/auth.jsx) is on screen.
SplashScreen.preventAutoHideAsync().catch(() => {})

export default function Layout() {
  const [loaded, failed] = useFonts({ Lato_400Regular, Lato_700Bold, Lato_900Black })
  if (!loaded && !failed) return null
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <Stack screenOptions={{ headerShown: false, statusBarStyle: 'dark', contentStyle: { backgroundColor: '#FFFFFF' } }} />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  )
}
