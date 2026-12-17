// Shared by the Clients, Requisitions and Placements screens and their routes.
// Values must match the CHECK constraints in migration 012_clients.sql.

export const SUBMISSION_STATUSES = [
  'submitted', 'client_approved', 'client_rejected', 'interview_requested', 'placed',
] as const
export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number]

// What the client can answer about a candidate put forward to them. HR records
// it today; 'placed' is only ever set by place_candidate().
export const CLIENT_ANSWERS = ['client_approved', 'interview_requested', 'client_rejected'] as const
export type ClientAnswer = (typeof CLIENT_ANSWERS)[number]

export function isClientAnswer(value: unknown): value is ClientAnswer {
  return typeof value === 'string' && (CLIENT_ANSWERS as readonly string[]).includes(value)
}

export const SUBMISSION_LABEL: Record<SubmissionStatus, { label: string; className: string }> = {
  submitted:           { label: 'Waiting for client',  className: 'bg-slate-100 text-slate-600' },
  client_approved:     { label: 'Client approved',     className: 'bg-emerald-50 text-emerald-700' },
  interview_requested: { label: 'Interview requested', className: 'bg-indigo-50 text-indigo-700' },
  client_rejected:     { label: 'Client passed',       className: 'bg-red-50 text-red-600' },
  placed:              { label: 'Placed',              className: 'bg-blue-50 text-blue-700' },
}

// 'filled' is set by place_candidate() when the headcount is reached.
export const REQUISITION_STATUSES = ['open', 'on_hold', 'filled', 'cancelled'] as const
export type RequisitionStatus = (typeof REQUISITION_STATUSES)[number]
export const REQUISITION_STATUSES_HR_CAN_SET = ['open', 'on_hold', 'cancelled'] as const

export function isRequisitionStatusHrCanSet(value: unknown): value is (typeof REQUISITION_STATUSES_HR_CAN_SET)[number] {
  return typeof value === 'string' && (REQUISITION_STATUSES_HR_CAN_SET as readonly string[]).includes(value)
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value)
}

// A calendar date as an <input type="date"> sends it.
export function isIsoDate(value: unknown): value is string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value))
}

// A number field from a form: empty means "not given", anything else must be
// a real number that is not negative.
export function optionalAmount(value: unknown): { ok: true; value: number | null } | { ok: false } {
  if (value === null || value === undefined || value === '') return { ok: true, value: null }
  const n = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(n) || n < 0) return { ok: false }
  return { ok: true, value: n }
}

// The HTTP status for an error raised by the database (functions in
// migration 012 and the table constraints).
export function dbErrorStatus(error: { code?: string }): number {
  switch (error.code) {
    case '42501': return 403 // not allowed for this role
    case 'P0002': return 404 // not found
    case '23505': return 409 // already there
    default:      return 400
  }
}
