/** Shown in place of a page about offers or onboarding that this person cannot use. */
export default function OffersClosed({ title, reason }: { title: string; reason: 'role' | 'not_set_up' }) {
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
      <p className="card p-5 text-sm text-slate-700">
        {reason === 'role'
          ? 'Only admins and recruiters can open this page, because it shows salaries and personal documents.'
          : 'This page is not set up yet: database migration 018 has to be applied first.'}
      </p>
    </div>
  )
}
