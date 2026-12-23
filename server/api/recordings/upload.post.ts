import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { generateUploadPresignedUrl } from '../../utils/s3'
import { requirePlayer } from '../../utils/player'
import { RateLimiter, enforceRateLimit } from '../../utils/rateLimit'
import { getRecordingPrefix } from '../../services/socketManager'

const MAX_TAKE_BYTES = 10 * 1024 * 1024 // plus de 5 minutes de voix

const EXTENSIONS: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
}

const uploadRequestSchema = z.object({
  roomCode: z.string().length(6),
  contentType: z.string().max(100),
  size: z.number().int().positive().max(MAX_TAKE_BYTES, 'Prise trop lourde.'),
})

const limiter = new RateLimiter(400, 60 * 60_000)

export default defineEventHandler(async (event) => {
  const player = await requirePlayer(event)
  const body = await readValidatedBody(event, uploadRequestSchema.parse)

  const extension = EXTENSIONS[body.contentType.split(';')[0]!.trim()]
  if (!extension) {
    throw createError({ statusCode: 415, message: 'Format audio non pris en charge.' })
  }

  // Seul un joueur qui double un personnage dans la partie en cours peut envoyer une prise
  const prefix = await getRecordingPrefix(body.roomCode, player.id)
  if (!prefix) {
    throw createError({ statusCode: 403, message: "Vous n'avez pas de prise à envoyer ici." })
  }
  enforceRateLimit(limiter, player.id)

  const key = `${prefix}${randomUUID()}.${extension}`
  const presignedUrl = await generateUploadPresignedUrl(key, body.contentType, 300, body.size)
  return { presignedUrl, key }
})
