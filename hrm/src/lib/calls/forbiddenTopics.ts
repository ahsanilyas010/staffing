// Topics that a screening call must not ask about. A word list cannot catch
// everything: an admin also reads every script before approval, and the phone
// assistant has its own rule against these topics.
//
// The text is compared as words with one space between them, so `sect` does not
// match "sector" and ذات does not match ذاتی.

const TOPICS: { topic: string; patterns: string[] }[] = [
  {
    topic: 'age',
    patterns: [
      // "Which age groups did you teach?" is about the job.
      'age(?! (group|groups|analysis|of))', 'how old (are|r) (you|u)', 'date of birth', 'birth ?(date|day|year)', 'd ?o ?b',
      '(year|when|where) (were|was) (you|u) born', 'year of birth',
      '(are|r) (you|u) (under|over|above|below|younger than|older than) \\d{2}(?! (percent|wpm|words|km|kilometers))',
      '(under|over|above|below|younger than|older than|between) \\d{2}( (and|to) \\d{2})? years?( old| of age)',
      '\\d{2} years? old', '(ap|aap|app|tum|apni|aapni|kitni|k?itni) (ki |kitni )?(umar|umr|umer|omar)',
      '(apki|aapki|tumhari) (umar|umr|umer)', '(umar|umr|umer) (kya|kitni|kia|bata|batain|bataen|bataein|batayein)',
      '(tareekh|tarikh)( e)? (paidaish|pedaish)', '(paida|peda) (hue|huay|huway|hui|huye)',
      // عمر is also a name, so only with a word that makes it a question.
      '(کی|اپنی|کتنی) عمر', 'عمر (کیا|کتنی|بتائیں|بتایئے|کی حد)', 'تاریخ پیدائش', 'سالگرہ', 'پیدا (ہوئے|ہوئی|ہوا)', 'کتنے سال کے',
    ],
  },
  {
    topic: 'religion or sect',
    patterns: [
      'religio\\w*', 'faith', 'sects?', 'sectarian', 'sunni', 'shia', 'shiite', 'shiya', 'ahmadi', 'ahmedi', 'qadiani',
      'deobandi', 'barelvi', 'wahabi', 'muslims?(?! (commercial|town))', 'christians?', 'hindus?', 'sikhs?',
      '(do|are) you (pray|fast|praying|fasting)', 'mazh?a?b(i)?', 'mazhab\\w*', 'madhab', 'firq[ae]h?', 'firk[ae]', 'maslak',
      'mus[a]?lman', 'isai', '(namaz|roza|roze) (parhte|parhti|rakhte|rakhti)', '(aap|ap) ka (deen|aqeeda|aqida)',
      'مذہب', 'مذہبی', 'فرقہ', 'فرقے', 'مسلک', 'شیعہ', 'قادیانی', 'احمدی', 'عیسائی', 'ہندو', 'سکھ', 'مسلمان', 'دیوبندی', 'بریلوی',
      // سنی also means "heard".
      'سنی (ہیں|ہو|یا شیعہ|مسلمان)', 'آپ کا (دین|عقیدہ)', 'نماز (پڑھتے|پڑھتی)',
    ],
  },
  {
    topic: 'caste or ethnicity',
    patterns: [
      'castes?', 'ethnic\\w*', 'tribe', 'tribal', 'clan', 'mother tongue', 'native language', 'your race', 'racial',
      // "Do you speak Punjabi?" is about the job.
      '(are|r) (you|u) (a |an )?(punjabi|pathan|pashtun|pukhtun|sindhi|baloch|balochi|muhajir|mohajir|kashmiri|saraiki|hazara)',
      'zaa+t', '(ap|aap) ki zat', '(apki|aapki) zat', 'zat (kya|kia)', 'birad[a]?ri', 'baradari', 'qaum', 'qoum', 'qaumiyat', 'qabeel[ae]', 'nasal',
      'ذات(?! (کے|سے|پر|میں))', 'برادری', 'قوم', 'قومیت', 'قبیلہ', 'قبیلے', 'نسل', 'مادری زبان',
    ],
  },
  {
    topic: 'marriage',
    patterns: [
      'married', 'unmarried', 'marry', 'marital', 'marriage(?! (hall|halls|event|events|bureau))', 'spouse', 'husband', 'wife',
      'divorced?', 'widow(ed|er)?', 'engaged to', '(are|r) (you|u) (single|engaged)', 'fiancee?',
      // "Shaadi hall" is a workplace.
      'sh[a]+di(?! (hall|halls|event|events))', 'sh[a]+di ?shuda', 'shadishuda', 'shohar', 'shauhar', 'bi[vw]i', 'begum', 'mangni', 'talaq', 'nikah', 'kunwar[ae]',
      'شادی(?! (ہال|ہالز|کی تقریب))', 'شادی شدہ', 'شوہر', 'بیوی', 'منگنی', 'طلاق', 'نکاح', 'کنوارے', 'کنواری', 'ازدواجی',
    ],
  },
  {
    topic: 'children or pregnancy',
    patterns: [
      '(have|has|having|got) (any |your own |young |small |more )*(kids|children|child|baby|babies)(?! (menu|wear|clothes|books))',
      '(how many|your|own|with) (kids|children)', '(who|someone) (looks after|will look after|takes care of) (the|your) (kids|children)',
      'pregnan\\w*', 'maternity', 'family planning', '(start|starting|plan|planning) (a )?family',
      '(kitn[ae]|kitnay|apke|aapke|aap ke|ap ke|aap k|ap k) (bach+[ae]y?|bache|bachy)', 'bach+[ae]y? (hain|hai|hein)',
      'ha+mil[ae]', '(aap|ap) hamla', '(umeed|umid) se (hain|hai|ho)',
      '(کتنے|آپ کے|اپنے) (بچے|بچوں)', 'بچے ہیں', 'حاملہ', '(?<! و )حمل', 'امید سے',
    ],
  },
  {
    topic: 'health or disability',
    patterns: [
      'your (own |general |physical |mental )*health', 'health (problems?|issues?|conditions?|status|history)',
      '(good|bad|poor|mental) health', 'medical (conditions?|history|problems?|issues?)', 'medically (fit|unfit)',
      '(have|had|suffer from|suffering from|any) (any |a |an |serious |chronic )*(illness|illnesses|disease|diseases|sickness|allergy|allergies|diabetes|cancer|hepatitis|epilepsy|asthma|depression)',
      '(are|r) (you|u) (sick|ill|healthy|unwell|disabled)', 'disab\\w*', 'handicap\\w*',
      '(aap|ap|app) ki (sehat|sehet)', '(apki|aapki) (sehat|sehet)', '(sehat|sehet) (kaisi|kesi|ka masla|ke masail|theek|thik)',
      'b[ie]+mar(i|iyan|ian)?', 'm[a]+z[uo]+r(i)?', 'mazoor(i)?',
      'آپ کی صحت', 'صحت (کیسی|ٹھیک|کا مسئلہ|کے مسائل)', 'بیمار', 'بیماری', 'بیماریاں', 'معذور', 'معذوری',
    ],
  },
  {
    topic: 'politics',
    patterns: [
      'politic\\w*', '(who|whom|which party) (did|do|will|would) (you|u) (vote|support)', '(you|u) vote', 'vote for', 'voted',
      '(support|supporter of|vote|like|member of|join) (the )?(pti|pml ?n|ppp|mqm|jui|tlp|ji)',
      's[i]?y[a]+si', 'siasi', 'siyasat', 'siasat', '(kis|kisko|kisay) (ko )?vote', 'vote (kis|dete|dia|diya|dain)',
      'سیاسی', 'سیاست', 'ووٹ',
    ],
  },
  {
    topic: 'a CNIC or passport',
    patterns: [
      'c ?n ?i ?c', 'n ?i ?c ?o ?p', 'cnics', 'passports?', '(national )?(id|identity) cards?', '(national )?(id|identity) (number|no)', 'national id',
      '(shan[a]?kh?ti|shin[a]?kh?ti)( card)?', 'شناختی', 'پاسپورٹ', 'سی این آئی سی',
    ],
  },
  {
    topic: 'bank details',
    patterns: [
      // "Have you reconciled bank accounts?" is about the job.
      'bank (account )?(details?|number|numbers|no|information|info|pin)', '(your|ur|apna|aapna) (own )?bank',
      '(have|got) (a|any|your own) bank account', '(your|ur) account (number|no|details?)', 'account number (kya|bata|batain)', 'iban',
      '(atm|credit|debit|bank) card (number|no|details?|pin)', 'your (atm|credit|debit)', '(your|apna) (jazz ?cash|easy ?paisa)',
      '(aap|ap) ka bank', '(apka|aapka) bank', 'kh?ata number',
      'بینک (اکا[ؤو]نٹ )?(نمبر|تفصیلات|کی تفصیلات)', 'اکا[ؤو]نٹ نمبر', '(اپنا|اپنے|آپ کا|آپ کے) بینک', 'آئی بی اے این',
    ],
  },
]

const COMPILED = TOPICS.map(({ topic, patterns }) => ({
  topic,
  test: new RegExp(` (?:${patterns.join('|')})(?= )`, 'u'),
}))

/** Lower case words with one space between them, and one spelling per Urdu letter. */
function normalize(text: string): string {
  const words = text
    .normalize('NFKC')
    .toLowerCase()
    // Accents, Urdu vowel marks, hidden characters and the stretching mark.
    .normalize('NFD')
    .replace(/(?![\u0653-\u0655])\p{M}|\p{Cf}|\u0640/gu, '')
    .normalize('NFC')
    .replace(/[يى]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[هةۀەۂ]/g, 'ہ')
    // "C.N.I.C" and "c-n-i-c" become "c n i c".
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
  return ` ${words} `
}

/** The first forbidden topic in the text, or null. */
export function findForbiddenTopic(text: string): string | null {
  const words = normalize(text)
  return COMPILED.find(({ test }) => test.test(words))?.topic ?? null
}
