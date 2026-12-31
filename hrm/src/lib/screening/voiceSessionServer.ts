// Shared server-side orchestration for running a Gemini voice evaluation on a
// screening session and appending an immutable `call_evaluations` row.
//
// Used by both:
//   • POST /api/screen/[token]/submit (automatic evaluation when candidate finishes)
//   • POST /api/screening/voice/evaluate (HR "Evaluate pending" and manual re-run)

import type { SupabaseClient } from '@supabase/supabase-js'
import { applyCallOutcome } from '@/lib/calls/callOutcome'
import type { CallRoleTrack } from '@/lib/calls/callScripts'
import { loadScriptVersion } from '@/lib/calls/callScriptServer'
import { ASSORTED_COMPANY_ID } from '@/lib/company/defaultCompany'
import { recordUsageEvent } from '@/lib/metering/usageLedger'
import {
  evaluateJobCall,
  JOB_CALL_CRITERIA_VERSION,
  JOB_CALL_PROMPT_VERSION,
  type JobCallResult,
} from '@/lib/providers/jobCallEvaluator'
import {
  evaluateVoiceSession,
  getVoiceEvaluatorConfig,
  type EvaluateVoiceSessionResult,
  type VoiceAnswerAudioInput,
} from '@/lib/providers/voiceEvaluator'
import {
  SCREENING_AUDIO_BUCKET,
  sha256Hex,
  sniffAudio,
} from '@/lib/screening/audioSniff'
import {
  computeSessionMeasuredMetrics,
  computeSystemIntegrityFlags,
  type AudioWarningCode,
  type IntegrityFlag,
  type PeerTranscriptSample,
} from '@/lib/screening/voiceMetrics'
import { PHONE_QUESTION_SET_VERSION, type VoiceTaskKey } from '@/lib/screening/voiceQuestions'
import {
  PHONE_PROMPT_VERSION,
  VOICE_CRITERIA_VERSION,
  VOICE_PROMPT_VERSION,
  VOICE_SCHEMA_VERSION,
} from '@/lib/screening/voiceRubrics'
import type { CallEvaluationOutcome } from '@/lib/screening/voiceTypes'

interface SessionEvalTarget {
  id: string
  candidate_id: string
  role_track: CallRoleTrack
  question_set_version: string
  status: string
}

interface AnswerDbRow {
  id: string
  task_key: VoiceTaskKey
  storage_path: string
  mime_type: string
  file_size_bytes: number
  duration_seconds: number
  file_hash: string
  time_to_first_word_ms: number | null
  silence_ratio: number | null
  audio_warnings: AudioWarningCode[] | null
}

export interface RunVoiceEvaluationResult {
  sessionId: string
  evaluationId: string | null
  outcome: CallEvaluationOutcome
  errorText: string | null
}

function withdrawnResult(sessionId: string): RunVoiceEvaluationResult {
  return {
    sessionId,
    evaluationId: null,
    outcome: 'failed',
    errorText: 'This screening was withdrawn, so it is not scored.',
  }
}

/** The version that the call used, however many newer ones there are. */
async function loadSessionScript(serviceSupabase: SupabaseClient, sessionId: string) {
  const { data } = await serviceSupabase
    .from('screening_sessions')
    .select('script_version_id')
    .eq('id', sessionId)
    .maybeSingle()
  const script = data?.script_version_id ? await loadScriptVersion(serviceSupabase, data.script_version_id) : null
  if (!script) throw new Error('Could not load the call script that this call used')
  return script
}

