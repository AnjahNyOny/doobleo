<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue'
import { Check, Clapperboard, Clock, Link, RefreshCw } from 'lucide-vue-next'

definePageMeta({ title: "Salle d'attente — Doobleo", hasThemeToggle: true })

const route = useRoute()
const router = useRouter()
const code = route.params.code as string

const { joinRoom, listen, emit, disconnect } = useSocket()

// ─── ETAT DU JOUEUR ────────────────────────────────────────────────────────
const { player } = usePlayer()
const userId = computed(() => player.value?.id ?? '')

// ─── ETAT DU SALON ─────────────────────────────────────────────────────────
const { data: roomInfo, error, refresh } = await useFetch(`/api/rooms/${code}`)
if (error.value) {
  throw createError({
    statusCode: error.value.statusCode ?? 500,
    message: error.value.data?.message || 'Erreur lors du chargement du salon.',
    fatal: true,
  })
}

const socketState = ref<any>(null)
const socketError = ref('')
const countdown = ref<number | null>(null)
const availableScenes = ref<any[]>([])

const scenes = await $fetch('/api/scenes')
availableScenes.value = scenes as any[]

const isHost = computed(() => roomInfo.value?.hostUserId === userId.value)
const players = computed(() => socketState.value?.players || [])
const characters = computed(() => roomInfo.value?.scene?.characters || [])

// ─── ACTIONS ───────────────────────────────────────────────────────────────

const selectScene = async (sceneId: string) => {
  if (!isHost.value) return
  try {
    await $fetch(`/api/rooms/${code}/scene`, {
      method: 'PUT',
      body: { sceneId },
    })
    // Force refresh the room info to get the scene and characters
    await refresh()
  } catch (e: any) {
    socketError.value = e.data?.message || 'Erreur lors du choix de la scène.'
  }
}

const voteForScene = (sceneId: string) => {
  emit('player_vote_scene', { roomCode: code, sceneId })
}

const getVotersForScene = (sceneId: string) => {
  if (!socketState.value?.votes) return []
  return Object.entries(socketState.value.votes)
    .filter(([_, votedSceneId]) => votedSceneId === sceneId)
    .map(([uid, _]) => players.value.find((p: any) => p.userId === uid))
    .filter(Boolean)
}

// ─── SOCKET ────────────────────────────────────────────────────────────────
onMounted(() => {
  if (!player.value) {
    // Arrivé par un lien : on choisit d'abord un pseudo, le code est gardé
    router.push({ path: '/', query: { salon: code } })
    return
  }
  joinRoom({ roomCode: code })
})

listen('room_state_update', async (state: any) => {
  // La partie est lancée ou déjà terminée : on suit le groupe
  if (state.status === 'playing') {
    router.push(`/room/${code}/studio`)
    return
  }
  if (state.status === 'mixing' || state.status === 'finished') {
    router.push(`/room/${code}/playback`)
    return
  }

  socketState.value = state

  // Si la scène a été modifiée ou annulée (retour au lobby), on rafraîchit les infos de la room
  if (roomInfo.value && state.sceneId !== (roomInfo.value.sceneId || '')) {
    await refresh()
  }
})

let errorTimer: ReturnType<typeof setTimeout> | null = null
listen('room_error', (data: { message: string; isFull?: boolean }) => {
  socketError.value = data.message
  if (data.isFull) return // reste affiché : le joueur n'est pas entré
  if (errorTimer) clearTimeout(errorTimer)
  errorTimer = setTimeout(() => (socketError.value = ''), 4000)
})

let countdownInterval: ReturnType<typeof setInterval> | null = null
listen('start_countdown', ({ duration }: { duration: number }) => {
  if (countdownInterval) clearInterval(countdownInterval)
  countdown.value = duration
  countdownInterval = setInterval(() => {
    countdown.value = countdown.value && countdown.value > 1 ? countdown.value - 1 : null
    if (countdown.value === null && countdownInterval) clearInterval(countdownInterval)
  }, 1000)
})

onUnmounted(() => {
  // Ne pas déconnecter ici, on navigue vers studio.vue
  if (countdownInterval) clearInterval(countdownInterval)
  if (errorTimer) clearTimeout(errorTimer)
})

// ─── ACTIONS ───────────────────────────────────────────────────────────────

