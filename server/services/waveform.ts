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
import { PeakCollector } from '../utils/peaks'
import { PEAKS_PER_SECOND } from '../../shared/utils/rythmo'

const SAMPLE_RATE = 8000
// À changer si le format des pics change, pour recalculer ceux déjà en base
const ENCODING = 'v2'
const TIMEOUT_MS = 2 * 60_000

export interface Waveform {
  peaks: string // un octet par pic, en base64
  durationMs: number
}

const analyse = (file: string) =>
  new Promise<Waveform>((resolve, reject) => {
    const args = ['-v', 'error', '-i', file, '-vn', '-ac', '1', '-ar', `${SAMPLE_RATE}`]
    const child = spawn(ffmpegPath || 'ffmpeg', [...args, '-f', 's16le', 'pipe:1'], {
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: TIMEOUT_MS,
    })
    const collector = new PeakCollector(SAMPLE_RATE)
    child.stdout.on('data', (chunk: Buffer) => collector.push(chunk))
    child.on('error', reject)
    child.on('close', (exitCode) => {
      const peaks = collector.finish()
      if (exitCode !== 0 || peaks.length === 0) {
        reject(new Error(`Analyse audio impossible (code ${exitCode})`))
        return
      }
      const durationMs = Math.round((peaks.length / PEAKS_PER_SECOND) * 1000)
      resolve({ peaks: peaks.toString('base64'), durationMs })
    })
  })

// Le FFmpeg embarqué plante quand il ouvre lui-même une adresse web : on télécharge d'abord
const downloadAndAnalyse = async (url: string) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'doobleo-onde-'))
  try {
    const file = path.join(tmpDir, 'source')
    await downloadFile(url, file)
    return await analyse(file)
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true })
  }
}

const loadOrCompute = async (sceneId: string): Promise<Waveform | null> => {
  const db = useDb()
  const [scene] = await db.select().from(scenes).where(eq(scenes.id, sceneId)).limit(1)
  if (!scene) return null

  const audioUrl = scene.audioVocalsUrl || scene.videoUrl
  const source = `${ENCODING}|${audioUrl}`
  const [saved] = await db.select().from(sceneWaveforms).where(eq(sceneWaveforms.sceneId, sceneId))
  if (saved?.source === source) return { peaks: saved.peaks, durationMs: saved.durationMs }

  const url = audioUrl.includes('.r2.cloudflarestorage.com')
    ? await generateDownloadPresignedUrl(extractKeyFromUrl(audioUrl))
    : audioUrl
  const waveform = await downloadAndAnalyse(url)
  await db
    .insert(sceneWaveforms)
    .values({ sceneId, source, ...waveform })
    .onConflictDoUpdate({ target: sceneWaveforms.sceneId, set: { source, ...waveform } })
  return waveform
}

// Plusieurs joueurs ouvrent le studio en même temps : un seul calcul par scène
const running = new Map<string, Promise<Waveform | null>>()

/** Forme d'onde de la voix originale, calculée à la première demande puis gardée en base. */
export const getWaveform = (sceneId: string) => {
  const existing = running.get(sceneId)
  if (existing) return existing
  const promise = loadOrCompute(sceneId).finally(() => running.delete(sceneId))
  running.set(sceneId, promise)
  return promise
}
