import { NextRequest } from 'next/server'
import { downloadOfferPdf, INVALID_LINK, loadOfferByToken, pdfResponse, refuse } from '@/lib/offers/offerServer'
import { createServiceClient } from '@/lib/supabase/service'

export async function GET(_request: NextRequest, props: { params: Promise<{ token: string }> }) {
  const { token } = await props.params
  const supabase = createServiceClient()
  const offer = await loadOfferByToken(supabase, token)
  if (!offer) return refuse(404, INVALID_LINK)
  const pdf = await downloadOfferPdf(supabase, offer.pdf_path)
  return pdf ? pdfResponse(pdf.bytes) : refuse(500, 'The letter could not be opened. Please try again.')
}
