'use client'
import { useEffect } from 'react'

// Shown inside the dashboard, with the menu still there, when a page fails.
export default function DashboardError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => console.error(error), [error])

  return (
    <div className="card mx-auto max-w-lg p-8 text-center space-y-3" role="alert">
      <h1 className="text-lg font-semibold text-slate-900">This page could not be shown</h1>
      <p className="text-sm text-slate-600">Try again. If it keeps happening, tell your admin.</p>
      {error.digest && <p className="text-xs text-slate-400">Error code: {error.digest}</p>}
      <button onClick={reset} className="btn-primary">Try again</button>
    </div>
  )
}
