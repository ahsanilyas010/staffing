import { NextRequest } from 'next/server'
import { downloadOfferPdf, INVALID_LINK, loadCaseByToken, pdfResponse, refuse } from '@/lib/offers/offerServer'
import { createServiceClient } from '@/lib/supabase/service'

// The letter that the candidate signs: the same file as in the offer.
export async function GET(_request: NextRequest, props: { params: Promise<{ token: string }> }) {
  const { token } = await props.params
  const supabase = createServiceClient()
  const found = await loadCaseByToken(supabase, token)
  if (!found) return refuse(404, INVALID_LINK)
  const pdf = await downloadOfferPdf(supabase, found.offer.pdf_path)
  return pdf ? pdfResponse(pdf.bytes) : refuse(500, 'The letter could not be opened. Please try again.')
}
