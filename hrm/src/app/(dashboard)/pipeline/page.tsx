import Link from 'next/link'
import { createClient } from '@/lib/supabase/server'
import { fetchAllRows } from '@/lib/supabase/fetchAll'
import PipelineBoard from '@/components/PipelineBoard'
import LoadError from '@/components/LoadError'
import { orLikeValue } from '@/lib/filters'
import type { Candidate, PipelineStage } from '@/lib/supabase/types'

export const revalidate = 0

export default async function PipelinePage(
  props: {
    searchParams: Promise<{ q?: string }>
  }
) {
  const searchParams = await props.searchParams
  const supabase = createClient()
  const q = searchParams.q?.trim() || ''

  const candidatesPage = (from: number, to: number) => {
    let query = supabase
      .from('candidates')
      .select('*, stage:pipeline_stages(*), assignee:hr_users(id,full_name,email)')
      .order('last_activity_at', { ascending: false })
      .order('id')

    if (q) {
      const v = orLikeValue(q)
      // One box covers name, email, and role (partial match either way)
      query = query.or(
        `first_name.ilike.${v},last_name.ilike.${v},email.ilike.${v},preferred_role.ilike.${v}`
      )
    }
    return query.range(from, to)
  }

  const [{ data: stages, error: stagesError }, { data: candidates, error: candidatesError }] = await Promise.all([
    supabase
      .from('pipeline_stages')
      .select('*')
      .order('order_index'),
    fetchAllRows<Candidate>(candidatesPage),
  ])

  // The board leaves these two columns out, so say how many people are in them.
  const total = candidates?.length ?? 0
  const closed = (stages ?? [])
    .filter(s => s.stage_type === 'hired' || s.stage_type === 'rejected')
    .map(s => ({ name: s.name, count: (candidates ?? []).filter(c => c.stage_id === s.id).length }))
    .filter(s => s.count > 0)

  return (
    // Fills the window below the layout's padding (p-6 / lg:p-8), so the page
    // itself does not scroll and each stage column scrolls on its own.
    <div className="flex flex-col gap-4 min-h-[28rem] h-[calc(100vh-3rem)] lg:h-[calc(100vh-4rem)]">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Pipeline</h1>
          <p className="text-slate-500 text-sm mt-0.5">
            {total} {q ? 'matching' : 'in total'}
            {closed.length > 0 && ` (${closed.map(s => `${s.count} ${s.name}`).join(', ')}, not on the board)`}
          </p>
        </div>
        <form className="flex items-center gap-2">
          <input
            name="q"
            defaultValue={q}
            placeholder="Search by name, email, or role"
            aria-label="Search by name, email, or role"
            className="input w-64"
            autoComplete="off"
          />
          <button type="submit" className="btn-primary">Search</button>
          {q && <Link href="/pipeline" className="btn-ghost">Clear</Link>}
        </form>
      </div>
      {(stagesError || candidatesError) && <LoadError what="the pipeline" />}
      <PipelineBoard
        stages={(stages ?? []) as PipelineStage[]}
        candidates={candidates ?? []}
      />
    </div>
  )
}
