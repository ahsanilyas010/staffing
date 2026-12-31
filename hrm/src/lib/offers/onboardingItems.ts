// What a new employee has to send, in the order they see it. A change here
// applies to offers accepted from then on; a started onboarding keeps its list.

export type ItemKind = 'document' | 'contact' | 'signature' | 'acknowledge'

export interface OnboardingItemDefinition {
  key: string
  label: string
  required: boolean
  kind: ItemKind
  hint: string
}

export const ONBOARDING_ITEMS: OnboardingItemDefinition[] = [
  { key: 'cnic_copy', label: 'CNIC copy', required: true, kind: 'document', hint: 'Both sides in one PDF or photo.' },
  { key: 'photo', label: 'Photo', required: true, kind: 'document', hint: 'A recent photo of your face.' },
  {
    key: 'bank_details', label: 'Bank details', required: true, kind: 'document',
    hint: 'A cheque, bank letter or statement that shows your name and IBAN.',
  },
  {
    key: 'emergency_contact', label: 'Emergency contact', required: true, kind: 'contact',
    hint: 'Someone we can call if something happens to you at work.',
  },
  // submit_onboarding_item() in migration 018 knows this key.
  {
    key: 'signed_contract', label: 'Signed contract', required: true, kind: 'signature',
    hint: 'Read the offer letter below, then sign it.',
  },
  {
    key: 'policy_ack', label: 'Policy acknowledgement', required: true, kind: 'acknowledge',
    hint: 'Ask HR for the company policies if you have not received them.',
  },
]

export function itemKind(key: string): ItemKind {
  return ONBOARDING_ITEMS.find((item) => item.key === key)?.kind ?? 'document'
}

export function itemHint(key: string): string {
  return ONBOARDING_ITEMS.find((item) => item.key === key)?.hint ?? ''
}
