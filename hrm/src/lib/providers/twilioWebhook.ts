import { createHmac } from 'crypto'
import type { NextRequest } from 'next/server'
import { safeEqual } from '@/lib/security'

// Twilio signs every webhook: base64(HMAC-SHA1(authToken, url + sorted(key + value))).
// https://www.twilio.com/docs/usage/webhooks/webhooks-security
// This mirrors validateRequest() in Twilio's SDK and was checked against SDK 6.4.0.
// Twilio recommends the SDK validator; if the `twilio` package is ever added to
// this app, replace this function with it.
export function twilioSignature(authToken: string, url: string, params: Record<string, string>): string {
  const data = Object.keys(params)
    .sort()
    .reduce((acc, key) => acc + key + params[key], url)
  return createHmac('sha1', authToken).update(data, 'utf8').digest('base64')
}

// Returns the posted form fields when the request really came from Twilio,
// otherwise null. Fails closed: with no TWILIO_AUTH_TOKEN configured every
// request is refused, because nothing can be verified.
export async function readVerifiedTwilioForm(request: NextRequest): Promise<Record<string, string> | null> {
  const authToken = process.env.TWILIO_AUTH_TOKEN
  if (!authToken) return null

  const signature = request.headers.get('x-twilio-signature')
  if (!signature) return null

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return null
  }

  const params: Record<string, string> = {}
  form.forEach((value, key) => {
    if (typeof value === 'string') params[key] = value
  })

  // Twilio signs the exact URL configured in its console. Behind a proxy the
  // URL the server sees can differ, so the public base URL is tried as well.
  const { pathname, search } = request.nextUrl
  const candidates = new Set<string>([request.url])
  const appBase = process.env.APP_BASE_URL?.replace(/\/+$/, '')
  if (appBase) candidates.add(`${appBase}${pathname}${search}`)

  for (const url of Array.from(candidates)) {
    if (safeEqual(twilioSignature(authToken, url, params), signature)) return params
  }
  return null
}
