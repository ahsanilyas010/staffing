// Rotating voice screening question sets, bilingual (English + Urdu) instructions,
// consent wording, product cards, read-aloud passages, and customer/objection scripts.
//
// Bucket clip paths follow: `prompts/<questionSetVersion>/<taskKey>.mp3`
// Pre-recorded audio clips in the private `screening-audio` bucket are REQUIRED
// before piloting so every candidate hears the exact same audio across Android
// and iPhone (no uneven browser text-to-speech fallback).

export const CONSENT_VERSION = 'voice-consent-v2'
export const RETENTION_DAYS_DEFAULT = 180
/** Links last up to 30 days, so a shorter period could delete a screening still in progress. */
export const RETENTION_DAYS_MIN = 30

export const VOICE_TASK_KEYS = [
  'intro',
  'read_aloud',
  'open_question',
  'listening',
  'sales_pitch',
  'objection',
  'practical_facts',
] as const

/** An AI phone call is one recording, stored and scored under this key. */
export const PHONE_TASK_KEY = 'phone_call'
/** Marks a session that came from a phone call, not from a browser link. */
export const PHONE_QUESTION_SET_VERSION = 'phone-v1'

/** What a recording can belong to: one of the browser tasks, or a phone call. */
export type VoiceTaskKey = (typeof VOICE_TASK_KEYS)[number] | typeof PHONE_TASK_KEY

export interface ProductCard {
  name: string
  tagline: string
  audience: string
  price: string
  highlights: string[]
}

export interface VoiceTaskDefinition {
  key: VoiceTaskKey
  order: number
  scored: boolean
  titleEn: string
  titleUr: string
  instructionsEn: string
  instructionsUr: string
  promptEn: string
  promptUr: string
  thinkingSeconds: number
  maxDurationSeconds: number
  /** If true, the prompt text stays hidden until recording starts. */
  hidePromptUntilRecording?: boolean
  /** Read-aloud baseline passage shown during recording. */
  readAloudPassage?: string
  /** Product card shown for `previewSeconds`, then hidden while recording. */
  productCard?: ProductCard
  previewSeconds?: number
  /** Customer clip for `listening` and `objection` tasks (played once). */
  audioClip?: {
    /** Served from `public/`. Under /screen, so it opens without a login. */
    src: string
    speakerLabel: string
    script: string
    durationApproxSeconds: number
    /** Never reveal transcript text to candidate when true (listening test). */
    hideScriptFromCandidate: boolean
  }
}

export interface VoiceQuestionSet {
  version: string
  label: string
  tasks: VoiceTaskDefinition[]
}

export const CONSENT_COPY = {
  version: CONSENT_VERSION,
  en: {
    heading: 'Voice Screening Consent',
    intro:
      'Welcome to Assorted Staffing. This short voice screening takes about 10 minutes and helps our HR team hear how you communicate in English.',
    bullets: [
      'Your microphone audio for 7 short spoken tasks will be recorded and securely stored by Assorted Staffing.',
      'An AI assistant helps our HR team transcribe and score communication criteria, but a real HR person reviews every screening and makes every hiring decision.',
      'Please speak naturally in English — do not read prepared scripts (except for the read-aloud step) and complete this alone in a quiet spot.',
      `If you are not hired, your recordings are kept for up to ${RETENTION_DAYS_DEFAULT} days and then deleted. You may ask HR at any time to withdraw your screening and delete your recordings.`,
    ],
    checkboxLabel: 'I understand and agree to record my voice responses for recruitment review.',
    startButton: 'Agree & Continue to Mic Check',
  },
  ur: {
    heading: 'وائس اسکریننگ کی رضامندی',
    intro:
      'Assorted Staffing میں خوش آمدید۔ یہ مختصر وائس اسکریننگ تقریباً 10 منٹ کی ہے اور ہماری HR ٹیم کو آپ کی انگریزی بول چال سمجھنے میں مدد دیتی ہے۔',
    bullets: [
      'آپ کے مائیکروفون سے 7 مختصر سوالات کے جوابات ریکارڈ کیے جائیں گے اور Assorted Staffing کے محفوظ سسٹم میں رکھے جائیں گے۔',
      'ایک AI اسسٹنٹ HR ٹیم کی مدد کے لیے آواز کا جائزہ لیتا ہے، لیکن ہر فیصلہ ایک حقیقی HR نمائندہ خود سن کر کرتا ہے۔ AI کسی کو مسترد نہیں کرتا۔',
      'براہ کرم انگریزی میں فطری انداز سے بولیں — لکھا ہوا اسکرپٹ نہ پڑھیں (سوائے Read Aloud مرحلے کے) اور کسی پرسکون جگہ اکیلے مکمل کریں۔',
      `اگر آپ کا انتخاب نہیں ہوتا تو آپ کی ریکارڈنگز زیادہ سے زیادہ ${RETENTION_DAYS_DEFAULT} دن تک محفوظ رکھی جائیں گی اور پھر حذف کر دی جائیں گی۔ آپ کسی بھی وقت HR سے اپنی اسکریننگ واپس لینے اور ریکارڈنگز حذف کرنے کی درخواست کر سکتے ہیں۔`,
    ],
    checkboxLabel: 'میں سمجھتا/سمجھتی ہوں اور بھرتی کے جائزے کے لیے اپنی آواز ریکارڈ کروانے پر رضامند ہوں۔',
    startButton: 'رضامندی دیں اور مائیک چیک پر جائیں',
  },
} as const

