'use client'
import { startTransition, useEffect } from 'react'
import { useRouter } from 'next/navigation'

// For the pages outside the dashboard: login, client portal and candidate links.
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter()
  useEffect(() => console.error(error), [error])

  // reset() alone shows the same failed result again; refresh() asks the server anew.
  const retry = () => startTransition(() => { router.refresh(); reset() })

  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <div className="card max-w-md p-8 text-center space-y-3" role="alert">
        <h1 className="text-lg font-semibold text-slate-900">Something went wrong</h1>
        <p className="text-sm text-slate-600">Please try again in a moment.</p>
        <button onClick={retry} className="btn-primary">Try again</button>
      </div>
    </main>
  )
}
