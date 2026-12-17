'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Globe,
  Headphones,
  Loader2,
  Mic,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  Upload,
  Volume2,
} from 'lucide-react'
import {
  VoiceAnswerRecorder,
  type RecordingResult,
} from '@/lib/screening/browserRecorder'
import { formatSecondsToMmss } from '@/lib/screening/voiceMetrics'
import type {
  CandidateFacingTask,
  CONSENT_COPY,
  PRACTICE_TASK,
  VoiceTaskKey,
} from '@/lib/screening/voiceQuestions'
import { cn } from '@/lib/utils'

interface SessionPayload {
  session: {
    status: string
    roleTrack: 'bpo_sales' | 'bpo_support'
    questionSetVersion: string
    consentedAt: string | null
    expiresAt: string
    submittedAt: string | null
    firstName: string
  }
  consent: typeof CONSENT_COPY
  practiceTask: typeof PRACTICE_TASK
  tasks: CandidateFacingTask[]
  completedTaskKeys: VoiceTaskKey[]
}

type FlowStage =
  | 'loading'
  | 'error'
  | 'consent'
  | 'mic_check'
  | 'practice'
  | 'task'
  | 'submitting'
  | 'done'

type TaskPhase = 'ready' | 'playing_clip' | 'prep' | 'recording' | 'uploading' | 'upload_failed'