export const PRACTICE_TASK = {
  titleEn: 'Practice Question (Not Scored)',
  titleUr: 'مشق کا سوال (اس کے نمبر نہیں ہوں گے)',
  instructionsEn:
    'Try a quick warm-up recording to get comfortable with the timer. This answer is not uploaded or scored, and you can retry it as many times as you like.',
  instructionsUr:
    'ٹائمر اور ریکارڈنگ کا اندازہ لگانے کے لیے یہ مشقی سوال آزمائیں۔ یہ جواب اپ لوڈ یا اسکور نہیں ہوگا اور آپ جتنی بار چاہیں دہرا سکتے ہیں۔',
  promptEn: 'What is your favourite meal or drink after a long day, and why?',
  promptUr: 'ایک مصروف دن کے بعد آپ کا پسندیدہ کھانا یا مشروب کیا ہے، اور کیوں؟',
  maxDurationSeconds: 30,
} as const

function buildCommonIntro(setSuffix: string): VoiceTaskDefinition {
  const prompts: Record<string, { en: string; ur: string }> = {
    a: {
      en: 'Please introduce yourself in English. Tell us about your background, your strongest communication skill, and why you want to work in an international BPO role.',
      ur: 'انگریزی میں اپنا تعارف کروائیں۔ اپنے پس منظر، اپنی بہترین بات چیت کی صلاحیت، اور انٹرنیشنل BPO رول میں دلچسپی کے بارے میں بتائیں۔',
    },
    b: {
      en: 'Tell us about yourself in English — what you have been doing over the past year, what kind of work energises you, and what makes you reliable on a team.',
      ur: 'انگریزی میں اپنے بارے میں بتائیں — گزشتہ سال آپ کیا کرتے رہے، کس طرح کا کام آپ کو پسند ہے، اور ٹیم میں آپ پر کیوں بھروسہ کیا جا سکتا ہے۔',
    },
    c: {
      en: 'Introduce yourself in English. Share your education or work experience so far, and describe the kind of customers or conversations you enjoy most.',
      ur: 'انگریزی میں اپنا تعارف کروائیں۔ اپنی تعلیم یا تجربے کے بارے میں بتائیں اور کس طرح کے کسٹمرز سے بات کرنا آپ کو پسند ہے۔',
    },
  }
  const p = prompts[setSuffix] ?? prompts.a
  return {
    key: 'intro',
    order: 1,
    scored: true,
    titleEn: 'Task 1 of 7 — Introduction',
    titleUr: 'سوال 1 از 7 — تعارف',
    instructionsEn: 'You have 10 seconds to prepare, then up to 60 seconds to speak. One take only.',
    instructionsUr: 'تیاری کے لیے 10 سیکنڈ، پھر بولنے کے لیے زیادہ سے زیادہ 60 سیکنڈ۔ صرف ایک موقع ملے گا۔',
    promptEn: p.en,
    promptUr: p.ur,
    thinkingSeconds: 10,
    maxDurationSeconds: 60,
  }
}