const selectCharacter = (charId: string) => {
  if (countdown.value !== null) return // Bloqué pendant le compte à rebours
  emit('select_character', { roomCode: code, characterId: charId })
}

const startGame = () => {
  if (!isHost.value) return
  // Optionnel: On peut avertir si des persos sont vides, mais on laisse l'hôte décider.
  emit('host_start_game', { roomCode: code })
}

const leaveRoom = () => {
  disconnect()
  router.push('/')
}

// Utilitaires UI
const getPlayerByChar = (charId: string) => {
  return players.value.find((p: any) => p.characterIds && p.characterIds.includes(charId))
}
const isCharTakenByOther = (charId: string) => {
  const p = getPlayerByChar(charId)
  return p && p.userId !== userId.value
}
const isMyChar = (charId: string) => {
  const p = getPlayerByChar(charId)
  return p && p.userId === userId.value
}

// ─── INVITATION ────────────────────────────────────────────────────────────
const { show } = useToast()
const copied = ref(false)

const invite = async () => {
  const url = `${window.location.origin}/room/${code}`
  // Sur mobile, on ouvre le menu de partage du téléphone
  if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
    try {
      await navigator.share({ title: 'Doobleo', text: 'Viens doubler une scène avec moi !', url })
    } catch {
      /* partage annulé */
    }
    return
  }
  try {
    await navigator.clipboard.writeText(url)
    copied.value = true
    setTimeout(() => (copied.value = false), 2000)
  } catch {
    show(`Donnez ce code à vos amis : ${code}`)
  }
}

// ─── AFFICHAGE ─────────────────────────────────────────────────────────────
const MAX_PLAYERS = 6
const freeSlots = computed(() =>
  socketState.value
    ? Math.max(0, (socketState.value.maxPlayers ?? MAX_PLAYERS) - players.value.length)
    : 0
)

const lineCount = (charId: string) =>
  (roomInfo.value?.scene?.lines ?? []).filter((l) => l.characterId === charId).length

const charactersOf = (p: any) => characters.value.filter((c) => p.characterIds?.includes(c.id))

const freeCharacters = computed(() => characters.value.filter((c) => !getPlayerByChar(c.id)))

// Ce qui empêche encore de lancer la partie, ou null si tout est prêt
const startBlocker = computed(() => {
  if (!roomInfo.value?.sceneId) return 'Choisissez une scène pour commencer.'
  if (!players.value.some((p: any) => p.characterIds?.length > 0)) {
    return 'Il faut au moins un personnage choisi.'
  }
  return null
})

const isChangingScene = ref(false)
const changeScene = () => {
  isChangingScene.value = true
  emit('host_return_lobby', { roomCode: code })
  setTimeout(() => (isChangingScene.value = false), 1000)
}
</script>

