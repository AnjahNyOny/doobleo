import { requireAdmin } from '../../utils/guards'
import { mixingQueue } from '../../services/queue'

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const mixingCounts = await mixingQueue.getJobCounts()

  return {
    success: true,
    mixing: mixingCounts,
  }
})
