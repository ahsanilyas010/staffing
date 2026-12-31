'use client'

import { useState } from 'react'
import Link from 'next/link'
import {
  ArrowDown,
  ArrowUp,
  Ban,
  Check,
  CheckCircle2,
  ClipboardList,
  Copy,
  Download,
  ExternalLink,
  Loader2,
  PhoneCall,
  Receipt,
  Save,
  Settings2,
  XCircle,
} from 'lucide-react'
import {
  BILLABLE_EVENT_TYPES,
  OUTREACH_CHANNELS,
  type BillableEventType,
  type CompanyChannelSettings,
  type CompanyConfig,
  type CompanyPricingSettings,
  type OutreachChannel,
} from '@/lib/company/defaultCompany'
import AutoCallsPanel from '@/components/AutoCallsPanel'
import type { AutoCallsState } from '@/lib/calls/autoCallLabels'
import {
  EVENT_TYPE_LABELS,
  type MonthlyUsageSummary,
} from '@/lib/metering/usageLedger'
import { RETENTION_DAYS_DEFAULT, RETENTION_DAYS_MIN } from '@/lib/screening/voiceQuestions'
import { cn, formatRelative } from '@/lib/utils'

export interface OutreachTaskItem {
  id: string
  candidate_id: string
  task_type: string
  title: string
  instructions: string | null
  draft_message: string
  action_url: string | null
  status: 'open' | 'done' | 'dismissed'
  created_at: string
  completed_at: string | null
  candidate: {
    id: string
    first_name: string
    last_name: string
    phone: string | null
    email: string | null
  } | null
  /** Whether staff may message this person. 'unverified': the opt-out list did not load. */
  contact: 'allowed' | 'opted_out' | 'unverified'
}

interface Props {
  migrationMissing: boolean
  hrRole: string
  company: CompanyConfig
  initialTasks: OutreachTaskItem[]
  initialMonth: string
  initialUsageSummary: MonthlyUsageSummary
  initialUsageFailed: boolean
  /** Null while migration 015 is not applied. */
  autoCalls: AutoCallsState | null
}

const CHANNEL_LABELS: Record<OutreachChannel, { title: string; subtitle: string }> = {
  whatsapp: {
    title: 'WhatsApp (Approved Templates)',
    subtitle: 'Twilio ContentSid templates; billed only on delivery, auto-falls back on 63016',
  },
  sms: {
    title: 'SMS (Segment-Billed)',
    subtitle: 'Twilio SMS; billed per GSM-7 (160/153) or UCS-2/Urdu (70/67) segment',
  },
  email: {
    title: 'Email',
    subtitle: 'Resend transactional email with one-click opt-out link',
  },
  manual: {
    title: 'Manual HR Task',
    subtitle: 'Places a ready-to-send task on HR’s list (zero provider cost)',
  },
}

