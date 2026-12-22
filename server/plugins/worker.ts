import ffmpegPath from 'ffmpeg-static'
import ffmpeg from 'fluent-ffmpeg'
import { eq } from 'drizzle-orm'
import { useDb } from '../utils/db'
import { scenes, lines as linesSchema } from '../db/schema/index'
import { mixingQueue } from '../services/queue'

// Tell fluent-ffmpeg where the binary is
if (ffmpegPath) {
  ffmpeg.setFfmpegPath(ffmpegPath)
}

export default defineNitroPlugin(() => {
  // ─── 1. Worker de mixage (Existant) ────────────────────────────────────────
  mixingQueue.process(async (job) => {
    const data = job.data
    // Récupérer les infos de la scène
    const db = useDb()
    const [scene] = await db.select().from(scenes).where(eq(scenes.id, data.sceneId)).limit(1)

    if (!scene) throw new Error('Scene not found')

    // Fetch all lines for this scene
    const sceneLines = await db.select().from(linesSchema).where(eq(linesSchema.sceneId, scene.id))

    const { processMixJob } = await import('../utils/mixer')
    return processMixJob(data, scene, sceneLines)
  })

  console.log('👷 In-Memory Workers initialized (Mixing)')
})
