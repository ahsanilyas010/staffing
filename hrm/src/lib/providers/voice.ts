// Vapi adapter: the only file that talks to Vapi. The keys are read here and
// never leave the server. Docs: https://docs.vapi.ai/api-reference/calls

import { createHmac } from 'crypto'
import { z } from 'zod'
import { appUrl } from '@/lib/appUrl'
import { safeEqual } from '@/lib/security'

const VAPI_BASE = 'https://api.vapi.ai'
const REQUEST_TIMEOUT_MS = 20_000
const DOWNLOAD_TIMEOUT_MS = 60_000

const REQUIRED_ENV = ['VAPI_API_KEY', 'VAPI_PHONE_NUMBER_ID', 'VAPI_WEBHOOK_SECRET'] as const

/** Names of the settings that are still missing. Calls are off until none is. */
export function missingPhoneCallSettings(): string[] {
  return REQUIRED_ENV.filter((name) => !process.env[name]?.trim())
}

/**
 * Each call gets its own webhook password, so a report for one call can never
 * be used for another, and the shared secret itself is never sent to Vapi.
 */
function webhookToken(phoneCallId: string): string {
  return createHmac('sha256', process.env.VAPI_WEBHOOK_SECRET!.trim()).update(phoneCallId).digest('hex')
}

export function isValidWebhookAuth(phoneCallId: string, authorization: string | null): boolean {
  if (!process.env.VAPI_WEBHOOK_SECRET?.trim() || !authorization) return false
  return safeEqual(authorization, `Bearer ${webhookToken(phoneCallId)}`)
}

/** Vapi answered and said no, so no call was made. */
export class CallRefusedError extends Error {}

function vapiFetch(path: string, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS): Promise<Response> {
  return fetch(`${VAPI_BASE}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${process.env.VAPI_API_KEY?.trim()}`, 'Content-Type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  })
}

/**
 * Starts the call and returns Vapi's id for it. Throws CallRefusedError when
 * Vapi refused. Any other error means we do not know whether the phone rings.
 */
export async function startPhoneCall(params: {
  phoneCallId: string
  to: string
  assistant: Record<string, unknown>
}): Promise<string> {
  const res = await vapiFetch('/call', {
    method: 'POST',
    body: JSON.stringify({
      phoneNumberId: process.env.VAPI_PHONE_NUMBER_ID?.trim(),
      customer: { number: params.to },
      assistant: {
        ...params.assistant,
        serverMessages: ['end-of-call-report'],
        server: {
          url: appUrl(`/api/webhooks/vapi?call=${params.phoneCallId}`),
          headers: { Authorization: `Bearer ${webhookToken(params.phoneCallId)}` },
          // Saving and scoring happen in this request.
          timeoutSeconds: 300,
        },
      },
    }),
  })
  if (res.status >= 400 && res.status < 500) {
    const body = await res.json().catch(() => null)
    const message = Array.isArray(body?.message) ? body.message.join('; ') : body?.message
    throw new CallRefusedError(String(message ?? `Vapi answered ${res.status}`).slice(0, 300))
  }
  if (!res.ok) throw new Error(`Vapi answered ${res.status}`)
  return z.object({ id: z.string().min(1) }).parse(await res.json()).id
}

const CallSchema = z.object({
  status: z.string().optional(),
  endedReason: z.string().optional(),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  cost: z.number().optional(),
  artifact: z
    .object({ messages: z.array(z.object({ role: z.string().optional(), message: z.string().optional() })).optional() })
    .optional(),
})

export interface PhoneCallReport {
  ended: boolean
  endedReason: string
  endedAt: string | null
  durationSeconds: number
  costUsd: number | null
  /** Someone on the other end said something. */
  candidateSpoke: boolean
}

export async function fetchPhoneCall(providerCallId: string): Promise<PhoneCallReport> {
  const res = await vapiFetch(`/call/${encodeURIComponent(providerCallId)}`)
  if (!res.ok) throw new Error(`Vapi answered ${res.status} for the call result`)
  const call = CallSchema.parse(await res.json())
  const seconds = (Date.parse(call.endedAt ?? '') - Date.parse(call.startedAt ?? '')) / 1000
  return {
    ended: call.status === 'ended',
    endedReason: call.endedReason ?? 'unknown',
    endedAt: call.endedAt ?? null,
    durationSeconds: Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0,
    costUsd: call.cost ?? null,
    candidateSpoke: (call.artifact?.messages ?? []).some((m) => m.role === 'user' && Boolean(m.message?.trim())),
  }
}

/** The recording with both voices in one channel. */
export async function downloadPhoneCallRecording(providerCallId: string): Promise<Buffer> {
  // Answers with a redirect to a short-lived address; fetch follows it and
  // leaves our key out when the host changes.
  const res = await vapiFetch(`/call/${encodeURIComponent(providerCallId)}/mono-recording`, {}, DOWNLOAD_TIMEOUT_MS)
  if (!res.ok) throw new Error(`The recording is not ready yet (Vapi answered ${res.status})`)
  return Buffer.from(await res.arrayBuffer())
}

/** Removes Vapi's own copy, so ours is the only one to keep and delete. */
export async function deletePhoneCallAtProvider(providerCallId: string): Promise<void> {
  const res = await vapiFetch(`/call/${encodeURIComponent(providerCallId)}`, { method: 'DELETE' })
  if (!res.ok && res.status !== 404) throw new Error(`Vapi answered ${res.status} to the delete`)
}