export default function VoiceScreeningFlow({ token }: { token: string }) {
  const [lang, setLang] = useState<'en' | 'ur'>('en')
  const [stage, setStage] = useState<FlowStage>('loading')
  const [fatalError, setFatalError] = useState<string | null>(null)
  const [data, setData] = useState<SessionPayload | null>(null)

  // Consent
  const [consentChecked, setConsentChecked] = useState(false)
  const [consentBusy, setConsentBusy] = useState(false)
  const [consentError, setConsentError] = useState<string | null>(null)

  // Microphone stream & level meter
  const streamRef = useRef<MediaStream | null>(null)
  const recorderRef = useRef<VoiceAnswerRecorder | null>(null)
  const [micReady, setMicReady] = useState(false)
  const [micError, setMicError] = useState<string | null>(null)
  const [micLevel, setMicLevel] = useState(0)

  // Mic 3-second test & practice recording
  const [micTestRecording, setMicTestRecording] = useState(false)
  const [micTestAudioUrl, setMicTestAudioUrl] = useState<string | null>(null)
  const [micTestWarnings, setMicTestWarnings] = useState<string[]>([])
  const [practiceRecording, setPracticeRecording] = useState(false)
  const [practiceSecondsLeft, setPracticeSecondsLeft] = useState(30)
  const [practiceAudioUrl, setPracticeAudioUrl] = useState<string | null>(null)

  // Scored tasks state
  const [completedKeys, setCompletedKeys] = useState<VoiceTaskKey[]>([])
  const [currentTaskIdx, setCurrentTaskIdx] = useState(0)
  const [taskPhase, setTaskPhase] = useState<TaskPhase>('ready')
  const [countdown, setCountdown] = useState(0)
  const [clipPlayedOnce, setClipPlayedOnce] = useState(false)
  const [pendingUpload, setPendingUpload] = useState<RecordingResult | null>(null)
  const [taskError, setTaskError] = useState<string | null>(null)

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const clipAudioRef = useRef<HTMLAudioElement | null>(null)

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current)
      timerRef.current = null
    }
  }, [])

  // Load session on mount
  useEffect(() => {
    let active = true
    async function load() {
      try {
        const res = await fetch(`/api/screen/${encodeURIComponent(token)}`, { cache: 'no-store' })
        const json = await res.json().catch(() => ({}))
        if (!active) return
        if (!res.ok) {
          setFatalError(json.error ?? 'This screening link is not available.')
          setStage('error')
          return
        }
        const payload = json as SessionPayload
        setData(payload)
        setCompletedKeys(payload.completedTaskKeys)

        if (payload.session.status === 'submitted' || payload.session.status === 'evaluated') {
          setStage('done')
          return
        }

        if (payload.session.consentedAt) {
          // Find first uncompleted task to resume cleanly
          const nextIdx = payload.tasks.findIndex(
            (t) => !payload.completedTaskKeys.includes(t.key)
          )
          if (nextIdx === -1) {
            // All 7 answers uploaded before disconnect — submit now
            setStage('submitting')
            void submitSession()
            return
          }
          setCurrentTaskIdx(nextIdx)
          // Still confirm microphone access after reload before resuming tasks
          setStage('mic_check')
        } else {
          setStage('consent')
        }
      } catch {
        if (!active) return
        setFatalError('Could not connect to the server. Please check your internet and reload.')
        setStage('error')
      }
    }
    void load()
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  // Clean up mic stream, timers, and speech synthesis on unmount
  useEffect(() => {
    return () => {
      clearTimer()
      recorderRef.current?.abort()
      streamRef.current?.getTracks().forEach((t) => t.stop())
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel()
      }
    }
  }, [clearTimer])

  const ensureMicrophone = useCallback(async (): Promise<MediaStream | null> => {
    if (streamRef.current && streamRef.current.active) {
      setMicReady(true)
      setMicError(null)
      return streamRef.current
    }
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      setMicError(
        lang === 'ur'
          ? 'یہ براؤزر مائیکروفون ریکارڈنگ کو سپورٹ نہیں کرتا۔ براہ کرم Chrome یا Safari استعمال کریں۔'
          : 'This browser does not support microphone recording. Please open this link in Chrome or Safari.'
      )
      return null
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      streamRef.current = stream
      setMicReady(true)
      setMicError(null)
      return stream
    } catch {
      setMicError(
        lang === 'ur'
          ? 'مائیکروفون کی اجازت نہیں ملی۔ براہ کرم براؤزر سیٹنگز میں مائیکروفون کی اجازت دیں اور دوبارہ کوشش کریں۔'
          : 'Microphone permission was denied. Please allow microphone access in your browser settings and try again.'
      )
      return null
    }
  }, [lang])

  async function handleAcceptConsent() {
    if (!consentChecked) return
    setConsentBusy(true)
    setConsentError(null)
    try {
      const res = await fetch(`/api/screen/${encodeURIComponent(token)}/consent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accepted: true }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setConsentError(json.error ?? 'Could not record consent. Please try again.')
        return
      }
      setStage('mic_check')
    } catch {
      setConsentError('Network error. Please check your connection and try again.')
    } finally {
      setConsentBusy(false)
    }
  }

  async function runThreeSecondMicTest() {
    const stream = await ensureMicrophone()
    if (!stream) return
    setMicTestWarnings([])
    if (micTestAudioUrl) {
      URL.revokeObjectURL(micTestAudioUrl)
      setMicTestAudioUrl(null)
    }

    const recorder = new VoiceAnswerRecorder()
    recorderRef.current = recorder
    setMicTestRecording(true)
    recorder.start(stream, (lvl) => setMicLevel(lvl))

    window.setTimeout(async () => {
      try {
        const result = await recorder.stop()
        setMicTestRecording(false)
        setMicLevel(0)
        setMicTestAudioUrl(URL.createObjectURL(result.blob))
        setMicTestWarnings(result.audioWarnings.filter((w) => w !== 'very_short'))
      } catch {
        setMicTestRecording(false)
        setMicLevel(0)
      }
    }, 3200)
  }

  async function startPracticeRecording() {
    const stream = await ensureMicrophone()
    if (!stream) return
    if (practiceAudioUrl) {
      URL.revokeObjectURL(practiceAudioUrl)
      setPracticeAudioUrl(null)
    }
    const recorder = new VoiceAnswerRecorder()
    recorderRef.current = recorder
    setPracticeRecording(true)
    setPracticeSecondsLeft(data?.practiceTask.maxDurationSeconds ?? 30)
    recorder.start(stream, (lvl) => setMicLevel(lvl))

    clearTimer()
    let remaining = data?.practiceTask.maxDurationSeconds ?? 30
    timerRef.current = setInterval(() => {
      remaining -= 1
      setPracticeSecondsLeft(Math.max(0, remaining))
      if (remaining <= 0) {
        void stopPracticeRecording()
      }
    }, 1000)
  }

  async function stopPracticeRecording() {
    clearTimer()
    if (!recorderRef.current) return
    try {
      const res = await recorderRef.current.stop()
      setPracticeAudioUrl(URL.createObjectURL(res.blob))
    } catch {
      // ignore
    } finally {
      setPracticeRecording(false)
      setMicLevel(0)
    }
  }

  const currentTask = data?.tasks[currentTaskIdx] ?? null

  const submitSession = useCallback(async () => {
    setStage('submitting')
    setTaskError(null)
    try {
      const res = await fetch(`/api/screen/${encodeURIComponent(token)}/submit`, {
        method: 'POST',
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setTaskError(json.error ?? 'Could not submit your screening. Please retry.')
        setStage('task')
        return
      }
      streamRef.current?.getTracks().forEach((t) => t.stop())
      setStage('done')
    } catch {
      setTaskError('Network error while submitting. Your answers are safely saved — tap Retry Submit.')
      setStage('task')
    }
  }, [token])

  const uploadRecording = useCallback(
    async (task: CandidateFacingTask, recording: RecordingResult) => {
      setTaskPhase('uploading')
      setTaskError(null)
      setPendingUpload(recording)

      try {
        // 1. Mint one-time signed upload URL from our server
        const urlRes = await fetch(`/api/screen/${encodeURIComponent(token)}/upload-url`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ taskKey: task.key, ext: recording.ext }),
        })
        const urlJson = await urlRes.json().catch(() => ({}))
        if (!urlRes.ok) {
          throw new Error(urlJson.error ?? 'Could not prepare upload link')
        }

        // 2. Upload audio directly to private Supabase Storage bucket (never through Vercel)
        const formData = new FormData()
        formData.append('cacheControl', '3600')
        const file = new File([recording.blob], `${task.key}.${recording.ext}`, {
          type: recording.mimeType || 'audio/webm',
        })
        formData.append('', file)

        const putRes = await fetch(urlJson.signedUrl, {
          method: 'PUT',
          headers: { 'x-upsert': 'true' },
          body: formData,
        })
        if (!putRes.ok) {
          throw new Error('Audio upload interrupted. Tap Retry Upload to send your saved recording.')
        }

        // 3. Server verifies file exists, sniffs real audio bytes, hashes & records metrics
        const confirmRes = await fetch(`/api/screen/${encodeURIComponent(token)}/confirm-answer`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            taskKey: task.key,
            storagePath: urlJson.path,
            durationSeconds: recording.durationSeconds,
            timeToFirstWordMs: recording.timeToFirstWordMs,
            silenceRatio: recording.silenceRatio,
            audioWarnings: recording.audioWarnings,
          }),
        })
        const confirmJson = await confirmRes.json().catch(() => ({}))
        if (!confirmRes.ok) {
          throw new Error(confirmJson.error ?? 'Could not confirm uploaded recording')
        }

        // Advance cleanly to next uncompleted task or submit
        const updatedCompleted = Array.from(new Set([...completedKeys, task.key]))
        setCompletedKeys(updatedCompleted)
        setPendingUpload(null)
        setClipPlayedOnce(false)

        if (!data) return
        const nextIdx = data.tasks.findIndex((t) => !updatedCompleted.includes(t.key))
        if (nextIdx === -1) {
          await submitSession()
        } else {
          setCurrentTaskIdx(nextIdx)
          setTaskPhase('ready')
        }
      } catch (err) {
        setTaskError(
          err instanceof Error
            ? err.message
            : 'Upload failed. Your recording is kept — please tap Retry Upload.'
        )
        setTaskPhase('upload_failed')
      }
    },
    [completedKeys, data, submitSession, token]
  )

  const beginTaskRecording = useCallback(
    async (task: CandidateFacingTask) => {
      clearTimer()
      const stream = await ensureMicrophone()
      if (!stream) {
        setTaskPhase('ready')
        return
      }

      const recorder = new VoiceAnswerRecorder()
      recorderRef.current = recorder
      setTaskPhase('recording')
      setTaskError(null)
      let remaining = task.maxDurationSeconds
      setCountdown(remaining)
      recorder.start(stream, (lvl) => setMicLevel(lvl))

      timerRef.current = setInterval(() => {
        remaining -= 1
        setCountdown(Math.max(0, remaining))
        if (remaining <= 0) {
          clearTimer()
          void (async () => {
            try {
              const rec = await recorder.stop()
              setMicLevel(0)
              await uploadRecording(task, rec)
            } catch {
              setMicLevel(0)
            }
          })()
        }
      }, 1000)
    },
    [clearTimer, ensureMicrophone, uploadRecording]
  )

  async function stopTaskRecordingEarly() {
    if (!currentTask || !recorderRef.current) return
    clearTimer()
    try {
      const rec = await recorderRef.current.stop()
      setMicLevel(0)
      await uploadRecording(currentTask, rec)
    } catch {
      setMicLevel(0)
    }
  }

  function startPrepCountdown(task: CandidateFacingTask, seconds: number) {
    clearTimer()
    if (seconds <= 0) {
      void beginTaskRecording(task)
      return
    }
    setTaskPhase('prep')
    let remaining = seconds
    setCountdown(remaining)
    timerRef.current = setInterval(() => {
      remaining -= 1
      setCountdown(Math.max(0, remaining))
      if (remaining <= 0) {
        clearTimer()
        void beginTaskRecording(task)
      }
    }, 1000)
  }

  function playCustomerClipOnce(task: CandidateFacingTask) {
    if (!task.audioClip || clipPlayedOnce) return
    setClipPlayedOnce(true)
    setTaskPhase('playing_clip')
    setTaskError(null)

    const afterClipEnds = () => {
      startPrepCountdown(task, task.thinkingSeconds || 5)
    }

    if (task.audioClip.signedUrl) {
      const audio = new Audio(task.audioClip.signedUrl)
      clipAudioRef.current = audio
      audio.onended = afterClipEnds
      audio.onerror = () => {
        setTaskError('Could not play the audio clip. Please check your volume and try again.')
        setClipPlayedOnce(false)
        setTaskPhase('ready')
      }
      void audio.play().catch(() => {
        setTaskError('Tap Play again to allow audio playback in your browser.')
        setClipPlayedOnce(false)
        setTaskPhase('ready')
      })
      return
    }

    // Fallback: browser Web Speech API plays the exact customer script once
    // when studio/HR audio files have not been uploaded to the bucket yet.
    if (
      task.audioClip.ttsFallbackScript &&
      typeof window !== 'undefined' &&
      'speechSynthesis' in window
    ) {
      window.speechSynthesis.cancel()
      const utterance = new SpeechSynthesisUtterance(task.audioClip.ttsFallbackScript)
      utterance.lang = 'en-US'
      utterance.rate = 0.98
      utterance.onend = afterClipEnds
      utterance.onerror = afterClipEnds
      window.speechSynthesis.speak(utterance)
      return
    }

    afterClipEnds()
  }

  function enterTasksFromSetup() {
    if (!data) return
    const nextIdx = data.tasks.findIndex((t) => !completedKeys.includes(t.key))
    if (nextIdx === -1) {
      void submitSession()
      return
    }
    setCurrentTaskIdx(nextIdx)
    setTaskPhase('ready')
    setClipPlayedOnce(false)
    setStage('task')
  }

  // Top header with language toggle
  const header = (
    <header className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4 mb-6">
      <div>
        <span className="font-bold text-brand-600 text-base tracking-tight">Assorted Staffing</span>
        <p className="text-xs text-slate-400">
          {lang === 'ur' ? 'وائس اسکریننگ پورٹل' : 'Browser Voice Screening'}
        </p>
      </div>
      <button
        type="button"
        onClick={() => setLang((prev) => (prev === 'en' ? 'ur' : 'en'))}
        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
        aria-label="Toggle instructions language between English and Urdu"
      >
        <Globe className="h-3.5 w-3.5 text-brand-600" />
        {lang === 'en' ? 'اردو ہدایات' : 'English Instructions'}
      </button>
    </header>
  )

  if (stage === 'loading') {
    return (
      <div>
        {header}
        <div className="flex flex-col items-center justify-center py-12 text-slate-500 gap-3">
          <Loader2 className="h-7 w-7 animate-spin text-brand-600" />
          <p className="text-sm">Loading your voice screening…</p>
        </div>
      </div>
    )
  }

  if (stage === 'error') {
    return (
      <div>
        {header}
        <div className="rounded-xl border border-red-200 bg-red-50 p-6 text-center space-y-2">
          <AlertTriangle className="h-8 w-8 text-red-500 mx-auto" />
          <h1 className="text-lg font-semibold text-slate-900">Screening Link Unavailable</h1>
          <p className="text-sm text-red-700">{fatalError}</p>
        </div>
      </div>
    )
  }

  if (stage === 'done') {
    return (
      <div>
        {header}
        <div
          className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-6 text-center space-y-3"
          dir={lang === 'ur' ? 'rtl' : 'ltr'}
        >
          <CheckCircle2 className="h-10 w-10 text-emerald-600 mx-auto" />
          <h1 className="text-xl font-bold text-slate-900">
            {lang === 'ur' ? 'شکریہ! آپ کی وائس اسکریننگ جمع ہو گئی ہے' : 'Thank you! Your voice screening is submitted.'}
          </h1>
          <p className="text-sm text-slate-600 max-w-md mx-auto">
            {lang === 'ur'
              ? 'ہماری HR ٹیم آپ کی ریکارڈنگز خود سن کر جائزہ لے گی اور اگلے مرحلے کے لیے آپ سے رابطہ کرے گی۔'
              : 'Our HR team will personally listen to and review your recordings, and will contact you regarding next steps.'}
          </p>
        </div>
      </div>
    )
  }

  if (stage === 'submitting') {
    return (
      <div>
        {header}
        <div className="flex flex-col items-center justify-center py-12 gap-3 text-center">
          <Loader2 className="h-8 w-8 animate-spin text-brand-600" />
          <p className="text-base font-medium text-slate-900">
            {lang === 'ur' ? 'آپ کی اسکریننگ محفوظ کی جا رہی ہے…' : 'Finalising and submitting your voice screening…'}
          </p>
          <p className="text-xs text-slate-500">
            {lang === 'ur' ? 'براہ کرم یہ صفحہ بند نہ کریں۔' : 'Please keep this tab open for a few seconds.'}
          </p>
        </div>
      </div>
    )
  }

  if (stage === 'consent' && data) {
    const copy = data.consent[lang]
    return (
      <div>
        {header}
        <div className="space-y-5" dir={lang === 'ur' ? 'rtl' : 'ltr'}>
          <div>
            <span className="badge bg-brand-50 text-brand-700 mb-2">
              {data.session.roleTrack === 'bpo_sales' ? 'BPO Sales / Telesales' : 'BPO Customer Support'}
            </span>
            <h1 className="text-xl font-bold text-slate-900">{copy.heading}</h1>
            <p className="text-sm text-slate-600 mt-1">
              {lang === 'en' ? `Hi ${data.session.firstName} — ` : ''}
              {copy.intro}
            </p>
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200 p-4 space-y-2.5">
            {copy.bullets.map((line, i) => (
              <div key={i} className="flex items-start gap-2.5 text-sm text-slate-700">
                <ShieldCheck className="h-4 w-4 text-brand-600 shrink-0 mt-0.5" />
                <span>{line}</span>
              </div>
            ))}
          </div>

          <label className="flex items-start gap-3 rounded-xl border border-slate-200 p-4 cursor-pointer hover:bg-slate-50">
            <input
              type="checkbox"
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
            />
            <span className="text-sm font-medium text-slate-800">{copy.checkboxLabel}</span>
          </label>

          {consentError && (
            <p role="alert" className="text-sm text-red-600">
              {consentError}
            </p>
          )}

          <button
            type="button"
            onClick={handleAcceptConsent}
            disabled={!consentChecked || consentBusy}
            className="btn-primary w-full justify-center py-3 text-base"
          >
            {consentBusy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
            {copy.startButton}
          </button>
        </div>
      </div>
    )
  }

  if (stage === 'mic_check' && data) {
    const isResuming = completedKeys.length > 0
    return (
      <div>
        {header}
        <div className="space-y-5" dir={lang === 'ur' ? 'rtl' : 'ltr'}>
          <div>
            <h1 className="text-xl font-bold text-slate-900">
              {lang === 'ur' ? 'مائیکروفون چیک' : 'Microphone Check'}
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              {isResuming
                ? lang === 'ur'
                  ? `آپ کے ${completedKeys.length} جوابات محفوظ ہیں۔ آگے بڑھنے سے پہلے مائیک چیک کر لیں۔`
                  : `Welcome back! ${completedKeys.length} of ${data.tasks.length} answers are already saved. Confirm your microphone below to resume.`
                : lang === 'ur'
                  ? '3 سیکنڈ کی ٹیسٹ ریکارڈنگ کریں اور اپنی آواز سن کر تسلی کر لیں کہ مائیک صاف کام کر رہا ہے۔'
                  : 'Record a quick 3-second test and listen back so we catch any audio issues before the scored tasks begin.'}
            </p>
          </div>

          {/* Live level meter */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3" dir="ltr">
            <div className="flex items-center justify-between text-xs font-medium text-slate-600">
              <span className="flex items-center gap-1.5">
                <Mic className={cn('h-4 w-4', micTestRecording ? 'text-red-500 animate-pulse' : 'text-slate-500')} />
                {micTestRecording ? 'Listening (3 seconds)… Speak clearly!' : micReady ? 'Microphone ready' : 'Tap below to test microphone'}
              </span>
              <span>{Math.round(micLevel * 100)}%</span>
            </div>
            <div
              className="h-3 w-full rounded-full bg-slate-200 overflow-hidden"
              role="progressbar"
              aria-label="Microphone input level"
              aria-valuenow={Math.round(micLevel * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className={cn(
                  'h-full transition-all duration-75',
                  micLevel > 0.85 ? 'bg-red-500' : micLevel > 0.15 ? 'bg-emerald-500' : 'bg-amber-400'
                )}
                style={{ width: `${Math.max(4, Math.round(micLevel * 100))}%` }}
              />
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={runThreeSecondMicTest}
                disabled={micTestRecording}
                className="btn-primary text-sm"
              >
                <Mic className="h-4 w-4" />
                {micTestRecording ? 'Recording 3s…' : micTestAudioUrl ? 'Test Mic Again' : 'Record 3-Second Test'}
              </button>
            </div>

            {micTestAudioUrl && (
              <div className="pt-2 space-y-2">
                <p className="text-xs font-medium text-slate-700">Play back your 3-second test:</p>
                <audio controls src={micTestAudioUrl} className="w-full h-10" />
              </div>
            )}

            {micTestWarnings.length > 0 && (
              <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-xs text-amber-800 flex items-start gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>
                  Audio warning ({micTestWarnings.join(', ')}): move closer to your mic or reduce background noise, then test again.
                </span>
              </div>
            )}
          </div>

          {micError && (
            <p role="alert" className="text-sm text-red-600">
              {micError}
            </p>
          )}

          <div className="flex flex-wrap gap-3">
            {isResuming ? (
              <button
                type="button"
                onClick={async () => {
                  const s = await ensureMicrophone()
                  if (s) enterTasksFromSetup()
                }}
                className="btn-primary w-full justify-center py-3 text-base"
              >
                {lang === 'ur'
                  ? `سوال ${completedKeys.length + 1} سے جاری رکھیں`
                  : `Resume Screening (Task ${completedKeys.length + 1} of ${data.tasks.length})`}
              </button>
            ) : (
              <button
                type="button"
                onClick={async () => {
                  const s = await ensureMicrophone()
                  if (s) setStage('practice')
                }}
                disabled={!micReady && !micTestAudioUrl}
                className="btn-primary w-full justify-center py-3 text-base"
              >
                {lang === 'ur' ? 'آواز صاف ہے — مشق کے سوال پر جائیں' : 'My Audio Sounds Clear — Continue to Practice'}
              </button>
            )}
          </div>
        </div>
      </div>
    )
  }

  if (stage === 'practice' && data) {
    const pt = data.practiceTask
    return (
      <div>
        {header}
        <div className="space-y-5">
          <div dir={lang === 'ur' ? 'rtl' : 'ltr'}>
            <span className="badge bg-slate-100 text-slate-600 mb-2">Warm-up · Not Scored</span>
            <h1 className="text-xl font-bold text-slate-900">
              {lang === 'ur' ? pt.titleUr : pt.titleEn}
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              {lang === 'ur' ? pt.instructionsUr : pt.instructionsEn}
            </p>
          </div>

          <div className="rounded-xl border border-brand-200 bg-brand-50/50 p-4 space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">
              Speak in English
            </p>
            <p className="text-base font-medium text-slate-900">{pt.promptEn}</p>
            {lang === 'ur' && (
              <p className="text-sm text-slate-600 pt-1 border-t border-brand-100" dir="rtl">
                {pt.promptUr}
              </p>
            )}
          </div>

          <div className="rounded-xl border border-slate-200 p-4 space-y-3">
            <div className="flex items-center justify-between text-sm">
              <span className="flex items-center gap-2 font-medium text-slate-700">
                <Clock className="h-4 w-4 text-slate-400" />
                {formatSecondsToMmss(practiceSecondsLeft)}
              </span>
              {practiceRecording && (
                <span className="badge bg-red-100 text-red-700 animate-pulse">Recording</span>
              )}
            </div>

            {!practiceRecording ? (
              <button
                type="button"
                onClick={startPracticeRecording}
                className="btn-primary w-full justify-center py-2.5"
              >
                <Mic className="h-4 w-4" />
                {practiceAudioUrl ? 'Retry Practice Answer' : 'Record Practice Answer'}
              </button>
            ) : (
              <button
                type="button"
                onClick={stopPracticeRecording}
                className="btn-danger w-full justify-center py-2.5"
              >
                <Square className="h-4 w-4" />
                Stop Practice Recording
              </button>
            )}

            {practiceAudioUrl && (
              <audio controls src={practiceAudioUrl} className="w-full h-10" />
            )}
          </div>

          <button
            type="button"
            onClick={enterTasksFromSetup}
            disabled={practiceRecording}
            className="btn-primary w-full justify-center py-3 text-base"
          >
            {lang === 'ur' ? 'اب اصل 7 سوالات شروع کریں' : 'I’m Ready — Start the 7 Tasks'}
          </button>
        </div>
      </div>
    )
  }

  // Scored / Recorded Tasks (1..7)
  if (stage === 'task' && data && currentTask) {
    const showOpenPrompt =
      !currentTask.hidePromptUntilRecording ||
      taskPhase === 'recording' ||
      taskPhase === 'uploading' ||
      taskPhase === 'upload_failed'

    const showProductCard =
      Boolean(currentTask.productCard) &&
      (taskPhase === 'prep' || taskPhase === 'ready')

    const hasAudioClip = Boolean(currentTask.audioClip)

    return (
      <div>
        {header}

        {/* Progress indicator */}
        <div className="mb-5">
          <div className="flex items-center justify-between text-xs text-slate-500 mb-1.5">
            <span>
              Progress: {completedKeys.length} of {data.tasks.length} saved
            </span>
            <span>One take per task</span>
          </div>
          <div
            className="grid grid-cols-7 gap-1.5"
            role="progressbar"
            aria-label="Voice screening progress"
            aria-valuenow={completedKeys.length}
            aria-valuemin={0}
            aria-valuemax={data.tasks.length}
          >
            {data.tasks.map((t, idx) => {
              const done = completedKeys.includes(t.key)
              const active = idx === currentTaskIdx
              return (
                <div
                  key={t.key}
                  className={cn(
                    'h-2 rounded-full transition-colors',
                    done ? 'bg-emerald-500' : active ? 'bg-brand-500' : 'bg-slate-200'
                  )}
                />
              )
            })}
          </div>
        </div>

        <div className="space-y-5">
          <div dir={lang === 'ur' ? 'rtl' : 'ltr'}>
            <div className="flex items-center gap-2 mb-1">
              <span className="badge bg-brand-50 text-brand-700">
                Task {currentTask.order} of {data.tasks.length}
              </span>
              {!currentTask.scored && (
                <span className="badge bg-slate-100 text-slate-600">Not Scored · HR Facts Only</span>
              )}
              <span className="badge bg-slate-100 text-slate-600">
                Max {currentTask.maxDurationSeconds}s
              </span>
            </div>
            <h1 className="text-lg font-bold text-slate-900">
              {lang === 'ur' ? currentTask.titleUr : currentTask.titleEn}
            </h1>
            <p className="text-sm text-slate-600 mt-1">
              {lang === 'ur' ? currentTask.instructionsUr : currentTask.instructionsEn}
            </p>
          </div>

          {/* Prompt Card */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
            {showOpenPrompt ? (
              <>
                <p className="text-xs font-semibold uppercase tracking-wide text-brand-700">
                  Respond in English
                </p>
                <p className="text-base font-medium text-slate-900">{currentTask.promptEn}</p>
                {lang === 'ur' && (
                  <p className="text-sm text-slate-600 pt-2 border-t border-slate-200" dir="rtl">
                    {currentTask.promptUr}
                  </p>
                )}
              </>
            ) : (
              <div className="py-4 text-center space-y-1">
                <p className="text-sm font-medium text-slate-800">
                  {lang === 'ur'
                    ? 'ریکارڈنگ شروع ہوتے ہی سوال ظاہر ہوگا'
                    : 'Question hidden until recording starts'}
                </p>
                <p className="text-xs text-slate-500">
                  {lang === 'ur'
                    ? 'نیچے بٹن دباتے ہی سوال سامنے آئے گا اور مائیک شروع ہو جائے گا۔'
                    : 'Press the button below when ready — the question will appear and recording will start immediately.'}
                </p>
              </div>
            )}

            {/* Read-aloud passage */}
            {currentTask.readAloudPassage && (
              <blockquote className="rounded-lg bg-white border border-brand-200 p-4 text-base leading-relaxed text-slate-900 font-medium">
                “{currentTask.readAloudPassage}”
              </blockquote>
            )}

            {/* Product card (shown during prep, hidden while recording!) */}
            {currentTask.productCard && showProductCard && (
              <div className="rounded-lg bg-white border border-brand-200 p-4 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="font-bold text-slate-900">{currentTask.productCard.name}</h2>
                    <p className="text-xs text-slate-500">{currentTask.productCard.tagline}</p>
                  </div>
                  <span className="badge bg-amber-50 text-amber-800 shrink-0">
                    Hidden during recording
                  </span>
                </div>
                <p className="text-xs text-slate-600">
                  <strong>Target:</strong> {currentTask.productCard.audience}
                </p>
                <p className="text-xs text-slate-600">
                  <strong>Offer:</strong> {currentTask.productCard.price}
                </p>
                <ul className="list-disc pl-5 text-sm text-slate-800 space-y-1 pt-1">
                  {currentTask.productCard.highlights.map((h, i) => (
                    <li key={i}>{h}</li>
                  ))}
                </ul>
              </div>
            )}

            {currentTask.productCard && !showProductCard && (
              <div className="rounded-lg bg-slate-100 border border-dashed border-slate-300 p-3 text-center text-xs text-slate-600">
                Product card hidden — pitch naturally from memory in your own words.
              </div>
            )}

            {/* Listening / Objection audio clip indicator */}
            {hasAudioClip && currentTask.audioClip && (
              <div className="rounded-lg bg-white border border-slate-200 p-3.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <Headphones className="h-5 w-5 text-brand-600 shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-slate-900">
                      {currentTask.audioClip.speakerLabel}
                    </p>
                    <p className="text-xs text-slate-500">
                      ~{currentTask.audioClip.durationApproxSeconds}s · Plays once only
                    </p>
                  </div>
                </div>
                {taskPhase === 'playing_clip' && (
                  <span className="badge bg-brand-100 text-brand-700 animate-pulse flex items-center gap-1">
                    <Volume2 className="h-3.5 w-3.5" /> Playing…
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Live Action & Timer Panel */}
          <div className="rounded-xl border border-slate-200 p-4 space-y-3" aria-live="polite">
            {taskPhase === 'ready' && (
              <>
                {hasAudioClip ? (
                  <button
                    type="button"
                    onClick={() => playCustomerClipOnce(currentTask)}
                    className="btn-primary w-full justify-center py-3 text-base"
                  >
                    <Play className="h-4 w-4" />
                    Play Customer Audio (Plays Once)
                  </button>
                ) : currentTask.hidePromptUntilRecording ? (
                  <button
                    type="button"
                    onClick={() => void beginTaskRecording(currentTask)}
                    className="btn-primary w-full justify-center py-3 text-base"
                  >
                    <Mic className="h-4 w-4" />
                    Reveal Question & Start Recording
                  </button>
                ) : currentTask.previewSeconds ? (
                  <button
                    type="button"
                    onClick={() => startPrepCountdown(currentTask, currentTask.previewSeconds ?? 30)}
                    className="btn-primary w-full justify-center py-3 text-base"
                  >
                    <Clock className="h-4 w-4" />
                    Start {currentTask.previewSeconds}s Study Timer
                  </button>
                ) : (
                  <div className="flex flex-col sm:flex-row gap-2">
                    <button
                      type="button"
                      onClick={() => startPrepCountdown(currentTask, currentTask.thinkingSeconds)}
                      className="btn-ghost border border-slate-200 flex-1 justify-center py-2.5"
                    >
                      <Clock className="h-4 w-4" />
                      {currentTask.thinkingSeconds}s Thinking Timer
                    </button>
                    <button
                      type="button"
                      onClick={() => void beginTaskRecording(currentTask)}
                      className="btn-primary flex-1 justify-center py-2.5"
                    >
                      <Mic className="h-4 w-4" />
                      Start Recording Now
                    </button>
                  </div>
                )}
              </>
            )}

            {taskPhase === 'playing_clip' && (
              <div className="flex items-center justify-center gap-2 py-3 text-sm font-medium text-brand-700">
                <Volume2 className="h-5 w-5 animate-pulse" />
                Listen carefully… recording starts right after the call finishes.
              </div>
            )}

            {taskPhase === 'prep' && (
              <div className="space-y-3 text-center">
                <p className="text-sm text-slate-600">
                  {currentTask.productCard
                    ? 'Study the product card — recording starts automatically in:'
                    : 'Get ready — recording starts automatically in:'}
                </p>
                <p className="text-3xl font-bold tabular-nums text-brand-600">{countdown}s</p>
                <button
                  type="button"
                  onClick={() => void beginTaskRecording(currentTask)}
                  className="btn-primary w-full justify-center py-2.5"
                >
                  <Mic className="h-4 w-4" />
                  Start Recording Now
                </button>
              </div>
            )}

            {taskPhase === 'recording' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="inline-flex items-center gap-2 text-sm font-semibold text-red-600">
                    <span className="h-2.5 w-2.5 rounded-full bg-red-500 animate-ping" />
                    Recording — speak naturally
                  </span>
                  <span className="text-lg font-bold tabular-nums text-slate-900">
                    {formatSecondsToMmss(countdown)}
                  </span>
                </div>

                {/* Live level meter */}
                <div className="h-2.5 w-full rounded-full bg-slate-200 overflow-hidden">
                  <div
                    className="h-full bg-emerald-500 transition-all duration-75"
                    style={{ width: `${Math.max(4, Math.round(micLevel * 100))}%` }}
                  />
                </div>

                <button
                  type="button"
                  onClick={stopTaskRecordingEarly}
                  className="btn-danger w-full justify-center py-3 text-base"
                >
                  <Square className="h-4 w-4" />
                  Finish & Save Answer
                </button>
              </div>
            )}

            {taskPhase === 'uploading' && (
              <div className="flex items-center justify-center gap-2.5 py-3 text-sm font-medium text-slate-700">
                <Loader2 className="h-5 w-5 animate-spin text-brand-600" />
                Uploading your answer securely…
              </div>
            )}

            {taskPhase === 'upload_failed' && pendingUpload && (
              <div className="space-y-3">
                <div className="rounded-lg bg-amber-50 border border-amber-200 p-3 text-sm text-amber-900">
                  Your recording is safely held in memory. Check your internet connection and tap Retry Upload.
                </div>
                <button
                  type="button"
                  onClick={() => void uploadRecording(currentTask, pendingUpload)}
                  className="btn-primary w-full justify-center py-3"
                >
                  <Upload className="h-4 w-4" />
                  Retry Upload
                </button>
              </div>
            )}
          </div>

          {taskError && (
            <div role="alert" className="rounded-lg bg-red-50 border border-red-200 p-3 text-sm text-red-700 flex items-center justify-between gap-2">
              <span>{taskError}</span>
              {completedKeys.length === data.tasks.length && (
                <button
                  type="button"
                  onClick={() => void submitSession()}
                  className="btn-primary text-xs shrink-0"
                >
                  <RefreshCw className="h-3.5 w-3.5" /> Retry Submit
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    )
  }

  return null
}
