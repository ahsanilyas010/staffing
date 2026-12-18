import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { requireHrAccess } from '@/lib/auth/guards'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'

const UpdateTaskSchema = z.object({
  taskId: z.string().uuid(),
  status: z.enum(['open', 'done', 'dismissed']),
})

export async function GET(request: NextRequest) {
  const auth = await requireHrAccess('read')
  if (!auth.ok) return auth.response

  const statusFilter = request.nextUrl.searchParams.get('status') ?? 'open'

  let query = auth.supabase
    .from('hr_outreach_tasks')
    .select(
      'id, candidate_id, task_type, title, instructions, draft_message, action_url, status, created_at, completed_at, candidates(id, first_name, last_name, phone, email)'
    )
    .eq('company_id', ASSORTED_COMPANY_ID)
    .order('created_at', { ascending: false })
    .limit(100)

  if (statusFilter !== 'all') {
    query = query.eq('status', statusFilter)
  }

  const { data, error } = await query
  if (error) {
    const missingTable = error.code === '42P01' || error.code === 'PGRST205'
    return NextResponse.json(
      {
        error: missingTable
          ? 'The hr_outreach_tasks table does not exist yet — run migration 015_companies_and_outreach.sql first.'
          : 'Could not load HR outreach tasks.',
      },
      { status: missingTable ? 503 : 500 }
    )
  }

  return NextResponse.json({ tasks: data ?? [] })
}

export async function PATCH(request: NextRequest) {
  const auth = await requireHrAccess('write')
  if (!auth.ok) return auth.response

  let body: z.infer<typeof UpdateTaskSchema>
  try {
    body = UpdateTaskSchema.parse(await request.json())
  } catch {
    return NextResponse.json({ error: 'Invalid task update payload' }, { status: 400 })
  }

  const patch =
    body.status === 'open'
      ? { status: 'open', completed_by: null, completed_at: null }
      : {
          status: body.status,
          completed_by: auth.user.id,
          completed_at: new Date().toISOString(),
        }

  const { data, error } = await auth.supabase
    .from('hr_outreach_tasks')
    .update(patch)
    .eq('id', body.taskId)
    .select('id, status, completed_by, completed_at')
    .single()

  if (error || !data) {
    return NextResponse.json({ error: 'Could not update outreach task' }, { status: 500 })
  }

  return NextResponse.json({ ok: true, task: data })
}
