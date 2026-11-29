import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { Toaster } from 'sonner'
import type { ReactElement } from 'react'
import { AuthProvider, useAuth } from './lib/auth'
import { Layout } from './components/Layout'
import { ConfirmHost, Loading } from './components/ui'
import type { Section } from '@shared/permissions'
import { BRAND } from '@shared/brand'
import Login from './pages/Login'
import Dashboard from './pages/Dashboard'
import Regions from './pages/Regions'
import Stores from './pages/Stores'
import Tenants from './pages/Tenants'
import Payments from './pages/Payments'
import Treasury from './pages/Treasury'
import Daily from './pages/Daily'
import Monthly from './pages/Monthly'
import Employees from './pages/Employees'
import Audit from './pages/Audit'
import SettingsPage from './pages/Settings'

function Guard({ section, children }: { section: Section; children: ReactElement }) {
  const { can } = useAuth()
  return can(section) ? children : <Navigate to="/" replace />
}

function Shell() {
  const { user, ready, settings } = useAuth()
  if (!ready) return <Loading />
  return (
    <>
      <Toaster position="bottom-left" dir="rtl" richColors closeButton theme={settings?.theme === 'dark' ? 'dark' : 'light'} toastOptions={{ style: { fontFamily: 'Cairo' } }} />
      <ConfirmHost />
      {!user ? (
        <Login />
      ) : (
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<Dashboard />} />
            <Route path="regions" element={<Guard section="regions"><Regions /></Guard>} />
            <Route path="regions/:id" element={<Guard section="stores"><Stores /></Guard>} />
            <Route path="tenants" element={<Guard section="tenants"><Tenants /></Guard>} />
            <Route path="payments" element={<Guard section="payments"><Payments /></Guard>} />
            <Route path="treasury" element={<Guard section="treasury"><Treasury /></Guard>} />
            <Route path="daily" element={<Guard section="daily"><Daily /></Guard>} />
            <Route path="monthly" element={<Guard section="monthly"><Monthly /></Guard>} />
            <Route path="employees" element={<Guard section="employees"><Employees /></Guard>} />
            <Route path="audit" element={<Guard section="audit"><Audit /></Guard>} />
            <Route path="settings" element={<Guard section="settings"><SettingsPage /></Guard>} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Route>
        </Routes>
      )}
    </>
  )
}

document.title = BRAND.appName

export default function App() {
  return (
    <HashRouter>
      <AuthProvider>
        <Shell />
      </AuthProvider>
    </HashRouter>
  )
}
