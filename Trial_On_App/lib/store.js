import { useCallback, useEffect, useRef, useState } from 'react'
import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'
import * as Crypto from 'expo-crypto'

// Persistent state in AsyncStorage (consent, looks, likes). Returns [value, setValue, ready].
export function useStored(key, initial) {
  const [value, setValue] = useState(initial)
  const [ready, setReady] = useState(false)
  const loaded = useRef(false)
  useEffect(() => {
    let alive = true
    AsyncStorage.getItem(key)
      .then(raw => { if (alive && raw != null) setValue(JSON.parse(raw)) })
      .catch(() => {})
      .finally(() => { loaded.current = true; if (alive) setReady(true) })
    return () => { alive = false }
  }, [key])
  useEffect(() => {
    if (!loaded.current) return
    AsyncStorage.setItem(key, JSON.stringify(value)).catch(() => {})
  }, [key, value])
  return [value, setValue, ready]
}

// The signed-in session (token + user) lives in the device keychain / keystore.
const SESSION_KEY = 'drape_session'
export function useSession() {
  const [session, setSessionState] = useState(null)
  const [ready, setReady] = useState(false)
  useEffect(() => {
    SecureStore.getItemAsync(SESSION_KEY)
      .then(raw => { if (raw) setSessionState(JSON.parse(raw)) })
      .catch(() => {})
      .finally(() => setReady(true))
  }, [])
  const setSession = useCallback(next => {
    setSessionState(prev => {
      const value = typeof next === 'function' ? next(prev) : next
      if (value) SecureStore.setItemAsync(SESSION_KEY, JSON.stringify(value)).catch(() => {})
      else SecureStore.deleteItemAsync(SESSION_KEY).catch(() => {})
      return value
    })
  }, [])
  return [session, setSession, ready]
}

// Random id for this install. Used for the guest daily limit (no personal data).
export async function getDeviceId() {
  let id = await AsyncStorage.getItem('drape_device_id').catch(() => null)
  if (!id) {
    id = Crypto.randomUUID()
    await AsyncStorage.setItem('drape_device_id', id).catch(() => {})
  }
  return id
}