export async function runVoiceSessionEvaluation(
  serviceSupabase: SupabaseClient,
  params: {
    sessionId: string
    evaluatedBy: string | null
  }
): Promise<RunVoiceEvaluationResult> {
  const config = getVoiceEvaluatorConfig()
  const modelId = config.modelId ?? 'unconfigured'

  const { data: sessionData, error: sessionErr } = await serviceSupabase
    .from('screening_sessions')
    .select('id, candidate_id, role_track, question_set_version, status')
    .eq('id', params.sessionId)
    .single()

  if (sessionErr || !sessionData) {
    return {
      sessionId: params.sessionId,
      evaluationId: null,
      outcome: 'failed',
      errorText: 'Screening session not found',
    }
  }

  const session = sessionData as SessionEvalTarget

  if (session.status === 'withdrawn') return withdrawnResult(session.id)
  const isPhone = session.question_set_version === PHONE_QUESTION_SET_VERSION
  const isJobCall = session.role_track === 'general'
  const promptVersion = isJobCall ? JOB_CALL_PROMPT_VERSION : isPhone ? PHONE_PROMPT_VERSION : VOICE_PROMPT_VERSION
  const criteriaVersion = isJobCall ? JOB_CALL_CRITERIA_VERSION : VOICE_CRITERIA_VERSION

  const { data: answerRows, error: answersErr } = await serviceSupabase
    .from('screening_answers')
    .select(
      'id, task_key, storage_path, mime_type, file_size_bytes, duration_seconds, file_hash, time_to_first_word_ms, silence_ratio, audio_warnings'
    )
    .eq('session_id', session.id)
    .order('uploaded_at', { ascending: true })

  if (answersErr) {
    return {
      sessionId: session.id,
      evaluationId: null,
      outcome: 'failed',
      errorText: 'Could not load recorded answers',
    }
  }

  const answers = (answerRows ?? []) as AnswerDbRow[]
  const answerFileHashes: Partial<Record<VoiceTaskKey, string>> = {}
  for (const row of answers) {
    answerFileHashes[row.task_key] = row.file_hash
  }

  if (answers.length === 0) {
    const errorText = 'No recorded audio answers were uploaded for this session.'
    const { data: inserted } = await serviceSupabase
      .from('call_evaluations')
      .insert({
        session_id: session.id,
        candidate_id: session.candidate_id,
        criteria_version: criteriaVersion,
        prompt_version: promptVersion,
        schema_version: VOICE_SCHEMA_VERSION,
        model_id: modelId,
        outcome: 'unscorable',
        error_text: errorText,
        answer_file_hashes: answerFileHashes,
        evaluated_by: params.evaluatedBy,
      })
      .select('id')
      .single()

    return {
      sessionId: session.id,
      evaluationId: inserted?.id ?? null,
      outcome: 'unscorable',
      errorText,
    }
  }

  if (!config.configured || !config.modelId) {
    const errorText = `Voice evaluator is not configured (missing ${config.missing.join(', ')}).`
    const { data: inserted } = await serviceSupabase
      .from('call_evaluations')
      .insert({
        session_id: session.id,
        candidate_id: session.candidate_id,
        criteria_version: criteriaVersion,
        prompt_version: promptVersion,
        schema_version: VOICE_SCHEMA_VERSION,
        model_id: modelId,
        outcome: 'failed',
        error_text: errorText,
        answer_file_hashes: answerFileHashes,
        evaluated_by: params.evaluatedBy,
      })
      .select('id')
      .single()

    return {
      sessionId: session.id,
      evaluationId: inserted?.id ?? null,
      outcome: 'failed',
      errorText,
    }
  }

  // Download audio files from Supabase Storage (server-to-server)
  const audioInputs: VoiceAnswerAudioInput[] = []
  try {
    for (const row of answers) {
      const { data: blob, error: dlErr } = await serviceSupabase.storage
        .from(SCREENING_AUDIO_BUCKET)
        .download(row.storage_path)

      if (dlErr || !blob) {
        throw new Error(`Could not download audio for ${row.task_key}: ${dlErr?.message ?? 'missing file'}`)
      }

      const buffer = Buffer.from(await blob.arrayBuffer())
      const actualHash = sha256Hex(buffer)
      if (row.file_hash && actualHash !== row.file_hash) {
        throw new Error(
          `Audio integrity mismatch for ${row.task_key}: storage file hash does not match confirmed upload`
        )
      }
      const sniffed = sniffAudio(buffer)
      audioInputs.push({
        taskKey: row.task_key,
        mimeType: sniffed?.geminiMimeType ?? row.mime_type,
        audioBytes: buffer,
        durationSeconds: Number(row.duration_seconds) || undefined,
      })
    }
  } catch (err) {
    const errorText = err instanceof Error ? err.message : 'Failed to fetch audio files from storage'
    const { data: inserted } = await serviceSupabase
      .from('call_evaluations')
      .insert({
        session_id: session.id,
        candidate_id: session.candidate_id,
        criteria_version: criteriaVersion,
        prompt_version: promptVersion,
        schema_version: VOICE_SCHEMA_VERSION,
        model_id: config.modelId,
        outcome: 'failed',
        error_text: errorText.slice(0, 500),
        answer_file_hashes: answerFileHashes,
        evaluated_by: params.evaluatedBy,
      })
      .select('id')
      .single()

    return {
      sessionId: session.id,
      evaluationId: inserted?.id ?? null,
      outcome: 'failed',
      errorText,
    }
  }

  // Load recent peer transcripts for near-identical answer detection
  const peerTranscripts: PeerTranscriptSample[] = []
  const { data: recentPeerEvals } = await serviceSupabase
    .from('call_evaluations')
    .select('session_id, candidate_id, transcripts')
    .eq('outcome', 'scored')
    .neq('candidate_id', session.candidate_id)
    .order('created_at', { ascending: false })
    .limit(80)

  if (recentPeerEvals) {
    for (const peer of recentPeerEvals) {
      const tMap = (peer.transcripts ?? {}) as Partial<Record<VoiceTaskKey, string>>
      for (const [key, value] of Object.entries(tMap)) {
        if (typeof value === 'string' && value.trim().length > 0) {
          peerTranscripts.push({
            sessionId: peer.session_id,
            candidateId: peer.candidate_id,
            taskKey: key as VoiceTaskKey,
            transcript: value,
          })
        }
      }
    }
  }

  // Run Gemini native-audio evaluation
  try {
    const evalResult: EvaluateVoiceSessionResult | JobCallResult =
      session.role_track === 'general'
        ? await evaluateJobCall({
            script: await loadSessionScript(serviceSupabase, session.id),
            answers: audioInputs,
            modelId: config.modelId,
          })
        : await evaluateVoiceSession({
            questionSetVersion: session.question_set_version,
            roleTrack: session.role_track,
            answers: audioInputs,
          })

    // First scoring only. By a re-run HR has heard the call, and may have undone
    // a Do Not Contact on purpose.
    if (evalResult.callOutcome && session.status === 'submitted') {
      const { keep, error } = await applyCallOutcome(serviceSupabase, session, evalResult.callOutcome)
      if (!keep) {
        return {
          sessionId: session.id,
          evaluationId: null,
          outcome: 'failed',
          errorText: error ?? 'The candidate did not agree to the call, so the recording was deleted.',
        }
      }
      if (error) throw new Error(error)
    }

    const measuredMetrics = computeSessionMeasuredMetrics(
      answers.map((a) => ({
        taskKey: a.task_key,
        durationSeconds: Number(a.duration_seconds) || 0,
        timeToFirstWordMs: a.time_to_first_word_ms,
        silenceRatio: a.silence_ratio !== null ? Number(a.silence_ratio) : null,
        audioWarnings: Array.isArray(a.audio_warnings) ? a.audio_warnings : [],
      })),
      evalResult.transcripts
    )
    if (isPhone) {
      // The recording also holds the assistant's voice, so words per minute of
      // the whole call would make every candidate look slow.
      measuredMetrics.avg_words_per_minute = null
      for (const answer of measuredMetrics.per_answer) answer.words_per_minute = null
    }

    const systemFlags = computeSystemIntegrityFlags({
      metrics: measuredMetrics,
      transcriptByTask: evalResult.transcripts,
      currentCandidateId: session.candidate_id,
      peerTranscripts,
    })

    const modelFlags: IntegrityFlag[] = evalResult.modelIntegrityFlags.map((f) => ({
      ...f,
      source: 'model' as const,
    }))

    if (evalResult.callOutcome && evalResult.callOutcome.consent !== 'yes') {
      modelFlags.unshift({
        flag_type: 'recording_consent_unclear',
        severity: 'warning',
        task_key: null,
        detail:
          'It is not clear that the candidate agreed to the recorded call. Listen to the start. If they did not agree, withdraw this screening.',
        source: 'model',
      })
    }

    const mergedFlags: IntegrityFlag[] = [...modelFlags, ...systemFlags]

    const { data: inserted, error: insertErr } = await serviceSupabase
      .from('call_evaluations')
      .insert({
        session_id: session.id,
        candidate_id: session.candidate_id,
        criteria_version: criteriaVersion,
        prompt_version: promptVersion,
        schema_version: VOICE_SCHEMA_VERSION,
        model_id: evalResult.modelId,
        outcome: 'scored',
        error_text: null,
        criterion_scores: evalResult.criterionScores,
        criterion_confidence: evalResult.criterionConfidence,
        ...('questionResults' in evalResult
          ? { question_results: evalResult.questionResults }
          : { evidence: evalResult.evidence }),
        transcripts: evalResult.transcripts,
        measured_metrics: measuredMetrics,
        integrity_flags: mergedFlags,
        practical_facts: evalResult.practicalFacts,
        answer_file_hashes: answerFileHashes,
        summary: evalResult.summary,
        evaluated_by: params.evaluatedBy,
      })
      .select('id')
      .single()

    if (insertErr || !inserted) {
      throw new Error(`Could not save evaluation row: ${insertErr?.message ?? 'empty response'}`)
    }

    // Scoring takes a minute or more. If the candidate withdrew meanwhile, the
    // session no longer matches here and the result must not be kept.
    const { data: stillOpen, error: statusErr } = await serviceSupabase
      .from('screening_sessions')
      .update({
        status: 'evaluated',
        evaluated_at: new Date().toISOString(),
      })
      .eq('id', session.id)
      .in('status', ['submitted', 'evaluated'])
      .select('id')
    if (statusErr) {
      console.error('[voice-evaluate] Could not mark the session as evaluated', {
        sessionId: session.id,
        error: statusErr.message,
      })
    } else if (!stillOpen || stillOpen.length === 0) {
      const { error: discardErr } = await serviceSupabase
        .from('call_evaluations')
        .delete()
        .eq('id', inserted.id)
      if (discardErr) {
        console.error('[voice-evaluate] Could not discard the result of a withdrawn session', {
          sessionId: session.id,
          evaluationId: inserted.id,
          error: discardErr.message,
        })
      }
      return withdrawnResult(session.id)
    }

    // Idempotent billable usage record keyed by screening session so re-running
    // evaluation or clicking "Evaluate pending" twice never double-bills.
    await recordUsageEvent(serviceSupabase, {
      companyId: ASSORTED_COMPANY_ID,
      eventType: 'voice_screen',
      referenceKey: `voice_session:${session.id}`,
      quantity: 1,
      provider: 'gemini',
      modelOrChannel: evalResult.modelId,
      referenceType: 'screening_session',
      referenceId: session.id,
      createdBy: params.evaluatedBy,
    })

    return {
      sessionId: session.id,
      evaluationId: inserted.id,
      outcome: 'scored',
      errorText: null,
    }
  } catch (err) {
    const errorText = err instanceof Error ? err.message : 'Voice evaluation failed'
    const { data: inserted } = await serviceSupabase
      .from('call_evaluations')
      .insert({
        session_id: session.id,
        candidate_id: session.candidate_id,
        criteria_version: criteriaVersion,
        prompt_version: promptVersion,
        schema_version: VOICE_SCHEMA_VERSION,
        model_id: config.modelId,
        outcome: 'failed',
        error_text: errorText.slice(0, 500),
        answer_file_hashes: answerFileHashes,
        evaluated_by: params.evaluatedBy,
      })
      .select('id')
      .single()

    return {
      sessionId: session.id,
      evaluationId: inserted?.id ?? null,
      outcome: 'failed',
      errorText,
    }
  }
}
