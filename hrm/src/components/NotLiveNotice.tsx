import { isLiveSite, NOT_LIVE_HR } from '@/lib/offers/liveSite'

/** Tells HR on staging why nothing can be changed. Shows nothing on the live site. */
export default function NotLiveNotice() {
  if (isLiveSite()) return null
  return <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{NOT_LIVE_HR}</p>
}