function buildPracticalFacts(): VoiceTaskDefinition {
  return {
    key: 'practical_facts',
    order: 7,
    scored: false,
    titleEn: 'Task 7 of 7 — Practical Details (Not Scored)',
    titleUr: 'سوال 7 از 7 — عملی تفصیلات (اسکور نہیں ہوگا)',
    instructionsEn:
      'These three facts are recorded for HR only and are not part of your communication score. Answer clearly in English.',
    instructionsUr:
      'یہ تین معلومات صرف HR کے لیے ہیں اور آپ کے اسکور میں شامل نہیں ہوتیں۔ انگریزی میں واضح جواب دیں۔',
    promptEn:
      'Please state: (1) whether you can work night shifts onsite, (2) the earliest date you could start, and (3) your expected monthly salary in PKR.',
    promptUr:
      'براہ کرم بتائیں: (1) کیا آپ نائٹ شفٹ آن سائٹ کام کر سکتے ہیں، (2) آپ کب سے جوائن کر سکتے ہیں، اور (3) آپ کی متوقع ماہانہ تنخواہ (PKR) کیا ہے۔',
    thinkingSeconds: 10,
    maxDurationSeconds: 60,
  }
}

export const VOICE_QUESTION_SETS: Record<string, VoiceQuestionSet> = {
  'v1-set-a': {
    version: 'v1-set-a',
    label: 'Set A — Standard International BPO',
    tasks: [
      buildCommonIntro('a'),
      {
        key: 'read_aloud',
        order: 2,
        scored: true,
        titleEn: 'Task 2 of 7 — Read Aloud',
        titleUr: 'سوال 2 از 7 — عبارت پڑھیں',
        instructionsEn:
          'Read the short passage below aloud at your normal, clear speaking pace. One take only.',
        instructionsUr:
          'نیچے دی گئی مختصر عبارت کو اپنے عام اور واضح انداز میں بلند آواز سے پڑھیں۔ صرف ایک موقع۔',
        promptEn: 'Read this customer-service update aloud clearly:',
        promptUr: 'یہ عبارت واضح آواز میں پڑھیں:',
        readAloudPassage:
          'Thank you for calling Horizon Care. Before we update your billing address, I will confirm two security details on your account. Once verified, the change takes effect immediately and a confirmation email arrives within five minutes.',
        thinkingSeconds: 10,
        maxDurationSeconds: 30,
      },
      {
        key: 'open_question',
        order: 3,
        scored: true,
        titleEn: 'Task 3 of 7 — Spontaneous Question',
        titleUr: 'سوال 3 از 7 — فوری سوال',
        instructionsEn:
          'The question will appear the moment recording starts so we can hear your natural, spontaneous thinking. Speak for up to 90 seconds.',
        instructionsUr:
          'ریکارڈنگ شروع ہوتے ہی سوال اسکرین پر آئے گا تاکہ ہم آپ کا فطری جواب سن سکیں۔ 90 سیکنڈ تک بولیں۔',
        promptEn:
          'Tell me about a specific time when something went wrong at work, university, or in a team project, and you had to calm people down or fix the problem. What happened, what did you do first, and what was the result?',
        promptUr:
          'کسی ایسے موقع کے بارے میں بتائیں جب کام، یونیورسٹی یا ٹیم پروجیکٹ میں کوئی مسئلہ پیش آیا اور آپ نے اسے حل کیا۔ کیا ہوا، آپ نے سب سے پہلے کیا کیا، اور نتیجہ کیا نکلا؟',
        thinkingSeconds: 0,
        maxDurationSeconds: 90,
        hidePromptUntilRecording: true,
      },
      {
        key: 'listening',
        order: 4,
        scored: true,
        titleEn: 'Task 4 of 7 — Customer Listening Task',
        titleUr: 'سوال 4 از 7 — کسٹمر کی کال سنیں',
        instructionsEn:
          'Press Play to listen to a 30-second customer call. It plays ONCE. Recording starts immediately after so you can restate the customer’s exact problem and explain how you would help them.',
        instructionsUr:
          'کسٹمر کی 30 سیکنڈ کی کال سننے کے لیے Play دبائیں۔ یہ صرف ایک بار چلے گی۔ اس کے فوراً بعد ریکارڈنگ شروع ہوگی — کسٹمر کا مسئلہ دہرائیں اور بتائیں آپ کیسے مدد کریں گے۔',
        promptEn:
          'First, restate the exact details of the customer’s problem. Then speak directly to the customer as if you are on the call resolving it.',
        promptUr:
          'پہلے کسٹمر کے مسئلے کی درست تفصیلات دہرائیں، پھر ایسے جواب دیں جیسے آپ واقعی کال پر ان کی مدد کر رہے ہوں۔',
        thinkingSeconds: 5,
        maxDurationSeconds: 90,
        audioClip: {
          src: '/screen/clips/v1-set-a/listening.mp3',
          speakerLabel: 'Customer Call (US)',
          durationApproxSeconds: 24,
          hideScriptFromCandidate: true,
          script:
            'Hi, my name is David Miller, order number 4829. I ordered two wireless headsets on Tuesday and paid twenty-five dollars extra for express shipping because I need them for a client workshop this Friday morning. Your tracking page still says label created and nobody answered my email from yesterday. If they will not arrive by Thursday evening, I want the express fee refunded and a replacement sent overnight.',
        },
      },
      {
        key: 'sales_pitch',
        order: 5,
        scored: true,
        titleEn: 'Task 5 of 7 — Product Pitch (From Memory)',
        titleUr: 'سوال 5 از 7 — پروڈکٹ پچ (زبانی)',
        instructionsEn:
          'Study the product card below for 30 seconds. When recording begins, the card will disappear and you will pitch the service naturally in your own words.',
        instructionsUr:
          'پروڈکٹ کارڈ کو 30 سیکنڈ تک غور سے دیکھیں۔ ریکارڈنگ شروع ہوتے ہی کارڈ غائب ہو جائے گا اور آپ اپنے الفاظ میں پچ کریں گے۔',
        promptEn:
          'Pitch this service to a busy small-business owner in the US who just picked up the phone. Keep it conversational and persuasive.',
        promptUr:
          'امریکہ کے ایک مصروف کاروباری مالک کو فون پر یہ سروس پیش کریں۔ گفتگو فطری اور قائل کرنے والی رکھیں۔',
        previewSeconds: 30,
        thinkingSeconds: 30,
        maxDurationSeconds: 60,
        productCard: {
          name: 'ShieldDesk 24/7 IT Helpdesk',
          tagline: 'Always-on remote tech support for growing teams',
          audience: 'Small US businesses (10–50 staff) with no full-time IT department',
          price: '$199/month flat rate — first 14 days free, cancel anytime',
          highlights: [
            'Live engineer answers in under 3 minutes, 24/7',
            'Fixes laptop, email, Wi-Fi, and printer issues remotely',
            'Automatic nightly cloud backups + ransomware monitoring',
            'Replaces hiring a $60,000/year in-house technician',
          ],
        },
      },
      {
        key: 'objection',
        order: 6,
        scored: true,
        titleEn: 'Task 6 of 7 — Handling a Customer Objection',
        titleUr: 'سوال 6 از 7 — کسٹمر کے اعتراض کا جواب',
        instructionsEn:
          'Listen once to the customer’s pushback, then respond right away as you would on a live call.',
        instructionsUr:
          'کسٹمر کا اعتراض ایک بار سنیں اور فوراً لائیو کال کی طرح جواب دیں۔',
        promptEn: 'Respond calmly, acknowledge their concern, and keep the conversation moving forward.',
        promptUr: 'پرسکون رہ کر ان کی بات سمجھیں اور گفتگو کو مثبت انداز میں آگے بڑھائیں۔',
        thinkingSeconds: 5,
        maxDurationSeconds: 60,
        audioClip: {
          src: '/screen/clips/v1-set-a/objection.mp3',
          speakerLabel: 'Prospect (Sarah, Clinic Manager)',
          durationApproxSeconds: 13,
          hideScriptFromCandidate: true,
          script:
            'Look, honestly, $199 a month is too expensive for us right now. We already have a local guy who comes by whenever something breaks, and I really do not have time to switch anything this month.',
        },
      },
      buildPracticalFacts(),
    ],
  },

  'v1-set-b': {
    version: 'v1-set-b',
    label: 'Set B — Alternate Rotation',
    tasks: [
      buildCommonIntro('b'),
      {
        key: 'read_aloud',
        order: 2,
        scored: true,
        titleEn: 'Task 2 of 7 — Read Aloud',
        titleUr: 'سوال 2 از 7 — عبارت پڑھیں',
        instructionsEn:
          'Read the short passage below aloud at your normal, clear speaking pace. One take only.',
        instructionsUr:
          'نیچے دی گئی مختصر عبارت کو اپنے عام اور واضح انداز میں بلند آواز سے پڑھیں۔ صرف ایک موقع۔',
        promptEn: 'Read this appointment reminder aloud clearly:',
        promptUr: 'یہ عبارت واضح آواز میں پڑھیں:',
        readAloudPassage:
          'Good afternoon, this is a courtesy call from Northstar Solar. Your free roof inspection is confirmed for Wednesday at two thirty in the afternoon. If you need to reschedule, simply reply to our text message at least two hours beforehand.',
        thinkingSeconds: 10,
        maxDurationSeconds: 30,
      },
      {
        key: 'open_question',
        order: 3,
        scored: true,
        titleEn: 'Task 3 of 7 — Spontaneous Question',
        titleUr: 'سوال 3 از 7 — فوری سوال',
        instructionsEn:
          'The question will appear the moment recording starts so we can hear your natural, spontaneous thinking. Speak for up to 90 seconds.',
        instructionsUr:
          'ریکارڈنگ شروع ہوتے ہی سوال اسکرین پر آئے گا تاکہ ہم آپ کا فطری جواب سن سکیں۔ 90 سیکنڈ تک بولیں۔',
        promptEn:
          'Describe a time you had to persuade someone who initially disagreed with your idea — a manager, teacher, customer, or family member. What was their hesitation and how did you win them over?',
        promptUr:
          'کسی ایسے موقع کے بارے میں بتائیں جب آپ کو کسی ایسے شخص کو قائل کرنا پڑا جو شروع میں آپ کی بات سے متفق نہیں تھا۔ ان کا کیا اعتراض تھا اور آپ نے انہیں کیسے قائل کیا؟',
        thinkingSeconds: 0,
        maxDurationSeconds: 90,
        hidePromptUntilRecording: true,
      },
      {
        key: 'listening',
        order: 4,
        scored: true,
        titleEn: 'Task 4 of 7 — Customer Listening Task',
        titleUr: 'سوال 4 از 7 — کسٹمر کی کال سنیں',
        instructionsEn:
          'Press Play to listen to a 30-second customer call. It plays ONCE. Recording starts immediately after so you can restate the problem and respond.',
        instructionsUr:
          'کسٹمر کی 30 سیکنڈ کی کال سننے کے لیے Play دبائیں۔ یہ صرف ایک بار چلے گی۔ اس کے بعد مسئلہ دہرائیں اور جواب دیں۔',
        promptEn:
          'First, restate the exact details of the customer’s issue. Then speak directly to the customer as if you are resolving it on the phone.',
        promptUr:
          'پہلے کسٹمر کے مسئلے کی درست تفصیلات دہرائیں، پھر کال کی طرح جواب دیں۔',
        thinkingSeconds: 5,
        maxDurationSeconds: 90,
        audioClip: {
          src: '/screen/clips/v1-set-b/listening.mp3',
          speakerLabel: 'Customer Call (UK)',
          durationApproxSeconds: 20,
          hideScriptFromCandidate: true,
          script:
            'Hello, this is Claire Bennett calling about policy number 7714. I was charged seventy-eight pounds twice on the fourth of this month after updating my debit card in the app. My bank says both payments went through to your company. I need the duplicate seventy-eight pounds refunded today and written confirmation that my monthly plan stays active.',
        },
      },
      {
        key: 'sales_pitch',
        order: 5,
        scored: true,
        titleEn: 'Task 5 of 7 — Product Pitch (From Memory)',
        titleUr: 'سوال 5 از 7 — پروڈکٹ پچ (زبانی)',
        instructionsEn:
          'Study the product card below for 30 seconds. When recording begins, the card will disappear and you will pitch the service naturally in your own words.',
        instructionsUr:
          'پروڈکٹ کارڈ کو 30 سیکنڈ تک دیکھیں۔ ریکارڈنگ شروع ہوتے ہی کارڈ غائب ہو جائے گا اور آپ اپنے الفاظ میں پچ کریں گے۔',
        promptEn:
          'Pitch this service to a dental clinic owner in the UK who loses patients when calls go unanswered.',
        promptUr:
          'برطانیہ کے ایک ڈینٹل کلینک کے مالک کو یہ سروس پیش کریں جن کی کالز مس ہونے کی وجہ سے مریض ضائع ہو جاتے ہیں۔',
        previewSeconds: 30,
        thinkingSeconds: 30,
        maxDurationSeconds: 60,
        productCard: {
          name: 'QuickBook FrontDesk',
          tagline: 'Live receptionist & appointment booking for busy clinics',
          audience: 'Dental and physiotherapy clinics missing 20%+ of incoming calls',
          price: '£249/month — 7-day free trial, zero setup fee',
          highlights: [
            'Trained live agents answer every call in your clinic’s name',
            'Books and reschedules directly inside your calendar software',
            'Sends automated SMS reminders to cut no-shows by 35%',
            'Covers lunch hours, evenings, and Saturday mornings',
          ],
        },
      },
      {
        key: 'objection',
        order: 6,
        scored: true,
        titleEn: 'Task 6 of 7 — Handling a Customer Objection',
        titleUr: 'سوال 6 از 7 — کسٹمر کے اعتراض کا جواب',
        instructionsEn:
          'Listen once to the customer’s pushback, then respond right away as you would on a live call.',
        instructionsUr:
          'کسٹمر کا اعتراض ایک بار سنیں اور فوراً لائیو کال کی طرح جواب دیں۔',
        promptEn: 'Respond calmly, acknowledge their concern, and keep the conversation moving forward.',
        promptUr: 'پرسکون رہ کر ان کی بات سمجھیں اور گفتگو کو مثبت انداز میں آگے بڑھائیں۔',
        thinkingSeconds: 5,
        maxDurationSeconds: 60,
        audioClip: {
          src: '/screen/clips/v1-set-b/objection.mp3',
          speakerLabel: 'Prospect (Dr. Patel, Clinic Owner)',
          durationApproxSeconds: 10,
          hideScriptFromCandidate: true,
          script:
            'I am not interested, thanks. We tried an outside call service two years ago and they kept getting patient names wrong. Just send me an email and I will look at it if I have time.',
        },
      },
      buildPracticalFacts(),
    ],
  },

  'v1-set-c': {
    version: 'v1-set-c',
    label: 'Set C — Second Alternate Rotation',
    tasks: [
      buildCommonIntro('c'),
      {
        key: 'read_aloud',
        order: 2,
        scored: true,
        titleEn: 'Task 2 of 7 — Read Aloud',
        titleUr: 'سوال 2 از 7 — عبارت پڑھیں',
        instructionsEn:
          'Read the short passage below aloud at your normal, clear speaking pace. One take only.',
        instructionsUr:
          'نیچے دی گئی مختصر عبارت کو اپنے عام اور واضح انداز میں بلند آواز سے پڑھیں۔ صرف ایک موقع۔',
        promptEn: 'Read this shipping notice aloud clearly:',
        promptUr: 'یہ عبارت واضح آواز میں پڑھیں:',
        readAloudPassage:
          'Welcome to SwiftLine Logistics. Your parcel left our regional hub at seven forty this morning and is scheduled for delivery before six o’clock tonight. Please have a photo ID ready so our driver can complete the handover safely.',
        thinkingSeconds: 10,
        maxDurationSeconds: 30,
      },
      {
        key: 'open_question',
        order: 3,
        scored: true,
        titleEn: 'Task 3 of 7 — Spontaneous Question',
        titleUr: 'سوال 3 از 7 — فوری سوال',
        instructionsEn:
          'The question will appear the moment recording starts so we can hear your natural, spontaneous thinking. Speak for up to 90 seconds.',
        instructionsUr:
          'ریکارڈنگ شروع ہوتے ہی سوال اسکرین پر آئے گا تاکہ ہم آپ کا فطری جواب سن سکیں۔ 90 سیکنڈ تک بولیں۔',
        promptEn:
          'Imagine you are starting a new job where you have to meet a weekly target, and by Wednesday you are behind schedule. Walk us through what you would actually do over Thursday and Friday to turn the week around.',
        promptUr:
          'فرض کریں آپ نئی ملازمت میں ہفتہ وار ٹارگٹ پر کام کر رہے ہیں اور بدھ تک پیچھے ہیں۔ جمعرات اور جمعہ کو صورتحال بہتر بنانے کے لیے آپ عملی طور پر کیا کریں گے؟',
        thinkingSeconds: 0,
        maxDurationSeconds: 90,
        hidePromptUntilRecording: true,
      },
      {
        key: 'listening',
        order: 4,
        scored: true,
        titleEn: 'Task 4 of 7 — Customer Listening Task',
        titleUr: 'سوال 4 از 7 — کسٹمر کی کال سنیں',
        instructionsEn:
          'Press Play to listen to a 30-second customer call. It plays ONCE. Recording starts immediately after so you can restate the problem and respond.',
        instructionsUr:
          'کسٹمر کی 30 سیکنڈ کی کال سننے کے لیے Play دبائیں۔ یہ صرف ایک بار چلے گی۔ اس کے بعد مسئلہ دہرائیں اور جواب دیں۔',
        promptEn:
          'First, restate the exact details of the customer’s issue. Then speak directly to the customer as if you are helping them live.',
        promptUr:
          'پہلے کسٹمر کے مسئلے کی درست تفصیلات دہرائیں، پھر کال کی طرح جواب دیں۔',
        thinkingSeconds: 5,
        maxDurationSeconds: 90,
        audioClip: {
          src: '/screen/clips/v1-set-c/listening.mp3',
          speakerLabel: 'Customer Call (US)',
          durationApproxSeconds: 21,
          hideScriptFromCandidate: true,
          script:
            'Hey, this is Marcus Reed from Oakridge Plumbing. Our internet router you installed last Monday keeps dropping out for ten minutes every afternoon right around two o’clock, which kicks our credit card machine offline while customers are paying. We have three technicians waiting on dispatch orders. Can someone test the line right now and send a backup router by tomorrow noon?',
        },
      },
      {
        key: 'sales_pitch',
        order: 5,
        scored: true,
        titleEn: 'Task 5 of 7 — Product Pitch (From Memory)',
        titleUr: 'سوال 5 از 7 — پروڈکٹ پچ (زبانی)',
        instructionsEn:
          'Study the product card below for 30 seconds. When recording begins, the card will disappear and you will pitch the service naturally in your own words.',
        instructionsUr:
          'پروڈکٹ کارڈ کو 30 سیکنڈ تک دیکھیں۔ ریکارڈنگ شروع ہوتے ہی کارڈ غائب ہو جائے گا اور آپ اپنے الفاظ میں پچ کریں گے۔',
        promptEn:
          'Pitch this service to an e-commerce store owner in the US who spends hours answering repetitive order emails.',
        promptUr:
          'امریکہ کے ایک آن لائن اسٹور کے مالک کو یہ سروس پیش کریں جو روزانہ کئی گھنٹے کسٹمر ای میلز کا جواب دینے میں گزارتے ہیں۔',
        previewSeconds: 30,
        thinkingSeconds: 30,
        maxDurationSeconds: 60,
        productCard: {
          name: 'CartCare Dedicated Support',
          tagline: 'Trained email & live-chat specialists for online brands',
          audience: 'Shopify and Amazon stores handling 100+ customer tickets a week',
          price: '$890/month for a dedicated part-time specialist — no long-term lock-in',
          highlights: [
            'Replies to order, refund, and sizing questions in under 15 minutes',
            'Recovers abandoned carts with proactive live chat',
            'Weekly summary report of top product complaints',
            'Onboarding complete in 48 hours using your brand voice',
          ],
        },
      },
      {
        key: 'objection',
        order: 6,
        scored: true,
        titleEn: 'Task 6 of 7 — Handling a Customer Objection',
        titleUr: 'سوال 6 از 7 — کسٹمر کے اعتراض کا جواب',
        instructionsEn:
          'Listen once to the customer’s pushback, then respond right away as you would on a live call.',
        instructionsUr:
          'کسٹمر کا اعتراض ایک بار سنیں اور فوراً لائیو کال کی طرح جواب دیں۔',
        promptEn: 'Respond calmly, acknowledge their concern, and keep the conversation moving forward.',
        promptUr: 'پرسکون رہ کر ان کی بات سمجھیں اور گفتگو کو مثبت انداز میں آگے بڑھائیں۔',
        thinkingSeconds: 5,
        maxDurationSeconds: 60,
        audioClip: {
          src: '/screen/clips/v1-set-c/objection.mp3',
          speakerLabel: 'Prospect (Hannah, Store Founder)',
          durationApproxSeconds: 11,
          hideScriptFromCandidate: true,
          script:
            'We are way too small for $890 a month right now, and honestly I am worried an outside team will sound robotic to our customers. Can you just call me back next quarter?',
        },
      },
      buildPracticalFacts(),
    ],
  },
}

