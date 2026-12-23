import { z } from 'zod'
import { requirePlayer } from '../../../utils/player'
import { getWaveform } from '../../../services/waveform'

export default defineEventHandler(async (event) => {
  await requirePlayer(event)
  const id = z.string().uuid().safeParse(getRouterParam(event, 'id'))
  const waveform = id.success ? await getWaveform(id.data) : null
  if (!waveform) throw createError({ statusCode: 404, message: 'Scène introuvable.' })
  return waveform
})
