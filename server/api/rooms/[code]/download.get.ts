import { requirePlayer } from '../../../utils/player'
import { getRoomMix } from '../../../services/socketManager'
import { generateDownloadPresignedUrl } from '../../../utils/s3'

// Télécharge la vidéo finale du salon, réservée à ses joueurs
export default defineEventHandler(async (event) => {
  const player = await requirePlayer(event)
  const code = getRouterParam(event, 'code')!
  const mixKey = await getRoomMix(code, player.id)
  if (!mixKey) {
    throw createError({ statusCode: 404, message: "Cette vidéo n'est plus disponible." })
  }

  setHeader(event, 'Cache-Control', 'no-store')
  return sendRedirect(event, await generateDownloadPresignedUrl(mixKey, 300, `Doobleo_${code}.mp4`))
})
