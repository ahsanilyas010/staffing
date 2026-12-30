import { createClient } from '@/lib/supabase/server'
import { fetchAllRows } from '@/lib/supabase/fetchAll'
import ClientsList, { type Client, type ClientLogin } from '@/components/ClientsList'
import { canWrite } from '@/lib/clientRequirements'
import type { HrUserRole } from '@/lib/supabase/types'

export const revalidate = 0

export default async function ClientsPage() {
  const supabase = createClient()

  const [{ data: clients, error }, { data: logins }, { data: role }] = await Promise.all([
    fetchAllRows<Client>((from, to) =>
      supabase
        .from('clients')
        .select('id, name, payroll_model, contacts')
        .order('created_at', { ascending: false })
        .order('id')
        .range(from, to)
    ),
    // Portal logins come with migration 013. Before it is applied this query
    // fails, logins is null, and the list simply leaves that column out.
    fetchAllRows<ClientLogin>((from, to) =>
      supabase
        .from('client_users')
        .select('id, client_id, email, created_at')
        .order('created_at')
        .order('id')
        .range(from, to)
    ),
    supabase.rpc('hr_role'),
  ])

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Clients</h1>
        <p className="text-slate-500 text-sm mt-0.5">
          Staff augmentation client accounts — new leads from the website are in{' '}
          <a href="/requirements" className="text-brand-600 hover:underline">Client Requirements</a>, convert one from there.
        </p>
      </div>
      {error && (
        <p className="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2" role="alert">
          Could not load clients: {error.message}
        </p>
      )}
      <ClientsList clients={clients ?? []} logins={logins} editable={canWrite((role as HrUserRole | null) ?? null)} />
    </div>
  )
}
