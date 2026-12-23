import {
  MIX_PREFIX,
  MIX_TTL_MS,
  RECORDING_PREFIX,
  RECORDING_TTL_MS,
  deleteObjectsOlderThan,
} from '../utils/s3'

const SWEEP_INTERVAL_MS = 5 * 60_000

// Supprime les vidéos finales après 30 minutes, et les voix d'une partie abandonnée.
// Seuls les dossiers de session sont concernés : les médias des scènes ne sont jamais touchés.
export default defineNitroPlugin((nitroApp) => {
  const config = useRuntimeConfig()
  if (!config.s3AccessKeyId || config.s3AccessKeyId === 'CHANGE_ME') return

  const sweep = async () => {
    try {
      await deleteObjectsOlderThan(MIX_PREFIX, MIX_TTL_MS)
      await deleteObjectsOlderThan(RECORDING_PREFIX, RECORDING_TTL_MS)
    } catch (err) {
      console.error('Nettoyage du stockage impossible :', err)
    }
  }

  sweep()
  const timer = setInterval(sweep, SWEEP_INTERVAL_MS)
  nitroApp.hooks.hook('close', () => clearInterval(timer))
})
