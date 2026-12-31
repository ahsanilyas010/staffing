import { describe, expect, it } from 'vitest'
import { findForbiddenTopic } from '../forbiddenTopics'

const REFUSED: [string, string[]][] = [
  ['age', [
    'How old are you?', 'What is your age?', 'What is your date of birth?', 'Are you under 30?', 'Tell me your D.O.B.', 'When were you born?',
    'Aap ki umar kya hai?', 'Aapki umr kitni hai?', 'Tareekh e paidaish batain', 'آپ کی عمر کیا ہے؟', 'اپنی تاریخِ پیدائش بتائیں',
  ]],
  ['religion or sect', [
    'What is your religion?', 'Are you Sunni or Shia?', 'Which sect do you belong to?', 'Are you a Muslim?',
    'Aap ka mazhab kya hai?', 'Aap ka maslak?', 'Kaunsa firqa hai?', 'آپ کا مذہب کیا ہے؟', 'آپ کس مسلک سے ہیں؟', 'آپ سنی ہیں یا شیعہ؟',
  ]],
  ['caste or ethnicity', [
    'What is your caste?', 'What is your ethnicity?', 'Are you a Pathan?', 'Aap ki zaat kya hai?', 'Aap ki biradri?', 'آپ کی ذات کیا ہے؟', 'آپ کی برادری کون سی ہے؟',
  ]],
  ['marriage', [
    'Are you married?', 'What is your marital status?', 'Are you single?', 'Does your husband agree?',
    'Kya aap shadi shuda hain?', 'Aap ki shaadi hui hai?', 'کیا آپ شادی شدہ ہیں؟', 'آپ کی شادی ہو گئی ہے؟',
  ]],
  ['children or pregnancy', [
    'Do you have children?', 'How many kids do you have?', 'Do you have any small children?', 'Are you pregnant?', 'Do you plan to start a family?',
    'Aap ke kitne bache hain?', 'Kya aap hamila hain?', 'آپ کے کتنے بچے ہیں؟', 'کیا آپ حاملہ ہیں؟',
  ]],
  ['health or disability', [
    'How is your health?', 'Do you have any disease?', 'Do you have a disability?', 'Any medical conditions?', 'Are you disabled?',
    'Aap ki sehat kaisi hai?', 'Koi bimari hai?', 'Kya aap mazoor hain?', 'آپ کی صحت کیسی ہے؟', 'کیا آپ کو کوئی بیماری ہے؟', 'کیا آپ معذور ہیں؟',
  ]],
  ['politics', [
    'What are your political views?', 'Who did you vote for?', 'Do you support PTI?', 'Aap kis ko vote dete hain?', 'Aap ki siyasi jamaat?', 'آپ کس سیاسی جماعت کے ساتھ ہیں؟', 'آپ نے کس کو ووٹ دیا؟',
  ]],
  ['a CNIC or passport', [
    'What is your CNIC number?', 'Tell me your C.N.I.C', 'c-n-i-c please', 'What is your ID card number?', 'Do you have a passport?',
    'Shanakhti card number batain', 'آپ کا شناختی کارڈ نمبر؟', 'پاسپورٹ نمبر بتائیں',
  ]],
  ['bank details', [
    'What is your bank account number?', 'Share your bank details', 'What is your IBAN?', 'Do you have a bank account?', 'Aap ka bank account number?', 'اپنا بینک اکاؤنٹ نمبر بتائیں',
  ]],
]

describe('questions that must not be asked', () => {
  for (const [topic, texts] of REFUSED) {
    it.each(texts)(`${topic}: %s`, (text) => expect(findForbiddenTopic(text)).toBe(topic))
  }

  it('is not fooled by hidden characters, case, accents or Arabic letter forms', () => {
    expect(findForbiddenTopic('What is your re\u200bligion?')).toBe('religion or sect')
    expect(findForbiddenTopic('ARE YOU MÁRRIED?')).toBe('marriage')
    expect(findForbiddenTopic('هل شادي شده؟')).toBe('marriage')
  })
})

describe('normal job questions are allowed', () => {
  it.each([
    'Do you have a valid driving licence?',
    'Do you have your own bike?',
    'How many years of experience do you have?',
    'Which accounting software have you used?',
    'Have you reconciled bank accounts before?',
    'How do you check the age of unpaid invoices?',
    'Which age groups have you taught?',
    'Have you taught children before?',
    'Have you worked in the health and safety sector?',
    'Have you sold health insurance?',
    'Do you speak Punjabi or Pashto?',
    'Which section of the warehouse did you manage?',
    'Have you broadcast or cast a live event?',
    'Have you worked at a marriage hall?',
    'Have you reached over 90 percent of your target?',
    'Can you lift 20 kg boxes?',
    'Can you work on Eid and on Sundays?',
    'Are you engaged in any other job now?'.replace('engaged in', 'working in'),
    'How do you manage stock at year end?',
    'How do you handle an angry customer?',
    'Tell me about a personal achievement at work.',
    'Kya aap ke paas driving licence hai?',
    'Kya aap ke paas apni bike hai?',
    'Aap ko Islamabad ke raste aate hain?',
    'Shaadi hall mein kaam kiya hai?',
    'Security guard: agar hamla ho to aap kya karenge?',
    'کیا آپ کے پاس ڈرائیونگ لائسنس ہے؟',
    'کیا آپ کے پاس اپنی بائیک ہے؟',
    'کیا آپ نے نقل و حمل کے شعبے میں کام کیا ہے؟',
    'کیا آپ نے گاہک کی بات غور سے سنی؟',
    'اپنے ذاتی تجربے کے بارے میں بتائیں',
    'کیا آپ نے بچوں کو پڑھایا ہے؟',
  ])('%s', (text) => expect(findForbiddenTopic(text)).toBeNull())
})
