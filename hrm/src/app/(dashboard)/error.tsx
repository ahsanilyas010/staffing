'use client'
import { startTransition, useEffect } from 'react'
import { useRouter } from 'next/navigation'

// Shown inside the dashboard, with the menu still there, when a page fails.
export default function DashboardError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter()
  useEffect(() => console.error(error), [error])

  // reset() alone shows the same failed result again; refresh() asks the server anew.
  const retry = () => startTransition(() => { router.refresh(); reset() })

  return (
    <div className="card mx-auto max-w-lg p-8 text-center space-y-3" role="alert">
      <h1 className="text-lg font-semibold text-slate-900">This page could not be shown</h1>
      <p className="text-sm text-slate-600">Try again. If it keeps happening, tell your admin.</p>
      {error.digest && <p className="text-xs text-slate-400">Error code: {error.digest}</p>}
      <button onClick={retry} className="btn-primary">Try again</button>
    </div>
  )
}
