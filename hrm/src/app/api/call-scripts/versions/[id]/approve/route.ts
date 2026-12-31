import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { checkScriptContent } from '@/lib/calls/callScripts'
import { loadScriptVersion } from '@/lib/calls/callScriptServer'
import { createServiceClient } from '@/lib/supabase/service'

const ApproveSchema = z.strictObject({
  /** `updated_at` of the draft in the preview, so nobody approves text they did not read. */
  seenAt: z.string().max(40),
  checked: z.literal(true),
})

const REFUSED: Record<string, [number, string]> = {
  not_allowed: [403, 'Only an admin can approve a script.'],
  not_found: [404, 'This version does not exist any more. Reload the page.'],
  not_draft: [409, 'This version is no longer a draft. Reload the page.'],
  changed: [409, 'The draft changed after you opened it. Reload the page and read it again.'],
}

export async function POST(request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const auth = await requireHrAccess('admin')
  if (!auth.ok) return auth.response

  const { id } = await props.params
  const parsed = ApproveSchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success || !z.string().uuid().safeParse(id).success) {
    return NextResponse.json({ error: 'Read the preview and tick the box first.' }, { status: 400 })
  }

  try {
    const supabase = createServiceClient()
    const version = await loadScriptVersion(supabase, id)
    if (!version) return NextResponse.json({ error: REFUSED.not_found[1] }, { status: 404 })
    // The word list may have grown since the draft was saved.
    const content = checkScriptContent(version)
    if (!content.ok) return NextResponse.json({ error: content.error }, { status: 400 })

    const { data, error } = await supabase.rpc('approve_call_script_version', {
      p_version_id: id,
      p_user: auth.user.id,
      p_seen_at: parsed.data.seenAt,
    })
    if (error) throw new Error(error.code)
    if (data === 'approved') return NextResponse.json({ ok: true })
    const [status, message] = REFUSED[data as string] ?? [500, 'Could not approve the script. Please try again.']
    return NextResponse.json({ error: message }, { status })
  } catch (err) {
    console.error('[call-scripts] Could not approve', err instanceof Error ? err.message : 'failed')
    return NextResponse.json({ error: 'Could not approve the script. Please try again.' }, { status: 500 })
  }
}
