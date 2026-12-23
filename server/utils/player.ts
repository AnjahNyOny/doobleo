import type { H3Event } from 'h3'

export interface Player {
  id: string
  username: string
  avatarUrl: string | null
  isGuest: boolean
}

/** Identité du joueur (compte ou invité), lue dans la session scellée par le serveur. */
export async function getPlayer(event: H3Event): Promise<Player | null> {
  const { user, guest } = await getUserSession(event)
  if (user) {
    return { id: user.id, username: user.username, avatarUrl: user.avatarUrl, isGuest: false }
  }
  if (guest) return { ...guest, avatarUrl: null, isGuest: true }
  return null
}

export async function requirePlayer(event: H3Event): Promise<Player> {
  const player = await getPlayer(event)
  if (!player) {
    throw createError({ statusCode: 401, message: 'Choisissez un pseudo ou connectez-vous.' })
  }
  return player
}
