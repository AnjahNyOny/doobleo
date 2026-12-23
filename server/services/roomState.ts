export interface Chunk {
  key: string
  startMs: number
}

export interface PlayerState {
  userId: string
  username: string
  socketId: string // vide tant que le joueur n'est pas revenu après un redémarrage
  isConnected: boolean
  isReady: boolean
  characterIds: string[]
  chunks: Chunk[]
  hasUploaded: boolean
}

export interface RoomState {
  id: string
  code: string
  hostId: string
  sceneId: string
  players: PlayerState[]
  status: 'waiting' | 'countdown' | 'playing' | 'review' | 'mixing' | 'finished'
  round: number // identifie la partie en cours, change à chaque lancement
  maxPlayers: number
  mixKey: string | null // clé de stockage, jamais envoyée aux clients
  mixUrl: string | null
  mixExpiresAt: number | null
  mixError: string | null
  votes: Record<string, string> // userId -> sceneId
}

/** Ce qui est enregistré en base. Le reste vient de la ligne `rooms` ou de la connexion. */
export interface RoomSnapshot {
  status: RoomState['status']
  round: number
  sceneId: string
  players: Omit<PlayerState, 'socketId' | 'isConnected'>[]
  mixKey: string | null
  mixExpiresAt: number | null
  mixError: string | null
  votes: Record<string, string>
}

interface RoomRow {
  id: string
  code: string
  hostUserId: string
  sceneId: string | null
  maxPlayers: number
  liveState: RoomSnapshot | null
}

/** Copie à enregistrer, ou null si le salon est vide : il repartira de zéro. */
export const toSnapshot = (state: RoomState): RoomSnapshot | null => {
  if (state.players.length === 0) return null
  return {
    status: state.status,
    round: state.round,
    sceneId: state.sceneId,
    players: state.players.map(({ socketId: _socketId, isConnected: _isConnected, ...p }) => p),
    mixKey: state.mixKey,
    mixExpiresAt: state.mixExpiresAt,
    mixError: state.mixError,
    votes: state.votes,
  }
}

/** Reconstruit un salon depuis la base. Les joueurs sont absents jusqu'à leur reconnexion. */
export const fromRow = (row: RoomRow, now = Date.now()): RoomState => {
  const base: RoomState = {
    id: row.id,
    code: row.code,
    hostId: row.hostUserId,
    sceneId: row.sceneId ?? '',
    players: [],
    status: 'waiting',
    round: 0,
    maxPlayers: row.maxPlayers,
    mixKey: null,
    mixUrl: null,
    mixExpiresAt: null,
    mixError: null,
    votes: {},
  }

  const saved = row.liveState
  if (!saved) return base
  // Partie terminée dont la vidéo n'existe plus : rien à retrouver
  if (saved.status === 'finished' && (saved.mixExpiresAt ?? 0) <= now) return base

  return {
    ...base,
    // Au salon, la scène a pu changer pendant que le salon n'était pas en mémoire
    sceneId: saved.status === 'waiting' ? base.sceneId : saved.sceneId,
    // Le minuteur du décompte n'a pas survécu au redémarrage
    status: saved.status === 'countdown' ? 'playing' : saved.status,
    round: saved.round,
    players: saved.players.map((p) => ({ ...p, socketId: '', isConnected: false })),
    mixKey: saved.mixKey,
    mixExpiresAt: saved.mixExpiresAt,
    mixError: saved.mixError,
    votes: saved.votes,
  }
}
