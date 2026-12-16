import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizePhone } from '@/lib/phone'

/**
 * Ids of the candidates who own a phone number, however the number was typed
 * when it was saved. Matches on candidates.phone_e164 (migration 010). Until
 * that migration is applied the column does not exist, so it falls back to
 * comparing the stored text.
 */
export async function findCandidateIdsByPhone(supabase: SupabaseClient, raw: unknown): Promise<string[]> {
  if (typeof raw !== 'string') return []
  const e164 = normalizePhone(raw)
  if (!e164) return []

  const byColumn = await supabase.from('candidates').select('id').eq('phone_e164', e164)
  if (!byColumn.error) return (byColumn.data ?? []).map((row) => row.id as string)

  const byText = await supabase.from('candidates').select('id').in('phone', [e164, raw.trim()])
  return (byText.data ?? []).map((row) => row.id as string)
}
