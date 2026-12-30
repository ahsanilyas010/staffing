import Link from 'next/link'

export default function DashboardNotFound() {
  return (
    <div className="card mx-auto max-w-lg p-8 text-center space-y-3">
      <h1 className="text-lg font-semibold text-slate-900">Not found</h1>
      <p className="text-sm text-slate-600">This record does not exist or was removed.</p>
      <Link href="/pipeline" className="btn-primary">Go to the pipeline</Link>
    </div>
  )
}
