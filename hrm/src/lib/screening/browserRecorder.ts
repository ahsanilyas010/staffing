// Client-side Web Audio + MediaRecorder helper for browser voice screening.
// Works across Android Chrome (WebM/Opus), iPhone Safari (MP4/AAC), and Desktop browsers.
// Measures RMS level, time-to-first-word, silence ratio, and quiet/clipping warnings locally.

import { deriveAudioWarnings, type AudioWarningCode } from './voiceMetrics'

export interface SupportedRecorderFormat {
  mimeType: string
  ext: 'webm' | 'mp4' | 'ogg'
}

const PREFERRED_FORMATS: Array<{ mimeType: string; ext: 'webm' | 'mp4' | 'ogg' }> = [
  { mimeType: 'audio/webm;codecs=opus', ext: 'webm' },
  { mimeType: 'audio/webm', ext: 'webm' },
  { mimeType: 'audio/mp4;codecs=mp4a.40.2', ext: 'mp4' },
  { mimeType: 'audio/mp4', ext: 'mp4' },
  { mimeType: 'audio/ogg;codecs=opus', ext: 'ogg' },
]

export function detectBestAudioFormat(): SupportedRecorderFormat {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') {
    return { mimeType: 'audio/webm', ext: 'webm' }
  }
  for (const fmt of PREFERRED_FORMATS) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(fmt.mimeType)) {
      return fmt
    }
  }
  return { mimeType: '', ext: 'webm' }
}

export interface RecordingResult {
  blob: Blob
  ext: 'webm' | 'mp4' | 'ogg'
  mimeType: string
  durationSeconds: number
  timeToFirstWordMs: number | null
  silenceRatio: number
  audioWarnings: AudioWarningCode[]
}

export class VoiceAnswerRecorder {
  private mediaRecorder: MediaRecorder | null = null
  private audioContext: AudioContext | null = null
  private analyser: AnalyserNode | null = null
  private sourceNode: MediaStreamAudioSourceNode | null = null
  private rafId: number | null = null
  private chunks: Blob[] = []
  private startedAtMs = 0
  private firstWordMs: number | null = null
  private consecutiveVoiceFrames = 0
  private totalFrames = 0
  private silentFrames = 0
  private peakRms = 0
  private clippedSamples = 0
  private totalSamples = 0
  private format: SupportedRecorderFormat = { mimeType: 'audio/webm', ext: 'webm' }
  private stopResolver: ((result: RecordingResult) => void) | null = null

  start(stream: MediaStream, onLevel?: (level01: number) => void): void {
    this.chunks = []
    this.firstWordMs = null
    this.consecutiveVoiceFrames = 0
    this.totalFrames = 0
    this.silentFrames = 0
    this.peakRms = 0
    this.clippedSamples = 0
    this.totalSamples = 0
    this.format = detectBestAudioFormat()

    const options: MediaRecorderOptions = {
      audioBitsPerSecond: 32000,
    }
    if (this.format.mimeType) {
      options.mimeType = this.format.mimeType
    }

    const recorder = new MediaRecorder(stream, options)
    this.mediaRecorder = recorder

    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data)
      }
    }

    recorder.onstop = () => {
      const elapsedSec = Math.max(0.1, (performance.now() - this.startedAtMs) / 1000)
      const baseMime = (recorder.mimeType || this.format.mimeType || 'audio/webm').split(';')[0]
      const ext: 'webm' | 'mp4' | 'ogg' = baseMime.includes('mp4')
        ? 'mp4'
        : baseMime.includes('ogg')
          ? 'ogg'
          : this.format.ext
      const blob = new Blob(this.chunks, { type: baseMime })
      const silenceRatio =
        this.totalFrames > 0 ? this.silentFrames / this.totalFrames : 0
      const clippedFraction =
        this.totalSamples > 0 ? this.clippedSamples / this.totalSamples : 0
      const audioWarnings = deriveAudioWarnings({
        durationSeconds: elapsedSec,
        silenceRatio,
        peakRms: this.peakRms,
        clippedFraction,
      })

      this.cleanupAnalyser()

      if (this.stopResolver) {
        const resolve = this.stopResolver
        this.stopResolver = null
        resolve({
          blob,
          ext,
          mimeType: baseMime,
          durationSeconds: Math.round(elapsedSec * 10) / 10,
          timeToFirstWordMs: this.firstWordMs,
          silenceRatio: Math.round(silenceRatio * 1000) / 1000,
          audioWarnings,
        })
      }
    }

    // Set up Web Audio analyser for real-time meter + silence/latency/clipping tracking
    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
      if (AudioCtx) {
        this.audioContext = new AudioCtx()
        this.analyser = this.audioContext.createAnalyser()
        this.analyser.fftSize = 1024
        this.sourceNode = this.audioContext.createMediaStreamSource(stream)
        this.sourceNode.connect(this.analyser)

        const dataArray = new Float32Array(this.analyser.fftSize)
        const sampleLoop = () => {
          if (!this.analyser) return
          this.analyser.getFloatTimeDomainData(dataArray)
          let sumSq = 0
          let frameClipped = 0
          for (let i = 0; i < dataArray.length; i++) {
            const v = dataArray[i]
            sumSq += v * v
            if (Math.abs(v) >= 0.98) frameClipped++
          }
          const rms = Math.sqrt(sumSq / dataArray.length)
          this.totalFrames++
          this.totalSamples += dataArray.length
          this.clippedSamples += frameClipped
          if (rms > this.peakRms) this.peakRms = rms

          if (rms < 0.015) {
            this.silentFrames++
          }

          if (this.firstWordMs === null) {
            if (rms >= 0.025) {
              this.consecutiveVoiceFrames++
              if (this.consecutiveVoiceFrames >= 3) {
                this.firstWordMs = Math.max(0, Math.round(performance.now() - this.startedAtMs))
              }
            } else {
              this.consecutiveVoiceFrames = 0
            }
          }

          if (onLevel) {
            // Boost slightly for visual responsiveness, clamped 0..1
            onLevel(Math.min(1, rms * 5.5))
          }

          this.rafId = requestAnimationFrame(sampleLoop)
        }
        this.rafId = requestAnimationFrame(sampleLoop)
      }
    } catch {
      // Analyser is best-effort; recording still proceeds cleanly
    }

    this.startedAtMs = performance.now()
    recorder.start(500)
  }

  stop(): Promise<RecordingResult> {
    return new Promise((resolve, reject) => {
      if (!this.mediaRecorder || this.mediaRecorder.state === 'inactive') {
        reject(new Error('Recorder is not active'))
        return
      }
      this.stopResolver = resolve
      this.mediaRecorder.stop()
    })
  }

  abort(): void {
    this.stopResolver = null
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop()
      } catch {
        // ignore
      }
    }
    this.cleanupAnalyser()
  }

  private cleanupAnalyser(): void {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
    try {
      this.sourceNode?.disconnect()
      this.analyser?.disconnect()
      if (this.audioContext && this.audioContext.state !== 'closed') {
        void this.audioContext.close()
      }
    } catch {
      // ignore
    }
    this.sourceNode = null
    this.analyser = null
    this.audioContext = null
  }
}