export default function OutreachDashboard({
  migrationMissing,
  hrRole,
  company,
  initialTasks,
  initialMonth,
  initialUsageSummary,
  initialUsageFailed,
  autoCalls,
}: Props) {
  const isAdmin = hrRole === 'admin'
  const canWrite = hrRole === 'admin' || hrRole === 'recruiter' || hrRole === 'hiring_manager'

  const [tab, setTab] = useState<'tasks' | 'autoCalls' | 'channels' | 'billing'>('tasks')

  // Tasks state
  const [tasks, setTasks] = useState(initialTasks)
  const [taskFilter, setTaskFilter] = useState<'open' | 'done' | 'all'>('open')
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null)

  // Channel settings draft
  const [channelDraft, setChannelDraft] = useState<CompanyChannelSettings>(company.channelSettings)
  const [voiceInviteSid, setVoiceInviteSid] = useState<string>(
    company.channelSettings.whatsappTemplates.voice_invite ?? ''
  )
  const [savingChannels, setSavingChannels] = useState(false)
  const [channelsMsg, setChannelsMsg] = useState<string | null>(null)

  // Usage & Pricing draft
  const [month, setMonth] = useState(initialMonth)
  const [usageSummary, setUsageSummary] = useState(initialUsageSummary)
  const [loadingUsage, setLoadingUsage] = useState(false)
  const [usageFailed, setUsageFailed] = useState(initialUsageFailed)
  const [pricingDraft, setPricingDraft] = useState<CompanyPricingSettings>(company.pricingSettings)
  const [savingPricing, setSavingPricing] = useState(false)
  const [pricingMsg, setPricingMsg] = useState<string | null>(null)

  if (migrationMissing) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl font-bold text-slate-900">Outreach &amp; Billing</h1>
        <div className="card p-6 border-amber-200 bg-amber-50/70 space-y-2">
          <p className="font-semibold text-amber-900">Migration 015 is not applied yet</p>
          <p className="text-sm text-amber-800">
            Run <code>015_companies_and_outreach.sql</code> to enable per-company channel
            fallback, manual HR outreach tasks, one-click candidate opt-outs, and split-currency
            usage metering.
          </p>
        </div>
      </div>
    )
  }

  const filteredTasks = tasks.filter((t) => (taskFilter === 'all' ? true : t.status === taskFilter))
  const openTaskCount = tasks.filter((t) => t.status === 'open').length

  async function updateTaskStatus(taskId: string, status: 'done' | 'dismissed' | 'open') {
    setBusyTaskId(taskId)
    try {
      const res = await fetch('/api/outreach/tasks', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ taskId, status }),
      })
      if (!res.ok) {
        const j = await res.json().catch(() => ({}))
        alert(j.error ?? 'Could not update task')
        return
      }
      setTasks((prev) => prev.map((t) => (t.id === taskId ? { ...t, status } : t)))
    } catch {
      alert('Could not reach the server. Check your connection and try again.')
    } finally {
      setBusyTaskId(null)
    }
  }

  async function copyDraft(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text)
      setCopiedId(id)
      window.setTimeout(() => setCopiedId(null), 1800)
    } catch {
      // ignore
    }
  }

  function toggleChannel(ch: OutreachChannel) {
    setChannelDraft((prev) => {
      const exists = prev.enabledChannels.includes(ch)
      const next = exists
        ? prev.enabledChannels.filter((c) => c !== ch)
        : [...prev.enabledChannels, ch]
      if (next.length === 0) return prev // require at least 1 channel
      return { ...prev, enabledChannels: next }
    })
  }

  function moveFallback(index: number, direction: -1 | 1) {
    setChannelDraft((prev) => {
      const target = index + direction
      if (target < 0 || target >= prev.fallbackOrder.length) return prev
      const order = [...prev.fallbackOrder]
      const [item] = order.splice(index, 1)
      order.splice(target, 0, item)
      return { ...prev, fallbackOrder: order }
    })
  }

  async function saveChannelSettings() {
    const { retentionDays } = channelDraft
    if (
      !Number.isInteger(retentionDays) ||
      retentionDays < RETENTION_DAYS_MIN ||
      retentionDays > RETENTION_DAYS_DEFAULT
    ) {
      setChannelsMsg(
        `Keep voice recordings for ${RETENTION_DAYS_MIN} to ${RETENTION_DAYS_DEFAULT} days.`
      )
      return
    }
    setSavingChannels(true)
    setChannelsMsg(null)
    try {
      const templates: Record<string, string> = { ...channelDraft.whatsappTemplates }
      if (voiceInviteSid.trim()) {
        templates.voice_invite = voiceInviteSid.trim()
      } else {
        delete templates.voice_invite
      }

      const payload: CompanyChannelSettings = {
        ...channelDraft,
        whatsappTemplates: templates,
      }

      const res = await fetch('/api/outreach/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ channelSettings: payload }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Failed to save channel settings')
      setChannelDraft(json.company.channelSettings)
      setChannelsMsg('Channel settings saved.')
    } catch (err) {
      setChannelsMsg(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSavingChannels(false)
    }
  }

  async function loadMonthUsage(nextMonth: string) {
    setMonth(nextMonth)
    setLoadingUsage(true)
    try {
      const res = await fetch(`/api/metering/usage?month=${encodeURIComponent(nextMonth)}`)
      const json = await res.json().catch(() => ({}))
      if (!res.ok || !json.summary) throw new Error('Usage did not load')
      setUsageSummary(json.summary as MonthlyUsageSummary)
      setUsageFailed(false)
    } catch {
      setUsageFailed(true)
    } finally {
      setLoadingUsage(false)
    }
  }

  async function savePricingSettings() {
    setSavingPricing(true)
    setPricingMsg(null)
    try {
      const res = await fetch('/api/outreach/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pricingSettings: pricingDraft }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Failed to save pricing')
      setPricingDraft(json.company.pricingSettings)
      setPricingMsg('Pricing & FX rate saved (applies to future billable events).')
    } catch (err) {
      setPricingMsg(err instanceof Error ? err.message : 'Save failed')
    } finally {
      setSavingPricing(false)
    }
  }

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Outreach &amp; Billing</h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Company: <strong>{company.name}</strong> · 4-channel fallback, candidate opt-outs, and
            split-currency usage metering.
          </p>
        </div>

        <div className="inline-flex flex-wrap rounded-lg border border-slate-200 bg-white p-0.5">
          {[
            { id: 'tasks' as const, label: `HR Tasks (${openTaskCount})`, icon: ClipboardList },
            { id: 'autoCalls' as const, label: 'Automatic Calls', icon: PhoneCall },
            { id: 'channels' as const, label: 'Channel Settings', icon: Settings2 },
            { id: 'billing' as const, label: 'Usage & Billing', icon: Receipt },
          ].map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors',
                tab === id ? 'bg-brand-500 text-white' : 'text-slate-600 hover:text-slate-900'
              )}
            >
              <Icon className="h-3.5 w-3.5" />
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* TAB 1: Manual HR Outreach Tasks */}
      {tab === 'tasks' && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            {(['open', 'done', 'all'] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setTaskFilter(f)}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-xs font-medium capitalize border',
                  taskFilter === f
                    ? 'border-brand-500 bg-brand-50 text-brand-700'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                )}
              >
                {f}
              </button>
            ))}
          </div>

          <div className="space-y-3">
            {filteredTasks.map((t) => (
              <div key={t.id} className="card p-5 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <h2 className="font-semibold text-slate-900 text-sm">{t.title}</h2>
                      <span
                        className={cn(
                          'badge',
                          t.status === 'open'
                            ? 'bg-amber-50 text-amber-800'
                            : t.status === 'done'
                              ? 'bg-emerald-50 text-emerald-700'
                              : 'bg-slate-100 text-slate-500'
                        )}
                      >
                        {t.status}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {t.candidate ? (
                        <>
                          <Link
                            href={`/candidates/${t.candidate.id}`}
                            className="text-brand-600 hover:underline font-medium"
                          >
                            {t.candidate.first_name} {t.candidate.last_name}
                          </Link>
                          {t.candidate.phone ? ` · ${t.candidate.phone}` : ''}
                          {t.candidate.email ? ` · ${t.candidate.email}` : ''}
                        </>
                      ) : null}{' '}
                      · {formatRelative(t.created_at)}
                    </p>
                  </div>

                  {canWrite && t.status === 'open' && (
                    <div className="flex items-center gap-2">
                      {t.contact === 'allowed' && (
                        <button
                          type="button"
                          disabled={busyTaskId === t.id}
                          onClick={() => void updateTaskStatus(t.id, 'done')}
                          className="btn-primary text-xs py-1.5"
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" /> Mark Done
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyTaskId === t.id}
                        onClick={() => void updateTaskStatus(t.id, 'dismissed')}
                        className="btn-ghost text-xs py-1.5"
                      >
                        <XCircle className="h-3.5 w-3.5" /> Dismiss
                      </button>
                    </div>
                  )}
                </div>

                {t.status === 'open' && t.contact !== 'allowed' ? (
                  <p className="flex items-center gap-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">
                    <Ban className="h-3.5 w-3.5 shrink-0" />
                    {t.contact === 'opted_out'
                      ? 'This person is marked Do Not Contact. Do not send this message. Dismiss the task.'
                      : 'Could not check whether this person opted out. Reload the page before you send anything.'}
                  </p>
                ) : (
                  <>
                    {t.instructions && (
                      <p className="text-xs text-amber-800 bg-amber-50 rounded-lg px-3 py-2">
                        {t.instructions}
                      </p>
                    )}

                    <pre className="rounded-lg bg-slate-50 border border-slate-200 p-3 text-xs text-slate-700 whitespace-pre-wrap font-sans">
                      {t.draft_message}
                    </pre>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void copyDraft(t.id, t.draft_message)}
                        className="btn-ghost border border-slate-200 text-xs py-1.5"
                      >
                        {copiedId === t.id ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copiedId === t.id ? 'Copied Draft' : 'Copy Draft Message'}
                      </button>
                      {t.action_url && (
                        <a
                          href={t.action_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn-ghost text-xs py-1.5"
                        >
                          Open Link <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                  </>
                )}
              </div>
            ))}

            {filteredTasks.length === 0 && (
              <div className="card p-10 text-center text-sm text-slate-400">
                No {taskFilter === 'all' ? '' : taskFilter} manual outreach tasks.
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'autoCalls' && autoCalls && <AutoCallsPanel state={autoCalls} isAdmin={isAdmin} />}

      {/* TAB 2: Per-Company Channel Settings & Fallback Order */}
      {tab === 'channels' && (
        <div className="card p-6 space-y-5">
          <div>
            <h2 className="font-semibold text-slate-900">Channel Toggles &amp; Fallback Order</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Outreach tries enabled channels top-to-bottom. Candidate opt-outs always win.
            </p>
          </div>

          <div className="space-y-2">
            {channelDraft.fallbackOrder.map((ch, idx) => {
              const enabled = channelDraft.enabledChannels.includes(ch)
              const meta = CHANNEL_LABELS[ch]
              return (
                <div
                  key={ch}
                  className={cn(
                    'flex items-center justify-between gap-3 rounded-xl border p-3.5',
                    enabled ? 'border-slate-200 bg-white' : 'border-slate-100 bg-slate-50 opacity-60'
                  )}
                >
                  <label className="flex items-start gap-3 cursor-pointer flex-1">
                    <input
                      type="checkbox"
                      checked={enabled}
                      disabled={!isAdmin}
                      onChange={() => toggleChannel(ch)}
                      className="mt-1 h-4 w-4 rounded border-slate-300 text-brand-600"
                    />
                    <div>
                      <p className="text-sm font-medium text-slate-900">
                        {idx + 1}. {meta.title}
                      </p>
                      <p className="text-xs text-slate-500">{meta.subtitle}</p>
                    </div>
                  </label>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      disabled={!isAdmin || idx === 0}
                      onClick={() => moveFallback(idx, -1)}
                      aria-label={`Move ${ch} higher`}
                      className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 disabled:opacity-30"
                    >
                      <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={!isAdmin || idx === OUTREACH_CHANNELS.length - 1}
                      onClick={() => moveFallback(idx, 1)}
                      aria-label={`Move ${ch} lower`}
                      className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-50 disabled:opacity-30"
                    >
                      <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              )
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4 pt-2 border-t border-slate-100">
            <div>
              <label className="label" htmlFor="daily-cap">
                Daily Automated Cap
              </label>
              <input
                id="daily-cap"
                type="number"
                min={1}
                max={10000}
                disabled={!isAdmin}
                value={channelDraft.dailyMessageCap}
                onChange={(e) =>
                  setChannelDraft((p) => ({ ...p, dailyMessageCap: Number(e.target.value) || 1 }))
                }
                className="input"
              />
            </div>
            <div>
              <label className="label" htmlFor="daily-call-cap">
                AI Calls per Day
              </label>
              <input
                id="daily-call-cap"
                type="number"
                min={0}
                max={1000}
                disabled={!isAdmin}
                value={channelDraft.dailyCallCap}
                onChange={(e) =>
                  setChannelDraft((p) => ({ ...p, dailyCallCap: Number(e.target.value) || 0 }))
                }
                className="input"
              />
            </div>
            <div>
              <label className="label" htmlFor="hours-start">
                Outreach Hours Start (PKT)
              </label>
              <input
                id="hours-start"
                type="number"
                min={0}
                max={23}
                disabled={!isAdmin}
                value={channelDraft.callingHoursStartPkt}
                onChange={(e) =>
                  setChannelDraft((p) => ({
                    ...p,
                    callingHoursStartPkt: Number(e.target.value) || 0,
                  }))
                }
                className="input"
              />
            </div>
            <div>
              <label className="label" htmlFor="hours-end">
                Outreach Hours End (PKT)
              </label>
              <input
                id="hours-end"
                type="number"
                min={1}
                max={24}
                disabled={!isAdmin}
                value={channelDraft.callingHoursEndPkt}
                onChange={(e) =>
                  setChannelDraft((p) => ({
                    ...p,
                    callingHoursEndPkt: Number(e.target.value) || 20,
                  }))
                }
                className="input"
              />
            </div>
            <div className="sm:col-span-4">
              <label className="label" htmlFor="retention-days">
                Keep Voice Recordings (days)
              </label>
              <input
                id="retention-days"
                type="number"
                min={RETENTION_DAYS_MIN}
                max={RETENTION_DAYS_DEFAULT}
                disabled={!isAdmin}
                value={channelDraft.retentionDays || ''}
                onChange={(e) =>
                  setChannelDraft((p) => ({ ...p, retentionDays: Number(e.target.value) }))
                }
                className="input sm:w-40"
              />
              <p className="text-xs text-slate-400 mt-1">
                From {RETENTION_DAYS_MIN} to {RETENTION_DAYS_DEFAULT} days. {RETENTION_DAYS_DEFAULT} is the most
                candidates are promised.
                Older recordings of people who were not hired or placed are deleted every day and
                cannot be brought back.
              </p>
            </div>
          </div>

          <div>
            <label className="label" htmlFor="wa-template-sid">
              WhatsApp Approved Template SID for <code>voice_invite</code> (optional)
            </label>
            <input
              id="wa-template-sid"
              type="text"
              disabled={!isAdmin}
              value={voiceInviteSid}
              onChange={(e) => setVoiceInviteSid(e.target.value)}
              placeholder="HXxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
              className="input font-mono text-xs"
            />
            <p className="text-xs text-slate-400 mt-1">
              Business-initiated WhatsApp messages require a Meta-approved Twilio ContentSid. If
              blank, WhatsApp is skipped and fallback moves directly to the next enabled channel.
            </p>
          </div>

          <div className="flex items-center justify-between pt-2">
            <span className="text-xs text-slate-500">
              {channelsMsg ?? (isAdmin ? 'Changes take effect immediately.' : 'Admin role required to edit.')}
            </span>
            {isAdmin && (
              <button
                type="button"
                disabled={savingChannels}
                onClick={saveChannelSettings}
                className="btn-primary text-xs"
              >
                {savingChannels ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                Save Channel Settings
              </button>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: Split-Currency Usage & Monthly Billing */}
      {tab === 'billing' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <label htmlFor="usage-month" className="text-sm font-medium text-slate-700">
                Billing Month
              </label>
              <input
                id="usage-month"
                type="month"
                value={month}
                onChange={(e) => void loadMonthUsage(e.target.value)}
                className="input w-auto"
              />
              {loadingUsage && <Loader2 className="h-4 w-4 animate-spin text-brand-600" />}
            </div>

            <a
              href={`/api/metering/usage?month=${encodeURIComponent(month)}&format=csv`}
              className="btn-ghost border border-slate-200 text-xs"
            >
              <Download className="h-3.5 w-3.5" /> Export Monthly CSV
            </a>
          </div>

          {usageFailed && (
            <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              Usage for this month did not load, so the numbers below are not right. Reload the page.
            </p>
          )}

          {/* Summary KPI strip */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="card p-4">
              <p className="text-xs text-slate-500">Our Cost (USD)</p>
              <p className="text-2xl font-bold text-slate-900 mt-1">
                ${usageSummary.totalCostUsd.toFixed(2)}
              </p>
            </div>
            <div className="card p-4">
              <p className="text-xs text-slate-500">
                Our Cost ({usageSummary.priceCurrency})
              </p>
              <p className="text-2xl font-bold text-slate-900 mt-1">
                {usageSummary.priceCurrency} {usageSummary.totalCostLocal.toLocaleString()}
              </p>
            </div>
            <div className="card p-4">
              <p className="text-xs text-slate-500">
                Client Price ({usageSummary.priceCurrency})
              </p>
              <p className="text-2xl font-bold text-brand-700 mt-1">
                {usageSummary.priceCurrency} {usageSummary.totalPriceLocal.toLocaleString()}
              </p>
            </div>
            <div className="card p-4">
              <p className="text-xs text-slate-500">
                Gross Margin ({usageSummary.priceCurrency})
              </p>
              <p className="text-2xl font-bold text-emerald-700 mt-1">
                {usageSummary.priceCurrency} {usageSummary.marginLocal.toLocaleString()}
              </p>
              <p className="text-[11px] text-slate-400">≈ ${usageSummary.marginUsd.toFixed(2)} USD</p>
            </div>
          </div>

          {/* Breakdown table */}
          <div className="card overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="border-b border-slate-100 bg-slate-50 text-xs text-slate-500">
                <tr>
                  <th className="text-left px-4 py-3 font-semibold">Billable Action</th>
                  <th className="text-right px-3 py-3 font-semibold">Units</th>
                  <th className="text-right px-3 py-3 font-semibold">Our Cost (USD)</th>
                  <th className="text-right px-3 py-3 font-semibold">
                    Client Price ({usageSummary.priceCurrency})
                  </th>
                  <th className="text-right px-4 py-3 font-semibold">
                    Margin ({usageSummary.priceCurrency})
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {usageSummary.breakdown.map((row) => (
                  <tr key={row.eventType}>
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {EVENT_TYPE_LABELS[row.eventType]}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-slate-700">
                      {row.totalQuantity}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-slate-700">
                      ${row.totalCostUsd.toFixed(4)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-slate-900 font-medium">
                      {row.totalPriceLocal.toFixed(2)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums text-emerald-700">
                      {row.marginLocal.toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Split-currency rate card editor */}
          <div className="card p-6 space-y-4">
            <div>
              <h2 className="font-semibold text-slate-900 text-sm">
                Company Rate Card &amp; FX Snapshot Rate
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Each usage event snapshots USD cost, local client price, and FX rate at the time it
                occurs. Changing rates never alters past monthly invoices.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-md">
              <div>
                <label className="label" htmlFor="price-currency">
                  Client Billing Currency
                </label>
                <input
                  id="price-currency"
                  type="text"
                  disabled={!isAdmin}
                  value={pricingDraft.priceCurrency}
                  onChange={(e) =>
                    setPricingDraft((p) => ({ ...p, priceCurrency: e.target.value.toUpperCase() }))
                  }
                  className="input"
                />
              </div>
              <div>
                <label className="label" htmlFor="fx-rate">
                  FX Rate (1 USD → {pricingDraft.priceCurrency})
                </label>
                <input
                  id="fx-rate"
                  type="number"
                  step="0.1"
                  min={0.01}
                  disabled={!isAdmin}
                  value={pricingDraft.fxRateUsdToPrice}
                  onChange={(e) =>
                    setPricingDraft((p) => ({
                      ...p,
                      fxRateUsdToPrice: Number(e.target.value) || 1,
                    }))
                  }
                  className="input"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {BILLABLE_EVENT_TYPES.map((evt: BillableEventType) => (
                <div
                  key={evt}
                  className="rounded-lg border border-slate-100 bg-slate-50 p-3 space-y-2"
                >
                  <p className="text-xs font-semibold text-slate-800">{EVENT_TYPE_LABELS[evt]}</p>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[11px] text-slate-500 block">Our Cost (USD)</label>
                      <input
                        type="number"
                        step="0.001"
                        min={0}
                        disabled={!isAdmin}
                        value={pricingDraft.rates[evt].costUsd}
                        onChange={(e) =>
                          setPricingDraft((p) => ({
                            ...p,
                            rates: {
                              ...p.rates,
                              [evt]: {
                                ...p.rates[evt],
                                costUsd: Number(e.target.value) || 0,
                              },
                            },
                          }))
                        }
                        className="input py-1 text-xs"
                      />
                    </div>
                    <div>
                      <label className="text-[11px] text-slate-500 block">
                        Client Price ({pricingDraft.priceCurrency})
                      </label>
                      <input
                        type="number"
                        step="0.5"
                        min={0}
                        disabled={!isAdmin}
                        value={pricingDraft.rates[evt].priceLocal}
                        onChange={(e) =>
                          setPricingDraft((p) => ({
                            ...p,
                            rates: {
                              ...p.rates,
                              [evt]: {
                                ...p.rates[evt],
                                priceLocal: Number(e.target.value) || 0,
                              },
                            },
                          }))
                        }
                        className="input py-1 text-xs"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between">
              <span className="text-xs text-slate-500">
                {pricingMsg ?? (isAdmin ? 'Admin-only rate controls.' : 'Read-only for non-admin roles.')}
              </span>
              {isAdmin && (
                <button
                  type="button"
                  disabled={savingPricing}
                  onClick={savePricingSettings}
                  className="btn-primary text-xs"
                >
                  {savingPricing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Save className="h-3.5 w-3.5" />
                  )}
                  Save Pricing &amp; FX
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
