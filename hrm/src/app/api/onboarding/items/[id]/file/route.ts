import { NextRequest } from 'next/server'
import { requireHrAccess } from '@/lib/auth/guards'
import { openFileForHr, refuse } from '@/lib/offers/offerServer'
import { createServiceClient } from '@/lib/supabase/service'
import { isUuid } from '@/lib/uploads'

export async function GET(_request: NextRequest, props: { params: Promise<{ id: string }> }) {
  const access = await requireHrAccess('offers')
  if (!access.ok) return access.response
  const { id } = await props.params
  if (!isUuid(id)) return refuse(404, 'File not found')

  const supabase = createServiceClient()
  const { data: item } = await supabase.from('onboarding_items').select('id, file_path').eq('id', id).maybeSingle()
  if (!item?.file_path) return refuse(404, 'File not found')
  return openFileForHr(supabase, { bucket: 'onboarding', path: item.file_path, itemId: item.id, userId: access.user.id })
}
