// Staging and previews share the live database, files and keys. So offers and
// onboarding can be looked at there, but only the live site may change them.

/** Shown to HR. */
export const NOT_LIVE_HR =
  'This is a test site, but it uses the live database. Offers and onboarding can only be changed on the live site.'

/** Shown to a candidate. */
export const NOT_LIVE_CANDIDATE =
  'This is a test site, so this page does not work here. Please open the link from your message, or ask HR for a new one.'

export function isLiveSite(): boolean {
  return process.env.VERCEL_ENV === 'production'
}
