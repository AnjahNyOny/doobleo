import type { Server as SocketServer, Socket } from 'socket.io'
import { eq } from 'drizzle-orm'
import { z } from 'zod'
import { useDb } from '../utils/db'
import { rooms } from '../db/schema/index'
import {
  MIX_TTL_MS,
  RECORDING_PREFIX,
  deleteS3Object,
  generateDownloadPresignedUrl,
} from '../utils/s3'
import { verifyTicket, type TicketPlayer } from '../utils/ticket'
import { addMixJob } from './queue'

const roomCodeSchema = z.string().length(6)
const idSchema = z.string().uuid()
const chunksSchema = z
  .array(
    z.object({
      key: z.string().max(300),
      startMs: z
        .number()
        .int()
        .min(0)
        .max(4 * 60 * 60_000),
    })
  )
  .max(500)

interface PlayerState {
  userId: string
  username: string
  socketId: string
  isConnected: boolean
  isReady: boolean
  characterIds: string[]
  chunks: { key: string; startMs: number }[]
  hasUploaded: boolean
}

// État en mémoire pour les salons (plus rapide que la DB pour la sélection des persos en temps réel)
interface RoomState {
  code: string
  hostId: string
  sceneId: string
  players: PlayerState[]
  status: 'waiting' | 'countdown' | 'playing' | 'review' | 'mixing' | 'finished'
  round: number // identifie la partie en cours, change à chaque lancement
  maxPlayers: number
  mixKey: string | null // clé de stockage, jamais envoyée aux clients
  mixUrl: string | null
  mixError: string | null
  votes: Record<string, string> // userId -> sceneId
}

// Délai laissé à un joueur déconnecté pour revenir (rechargement, coupure réseau)
const GRACE_LOBBY_MS = 10_000
const GRACE_GAME_MS = 120_000

const activeRooms = new Map<string, RoomState>()

// Ce que les clients ont le droit de voir : ni ids de socket, ni clés de stockage
const toPublicState = ({ mixKey: _mixKey, ...state }: RoomState) => ({
  ...state,
  players: state.players.map(
    ({ userId, username, isConnected, isReady, characterIds, hasUploaded }) => ({
      userId,
      username,
      isConnected,
      isReady,
      characterIds,
      hasUploaded,
    })
  ),
})

const broadcast = (io: SocketServer, state: RoomState) => {
  io.to(state.code).emit('room_state_update', toPublicState(state))
}

const resetPlayers = (state: RoomState) => {
  state.players.forEach((p) => {
    p.chunks = []
    p.hasUploaded = false
  })
  state.mixKey = null
  state.mixUrl = null
  state.mixError = null
}

const getOrLoadRoom = async (roomCode: string) => {
  const existing = activeRooms.get(roomCode)
  if (existing) return existing

  const [roomData] = await useDb().select().from(rooms).where(eq(rooms.code, roomCode)).limit(1)
  if (!roomData) return null
  if (roomData.expiresAt && roomData.expiresAt < new Date()) return null

  // Un autre joueur a pu charger le salon pendant la requête
  const loadedMeanwhile = activeRooms.get(roomCode)
  if (loadedMeanwhile) return loadedMeanwhile

  const state: RoomState = {
    code: roomCode,
    hostId: roomData.hostUserId,
    sceneId: roomData.sceneId || '',
    players: [],
    status: 'waiting',
    round: 0,
    maxPlayers: roomData.maxPlayers,
    mixKey: null,
    mixUrl: null,
    mixError: null,
    votes: {},
  }
  activeRooms.set(roomCode, state)
  return state
}

const deleteRoomIfAbandoned = (state: RoomState) => {
  if (state.status !== 'mixing' && !state.players.some((p) => p.isConnected)) {
    activeRooms.delete(state.code)
  }
}

// Lance le mixage dès que tous les joueurs ayant un personnage ont envoyé leurs prises
const startMixIfReady = (io: SocketServer, state: RoomState) => {
  if (state.status !== 'playing') return
  const dubbers = state.players.filter((p) => p.characterIds.length > 0)
  if (dubbers.length === 0 || !dubbers.every((p) => p.hasUploaded)) return

  state.status = 'mixing'
  broadcast(io, state)

  const blobs = dubbers.map((p) => ({
    userId: p.userId,
    characterIds: p.characterIds,
    chunks: p.chunks,
  }))
  const round = state.round

  addMixJob(state.code, state.sceneId, blobs)
    .then(async (key) => {
      const url = await generateDownloadPresignedUrl(key, MIX_TTL_MS / 1000)
      finishMix(io, state, round, { key, url })
    })
    .catch((err) => {
      console.error('Mix job failed:', err)
      finishMix(io, state, round, { error: 'Le mixage a échoué. Relancez une partie.' })
    })
    // Les voix ne servent plus une fois le mix terminé, réussi ou non
    .then(() => deleteRecordings(blobs.flatMap((b) => b.chunks.map((c) => c.key))))
}

