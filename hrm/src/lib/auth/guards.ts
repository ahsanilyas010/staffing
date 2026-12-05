import { NextResponse } from 'next/server'
import type { SupabaseClient, User } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'

export type HrRole = 'admin' | 'recruiter' | 'hiring_manager' | 'viewer'

// The same three levels the database uses in its policies:
//   read  = is_hr_user()   (any HR role, viewers included)
//   write = hr_can_write() (admin, recruiter, hiring_manager)
//   admin = is_hr_admin()
export type HrLevel = 'read' | 'write' | 'admin'

const ALLOWED: Record<HrLevel, HrRole[]> = {
  read: ['admin', 'recruiter', 'hiring_manager', 'viewer'],
  write: ['admin', 'recruiter', 'hiring_manager'],
  admin: ['admin'],
}

type Denied = { ok: false; response: NextResponse }
type HrAllowed = { ok: true; supabase: SupabaseClient; user: User; role: HrRole }
type ClientAllowed = { ok: true; supabase: SupabaseClient; user: User; clientIds: string[] }

function deny(status: 401 | 403, error: string): Denied {
  return { ok: false, response: NextResponse.json({ error }, { status }) }
}

// getUser() asks the Supabase Auth server to verify the token. getSession()
// only reads the cookie, which the caller controls, so it must not be trusted
// for an access decision on the server.
async function signedInUser(): Promise<{ supabase: SupabaseClient; user: User | null }> {
  const supabase = createClient()
  const { data, error } = await supabase.auth.getUser()
  return { supabase, user: error ? null : data.user }
}

// For API routes that only HR staff may call. A signed-in login that is not in
// hr_users (for example a client portal user) is refused.
export async function requireHrAccess(level: HrLevel): Promise<HrAllowed | Denied> {
  const { supabase, user } = await signedInUser()
  if (!user) return deny(401, 'Unauthorized')

  const { data: hrUser } = await supabase.from('hr_users').select('role').eq('id', user.id).maybeSingle()
  const role = hrUser?.role as HrRole | undefined
  if (!role) return deny(403, 'Forbidden')
  if (!ALLOWED[level].includes(role)) return deny(403, 'Your role cannot do this')

  return { ok: true, supabase, user, role }
}

// For API routes that only a client portal user may call. Returns every client
// the login belongs to. The caller still has to check that the record being
// changed belongs to one of `clientIds`.
export async function requireClientUser(): Promise<ClientAllowed | Denied> {
  const { supabase, user } = await signedInUser()
  if (!user) return deny(401, 'Unauthorized')

  const { data: memberships } = await supabase.from('client_users').select('client_id').eq('auth_user_id', user.id)
  const clientIds = (memberships ?? []).map((m) => m.client_id as string).filter(Boolean)
  if (clientIds.length === 0) return deny(403, 'Forbidden')

  return { ok: true, supabase, user, clientIds }
}
