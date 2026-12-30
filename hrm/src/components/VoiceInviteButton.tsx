'use client'

import { useEffect, useRef, useState } from 'react'
import { Check, Copy, Link2, Loader2, Mail, MessageSquare, Mic, Send, X } from 'lucide-react'
import { countSmsSegments } from '@/lib/outreach/smsSegments'
import { QUESTION_SET_VERSIONS } from '@/lib/screening/voiceQuestions'
import type { BpoRoleId } from '@/lib/screening/voiceRubrics'
import { cn } from '@/lib/utils'

interface VoiceInviteButtonProps {
  candidateId: string
  candidateName: string
  candidateEmail?: string | null
  candidatePhone?: string | null
  applicationId?: string | null
  compact?: boolean
  onInvited?: (sessionId: string) => void
}

interface CreatedInvite {
  sessionId: string
  inviteUrl: string
  expiresAt: string
  questionSetVersion: string
  roleTrack: BpoRoleId
}

export default function VoiceInviteButton({
  candidateId,
  candidateName,
  candidateEmail,
  candidatePhone,
  applicationId,
  compact = false,
  onInvited,
}: VoiceInviteButtonProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const [open, setOpen] = useState(false)
  const [roleTrack, setRoleTrack] = useState<BpoRoleId>('bpo_sales')
  const [questionSet, setQuestionSet] = useState<string>('auto')
  const [expiresInDays, setExpiresInDays] = useState(7)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [invite, setInvite] = useState<CreatedInvite | null>(null)
  const [copiedKey, setCopiedKey] = useState<'link' | 'whatsapp' | null>(null)
  const [dispatching, setDispatching] = useState(false)
  const [dispatchNotice, setDispatchNotice] = useState<string | null>(null)
  const [dispatchWarning, setDispatchWarning] = useState<string | null>(null)

  useEffect(() => {
    const el = dialogRef.current
    if (!el) return
    if (open && !el.open) {
      el.showModal()
    } else if (!open && el.open) {
      el.close()
    }
  }, [open])

  function closeModal() {
    setOpen(false)
  }

  function openModal() {
    setError(null)
    setInvite(null)
    setCopiedKey(null)
    setDispatchNotice(null)
    setDispatchWarning(null)
    setOpen(true)
  }

  async function createInvite() {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/screening/voice/invite', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidateId,
          roleTrack,
          applicationId: applicationId ?? null,
          questionSetVersion: questionSet === 'auto' ? undefined : questionSet,
          expiresInDays,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        throw new Error(json.error ?? 'Could not create invite link')
      }
      setInvite(json as CreatedInvite)
      onInvited?.(json.sessionId)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create invite')
    } finally {
      setLoading(false)
    }
  }

  async function copyText(text: string, key: 'link' | 'whatsapp') {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey(null), 2000)
    } catch {
      // Fallback ignored
    }
  }

  const firstName = candidateName.split(' ')[0] || 'there'
  const whatsappDraft = invite
    ? `Hi ${firstName}, Assorted Staffing would like to invite you to a short 10-minute browser voice screening (works on phone or laptop, no app needed). Please open your private link within ${expiresInDays} days in a quiet spot:\n\n${invite.inviteUrl}\n\nInstructions are available in English and Urdu.`
    : ''

  const smsPreviewInfo = invite
    ? countSmsSegments(`${whatsappDraft}\n\nOpt out: https://hrm.assorted.group/opt-out/0000000000000000000000`)
    : null

  async function dispatchViaChannels() {
    if (!invite) return
    setDispatching(true)
    setDispatchNotice(null)
    setDispatchWarning(null)
    try {
      const res = await fetch('/api/outreach/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidateId,
          applicationId: applicationId ?? null,
          templateKey: 'voice_invite',
          subject: 'Your Voice Screening Link — Assorted Staffing',
          bodyText: whatsappDraft,
          actionUrl: invite.inviteUrl,
          taskTitle: `Send voice screening invite to ${candidateName}`,
        }),
      })
      const json = await res.json().catch(() => ({}))
      if (json.quietHoursWarning) {
        setDispatchWarning(json.quietHoursWarning as string)
      }
      if (!res.ok) {
        setDispatchNotice(json.error ?? 'Could not dispatch invite')
        return
      }
      if (json.status === 'manual_task') {
        setDispatchNotice('Added to HR Manual Outreach Tasks (automated channels unavailable).')
      } else if (json.status === 'accepted') {
        setDispatchNotice(
          `Submitted via ${json.channel} (awaiting delivery confirmation${
            json.smsSegments ? `, ${json.smsSegments} SMS segment(s)` : ''
          }).`
        )
      } else {
        setDispatchNotice(`Sent via ${json.channel}.`)
      }
    } catch {
      setDispatchNotice('Lost the connection. Check the Outreach page before you send it again.')
    } finally {
      setDispatching(false)
    }
  }

  const mailtoHref =
    invite && candidateEmail
      ? `mailto:${encodeURIComponent(candidateEmail)}?subject=${encodeURIComponent(
          'Your Voice Screening Link — Assorted Staffing'
        )}&body=${encodeURIComponent(whatsappDraft)}`
      : null

  return (
    <>
      <button
        type="button"
        onClick={openModal}
        className={cn(
          compact
            ? 'inline-flex items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50 px-2.5 py-1 text-xs font-medium text-brand-700 hover:bg-brand-100 transition-colors'
            : 'btn-primary text-xs'
        )}
      >
        <Mic className="h-3.5 w-3.5" />
        Invite to voice screen
      </button>

      <dialog
        ref={dialogRef}
        onClose={() => setOpen(false)}
        onClick={(e) => {
          if (e.target === dialogRef.current) closeModal()
        }}
        className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-0 shadow-xl backdrop:bg-slate-900/40"
        aria-labelledby={`voice-invite-title-${candidateId}`}
      >
        <div className="p-6 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2
                id={`voice-invite-title-${candidateId}`}
                className="text-base font-bold text-slate-900"
              >
                Invite to Voice Screen
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">{candidateName}</p>
            </div>
            <button
              type="button"
              onClick={closeModal}
              aria-label="Close dialog"
              className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {!invite ? (
            <div className="space-y-4">
              <div>
                <label className="label" htmlFor={`role-track-${candidateId}`}>
                  Target Role Track
                </label>
                <select
                  id={`role-track-${candidateId}`}
                  value={roleTrack}
                  onChange={(e) => setRoleTrack(e.target.value as BpoRoleId)}
                  className="input"
                >
                  <option value="bpo_sales">BPO Sales / Telesales</option>
                  <option value="bpo_support">BPO Customer Support / CSR</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="label" htmlFor={`qset-${candidateId}`}>
                    Question Set
                  </label>
                  <select
                    id={`qset-${candidateId}`}
                    value={questionSet}
                    onChange={(e) => setQuestionSet(e.target.value)}
                    className="input"
                  >
                    <option value="auto">Auto-rotate</option>
                    {QUESTION_SET_VERSIONS.map((v) => (
                      <option key={v} value={v}>
                        {v}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="label" htmlFor={`expiry-${candidateId}`}>
                    Link Validity
                  </label>
                  <select
                    id={`expiry-${candidateId}`}
                    value={expiresInDays}
                    onChange={(e) => setExpiresInDays(Number(e.target.value))}
                    className="input"
                  >
                    <option value={3}>3 days</option>
                    <option value={7}>7 days (default)</option>
                    <option value={14}>14 days</option>
                  </select>
                </div>
              </div>

              {error && (
                <p role="alert" className="text-xs text-red-600 bg-red-50 rounded-lg p-2.5">
                  {error}
                </p>
              )}

              <div className="flex justify-end gap-2 pt-1">
                <button type="button" onClick={closeModal} className="btn-ghost text-xs">
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={createInvite}
                  disabled={loading}
                  className="btn-primary text-xs"
                >
                  {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Link2 className="h-3.5 w-3.5" />}
                  Generate Private Link
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3.5 space-y-2">
                <p className="text-xs font-semibold text-emerald-800">
                  Private link created ({invite.questionSetVersion}) — copy it now!
                </p>
                <p className="text-xs text-emerald-700">
                  For security, only a hash is stored in the database so this raw link is shown once.
                </p>
                <input
                  type="text"
                  readOnly
                  value={invite.inviteUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  className="input text-xs font-mono bg-white"
                  aria-label="Private screening URL"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void copyText(invite.inviteUrl, 'link')}
                  className="btn-primary text-xs flex-1 justify-center"
                >
                  {copiedKey === 'link' ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copiedKey === 'link' ? 'Copied Link' : 'Copy Link'}
                </button>
                <button
                  type="button"
                  onClick={() => void copyText(whatsappDraft, 'whatsapp')}
                  className="btn-ghost border border-slate-200 text-xs flex-1 justify-center"
                >
                  {copiedKey === 'whatsapp' ? (
                    <Check className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <MessageSquare className="h-3.5 w-3.5" />
                  )}
                  {copiedKey === 'whatsapp' ? 'Copied Message' : 'Copy WhatsApp Text'}
                </button>
              </div>

              <div className="space-y-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  disabled={dispatching}
                  onClick={() => void dispatchViaChannels()}
                  className="btn-ghost border border-brand-200 text-brand-700 hover:bg-brand-50 text-xs w-full justify-center"
                >
                  {dispatching ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Send className="h-3.5 w-3.5" />
                  )}
                  Send via Company Channels (Auto-Fallback)
                </button>
                {smsPreviewInfo && (
                  <p className="text-[11px] text-slate-400 text-center">
                    If sent as SMS: {smsPreviewInfo.segments} segment(s) ({smsPreviewInfo.encoding})
                    with one-click opt-out link
                  </p>
                )}
                {dispatchWarning && (
                  <p className="text-xs text-amber-800 bg-amber-50 rounded-lg px-3 py-2">
                    {dispatchWarning}
                  </p>
                )}
                {dispatchNotice && (
                  <p className="text-xs text-slate-700 bg-slate-50 rounded-lg px-3 py-2">
                    {dispatchNotice}
                  </p>
                )}
              </div>

              {(mailtoHref || candidatePhone) && (
                <div className="flex items-center justify-between text-xs text-slate-500 pt-1 border-t border-slate-100">
                  {candidatePhone ? <span>Phone: {candidatePhone}</span> : <span />}
                  {mailtoHref && (
                    <a href={mailtoHref} className="inline-flex items-center gap-1 text-brand-600 hover:underline">
                      <Mail className="h-3.5 w-3.5" /> Open in Email
                    </a>
                  )}
                </div>
              )}

              <div className="flex justify-end">
                <button type="button" onClick={closeModal} className="btn-ghost text-xs">
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      </dialog>
    </>
  )
}
