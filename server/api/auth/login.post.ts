import { compare } from 'bcryptjs'
import { eq } from 'drizzle-orm'
import { users } from '../../db/schema/index'
import { useDb } from '../../utils/db'
import { RateLimiter, clientIp, tooManyRequests } from '../../utils/rateLimit'
import { loginSchema } from '../../utils/validation'

// Échecs autorisés sur 15 minutes : par compte et adresse, puis par adresse seule
const accountLimiter = new RateLimiter(8, 15 * 60_000)
const ipLimiter = new RateLimiter(40, 15 * 60_000)

// Comparé quand l'email est inconnu, pour répondre dans le même temps que s'il existait
const DUMMY_HASH = '$2b$12$fn9APtyCOPcKuropBcTl3upptbMIoCIlsZv.vF4BMRUDWKC7xb4BG'

export default defineEventHandler(async (event) => {
  // 1. Valider le body
  const body = await readValidatedBody(event, loginSchema.parse)

  const ip = clientIp(event)
  const accountKey = `${body.email.toLowerCase()}|${ip}`
  if (accountLimiter.isBlocked(accountKey) || ipLimiter.isBlocked(ip)) throw tooManyRequests()

  const db = useDb()

  // 2. Chercher l'utilisateur par email
  const [user] = await db.select().from(users).where(eq(users.email, body.email)).limit(1)

  // Message générique pour éviter l'énumération des emails
  const invalidCredentialsError = createError({
    statusCode: 401,
    message: 'Email ou mot de passe incorrect.',
  })

  // 3. Vérifier le mot de passe
  const isValid = await compare(body.password, user?.passwordHash ?? DUMMY_HASH)
  if (!user?.passwordHash || !isValid) {
    accountLimiter.hit(accountKey)
    ipLimiter.hit(ip)
    throw invalidCredentialsError
  }
  accountLimiter.reset(accountKey)

  // 4. Créer la session
  await setUserSession(event, {
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      avatarUrl: user.avatarUrl,
      role: user.role,
    },
  })

  return {
    success: true,
    user: {
      id: user.id,
      username: user.username,
      email: user.email,
      avatarUrl: user.avatarUrl,
      role: user.role,
    },
  }
})
