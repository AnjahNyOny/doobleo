import { eq, lt, and, isNotNull } from 'drizzle-orm'
import { useDb } from '../utils/db'
import { rooms } from '../db/schema/index'
import { toSnapshot, type RoomState } from './roomState'

// Un seul enregistrement à la fois par salon : les changements arrivés entre-temps
// sont regroupés dans le suivant, pour que la base finisse toujours sur le dernier état.
const writes = new Map<string, { latest: RoomState | null; done: Promise<void> }>()
let isClosed = false

const writeUntilUpToDate = async (code: string) => {
  const entry = writes.get(code)!
  while (entry.latest) {
    const state = entry.latest
    entry.latest = null
    try {
      await useDb()
        .update(rooms)
        .set({ liveState: toSnapshot(state), updatedAt: new Date() })
        .where(eq(rooms.id, state.id))
    } catch (err) {
      // La partie continue en mémoire : seule la reprise après redémarrage est compromise
      console.error(`Salon ${code} non enregistré :`, err)
    }
  }
  writes.delete(code)
}

/** Enregistre l'état du salon en arrière-plan. */
export const saveRoom = (state: RoomState) => {
  if (isClosed) return
  const pending = writes.get(state.code)
  if (pending) {
    pending.latest = state
    return
  }
  const entry = { latest: state, done: Promise.resolve() }
  writes.set(state.code, entry)
  entry.done = writeUntilUpToDate(state.code)
}

/** Attend que l'état du salon soit enregistré. */
export const flushRoom = async (code: string) => {
  await writes.get(code)?.done
}

/** Termine les écritures en cours, puis n'en accepte plus : la nouvelle instance prend le relais. */
export const closeRoomStore = async () => {
  isClosed = true
  await Promise.all([...writes.values()].map((w) => w.done))
}

export const forgetExpiredRooms = async () => {
  await useDb()
    .update(rooms)
    .set({ liveState: null })
    .where(and(isNotNull(rooms.liveState), lt(rooms.expiresAt, new Date())))
}
