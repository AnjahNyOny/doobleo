import { createHash } from 'node:crypto'
import { and, asc, eq, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm'
import { useDb } from '../utils/db'
import { mixJobs } from '../db/schema/index'
import type { Chunk } from './roomState'

// File de mixage enregistrée en base : un redémarrage du serveur ne perd aucun mixage.
// Un mixage pris en charge est réservé par un bail, renouvelé tant que le serveur est en vie.

export interface MixJobData {
  roomCode: string
  sceneId: string
  round: number
  blobs: { userId: string; characterIds: string[]; chunks: Chunk[] }[]
}

type MixJob = typeof mixJobs.$inferSelect

const MAX_ATTEMPTS = 3
const LEASE_MS = 30_000
const RENEW_MS = 10_000
const RETRY_DELAY_MS = 5_000
const JOB_RETENTION_MS = 24 * 60 * 60_000

interface Handlers {
  /** Produit la vidéo et renvoie sa clé de stockage. */
  run: (data: MixJobData) => Promise<string>
  /** Appelé quand le mixage est terminé, réussi ou abandonné. */
  onSettled: (data: MixJobData) => Promise<void>
}

let handlers: Handlers | null = null
let isWorking = false
let isClosed = false
let wakeTimer: ReturnType<typeof setTimeout> | null = null
let current: MixJob | null = null

const fromNow = (ms: number) => new Date(Date.now() + ms)

/** Un seul mixage par partie : son identifiant est déduit du salon et de la manche. */
export const mixJobId = (roomId: string, round: number) => {
  const h = createHash('sha256').update(`${roomId}/${round}`).digest('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`
}

export const addMixJob = async (roomId: string, data: MixJobData) => {
  await useDb()
    .insert(mixJobs)
    .values({ id: mixJobId(roomId, data.round), roomId, data })
    .onConflictDoNothing()
  wakeWorker()
}

export const getMixJob = async (roomId: string, round: number) => {
  const [job] = await useDb()
    .select()
    .from(mixJobs)
    .where(eq(mixJobs.id, mixJobId(roomId, round)))
  return job
}

// Encore à nous ? `attempts` change dès qu'un autre serveur reprend le mixage.
const isStillOurs = (job: MixJob) =>
  and(eq(mixJobs.id, job.id), eq(mixJobs.status, 'processing'), eq(mixJobs.attempts, job.attempts))

const isUnfinished = inArray(mixJobs.status, ['pending', 'processing'])

const claimNext = async (): Promise<MixJob | undefined> => {
  const db = useDb()
  const next = db
    .select({ id: mixJobs.id })
    .from(mixJobs)
    .where(and(isUnfinished, or(isNull(mixJobs.lockedUntil), lte(mixJobs.lockedUntil, new Date()))))
    .orderBy(asc(mixJobs.createdAt))
    .limit(1)
    .for('update', { skipLocked: true })

  const [job] = await db
    .update(mixJobs)
    .set({
      status: 'processing',
      attempts: sql`${mixJobs.attempts} + 1`,
      lockedUntil: fromNow(LEASE_MS),
      updatedAt: new Date(),
    })
    .where(inArray(mixJobs.id, next))
    .returning()
  return job
}

/** Enregistre l'issue d'une tentative. Renvoie false si un autre serveur a repris le mixage. */
const settle = async (job: MixJob, values: Partial<typeof mixJobs.$inferInsert>) => {
  const updated = await useDb()
    .update(mixJobs)
    .set({ ...values, updatedAt: new Date() })
    .where(isStillOurs(job))
    .returning({ id: mixJobs.id })
  return updated.length > 0
}

const runJob = async (job: MixJob) => {
  const { run, onSettled } = handlers!
  const data = job.data!
  const renewal = setInterval(() => {
    settle(job, { lockedUntil: fromNow(LEASE_MS) }).catch((err) =>
      console.error('Bail de mixage non renouvelé :', err)
    )
  }, RENEW_MS)

  let result: Partial<typeof mixJobs.$inferInsert>
  try {
    // Au-delà, c'est probablement ce mixage qui fait tomber le serveur
    if (job.attempts > MAX_ATTEMPTS) throw new Error('Serveur interrompu pendant le mixage')
    result = { status: 'done', outputKey: await run(data), lockedUntil: null }
  } catch (err) {
    console.error(`Mixage ${data.roomCode}, tentative ${job.attempts} échouée :`, err)
    const errorMessage = String(err).slice(0, 500)
    result =
      job.attempts < MAX_ATTEMPTS
        ? { status: 'pending', errorMessage, lockedUntil: fromNow(RETRY_DELAY_MS * job.attempts) }
        : { status: 'failed', errorMessage, lockedUntil: null }
  } finally {
    clearInterval(renewal)
  }

  if ((await settle(job, result)) && result.status !== 'pending') await onSettled(data)
}

// Pas d'interrogation régulière : la base peut s'endormir quand il n'y a rien à mixer.
// On ne se réveille que pour le prochain bail ou la prochaine tentative.
const scheduleWake = async () => {
  const [next] = await useDb()
    .select({ lockedUntil: mixJobs.lockedUntil })
    .from(mixJobs)
    .where(isUnfinished)
    .orderBy(sql`${mixJobs.lockedUntil} asc nulls first`)
    .limit(1)
  if (!next || isClosed) return
  const delay = Math.max(500, (next.lockedUntil?.getTime() ?? 0) - Date.now() + 100)
  if (wakeTimer) clearTimeout(wakeTimer)
  wakeTimer = setTimeout(wakeWorker, delay)
}

let wasWoken = false

/** Traite les mixages en attente, un par un. Sans effet si c'est déjà en cours. */
export const wakeWorker = async (): Promise<void> => {
  wasWoken = true
  if (isWorking || isClosed || !handlers) return
  isWorking = true
  try {
    while (wasWoken && !isClosed) {
      wasWoken = false
      while (!isClosed) {
        current = (await claimNext()) ?? null
        if (!current) break
        await runJob(current)
        current = null
      }
    }
    await scheduleWake()
  } catch (err) {
    console.error('File de mixage interrompue :', err)
    if (!isClosed) wakeTimer = setTimeout(wakeWorker, RETRY_DELAY_MS)
  } finally {
    current = null
    isWorking = false
  }
}

export const startMixWorker = (h: Handlers) => {
  handlers = h
  return wakeWorker()
}

/** Arrête la file et rend le mixage en cours, pour qu'un autre serveur le reprenne aussitôt. */
export const closeMixWorker = async () => {
  isClosed = true
  if (wakeTimer) clearTimeout(wakeTimer)
  if (!current) return
  await settle(current, { status: 'pending', lockedUntil: null })
}

export const getMixCounts = async () => {
  const rows = await useDb()
    .select({ status: mixJobs.status, count: sql<number>`count(*)::int` })
    .from(mixJobs)
    .groupBy(mixJobs.status)
  return Object.fromEntries(rows.map((r) => [r.status, r.count]))
}

export const deleteOldMixJobs = async () => {
  await useDb()
    .delete(mixJobs)
    .where(lt(mixJobs.createdAt, new Date(Date.now() - JOB_RETENTION_MS)))
}
