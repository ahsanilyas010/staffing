'use client'

import { MIN_PASSWORD, useOneTimeLinkPassword } from '@/lib/auth/useOneTimeLinkPassword'

// Where the one-time link from Assorted lands.
export default function ClientAcceptPage() {
  const { token, password, setPassword, confirm, setConfirm, error, busy, handleSubmit } =
    useOneTimeLinkPassword('/client')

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