const deleteRecordings = async (keys: string[]) => {
  const results = await Promise.allSettled(keys.map((key) => deleteS3Object(key)))
  const failed = results.filter((r) => r.status === 'rejected').length
  // Le nettoyage périodique repassera dessus
  if (failed > 0) console.warn(`${failed} prise(s) non supprimée(s) immédiatement`)
}

const finishMix = (
  io: SocketServer,
  state: RoomState,
  round: number,
  result: { key?: string; url?: string; error?: string }
) => {
  // L'hôte a pu revenir au salon et relancer une partie entre-temps
  if (state.round !== round || state.status !== 'mixing') return
  state.status = 'finished'
  state.mixKey = result.key ?? null
  state.mixUrl = result.url ?? null
  state.mixError = result.error ?? null
  broadcast(io, state)
  deleteRoomIfAbandoned(state)

  setTimeout(() => {
    if (state.round !== round || state.status !== 'finished' || !state.mixKey) return
    state.mixKey = null
    state.mixUrl = null
    state.mixError = 'La vidéo a expiré : elle est supprimée après 30 minutes.'
    broadcast(io, state)
  }, MIX_TTL_MS)
}

const removePlayer = (io: SocketServer, state: RoomState, player: PlayerState) => {
  // Ses prises sont déjà envoyées : on les garde pour le mix
  if (player.hasUploaded && state.status !== 'waiting') {
    player.isConnected = false
  } else {
    state.players = state.players.filter((p) => p !== player)
    startMixIfReady(io, state)
  }
  broadcast(io, state)
  deleteRoomIfAbandoned(state)
}

const leaveRooms = (io: SocketServer, socket: Socket, exceptRoom?: string) => {
  for (const state of [...activeRooms.values()]) {
    if (state.code === exceptRoom) continue
    const player = state.players.find((p) => p.socketId === socket.id)
    if (!player) continue
    socket.leave(state.code)
    removePlayer(io, state, player)
  }
}

const recordingPrefix = (state: RoomState, playerId: string) =>
  `${RECORDING_PREFIX}${state.code}/${state.round}/${playerId}/`

/** Dossier où ce joueur peut envoyer ses prises, ou null s'il n'a rien à enregistrer. */
export const getRecordingPrefix = (roomCode: string, playerId: string): string | null => {
  const state = activeRooms.get(roomCode)
  const player = state?.players.find((p) => p.userId === playerId)
  if (!state || state.status !== 'playing' || !player || player.hasUploaded) return null
  return player.characterIds.length > 0 ? recordingPrefix(state, playerId) : null
}

/** Clé de la vidéo finale, si ce joueur fait partie du salon. */
export const getRoomMix = (roomCode: string, playerId: string): string | null => {
  const state = activeRooms.get(roomCode)
  return state?.players.some((p) => p.userId === playerId) ? state.mixKey : null
}

