import { randomUUID } from 'node:crypto'
import { guestSchema } from '../../utils/validation'
import { RateLimiter, clientIp, enforceRateLimit } from '../../utils/rateLimit'

const limiter = new RateLimiter(60, 10 * 60_000)

// Crée l'identité d'un invité, ou change son pseudo s'il en a déjà une
export default defineEventHandler(async (event) => {
  enforceRateLimit(limiter, clientIp(event))
  const { username } = await readValidatedBody(event, guestSchema.parse)
  const session = await getUserSession(event)

  const guest = { id: session.guest?.id ?? `guest_${randomUUID()}`, username }
  await setUserSession(event, { guest })
  return { guest }
})
