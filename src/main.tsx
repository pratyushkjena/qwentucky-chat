import { lazy, StrictMode, Suspense, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import 'katex/dist/katex.min.css'
import '@fontsource/barlow/400.css'
import '@fontsource/barlow/500.css'
import '@fontsource/barlow/600.css'
import '@fontsource/barlow-condensed/500.css'
import '@fontsource/barlow-condensed/600.css'
import '@fontsource/jetbrains-mono/400.css'
import '@fontsource/jetbrains-mono/500.css'
import './index.css'
import App from './App'
import { InvitePage, LoginPage, ResetPasswordPage } from './components/AuthPages'
import { DevicePage } from './components/DevicePage'
import { toCurrentUser, useSession } from './lib/auth'

const AdminDashboard = lazy(() => import('./components/admin/AdminDashboard'))
const WorkPage = lazy(() => import('./components/WorkPage'))

/** Signed in -> the app; otherwise the sign-in page. A 401 from any API call signs the page out. */
function Root() {
  const { data, isPending, refetch } = useSession()
  const [expired, setExpired] = useState(false)

  useEffect(() => {
    const onSignedOut = () => {
      setExpired(true)
      refetch()
    }
    window.addEventListener('qt:signed-out', onSignedOut)
    return () => window.removeEventListener('qt:signed-out', onSignedOut)
  }, [refetch])

  const path = window.location.pathname
  const invite = /^\/invite\/([^/]+)$/.exec(path)?.[1]
  if (invite) return <InvitePage token={decodeURIComponent(invite)} />
  if (path === '/reset-password') return <ResetPasswordPage token={new URLSearchParams(window.location.search).get('token')} />

  if (isPending) return <div className="grid h-full place-items-center text-sm text-faint">Loading…</div>
  const user = toCurrentUser(data?.user)
  if (!user) return <LoginPage notice={expired ? 'Your session ended. Please sign in again.' : undefined} />
  if (path === '/device' || path === '/device/') return <DevicePage />
  const work = /^\/work(?:\/([^/]+))?\/?$/.exec(path)
  if (work) {
    return (
      <Suspense fallback={<div className="grid h-full place-items-center text-sm text-faint">Loading…</div>}>
        <WorkPage user={user} initialId={work[1] ? decodeURIComponent(work[1]) : null} />
      </Suspense>
    )
  }
  if (path === '/admin' || path === '/admin/') {
    return (
      <Suspense fallback={<div className="grid h-full place-items-center text-sm text-faint">Loading…</div>}>
        <AdminDashboard user={user} />
      </Suspense>
    )
  }
  return <App key={user.id} user={user} sessionToken={data?.session.token} onUserChanged={() => refetch()} />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