<template>
  <div class="room-page">
    <header class="header">
      <NuxtLink to="/" class="brand">Doobleo</NuxtLink>
      <div class="header-actions">
        <ColorModeToggle />
        <button class="btn-sm-ghost" @click="leaveRoom">Quitter</button>
      </div>
    </header>

    <div v-if="countdown !== null" class="countdown-overlay" role="status">
      <h2>Préparez-vous...</h2>
      <div :key="countdown" class="countdown-number">{{ countdown }}</div>
    </div>

    <div class="layout">
      <aside class="players-panel">
        <div class="invite">
          <p class="invite-label">Code du salon</p>
          <p class="room-code">{{ code }}</p>
          <button class="btn-secondary w-full" @click="invite">
            <Check v-if="copied" :size="16" /><Link v-else :size="16" />
            {{ copied ? 'Lien copié' : 'Inviter des amis' }}
          </button>
        </div>

        <h2 class="panel-title">Joueurs ({{ players.length }})</h2>
        <ul class="players-list">
          <li
            v-for="p in players"
            :key="p.userId"
            class="player-card"
            :class="{ 'is-away': !p.isConnected }"
          >
            <span
              class="player-avatar"
              :style="charactersOf(p)[0] && { borderColor: charactersOf(p)[0]!.color }"
            >
              {{ p.username.charAt(0).toUpperCase() }}
            </span>
            <div class="player-info">
              <span class="player-name">
                {{ p.username }}{{ p.userId === userId ? ' (vous)' : '' }}
                <span v-if="p.userId === roomInfo?.hostUserId" class="host-badge">Hôte</span>
              </span>
              <span v-if="!p.isConnected" class="player-status">Reconnexion...</span>
              <span v-else-if="charactersOf(p).length > 0" class="player-status">
                {{
                  charactersOf(p)
                    .map((c) => c.name)
                    .join(', ')
                }}
              </span>
              <span v-else class="player-status">
                {{ roomInfo?.sceneId ? 'Choisit son personnage...' : 'Dans le salon' }}
              </span>
            </div>
          </li>
          <li v-if="freeSlots > 0" class="free-slots">
            {{ freeSlots }} place{{ freeSlots > 1 ? 's' : '' }} libre{{ freeSlots > 1 ? 's' : '' }}
          </li>
        </ul>

        <div class="start-bar">
          <template v-if="isHost">
            <button class="btn-primary w-full" :disabled="!!startBlocker" @click="startGame">
              Lancer la partie
            </button>
            <p v-if="startBlocker" class="start-hint">{{ startBlocker }}</p>
            <p v-else-if="freeCharacters.length > 0" class="start-hint">
              Voix d'origine gardée pour {{ freeCharacters.map((c) => c.name).join(', ') }}.
            </p>
          </template>
          <p v-else class="start-hint">L'hôte lancera la partie quand tout le monde sera prêt.</p>
          <p v-if="socketError" class="error-msg" role="alert">{{ socketError }}</p>
        </div>
      </aside>

      <main class="scene-panel">
        <!-- ETAT 1 : Pas de scène choisie -->
        <template v-if="!roomInfo?.sceneId || !roomInfo.scene">
          <h1 class="scene-title">
            {{ isHost ? 'Quelle scène ce soir ?' : 'Votez pour une scène' }}
          </h1>
          <p class="instruction">
            {{
              isHost
                ? 'Choisissez celle que vous allez doubler. Les votes de vos amis apparaissent dessus.'
                : "L'hôte voit votre vote et choisit la scène."
            }}
          </p>
          <p v-if="availableScenes.length === 0" class="instruction">
            Aucune scène n'est publiée pour le moment.
          </p>
          <div class="scenes-grid">
            <button
              v-for="scene in availableScenes"
              :key="scene.id"
              class="scene-card"
              :class="{ 'has-my-vote': socketState?.votes?.[userId] === scene.id }"
              :aria-pressed="isHost ? undefined : socketState?.votes?.[userId] === scene.id"
              @click="isHost ? selectScene(scene.id) : voteForScene(scene.id)"
            >
              <span class="scene-thumb">
                <img v-if="scene.thumbnailUrl" :src="scene.thumbnailUrl" alt="" loading="lazy" />
                <Clapperboard v-else :size="36" />
                <span class="duration">{{ formatDuration(scene.durationMs) }}</span>
                <span v-if="getVotersForScene(scene.id).length > 0" class="votes">
                  <span
                    v-for="voter in getVotersForScene(scene.id)"
                    :key="voter.userId"
                    class="voter-dot"
                    :title="voter.username"
                  >
                    {{ voter.username.charAt(0).toUpperCase() }}
                  </span>
                </span>
              </span>
              <span class="scene-card-title">{{ scene.title }}</span>
              <span class="scene-card-desc">{{ scene.description }}</span>
            </button>
          </div>
        </template>

        <!-- ETAT 2 : Scène choisie, choix des persos -->
        <template v-else>
          <div class="scene-header">
            <video
              class="scene-preview"
              :src="roomInfo.scene.videoUrl"
              :poster="roomInfo.scene.thumbnailUrl ?? undefined"
              controls
              playsinline
              preload="metadata"
            />
            <div class="scene-about">
              <h1 class="scene-title">{{ roomInfo.scene.title }}</h1>
              <p class="scene-meta">
                <Clock :size="16" /> {{ formatDuration(roomInfo.scene.durationMs) }}
              </p>
              <p v-if="roomInfo.scene.description" class="scene-card-desc">
                {{ roomInfo.scene.description }}
              </p>
              <button
                v-if="isHost"
                class="btn-sm-ghost change-scene"
                :disabled="isChangingScene"
                @click="changeScene"
              >
                <RefreshCw :size="16" /> Changer de scène
              </button>
            </div>
          </div>

          <h2 class="cast-title">Qui doublez-vous ?</h2>
          <p class="instruction">Vous pouvez prendre plusieurs personnages.</p>
          <div class="characters-grid">
            <button
              v-for="char in characters"
              :key="char.id"
              class="character-card"
              :class="{ 'is-mine': isMyChar(char.id), 'is-taken': isCharTakenByOther(char.id) }"
              :style="{ '--char-color': char.color }"
              :disabled="isCharTakenByOther(char.id)"
              :aria-pressed="!!isMyChar(char.id)"
              @click="selectCharacter(char.id)"
            >
              <span class="char-dot"><Check v-if="isMyChar(char.id)" :size="16" /></span>
              <span class="char-content">
                <span class="char-name">{{ char.name }}</span>
                <span class="char-status">
                  <template v-if="isCharTakenByOther(char.id)">
                    Pris par {{ getPlayerByChar(char.id)?.username }}
                  </template>
                  <template v-else>
                    {{ lineCount(char.id) }} réplique{{ lineCount(char.id) > 1 ? 's' : '' }}
                  </template>
                </span>
              </span>
            </button>
          </div>
        </template>
      </main>
    </div>
  </div>
