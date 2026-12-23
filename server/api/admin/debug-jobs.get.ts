import { requireAdmin } from '../../utils/guards'
import { getMixCounts } from '../../services/queue'

export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  return { success: true, mixing: await getMixCounts() }
})
