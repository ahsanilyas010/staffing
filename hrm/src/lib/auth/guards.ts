import { NextResponse } from 'next/server'
import type { SupabaseClient, User } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'

export type HrRole = 'admin' | 'recruiter' | 'hiring_manager' | 'viewer'

// The same levels the database uses in its policies:
//   read  = is_hr_user()   (any HR role, viewers included)
//   write = hr_can_write() (admin, recruiter, hiring_manager)
//   admin = is_hr_admin()
//   scripts = writes drafts of call scripts (admin, recruiter)
//   offers = can_manage_offers() (admin, recruiter): salaries and documents
export type HrLevel = 'read' | 'write' | 'admin' | 'offers' | 'scripts'

const ALLOWED: Record<HrLevel, readonly HrRole[]> = {
  read: ['admin', 'recruiter', 'hiring_manager', 'viewer'],
  write: ['admin', 'recruiter', 'hiring_manager'],
  admin: ['admin'],
  offers: ['admin', 'recruiter'],
  scripts: ['admin', 'recruiter'],
}

export function hasHrLevel(role: string | null | undefined, level: HrLevel): boolean {
  return typeof role === 'string' && (ALLOWED[level] as readonly string[]).includes(role)
}

type Denied = { ok: false; response: NextResponse }
type HrAllowed = { ok: true; supabase: SupabaseClient; user: User; role: HrRole }
type SignedIn = { ok: true; supabase: SupabaseClient; user: User }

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

// For the client portal's API routes. Any signed-in login gets through here;
// what it may see or change is decided by the database function the route
// calls (migration 013), which works out the caller's company from the login.
// A client login has no table access at all, so there is nothing to check here.
export async function requireSignedIn(): Promise<SignedIn | Denied> {
  const { supabase, user } = await signedInUser()
  if (!user) return deny(401, 'Unauthorized')
  return { ok: true, supabase, user }
}
