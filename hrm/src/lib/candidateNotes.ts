import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * Adds a line to the candidate's notes. The note records something that already
 * happened, so a failure is logged and never undoes it.
 */
export async function addCandidateNote(
  supabase: SupabaseClient,
  params: { candidateId: string; authorId?: string | null; content: string }
): Promise<void> {
  const { error } = await supabase.from('notes').insert({
    candidate_id: params.candidateId,
    author_id: params.authorId ?? null,
    content: params.content,
    note_type: 'general',
  })
  if (error) console.error('[candidate-note] Could not add the note', { error: error.message })
}