export const initSocketManager = (io: SocketServer) => {
  // L'identité vient d'un billet signé par le serveur, jamais de ce que déclare le navigateur
  io.use((socket, next) => {
    const secret = useRuntimeConfig().session.password
    const player = verifyTicket(socket.handshake.auth?.ticket, secret)
    if (!player) return next(new Error('unauthorized'))
    socket.data.player = player
    next()
  })

  io.on('connection', (socket: Socket) => {
    const { id: userId, username } = socket.data.player as TicketPlayer

    // Salon de ce joueur, ou undefined s'il n'en fait pas partie
    const findRoom = (roomCode: unknown) => {
      const state = typeof roomCode === 'string' ? activeRooms.get(roomCode) : undefined
      const player = state?.players.find((p) => p.userId === userId)
      return state && player ? { state, player } : undefined
    }

    // ─── REJOINDRE UN SALON ──────────────────────────────────────────────────
    socket.on('join_room', async (payload) => {
      const parsed = roomCodeSchema.safeParse(payload?.roomCode)
      if (!parsed.success) return
      const roomCode = parsed.data
      try {
        const state = await getOrLoadRoom(roomCode)
        if (!state) {
          socket.emit('room_error', { message: 'Salon introuvable ou expiré.' })
          return
        }

        const existingPlayer = state.players.find((p) => p.userId === userId)
        if (!existingPlayer && state.players.length >= state.maxPlayers) {
          socket.emit('room_error', { message: 'Ce salon est complet.', isFull: true })
          return
        }

        leaveRooms(io, socket, roomCode)
        socket.join(roomCode)

        if (existingPlayer) {
          existingPlayer.socketId = socket.id
          existingPlayer.isConnected = true
          existingPlayer.username = username
        } else {
          state.players.push({
            userId,
            username,
            socketId: socket.id,
            isConnected: true,
            isReady: false,
            characterIds: [],
            chunks: [],
            hasUploaded: false,
          })
        }

        broadcast(io, state)
      } catch (err) {
        console.error('join_room failed:', err)
        socket.emit('room_error', { message: 'Impossible de rejoindre le salon.' })
      }
    })

    socket.on('leave_room', () => leaveRooms(io, socket))

    // ─── SÉLECTION DE PERSONNAGE ─────────────────────────────────────────────
    socket.on('select_character', (payload) => {
      const room = findRoom(payload?.roomCode)
      const parsed = idSchema.safeParse(payload?.characterId)
      if (!room || !parsed.success || room.state.status !== 'waiting') return
      const { state, player } = room
      const characterId = parsed.data

      // Si le joueur a déjà ce perso, on le retire
      if (player.characterIds.includes(characterId)) {
        player.characterIds = player.characterIds.filter((id) => id !== characterId)
        broadcast(io, state)
        return
      }

      // Sinon, on vérifie si un AUTRE joueur l'a déjà
      if (state.players.some((p) => p.characterIds.includes(characterId))) {
        socket.emit('room_error', {
          message: 'Personnage déjà sélectionné par un autre joueur.',
        })
        return
      }

      player.characterIds.push(characterId)
      broadcast(io, state)
    })

    // ─── ORCHESTRATION DU JEU ────────────────────────────────────────────────
    socket.on('host_start_game', (payload) => {
      const state = findRoom(payload?.roomCode)?.state
      if (!state || state.status !== 'waiting' || state.hostId !== userId) return

      if (!state.sceneId || !state.players.some((p) => p.characterIds.length > 0)) {
        socket.emit('room_error', {
          message: 'Choisissez une scène et au moins un personnage avant de lancer.',
        })
        return
      }

      state.status = 'countdown'
      state.round = Date.now()
      resetPlayers(state)
      broadcast(io, state)
      io.to(state.code).emit('start_countdown', { duration: 3 })

      setTimeout(() => {
        if (state.status !== 'countdown') return
        state.status = 'playing'
        broadcast(io, state)
      }, 3000)
    })

    // ─── RETOUR AU SALON / VOTES ─────────────────────────────────────────────
    socket.on('player_vote_scene', (payload) => {
      const state = findRoom(payload?.roomCode)?.state
      const sceneId = idSchema.safeParse(payload?.sceneId)
      if (!state || !sceneId.success) return
      state.votes[userId] = sceneId.data
      broadcast(io, state)
    })

    socket.on('host_return_lobby', async (payload) => {
      const state = findRoom(payload?.roomCode)?.state
      if (!state || state.hostId !== userId) return

      state.status = 'waiting'
      state.sceneId = ''
      state.votes = {}
      resetPlayers(state)
      state.players = state.players.filter((p) => p.isConnected)
      state.players.forEach((p) => {
        p.characterIds = []
        p.isReady = false
      })

      try {
        await useDb()
          .update(rooms)
          .set({ sceneId: null, status: 'waiting' })
          .where(eq(rooms.code, state.code))
      } catch (err) {
        console.error('host_return_lobby failed:', err)
      }

      broadcast(io, state)
    })

    // ─── FIN DE L'ENREGISTREMENT ET UPLOAD ───────────────────────────────────
    socket.on('audio_uploaded_chunks', (payload) => {
      const room = findRoom(payload?.roomCode)
      const chunks = chunksSchema.safeParse(payload?.chunks)
      if (!room || !chunks.success) return
      const { state, player } = room
      if (state.status !== 'playing' || player.hasUploaded) return

      // Un joueur ne peut soumettre que les fichiers de son propre dossier
      const prefix = recordingPrefix(state, userId)
      if (!chunks.data.every((c) => c.key.startsWith(prefix) && !c.key.includes('..'))) return

      player.chunks = chunks.data
      player.hasUploaded = true
      broadcast(io, state)
      startMixIfReady(io, state)
    })

    // ─── DECONNEXION ─────────────────────────────────────────────────────────
    // On garde la place du joueur un moment : un rechargement de page ne doit rien lui faire perdre.
    socket.on('disconnect', () => {
      for (const state of activeRooms.values()) {
        const player = state.players.find((p) => p.socketId === socket.id)
        if (!player) continue

        player.isConnected = false
        broadcast(io, state)

        const grace = state.status === 'waiting' ? GRACE_LOBBY_MS : GRACE_GAME_MS
        setTimeout(() => {
          const isStillAway = !player.isConnected && player.socketId === socket.id
          if (isStillAway && state.players.includes(player)) removePlayer(io, state, player)
        }, grace)
      }
    })
  })
}

// Export a method to broadcast room state from HTTP endpoints
export const updateRoomScene = (io: SocketServer, roomCode: string, sceneId: string) => {
  const state = activeRooms.get(roomCode)
  if (state) {
    state.sceneId = sceneId
    state.votes = {} // On reset les votes quand une scène est choisie
    broadcast(io, state)
  }
}
