// Server only: used by the API routes that manage client portal logins.
import { appUrl } from '@/lib/appUrl'

// 'invite' for a login that has never been used, 'recovery' once it has.
export type SignInLinkType = 'invite' | 'recovery'

// The link HR sends to the client. It opens /client/accept, where the client
// chooses a password. The token sits after the # so that it is never sent to
// a server on page load, and so never lands in an access log.
export function signInLink(tokenHash: string, type: SignInLinkType): string {
  return appUrl(`/client/accept#token_hash=${encodeURIComponent(tokenHash)}&type=${type}`)
}