</template>

<style scoped>
.room-page {
  min-height: 100vh;
  max-width: 1280px;
  margin: 0 auto;
  padding: 1rem 1.5rem 2rem;
}
.header,
.header-actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}
.header {
  justify-content: space-between;
  margin-bottom: 1.5rem;
}
.brand {
  font-family: 'Cinzel', serif;
  font-size: 1.4rem;
  font-weight: 700;
  color: var(--text-main);
  text-decoration: none;
}
.layout {
  display: grid;
  grid-template-columns: 300px minmax(0, 1fr);
  gap: 2.5rem;
  align-items: start;
}

/* ─── JOUEURS ─── */
.players-panel {
  position: sticky;
  top: 1rem;
  display: flex;
  flex-direction: column;
  gap: 1rem;
}
.invite {
  padding: 1.25rem;
  border-radius: var(--radius-lg);
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  text-align: center;
}
.invite-label {
  font-size: 0.9rem;
  color: var(--text-muted);
}
.room-code {
  margin: 0.1rem 0 0.8rem;
  font-size: 2rem;
  font-weight: 700;
  letter-spacing: 0.18em;
  text-indent: 0.18em;
}
.panel-title {
  font-family: 'Montserrat', sans-serif;
  font-size: 1rem;
}
.players-list {
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}
.player-card {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}
.player-card.is-away {
  opacity: 0.55;
}
.player-avatar {
  flex-shrink: 0;
  width: 42px;
  height: 42px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  border: 3px solid var(--border-color);
  background: var(--theme-secondary);
  font-weight: 700;
  transition: border-color 0.2s;
}
.player-info {
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.player-name {
  font-weight: 600;
}
.player-status {
  font-size: 0.875rem;
  color: var(--text-muted);
}
.host-badge {
  margin-left: 0.3rem;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--theme-accent);
  color: var(--on-accent);
  font-size: 0.72rem;
  font-weight: 700;
}
.free-slots {
  font-size: 0.875rem;
  color: var(--text-muted);
  padding-left: calc(42px + 0.75rem);
}
.start-hint,
.error-msg {
  margin-top: 0.6rem;
  font-size: 0.875rem;
  text-align: center;
  color: var(--text-muted);
}
.error-msg {
  color: var(--danger);
}

