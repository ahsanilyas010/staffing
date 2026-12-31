import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

// Reached without a login. Each of these protects itself another way: a link
// token, a signature, a shared secret, or it is a form anyone may submit.
const PUBLIC_PATHS = [
  '/login',
  '/forgot-password',
  '/reset-password',
  '/client/login',
  '/client/accept',
  '/apply',
  '/schedule',
  '/offer',
  '/onboard',
  '/timesheet',
  '/screen',
  '/opt-out',
  '/confirm-call',
  '/api/forgot-password',
  '/api/apply',
  '/api/webhooks',
  '/api/schedule',
  '/api/offer',
  '/api/onboard',
  '/api/timesheet',
  '/api/screen',
  '/api/opt-out',
  '/api/confirm-call',
  '/api/cron/reminders',
  '/api/cron/auto-calls',
  '/api/cron/voice-retention',
  '/api/jobs/run',
]

// Whole path segments only. A plain startsWith('/offer') also matched the HR
// page '/offers', '/onboard' matched '/onboarding', and '/timesheet' matched
// '/timesheets' and '/api/timesheets/...', so this check waved those through
// and only the page layout and the route's own check stood behind it.
function isUnder(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`)
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  const isLoginPage = pathname === '/login' || pathname === '/client/login'
  const isPublicRoute = PUBLIC_PATHS.some((base) => isUnder(pathname, base))

  // Public routes other than the two login pages never look at the login,
  // so they skip the round trip to the auth server.
  if (isPublicRoute && !isLoginPage) {
    return NextResponse.next({ request })
  }

  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (cookiesToSet: { name: string; value: string; options: CookieOptions }[]) => {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  // getUser() asks the Supabase Auth server to verify the token. getSession()
  // only reads the cookie, which the visitor controls.
  const { data, error } = await supabase.auth.getUser()
  const user = error ? null : data.user

  if (!user && !isPublicRoute) {
    // API callers get a status they can act on, not a redirect to a web page.
    if (isUnder(pathname, '/api')) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    const loginPath = isUnder(pathname, '/client') ? '/client/login' : '/login'
    return NextResponse.redirect(new URL(loginPath, request.url))
  }

  if (user && pathname === '/login') {
    return NextResponse.redirect(new URL('/pipeline', request.url))
  }

  if (user && pathname === '/client/login') {
    return NextResponse.redirect(new URL('/client', request.url))
  }

  return supabaseResponse
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