export const QUESTION_SET_VERSIONS = Object.keys(VOICE_QUESTION_SETS)

export function getQuestionSet(version: string): VoiceQuestionSet {
  return VOICE_QUESTION_SETS[version] ?? VOICE_QUESTION_SETS['v1-set-a']
}

export function pickNextQuestionSetVersion(seed?: string): string {
  const versions = QUESTION_SET_VERSIONS
  if (!seed) {
    return versions[Math.floor(Math.random() * versions.length)]
  }
  let hash = 0
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0
  }
  return versions[hash % versions.length]
}

export function isValidVoiceTaskKey(value: unknown): value is VoiceTaskKey {
  return typeof value === 'string' && (VOICE_TASK_KEYS as readonly string[]).includes(value)
}

export interface CandidateFacingTask {
  key: VoiceTaskKey
  order: number
  scored: boolean
  titleEn: string
  titleUr: string
  instructionsEn: string
  instructionsUr: string
  promptEn: string
  promptUr: string
  thinkingSeconds: number
  maxDurationSeconds: number
  hidePromptUntilRecording?: boolean
  readAloudPassage?: string
  productCard?: ProductCard
  previewSeconds?: number
  audioClip?: {
    src: string
    speakerLabel: string
    durationApproxSeconds: number
  }
}

export function buildCandidateFacingTasks(set: VoiceQuestionSet): CandidateFacingTask[] {
  return set.tasks.map((task) => ({
    key: task.key,
    order: task.order,
    scored: task.scored,
    titleEn: task.titleEn,
    titleUr: task.titleUr,
    instructionsEn: task.instructionsEn,
    instructionsUr: task.instructionsUr,
    promptEn: task.promptEn,
    promptUr: task.promptUr,
    thinkingSeconds: task.thinkingSeconds,
    maxDurationSeconds: task.maxDurationSeconds,
    hidePromptUntilRecording: task.hidePromptUntilRecording,
    readAloudPassage: task.readAloudPassage,
    productCard: task.productCard,
    previewSeconds: task.previewSeconds,
    audioClip: task.audioClip
      ? {
          src: task.audioClip.src,
          speakerLabel: task.audioClip.speakerLabel,
          durationApproxSeconds: task.audioClip.durationApproxSeconds,
        }
      : undefined,
  }))
}
