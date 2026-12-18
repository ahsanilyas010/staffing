// Twilio WhatsApp adapter (template-only for business-initiated messages).
// Never silently falls back to SMS — channel fallback is controlled centrally
// by the company-configurable outreach dispatcher and Twilio delivery webhook.

const TWILIO_BASE = 'https://api.twilio.com/2010-04-01'

function getTwilioWhatsAppCreds(): { sid: string; token: string; waFrom: string } {
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim()
  const token = process.env.TWILIO_AUTH_TOKEN?.trim()
  const waFrom = process.env.TWILIO_WHATSAPP_FROM?.trim()
  if (!sid || !token || !waFrom) {
    throw new Error('WhatsApp provider is not configured (missing Twilio WhatsApp credentials)')
  }
  return { sid, token, waFrom }
}

function basicAuth(sid: string, token: string): string {
  return Buffer.from(`${sid}:${token}`).toString('base64')
}

export interface SendWhatsAppTemplateParams {
  to: string
  /** Meta-approved Twilio Content API template SID (HX...). */
  contentSid: string
  /** Template placeholder values keyed as "1", "2", ... */
  contentVariables?: Record<string, string>
  /** Webhook URL where Twilio reports async delivery/failure (e.g. error 63016). */
  statusCallbackUrl?: string
}

export async function sendWhatsAppTemplate(
  params: SendWhatsAppTemplateParams
): Promise<{ sid: string }> {
  const { sid, token, waFrom } = getTwilioWhatsAppCreds()
  if (!params.contentSid?.trim()) {
    throw new Error('Approved WhatsApp ContentSid template is required for business-initiated chats')
  }

  const form = new URLSearchParams({
    From: `whatsapp:${waFrom}`,
    To: `whatsapp:${params.to}`,
    ContentSid: params.contentSid.trim(),
  })

  if (params.contentVariables && Object.keys(params.contentVariables).length > 0) {
    form.set('ContentVariables', JSON.stringify(params.contentVariables))
  }
  if (params.statusCallbackUrl) {
    form.set('StatusCallback', params.statusCallbackUrl)
  }

  const res = await fetch(`${TWILIO_BASE}/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth(sid, token)}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form,
  })

  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Twilio WhatsApp template failed (${res.status}): ${err.slice(0, 200)}`)
  }
  const data = await res.json()
  return { sid: data.sid as string }
}
