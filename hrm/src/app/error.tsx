'use client'
import { useEffect } from 'react'

// For the pages outside the dashboard: login, client portal and candidate links.
export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => console.error(error), [error])

  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <div className="card max-w-md p-8 text-center space-y-3" role="alert">
        <h1 className="text-lg font-semibold text-slate-900">Something went wrong</h1>
        <p className="text-sm text-slate-600">Please try again in a moment.</p>
        <button onClick={reset} className="btn-primary">Try again</button>
      </div>
    </main>
  )
}
