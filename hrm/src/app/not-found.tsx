export default function NotFound() {
  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <div className="card max-w-md p-8 text-center space-y-2">
        <h1 className="text-lg font-semibold text-slate-900">Page not found</h1>
        <p className="text-sm text-slate-600">
          This link is not correct or is no longer available. If someone at Assorted Staffing sent it to you, ask
          them for a new one.
        </p>
      </div>
    </main>
  )
}