/* ─── SCÈNES ─── */
.scene-title {
  font-size: clamp(1.6rem, 3vw, 2.2rem);
  line-height: 1.2;
}
.instruction {
  margin: 0.4rem 0 1.25rem;
  color: var(--text-muted);
}
.scenes-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 1.5rem;
}
.scene-card {
  display: flex;
  flex-direction: column;
  text-align: left;
  background: none;
  border: none;
  color: var(--text-main);
  cursor: pointer;
}
.scene-thumb {
  position: relative;
  display: grid;
  place-items: center;
  aspect-ratio: 16 / 9;
  margin-bottom: 0.7rem;
  border-radius: var(--radius);
  overflow: hidden;
  background: var(--theme-secondary);
  color: var(--text-muted);
  outline: 2px solid transparent;
  outline-offset: 3px;
  transition: outline-color 0.15s;
}
.scene-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}
.scene-card:hover .scene-thumb,
.scene-card.has-my-vote .scene-thumb {
  outline-color: var(--theme-accent);
}
.duration {
  position: absolute;
  right: 0.5rem;
  bottom: 0.5rem;
  padding: 0.1rem 0.45rem;
  border-radius: 6px;
  background: rgba(0, 0, 0, 0.75);
  color: #fff;
  font-size: 0.8rem;
  font-weight: 600;
}
.votes {
  position: absolute;
  top: 0.5rem;
  left: 0.5rem;
  display: flex;
}
.voter-dot {
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  margin-right: -6px;
  border-radius: 50%;
  border: 2px solid var(--bg-main);
  background: var(--theme-accent);
  color: var(--on-accent);
  font-size: 0.8rem;
  font-weight: 700;
}
.scene-card-title {
  font-size: 1.05rem;
  font-weight: 700;
}
.scene-card-desc {
  font-size: 0.9rem;
  color: var(--text-muted);
}
.scene-header {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
  gap: 1.5rem;
  align-items: center;
  margin-bottom: 2.25rem;
}
.scene-preview {
  width: 100%;
  aspect-ratio: 16 / 9;
  border-radius: var(--radius);
  background: #000;
}
.scene-meta {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  margin: 0.4rem 0;
  color: var(--text-muted);
}
.change-scene {
  margin: 0.75rem 0 0 -0.8rem;
}

/* ─── PERSONNAGES ─── */
.cast-title {
  font-size: 1.35rem;
}
.characters-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 0.75rem;
}
.character-card {
  display: flex;
  align-items: center;
  gap: 0.9rem;
  min-height: 72px;
  padding: 0.8rem 1rem;
  border-radius: var(--radius);
  border: 2px solid var(--border-color);
  background: var(--bg-card);
  color: var(--text-main);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s;
}
.character-card:hover:not(:disabled) {
  border-color: var(--char-color);
}
.character-card.is-mine {
  border-color: var(--char-color);
  background: color-mix(in srgb, var(--char-color) 14%, var(--bg-card));
}
.character-card.is-taken {
  opacity: 0.6;
  cursor: not-allowed;
}
.char-dot {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  background: var(--char-color);
  color: #111;
}
.char-content {
  display: flex;
  flex-direction: column;
}
.char-name {
  font-size: 1.05rem;
  font-weight: 700;
}
.char-status {
  font-size: 0.875rem;
  color: var(--text-muted);
}

/* ─── COMPTE À REBOURS ─── */
.countdown-overlay {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--bg-main) 90%, transparent);
}
.countdown-overlay h2 {
  font-size: 1.75rem;
}
.countdown-number {
  font-family: 'Cinzel', serif;
  font-size: 8rem;
  font-weight: 800;
  line-height: 1.2;
  color: var(--theme-accent);
  animation: pop 1s ease-out;
}
@keyframes pop {
  from {
    transform: scale(1.3);
    opacity: 0;
  }
  25% {
    transform: none;
    opacity: 1;
  }
}

@media (max-width: 899px) {
  .room-page {
    /* place de la barre de lancement fixée en bas */
    padding: 0.75rem 1rem 8.5rem;
  }
  .header {
    margin-bottom: 0.75rem;
  }
  .layout {
    grid-template-columns: minmax(0, 1fr);
    gap: 1.75rem;
  }
  .players-panel {
    position: static;
  }
  .invite {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    text-align: left;
    padding: 0.9rem 1rem;
  }
  .room-code {
    grid-column: 1;
    margin: 0;
    font-size: 1.5rem;
    text-indent: 0;
  }
  .invite button {
    grid-area: 1 / 2 / 3 / 3;
    width: auto;
  }
  .start-bar {
    position: fixed;
    inset: auto 0 0;
    z-index: 20;
    padding: 0.8rem 1rem max(0.8rem, env(safe-area-inset-bottom));
    background: var(--bg-card);
    border-top: 1px solid var(--border-color);
  }
  .start-bar .start-hint {
    margin-top: 0.35rem;
  }
  .scene-header {
    grid-template-columns: minmax(0, 1fr);
    gap: 1rem;
  }
}
</style>
