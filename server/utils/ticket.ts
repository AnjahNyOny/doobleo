import { createHmac, timingSafeEqual } from 'node:crypto'

export interface TicketPlayer {
  id: string
  username: string
}

const sign = (payload: string, secret: string) =>
  createHmac('sha256', secret).update(`socket-ticket:${payload}`).digest()

/**
 * Billet signé de courte durée qui prouve l'identité du joueur à Socket.io.
 * Fonctionne même si le serveur temps réel est sur un autre domaine que le site.
 */
export function createTicket(player: TicketPlayer, secret: string, ttlMs = 60_000): string {
  const payload = Buffer.from(
    JSON.stringify({ id: player.id, username: player.username, exp: Date.now() + ttlMs })
  ).toString('base64url')
  return `${payload}.${sign(payload, secret).toString('base64url')}`
}

export function verifyTicket(ticket: unknown, secret: string): TicketPlayer | null {
  if (typeof ticket !== 'string' || !secret) return null
  const [payload, signature] = ticket.split('.')
  if (!payload || !signature) return null

  const expected = sign(payload, secret)
  const received = Buffer.from(signature, 'base64url')
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null

  const { id, username, exp } = JSON.parse(Buffer.from(payload, 'base64url').toString())
  return exp > Date.now() ? { id, username } : null
}
