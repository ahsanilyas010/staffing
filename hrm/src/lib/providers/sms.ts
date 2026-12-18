// Twilio SMS adapter with optional StatusCallback delivery reporting.

const TWILIO_BASE = 'https://api.twilio.com/2010-04-01'

function getTwilioSmsCreds(): { sid: string; token: string; smsFrom: string } {
  const sid = process.env.TWILIO_ACCOUNT_SID?.trim()
  const token = process.env.TWILIO_AUTH_TOKEN?.trim()
  const smsFrom = process.env.TWILIO_SMS_FROM?.trim()
  if (!sid || !token || !smsFrom) {
    throw new Error('SMS provider is not configured (missing Twilio SMS credentials)')
  }
  return { sid, token, smsFrom }
}

export async function sendSms(
  to: string,
  body: string,
  opts: { statusCallbackUrl?: string } = {}
): Promise<{ sid: string }> {
  const { sid, token, smsFrom } = getTwilioSmsCreds()
  const auth = Buffer.from(`${sid}:${token}`).toString('base64')

  const form = new URLSearchParams({
    From: smsFrom,
    To: to,
    Body: body,
  })
  if (opts.statusCallbackUrl) {
    form.set('StatusCallback', opts.statusCallbackUrl)
  }

  const res = await fetch(`${TWILIO_BASE}/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${auth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: form,
  })
  if (!res.ok) {
    const err = await res.text()
    throw new Error(`Twilio SMS failed (${res.status}): ${err.slice(0, 200)}`)
  }
  const data = await res.json()
  return { sid: data.sid as string }
}
