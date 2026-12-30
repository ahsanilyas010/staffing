'use client'

import Link from 'next/link'
import { MIN_PASSWORD, useOneTimeLinkPassword } from '@/lib/auth/useOneTimeLinkPassword'

// Where the link in the "reset your password" email lands.
export default function ResetPasswordPage() {
  const { token, password, setPassword, confirm, setConfirm, error, busy, handleSubmit } =
    useOneTimeLinkPassword('/pipeline')

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-brand-900 to-brand-600">
      <div className="card w-full max-w-md p-8">
        <h1 className="text-2xl font-bold text-slate-900 text-center">Choose a new password</h1>

        {token === null && (
          <div className="mt-6 space-y-4 text-center text-sm">
            <p className="text-slate-600" role="alert">This link has expired or was already used.</p>
            <Link href="/forgot-password" className="text-brand-600 hover:underline">Send me a new link</Link>
          </div>
        )}

        {token && (
          <form onSubmit={handleSubmit} className="mt-6 space-y-4">
            <div>
              <label className="label" htmlFor="password">New password</label>
              <input
                id="password"
                type="password"
                className="input"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={MIN_PASSWORD}
                autoComplete="new-password"
              />
            </div>
            <div>
              <label className="label" htmlFor="confirm">Repeat the password</label>
              <input
                id="confirm"
                type="password"
                className="input"
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                required
                minLength={MIN_PASSWORD}
                autoComplete="new-password"
              />
            </div>
            {error && (
              <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2" role="alert">{error}</p>
            )}
            <button type="submit" className="btn-primary w-full justify-center" disabled={busy}>
              {busy ? 'Saving…' : 'Save password and sign in'}
            </button>
          </form>
        )}
      </div>
    </div>
  )
}
