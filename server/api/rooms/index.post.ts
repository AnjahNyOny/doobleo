import { randomInt } from 'node:crypto'
import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { useDb } from '../../utils/db'
import { rooms, roomPlayers, scenes } from '../../db/schema/index'
import { requirePlayer } from '../../utils/player'
import { RateLimiter, enforceRateLimit } from '../../utils/rateLimit'

const limiter = new RateLimiter(20, 10 * 60_000)

const createRoomSchema = z.object({
  sceneId: z.string().uuid().optional().nullable(),
})

export default defineEventHandler(async (event) => {
  const host = await requirePlayer(event)
  enforceRateLimit(limiter, host.id)
  const body = await readValidatedBody(event, createRoomSchema.parse)
  const db = useDb()

  // 1. Vérifier si la scène existe et est publiée, si un sceneId est fourni
  if (body.sceneId) {
    const [scene] = await db.select().from(scenes).where(eq(scenes.id, body.sceneId)).limit(1)
    if (!scene || !scene.isPublished) {
      throw createError({ statusCode: 404, message: 'Scène introuvable ou non publiée.' })
    }
  }

  // 2. Générer un code unique à 6 caractères
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'
  let code = ''
  let isUnique = false

  while (!isUnique) {
    code = Array.from({ length: 6 }, () => chars[randomInt(chars.length)]).join('')
    const [existing] = await db
      .select({ id: rooms.id })
      .from(rooms)
      .where(eq(rooms.code, code))
      .limit(1)
    if (!existing) isUnique = true
  }

  // 3. Créer le salon
  const [room] = await db
    .insert(rooms)
    .values({
      code,
      sceneId: body.sceneId || null,
      hostUserId: host.id,
      status: 'waiting',
      // Expiration dans 24h par exemple
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })
    .returning()

  if (!room) {
    throw createError({ statusCode: 500, message: 'Erreur lors de la création du salon.' })
  }

  // 4. Ajouter l'hôte comme joueur dans la room (table room_players)
  const [player] = await db
    .insert(roomPlayers)
    .values({
      roomId: room.id,
      userId: host.id,
      username: host.username,
      avatarUrl: host.avatarUrl,
      isGuest: host.isGuest,
      isConnected: false, // Sera true quand il se connectera au websocket
    })
    .returning()

  return {
    room,
    player,
  }
})
