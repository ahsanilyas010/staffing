'use client'

import { Fragment, useState } from 'react'
import { useRouter } from 'next/navigation'
import Link from 'next/link'

export interface Client {
  id: string
  name: string
  payroll_model: string
  contacts: { name?: string; email?: string; phone?: string }[] | null
}

export interface ClientLogin {
  id: string
  client_id: string
  email: string
  created_at: string
}

async function errorFrom(res: Response): Promise<string> {
  const data = await res.json().catch(() => null)
  return data?.error ?? `Request failed (${res.status})`
}

// logins is null while the database has no client logins table yet
// (migration 013): the portal column is then left out.
export default function ClientsList({
  clients,
  logins,
  editable,
}: {
  clients: Client[]
  logins: ClientLogin[] | null
  editable: boolean
}) {
  const router = useRouter()
  const [showForm, setShowForm] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [openId, setOpenId] = useState<string | null>(null)
  const [email, setEmail] = useState('')
  // The one-time link just made, shown once so HR can copy it.
  const [link, setLink] = useState<{ email: string; url: string } | null>(null)
  const [copied, setCopied] = useState(false)

  const columns = logins ? 5 : 4

  // One place for every write: show the server's reason when it fails.
  async function send(url: string, method: 'POST' | 'DELETE', body?: unknown): Promise<any | null> {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(url, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      if (!res.ok) {
        setError(await errorFrom(res))
        return null
      }
      const data = await res.json().catch(() => ({}))
      router.refresh()
      return data
    } catch {
      setError('Could not reach the server. Check your connection and try again.')
      return null
    } finally {
      setBusy(false)
    }
  }

  async function createClient() {
    if (await send('/api/clients', 'POST', { name })) {
      setShowForm(false)
      setName('')
    }
  }

  function toggleOpen(id: string) {
    setOpenId(openId === id ? null : id)
    setEmail('')
    setLink(null)
    setError(null)
  }

  function showLink(forEmail: string, url: string) {
    setLink({ email: forEmail, url })
    setCopied(false)
  }

  async function createLogin(clientId: string) {
    const data = await send(`/api/clients/${clientId}/logins`, 'POST', { email })
    if (data?.link) {
      showLink(data.login.email, data.link)
      setEmail('')
    }
  }

  async function newLink(login: ClientLogin) {
    const data = await send(`/api/client-logins/${login.id}/link`, 'POST')
    if (data?.link) showLink(login.email, data.link)
  }

  async function removeLogin(login: ClientLogin) {
    if (!window.confirm(`Remove the portal login for ${login.email}? They will no longer be able to sign in.`)) return
    if (await send(`/api/client-logins/${login.id}`, 'DELETE')) setLink(null)
  }

  async function copyLink() {
    if (!link) return
    try {
      await navigator.clipboard.writeText(link.url)
      setCopied(true)
    } catch {
      setError('Could not copy. Select the link and copy it by hand.')
    }
  }

  return (
    <div className="space-y-6">
      {error && (
        <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2" role="alert">{error}</p>
      )}

      {editable && (
        <div className="flex justify-end">
          <button onClick={() => setShowForm(!showForm)} className="btn-primary">
            + New client
          </button>
        </div>
      )}

      {showForm && (
        <div className="card p-4 flex gap-3">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Company name" aria-label="Company name" className="input flex-1" />
          <button onClick={createClient} disabled={busy || name.trim().length < 2} className="btn-primary">
            {busy ? 'Creating…' : 'Create'}
          </button>
        </div>
      )}

      <div className="card overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="border-b border-slate-100 bg-slate-50">
            <tr>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Client</th>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Contact</th>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Payroll</th>
              <th className="text-left px-4 py-3 font-semibold text-slate-600">Requisitions</th>
              {logins && <th className="text-left px-4 py-3 font-semibold text-slate-600">Portal logins</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {clients.map((c) => {
              const clientLogins = (logins ?? []).filter((l) => l.client_id === c.id)
              return (
                <Fragment key={c.id}>
                  <tr className="hover:bg-slate-50">
                    <td className="px-4 py-3 font-medium text-slate-900">{c.name}</td>
                    <td className="px-4 py-3 text-slate-600">
                      {c.contacts?.[0]
                        ? [c.contacts[0].name, c.contacts[0].email, c.contacts[0].phone].filter(Boolean).join(' · ')
                        : '—'}
                      {(c.contacts?.length ?? 0) > 1 && (
                        <span className="text-xs text-slate-400"> +{c.contacts!.length - 1} more</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-600 capitalize">{c.payroll_model.replace('_', ' ')}</td>
                    <td className="px-4 py-3">
                      <Link href={`/requisitions?client=${c.id}`} className="text-orange-600 text-xs font-medium">
                        View →
                      </Link>
                    </td>
                    {logins && (
                      <td className="px-4 py-3">
                        <button onClick={() => toggleOpen(c.id)} className="text-orange-600 text-xs font-medium">
                          {clientLogins.length === 0 ? 'None' : clientLogins.length} {openId === c.id ? '▲' : '▼'}
                        </button>
                      </td>
                    )}
                  </tr>

                  {logins && openId === c.id && (
                    <tr>
                      <td colSpan={columns} className="px-4 py-4 bg-slate-50/60">
                        <p className="text-xs text-slate-500 mb-3">
                          A portal login lets a person at {c.name} sign in at /client, see the candidates put forward
                          to them (first name and initial, role, experience, skills; never contact details or a CV)
                          and answer about each one.
                        </p>

                        <div className="space-y-2">
                          {clientLogins.length === 0 && (
                            <p className="text-slate-400 text-sm">No portal logins yet.</p>
                          )}
                          {clientLogins.map((l) => (
                            <div key={l.id} className="flex items-center gap-3 bg-white rounded-lg border border-slate-100 px-3 py-2 flex-wrap">
                              <span className="text-sm font-medium text-slate-900">{l.email}</span>
                              <span className="text-xs text-slate-400">added {l.created_at.slice(0, 10)}</span>
                              {editable && (
                                <div className="ml-auto flex items-center gap-3">
                                  <button onClick={() => newLink(l)} disabled={busy} className="text-xs font-medium text-orange-600 disabled:opacity-50">
                                    New sign-in link
                                  </button>
                                  <button onClick={() => removeLogin(l)} disabled={busy} className="text-xs font-medium text-red-600 disabled:opacity-50">
                                    Remove
                                  </button>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>

                        {link && (
                          <div className="mt-3 bg-amber-50 border border-amber-200 rounded-lg p-3 space-y-2">
                            <p className="text-sm text-slate-800">
                              Send this link to <span className="font-medium">{link.email}</span>. It opens a page where
                              they choose their own password.
                            </p>
                            <div className="flex gap-2">
                              <input
                                readOnly
                                value={link.url}
                                aria-label="Sign-in link"
                                onFocus={(e) => e.currentTarget.select()}
                                className="input flex-1 text-xs font-mono"
                              />
                              <button onClick={copyLink} className="btn-primary text-xs">
                                {copied ? 'Copied' : 'Copy'}
                              </button>
                            </div>
                            <p className="text-xs text-slate-600">
                              The link works once and runs out after a short time (one hour unless the setting in
                              Supabase was changed). It is shown only now: if it runs out, use &quot;New sign-in
                              link&quot;. Do not open it yourself, because it would sign this browser in as the client.
                            </p>
                          </div>
                        )}

                        {editable && (
                          <form
                            onSubmit={(e) => { e.preventDefault(); createLogin(c.id) }}
                            className="flex gap-2 mt-4"
                          >
                            <input
                              type="email"
                              value={email}
                              onChange={(e) => setEmail(e.target.value)}
                              placeholder="Email of the person at the client"
                              aria-label="Email for the new portal login"
                              className="input max-w-sm"
                            />
                            <button type="submit" disabled={busy || email.trim().length < 5} className="btn-ghost text-sm">
                              Create login
                            </button>
                          </form>
                        )}
                      </td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
            {clients.length === 0 && (
              <tr>
                <td colSpan={columns} className="px-4 py-12 text-center text-slate-400">No clients yet</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
