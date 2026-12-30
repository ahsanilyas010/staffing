import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'

type LinkType = 'invite' | 'recovery'

export const MIN_PASSWORD = 8

// Choosing a password from a one-time link: a client's sign-in link, or an HR
// password reset. Nothing happens until the person presses the button: a mail
// or message app that opens the link to build a preview must not use it up.
export function useOneTimeLinkPassword(nextPath: string) {
  const router = useRouter()
  // undefined = not read yet, null = the link carries no usable token
  const [token, setToken] = useState<{ hash: string; type: LinkType } | null | undefined>(undefined)
  const [verified, setVerified] = useState(false)
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1))
    const hash = params.get('token_hash')
    const type = params.get('type')
    setToken(hash && (type === 'invite' || type === 'recovery') ? { hash, type } : null)
    // The link works once, so it should not stay in the address bar or the history.
    window.history.replaceState(null, '', window.location.pathname)
  }, [])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (!token) return
    if (password.length < MIN_PASSWORD) {
      setError(`Choose a password of at least ${MIN_PASSWORD} characters.`)
      return
    }
    if (password !== confirm) {
      setError('The two passwords are not the same.')
      return
    }
    setBusy(true)
    setError(null)
    const supabase = createClient()

    // The link is used up here. If saving the password then fails (too weak,
    // say), the person is already signed in and only the password is retried.
    if (!verified) {
      const { error: linkError } = await supabase.auth.verifyOtp({ token_hash: token.hash, type: token.type })
      if (linkError) {
        setToken(null)
        setBusy(false)
        return
      }
      setVerified(true)
    }

    const { error: passwordError } = await supabase.auth.updateUser({ password })
    if (passwordError) {
      setError(passwordError.message)
      setBusy(false)
      return
    }
    router.push(nextPath)
    router.refresh()
  }

  return { token, password, setPassword, confirm, setConfirm, error, busy, handleSubmit }
}
