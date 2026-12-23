import { requirePlayer } from '../../utils/player'
import { createTicket } from '../../utils/ticket'

export default defineEventHandler(async (event) => {
  const player = await requirePlayer(event)
  setHeader(event, 'Cache-Control', 'no-store')
  return { ticket: createTicket(player, useRuntimeConfig(event).session.password) }
})
