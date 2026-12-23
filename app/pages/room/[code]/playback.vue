<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { Download, AlertTriangle, Clapperboard } from 'lucide-vue-next'

definePageMeta({ title: 'Résultat — Doobleo' })

const route = useRoute()
const code = route.params.code as string

const { joinRoom, listen, emit, disconnect } = useSocket()
const router = useRouter()

const isMixing = ref(true)
const finalVideoUrl = ref<string | null>(null)
const errorMsg = ref('')
const pendingPlayers = ref<string[]>([])

const { data: roomInfo } = await useFetch(`/api/rooms/${code}`)
const { loggedIn, user } = useUserSession()
const userId = ref('')
const username = ref('')

const isHost = computed(() => roomInfo.value?.hostUserId === userId.value)

const returnToLobby = () => {
  if (isHost.value) {
    emit('host_return_lobby', { roomCode: code, userId: userId.value })
  }
}

// L'état du salon contient le résultat : on le retrouve même après un rechargement
listen('room_state_update', (state: any) => {
  if (state.status === 'waiting') {
    router.push(`/room/${code}`)
    return
  }
  const me = state.players.find((p: any) => p.userId === userId.value)
  if (state.status === 'playing' && me?.characterIds.length > 0 && !me.hasUploaded) {
    router.push(`/room/${code}/studio`)
    return
  }

  pendingPlayers.value = state.players
    .filter((p: any) => p.characterIds.length > 0 && !p.hasUploaded)
    .map((p: any) => p.username)
  finalVideoUrl.value = state.mixUrl
  errorMsg.value = state.mixError || ''
  isMixing.value = state.status !== 'finished'
})

listen('room_error', ({ message }: { message: string }) => {
  errorMsg.value = message
  isMixing.value = false
})

onMounted(() => {
  if (loggedIn.value && user.value) {
    userId.value = user.value.id
    username.value = user.value.username
  } else {
    userId.value = sessionStorage.getItem('guestId') || ''
    username.value = sessionStorage.getItem('guestName') || ''
  }

  if (!userId.value) {
    router.push('/')
    return
  }
  joinRoom({ roomCode: code, userId: userId.value, username: username.value })
})

const downloadVideo = () => {
  if (!finalVideoUrl.value) return
  const a = document.createElement('a')
  // On utilise notre proxy pour forcer le téléchargement et éviter l'ouverture dans un nouvel onglet
  a.href = `/api/download?url=${encodeURIComponent(finalVideoUrl.value)}`
  a.download = `Doobleo_${code}.mp4`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}
</script>

<template>
  <div class="playback-page">
    <div v-if="errorMsg" class="error-container glass-card">
      <h2>Oops!</h2>
      <p>{{ errorMsg }}</p>
      <button v-if="isHost" class="btn-primary mt-4" @click="returnToLobby">Retour au salon</button>
      <NuxtLink to="/" class="btn-secondary mt-4">Retour à l'accueil</NuxtLink>
    </div>

    <div v-else-if="isMixing" class="mixing-container">
      <div class="loader-ring" />
      <template v-if="pendingPlayers.length > 0">
        <h2 class="text-gradient">On attend les autres voix...</h2>
        <p class="subtitle">Encore en studio : {{ pendingPlayers.join(', ') }}</p>
      </template>
      <template v-else>
        <h2 class="text-gradient">Mixage en cours...</h2>
        <p class="subtitle">Nos serveurs assemblent vos voix avec la vidéo originale.</p>
      </template>
    </div>

    <div v-else-if="finalVideoUrl" class="result-container">
      <div class="glass-card main-card">
        <h1 class="title">
          <Clapperboard :size="24" style="margin-right: 0.5rem" /> C'est dans la boîte !
        </h1>

        <div class="video-wrapper">
          <video :src="finalVideoUrl" controls playsinline class="final-video" />
        </div>

        <div class="actions">
          <button class="btn-primary w-full download-btn" @click="downloadVideo">
            <Download :size="16" class="icon" /> Télécharger le chef-d'œuvre
          </button>

          <div class="warning-box">
            <span class="warning-icon"><AlertTriangle :size="16" /></span>
            <p>
              Le fichier sera supprimé de nos serveurs d'ici 30 minutes. Pensez à le sauvegarder !
            </p>
          </div>

          <button v-if="isHost" class="btn-secondary w-full mt-4" @click="returnToLobby">
            Retour au salon (Choix d'une nouvelle scène)
          </button>
          <div
            v-else
            class="mt-4 text-center text-muted"
            style="color: var(--text-muted); font-size: 0.9rem"
          >
            En attente du retour au salon par l'hôte...
          </div>

          <NuxtLink
            to="/"
            class="btn-ghost w-full mt-2"
            style="
              text-align: center;
              display: block;
              color: var(--text-muted);
              text-decoration: none;
              font-size: 0.85rem;
            "
            @click="disconnect"
          >
            Quitter définitivement
          </NuxtLink>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.playback-page {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2rem;
}

.mixing-container {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 1.5rem;
  animation: fadeIn 1s;
}

.loader-ring {
  width: 80px;
  height: 80px;
  border: 6px solid rgba(124, 58, 237, 0.2);
  border-left-color: var(--primary);
  border-radius: 50%;
  animation:
    spin 1s linear infinite,
    glow 2s ease-in-out infinite alternate;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
@keyframes glow {
  from {
    box-shadow: 0 0 10px var(--primary-glow);
  }
  to {
    box-shadow: 0 0 30px var(--primary);
  }
}

.subtitle {
  color: var(--text-muted);
  max-width: 400px;
}

.result-container {
  width: 100%;
  max-width: 800px;
  animation: fadeInUp 0.8s ease-out;
}

/* .main-card styling relies on global .glass-card responsive padding */

.title {
  text-align: center;
  font-size: 1.8rem;
  margin-bottom: 1.5rem;
  color: white;
}
@media (min-width: 768px) {
  .title {
    font-size: 2.5rem;
    margin-bottom: 2rem;
  }
}

.video-wrapper {
  border-radius: var(--radius-lg);
  overflow: hidden;
  box-shadow: 0 20px 40px rgba(0, 0, 0, 0.4);
  border: 1px solid var(--border-color);
  margin-bottom: 2rem;
  background: black;
  aspect-ratio: 16/9;
}

.final-video {
  width: 100%;
  height: 100%;
  display: block;
}

.actions {
  display: flex;
  flex-direction: column;
  gap: 1rem;
}

.download-btn {
  font-size: 1.1rem;
  padding: 1rem;
}

.warning-box {
  display: flex;
  gap: 1rem;
  background: rgba(245, 158, 11, 0.1);
  border: 1px solid rgba(245, 158, 11, 0.3);
  padding: 1rem;
  border-radius: var(--radius);
  color: #fcd34d;
  font-size: 0.9rem;
  align-items: center;
}
.warning-icon {
  font-size: 1.5rem;
}

.mt-4 {
  margin-top: 1rem;
}
.w-full {
  width: 100%;
}
.error-container {
  text-align: center;
}

@keyframes fadeIn {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}
@keyframes fadeInUp {
  from {
    opacity: 0;
    transform: translateY(20px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}
</style>
