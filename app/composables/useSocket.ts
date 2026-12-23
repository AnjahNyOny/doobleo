import { io, type Socket } from 'socket.io-client'

// État global pour ne pas recréer de connexion si on navigue
let socketInstance: Socket | null = null

interface JoinPayload {
  roomCode: string
}

// Dernier salon rejoint, pour y revenir tout seul après une coupure réseau
let currentRoom: JoinPayload | null = null

export const useSocket = () => {
  const config = useRuntimeConfig()

  const connect = () => {
    if (!socketInstance) {
      socketInstance = io(config.public.socketUrl, {
        // Billet redemandé à chaque connexion : il prouve l'identité du joueur et expire vite
        auth: async (callback) => {
          try {
            callback(await $fetch('/api/auth/socket-ticket'))
          } catch {
            callback({})
          }
        },
      })

      socketInstance.on('connect', () => {
        if (currentRoom) socketInstance?.emit('join_room', currentRoom)
      })

      // Billet refusé (session expirée, réseau instable) : Socket.io ne réessaie pas tout seul
      socketInstance.on('connect_error', (err) => {
        if (err.message !== 'unauthorized' || !currentRoom) return
        setTimeout(() => {
          if (currentRoom && socketInstance && !socketInstance.active) socketInstance.connect()
        }, 2000)
      })
    }
    return socketInstance
  }

  const joinRoom = (payload: JoinPayload) => {
    currentRoom = payload
    // Si la connexion n'est pas encore établie, l'événement `connect` s'en charge
    const socket = connect()
    if (socket.connected) socket.emit('join_room', payload)
    else if (!socket.active) socket.connect()
  }

  /** Écoute un événement tant que la page est affichée. À appeler dans `setup`. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const listen = (event: string, handler: (data: any) => void) => {
    if (import.meta.server) return
    const socket = connect()
    socket.on(event, handler)
    onScopeDispose(() => socket.off(event, handler))
  }

  const emit = (event: string, payload: unknown) => {
    connect().emit(event, payload)
  }

  /** Quitte le salon et ferme la connexion. */
  const disconnect = () => {
    currentRoom = null
    if (socketInstance) {
      socketInstance.emit('leave_room')
      socketInstance.disconnect()
      socketInstance = null
    }
  }

  return { joinRoom, listen, emit, disconnect }
}
