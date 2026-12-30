import { NextResponse } from 'next/server'
import { GENERAL_APPLY_URL } from '@/lib/appUrl'

// There is no general form here, so /apply opens the one on the website.
export function GET() {
  return NextResponse.redirect(GENERAL_APPLY_URL)
}
