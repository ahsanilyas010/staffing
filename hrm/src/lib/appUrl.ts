// One place that knows the public address of this app, for links that go into
// emails, SMS and WhatsApp messages (schedule, offer, onboarding, timesheet).
//
// Set APP_BASE_URL in the environment. Without it the production address is
// used, so a link is never built as "undefined/schedule/...".

const PRODUCTION_URL = 'https://hrm.assorted.group'

export function appBaseUrl(): string {
  const raw = process.env.APP_BASE_URL?.trim().replace(/\/+$/, '')
  if (raw) {
    try {
      const url = new URL(raw)
      if (url.protocol === 'https:' || url.protocol === 'http:') return raw
    } catch {
      // fall through to the production address
    }
  }
  return PRODUCTION_URL
}

/** Absolute link to a path in this app: appUrl('/schedule/abc') */
export function appUrl(path: string): string {
  return `${appBaseUrl()}${path.startsWith('/') ? path : `/${path}`}`
}

// The form where anyone can send their CV, whatever the role. It is on the
// company website, not in this app: this app only has a form per job.
export const GENERAL_APPLY_URL = 'https://staffing.assorted.group/#apply'
