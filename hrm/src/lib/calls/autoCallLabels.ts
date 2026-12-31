// What HR reads about automatic calls. No server code in here: the page and the
// browser both use it.

import type { AutoCallStopReason } from './autoCallChecks'
import type { CallRoleTrack } from './callScripts'

export type AutoCallRequestStatus =
  | 'reserved' | 'link_sent' | 'confirmed' | 'calling' | 'done' | 'stopped' | 'expired'

/** Never the link or its hash. */
export const AUTO_CALL_REQUEST_COLUMNS =
  'id, candidate_id, status, role_track, attempts, stop_reason, created_at, updated_at, candidates(first_name, last_name)'

export interface AutoCallRequestItem {
  id: string
  candidate_id: string
  status: AutoCallRequestStatus
  role_track: CallRoleTrack | null
  /** Name and version of the job script they chose. */
  script_label?: string | null
  attempts: number
  stop_reason: string | null
  created_at: string
  updated_at: string
  candidates: { first_name: string; last_name: string } | null
}

export interface AutoCallsState {
  /** Why the feature cannot be used at all, or null. */
  unavailable: string | null
  enabled: boolean
  since: string | null
  dailyCap: number
  /** Names of missing settings. */
  missing: string[]
  isLiveSite: boolean
  requests: AutoCallRequestItem[]
}

export const AUTO_CALL_STATUS: Record<AutoCallRequestStatus, string> = {
  reserved: 'Sending the link',
  link_sent: 'Link sent, no answer yet',
  confirmed: 'Agreed, waiting for the call',
  calling: 'Calling, or waiting for the result',
  done: 'Call done',
  stopped: 'Stopped',
  expired: 'Time ran out',
}

const STOP_REASON: Record<AutoCallStopReason | 'failed' | 'no_answer', string> = {
  candidate_missing: 'The candidate was removed',
  applied_before_switch_on: 'Applied before automatic calls were last switched on',
  application_closed: 'The application is closed',
  not_mobile: 'Not a Pakistani mobile number',
  number_changed: 'The phone number changed after the link was sent',
  opted_out: 'Asked not to be contacted',
  declined: 'Said no on a call',
  weekly_limit: 'This number was already called 3 times in 7 days',
  script_unavailable: 'The call script was changed or switched off after they agreed',
  start_unconfirmed: 'We could not confirm that the call started',
  link_not_sent: 'The link could not be sent',
  link_not_delivered: 'The link was not delivered',
  failed: 'The call failed',
  no_answer: 'Did not answer twice',
}

export function stopReasonLabel(reason: string | null): string | null {
  return reason ? (STOP_REASON[reason as keyof typeof STOP_REASON] ?? reason) : null
}
