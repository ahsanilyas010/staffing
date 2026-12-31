import { isLiveSite, NOT_LIVE_CANDIDATE } from '@/lib/offers/liveSite'
import { INVALID_LINK } from '@/lib/offers/offerServer'

/** The same words for every link that does not work, so that nobody learns why. */
export default function InvalidLink() {
  return <p className="mt-4 text-slate-700">{isLiveSite() ? INVALID_LINK : NOT_LIVE_CANDIDATE}</p>
}
