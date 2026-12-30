import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { appBaseUrl } from '@/lib/appUrl'
import { likeLiteral } from '@/lib/filters'
import { sendEmail } from '@/lib/providers/email'
import { createServiceClient } from '@/lib/supabase/service'

// Public route: emails an HR user a one-time link to choose a new password.
// The answer is the same whether or not the address has a login, so nobody can
// use this to find out who works here.

const BodySchema = z.object({ email: z.string().trim().email().max(254) })

// One email per login in this time, however often the form is sent.
const RESEND_WAIT_MS = 2 * 60 * 1000

/** On a Vercel preview (staging) the link stays on that preview, so it can be tried there. */
function linkBaseUrl(): string {
  const { VERCEL_ENV, VERCEL_BRANCH_URL } = process.env
  return VERCEL_ENV === 'preview' && VERCEL_BRANCH_URL ? `https://${VERCEL_BRANCH_URL}` : appBaseUrl()
}

async function sendResetLink(email: string): Promise<void> {
  const service = createServiceClient()

  // HR logins only. Clients get their link from their Assorted contact.
  const { data: hrUsers, error: lookupError } = await service
    .from('hr_users')
    .select('id')
    .ilike('email', likeLiteral(email))
    .limit(1)
  if (lookupError) throw new Error(lookupError.message)
  const hrUser = hrUsers?.[0]
  if (!hrUser) return

  // The email goes to the address on the login itself, not to what was typed.
  const { data: found, error: findError } = await service.auth.admin.getUserById(hrUser.id)
  const user = found?.user
  if (findError || !user?.email) throw new Error(findError?.message ?? 'the login has no email address')

  // Supabase Auth notes when it last made a reset link for this login.
  const lastSent = Date.parse(user.recovery_sent_at ?? '')
  if (Date.now() - lastSent < RESEND_WAIT_MS) return

  const { data: created, error } = await service.auth.admin.generateLink({ type: 'recovery', email: user.email })
  const tokenHash = created?.properties?.hashed_token
  if (error || created?.user?.id !== user.id || !tokenHash) {
    throw new Error(error?.message ?? 'no link from the sign-in service')
  }

  // The token sits after the # so that it never reaches a server's access log.
  const link = `${linkBaseUrl()}/reset-password#token_hash=${encodeURIComponent(tokenHash)}&type=recovery`
  await sendEmail({
    to: user.email,
    subject: 'Reset your Assorted Staffing HRM password',
    html:
      `<p>Someone asked to reset the password of your HRM login.</p>` +
      `<p><a href="${link.replace(/&/g, '&amp;')}">Choose a new password</a></p>` +
      `<p>The link works once and expires soon. If this was not you, ignore this email: your password stays the same.</p>`,
  })
}

export async function POST(request: NextRequest) {
  const body = BodySchema.safeParse(await request.json().catch(() => null))
  if (!body.success) return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 })

  try {
    await sendResetLink(body.data.email)
  } catch (err) {
    // Not shown to the visitor: an error here would mean that the login exists.
    console.error('[forgot-password] No reset email was sent', err instanceof Error ? err.message : err)
  }
  return NextResponse.json({ ok: true })
}
