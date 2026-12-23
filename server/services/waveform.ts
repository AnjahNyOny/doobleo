import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import ffmpegPath from 'ffmpeg-static'
import { eq } from 'drizzle-orm'
import { useDb } from '../utils/db'
import { scenes, sceneWaveforms } from '../db/schema/index'
import { extractKeyFromUrl, generateDownloadPresignedUrl } from '../utils/s3'
import { downloadFile } from '../utils/mixer'
import { computePeaks } from '../utils/peaks'
import { VOICE_FRAME_MS, VOICE_SAMPLE_RATE, createVoiceDetector } from '../utils/voiceDetector'

// À changer si l'analyse change, pour recalculer celles déjà en base
const VERSION = 'v3'
const TIMEOUT_MS = 2 * 60_000

export interface Waveform {
  peaks: string // un octet par centième de seconde, en base64
  speech: string // probabilité de parole, un octet par trame, en base64
  frameMs: number
  durationMs: number
}

/** Son du fichier, en 16 bits mono. */
const readAudio = (file: string) =>
  new Promise<Buffer>((resolve, reject) => {
    const args = ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', `${VOICE_SAMPLE_RATE}`]
    const child = spawn(ffmpegPath || 'ffmpeg', [...args, '-f', 's16le', 'pipe:1'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: TIMEOUT_MS,
    })
    const chunks: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.on('error', reject)
    child.on('close', (exitCode) => {
      if (exitCode === 0 && chunks.length > 0) resolve(Buffer.concat(chunks))
      else reject(new Error(`Analyse audio impossible (code ${exitCode})`))
    })
  })

const loadDetector = async () => {
  const weights = await useStorage('assets:server').getItemRaw<Uint8Array>('silero-vad.bin')
  if (!weights) throw new Error('Détecteur de parole introuvable')
  return createVoiceDetector(weights)
}

const analyse = async (url: string): Promise<Waveform> => {
  // Le FFmpeg embarqué plante quand il ouvre lui-même une adresse web : on télécharge d'abord
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'doobleo-onde-'))
  try {
    const file = path.join(tmpDir, 'source')
    await downloadFile(url, file)
    const audio = await readAudio(file)
    const pcm = new Int16Array(audio.length >> 1)
    for (let i = 0; i < pcm.length; i++) pcm[i] = audio.readInt16LE(i * 2)

    const speech = await (await loadDetector()).analyse(pcm)
    return {
      peaks: computePeaks(pcm, VOICE_SAMPLE_RATE).toString('base64'),
      speech: Buffer.from(speech.map((p) => Math.round(p * 255))).toString('base64'),
      frameMs: VOICE_FRAME_MS,
      durationMs: Math.round((pcm.length / VOICE_SAMPLE_RATE) * 1000),
    }
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
}

const signUrl = (url: string) =>
  url.includes('.r2.cloudflarestorage.com')
    ? generateDownloadPresignedUrl(extractKeyFromUrl(url))
    : url

const loadOrCompute = async (sceneId: string): Promise<Waveform | null> => {
  const db = useDb()
  const [scene] = await db.select().from(scenes).where(eq(scenes.id, sceneId)).limit(1)
  if (!scene) return null

  const urls = [scene.audioVocalsUrl, scene.videoUrl].filter((url) => !!url) as string[]
  const source = [VERSION, ...urls].join('|')
  const [saved] = await db.select().from(sceneWaveforms).where(eq(sceneWaveforms.sceneId, sceneId))
  if (saved?.source === source && saved.speech) {
    const { peaks, speech, durationMs } = saved
    return { peaks, speech, durationMs, frameMs: VOICE_FRAME_MS }
  }

  let waveform: Waveform | null = null
  for (const url of urls) {
    try {
      waveform = await analyse(await signUrl(url))
      break
    } catch (err) {
      // Piste de voix supprimée ou illisible : le son de la vidéo suffit
      if (url === urls.at(-1)) throw err
      console.warn(`Piste de voix inutilisable pour la scène ${sceneId} :`, err)
    }
  }
  if (!waveform) return null

  const { peaks, speech, durationMs } = waveform
  const values = { source, peaks, speech, durationMs }
  await db
    .insert(sceneWaveforms)
    .values({ sceneId, ...values })
    .onConflictDoUpdate({ target: sceneWaveforms.sceneId, set: values })
  return waveform
}

// Plusieurs joueurs ouvrent le studio en même temps : un seul calcul par scène
const running = new Map<string, Promise<Waveform | null>>()

/** Analyse de la voix originale, calculée à la première demande puis gardée en base. */
export const getWaveform = (sceneId: string) => {
  const existing = running.get(sceneId)
  if (existing) return existing
  const promise = loadOrCompute(sceneId).finally(() => running.delete(sceneId))
  running.set(sceneId, promise)
  return promise
}
