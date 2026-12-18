'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'

type LinkToken = { hash: string; type: 'invite' | 'recovery' }

const MIN_PASSWORD = 8

// Where the one-time link from Assorted lands. Nothing happens until the
// person presses the button: a message app that opens the link to build a
// preview must not use it up.
export default function ClientAcceptPage() {
  const router = useRouter()
  // undefined = not read yet, null = the link carries no usable token
  const [token, setToken] = useState<LinkToken | null | undefined>(undefined)
  const [verified, setVerified] = useState(false)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1))
    const hash = params.get('token_hash')
    const type = params.get('type')
    setToken(hash && (type === 'invite' || type === 'recovery') ? { hash, type } : null)
    // The link works once, so it should not stay in the address bar or the history.
    window.history.replaceState(null, '', window.location.pathname)
  }, [])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!token) return
    if (password.length < MIN_PASSWORD) {
      setError(`Choose a password of at least ${MIN_PASSWORD} characters.`)
      return
    }
    if (password !== confirm) {
      setError('The two passwords are not the same.')
      return
    }
    setBusy(true)
    setError(null)
    const supabase = createClient()

    // The link is used up here. If saving the password then fails (too weak,
    // say), the person is already signed in and only the password is retried.
    if (!verified) {
      const { error: linkError } = await supabase.auth.verifyOtp({ token_hash: token.hash, type: token.type })
      if (linkError) {
        setToken(null)
        setBusy(false)
        return
      }
      setVerified(true)
    }

    const { error: passwordError } = await supabase.auth.updateUser({ password })
    if (passwordError) {
      setError(passwordError.message)
      setBusy(false)
      return
    }
    router.push('/client')
    router.refresh()
  }

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4">
      <div className="max-w-sm w-full bg-white rounded-2xl shadow-sm border border-slate-200 p-8">
        <h1 className="text-xl font-bold text-slate-900">Client Portal</h1>

        {token === null && (
          <>
            <p className="text-slate-600 text-sm mt-2" role="alert">
              This link has expired or was already used. Ask your Assorted contact for a new one.
            </p>
            <a href="/client/login" className="text-sm text-orange-600 font-medium mt-4 inline-block">
              I already have a password
            </a>
          </>
        )}

        {token && (
          <>
            <p className="text-slate-500 text-sm mt-1">Choose a password to finish setting up your login.</p>
            <form onSubmit={handleSubmit} className="mt-6 space-y-3">
              <input
                type="password"
                required
                minLength={MIN_PASSWORD}
                autoComplete="new-password"
                placeholder="New password"
                aria-label="New password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full border border-slate-200 rounded-lg px-3 py-2.5 text-sm"
              />
              <input
                type="password"
                required
                minLength={MIN_PASSWORD}
                autoComplete="new-password"
                placeholder="Repeat the password"
                aria-label="Repeat the password"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                className="w-full border border-slate-200 rounded-lg px-3 py-2.5 text-sm"
              />
              {error && <p className="text-red-600 text-xs" role="alert">{error}</p>}
              <button
                type="submit"
                disabled={busy}
                className="w-full bg-orange-600 hover:bg-orange-700 text-white font-semibold py-2.5 rounded-lg text-sm disabled:opacity-50"
              >
                {busy ? 'Saving…' : 'Save password and sign in'}
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  )
}
