import { eq } from 'drizzle-orm'
import { useDb } from '../utils/db'
import { scenes, lines } from '../db/schema/index'
import { processMixJob } from '../utils/mixer'
import {
  closeMixWorker,
  deleteOldMixJobs,
  startMixWorker,
  type MixJobData,
} from '../services/queue'
import { closeRoomStore, forgetExpiredRooms } from '../services/roomStore'
import { onMixSettled } from '../services/socketManager'

const runMix = async (data: MixJobData) => {
  const db = useDb()
  const [scene] = await db.select().from(scenes).where(eq(scenes.id, data.sceneId)).limit(1)
  if (!scene) throw new Error('Scene not found')
  const sceneLines = await db.select().from(lines).where(eq(lines.sceneId, scene.id))
  return processMixJob(data, scene, sceneLines)
}

export default defineNitroPlugin((nitroApp) => {
  // Reprend aussi les mixages interrompus par le dernier arrêt
  startMixWorker({ run: runMix, onSettled: (data) => onMixSettled(global.__io, data) })

  Promise.all([deleteOldMixJobs(), forgetExpiredRooms()]).catch((err) =>
    console.error('Nettoyage de la base impossible :', err)
  )

  // Mise en ligne d'une nouvelle version : on passe la main proprement
  let closing: Promise<unknown> | null = null
  const shutdown = () => {
    // Les navigateurs se reconnectent d'eux-mêmes à la nouvelle instance
    global.__io?.engine.close()
    closing ??= Promise.allSettled([closeMixWorker(), closeRoomStore()])
    return closing
  }
  process.once('SIGTERM', shutdown)
  nitroApp.hooks.hook('close', async () => {
    await shutdown()
  })
})
