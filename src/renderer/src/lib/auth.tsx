import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import { api } from './api'
import { can as canDo, type Action, type Section } from '@shared/permissions'
import type { Settings, User } from '@shared/types'

interface AuthCtx {
  user: User | null
  ready: boolean
  settings: Settings | null
  login: (u: string, p: string) => Promise<void>
  logout: () => Promise<void>
  can: (section: Section, action?: Action) => boolean
  refreshSettings: () => Promise<void>
  setTheme: (t: Settings['theme']) => Promise<void>
}

const Ctx = createContext<AuthCtx>(null as unknown as AuthCtx)

export function applyTheme(t: Settings['theme'] | undefined): void {
  const dark = t === 'dark' || (t === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.classList.toggle('dark', dark)
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [settings, setSettings] = useState<Settings | null>(null)
  const [ready, setReady] = useState(false)

  const refreshSettings = useCallback(async () => {
    const s = await api<Settings>('settings:get')
    setSettings(s)
    applyTheme(s.theme)
  }, [])

  useEffect(() => {
    Promise.all([api<User | null>('auth:me'), refreshSettings()])
      .then(([u]) => setUser(u))
      .finally(() => setReady(true))
  }, [refreshSettings])

  const login = async (u: string, p: string) => {
    setUser(await api<User>('auth:login', u, p))
  }
  const logout = async () => {
    await api('auth:logout')
    setUser(null)
  }
  const setTheme = async (t: Settings['theme']) => {
    const s = await api<Settings>('settings:save', { theme: t })
    setSettings(s)
    applyTheme(s.theme)
  }
  const can = (section: Section, action: Action = 'view') => canDo(user?.role, section, action)

  return (
    <Ctx.Provider value={{ user, ready, settings, login, logout, can, refreshSettings, setTheme }}>{children}</Ctx.Provider>
  )
}

export const useAuth = () => useContext(Ctx)
