<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch } from 'vue'
import { ArrowLeft, Menu, MicOff, Rocket } from 'lucide-vue-next'

definePageMeta({ title: 'Studio — Doobleo', hasThemeToggle: true })

const route = useRoute()
const router = useRouter()
const code = route.params.code as string

const { joinRoom, listen, emitUntilSaved, disconnect } = useSocket()

const { player } = usePlayer()
const { showError } = useToast()
const userId = computed(() => player.value?.id ?? '')

// ─── INITIALISATION ────────────────────────────────────────────────────────
const { data: roomInfo } = await useFetch(`/api/rooms/${code}`)
if (!roomInfo.value) {
  router.push('/')
}

onMounted(() => {
  if (!player.value) {
    // Arrivé par un lien : on choisit d'abord un pseudo, le code est gardé
    router.push({ path: '/', query: { salon: code } })
    return
  }
  joinRoom({ roomCode: code })
})

// ─── AUDIO & VIDEO SYNC ────────────────────────────────────────────────────
interface Character {
  id: string
  name: string
  color: string
}

interface Line {
  id: string
  sceneId: string
  characterId: string
  text: string
  startMs: number
  endMs: number
  order: number
}

const state = ref<any>(null)
const myCharIds = ref<string[]>([])

const videoRef = ref<HTMLVideoElement | null>(null)
const activeLineIndex = ref(0)
const lines = ref<Line[]>((roomInfo.value?.scene?.lines as Line[]) || [])
const activeLine = computed<Line | undefined>(() => lines.value[activeLineIndex.value])

// Voix originale : elle donne le rythme du texte et les bornes de chaque extrait
const voice = shallowRef<VoiceTrack | null>(null)
const timings = computed(() => timeLines(lines.value, voice.value))
// Seuls les passages parlés sont dessinés en entier : la musique ne doit pas passer pour du texte
const voicePeaks = computed(() => {
  if (!voice.value) return null
  const { peaks, speech, frameMs } = voice.value
  const msPerPeak = 1000 / PEAKS_PER_SECOND
  return peaks.map((peak, i) => {
    const frame = Math.floor((i * msPerPeak) / frameMs)
    const isSpoken = Math.max(speech[frame] ?? 0, speech[frame + 1] ?? 0) > 0.35
    return isSpoken ? peak : peak * 0.1
  })
})
const activeWindow = computed(() =>
  activeLine.value ? timings.value.get(activeLine.value.id)?.window : undefined
)

const {
  isPlaying,
  loadMeTrack,
  loadVocalsTrack,
  loadVoiceTrack,
  playSegment,
  pause,
  stop,
  setUnassignedIntervals,
} = usePlaybackSync(videoRef)

const {
  isRecording,
  startRecording,
  stopRecording,
  recordedBlob,
  getRecordingStart,
  requestPermission,
  audioLevel,
  hasPermission,
  cleanup: releaseMicrophone,
} = useMicrophone()

const isStudioReady = ref(false)
const showMobileSidebar = ref(false)
// Prises validées (lineId -> prise)
const recordedTakes = ref<Record<string, Take>>({})

// Prise temporaire pour la réplique sélectionnée
const pendingTake = ref<Take | null>(null)

// Prise actuelle pour la réplique sélectionnée (soit validée, soit tout juste enregistrée)
const currentLineTake = computed<Take | null>(() => {
  if (!activeLine.value) return null
  return pendingTake.value || recordedTakes.value[activeLine.value.id] || null
})

// Forme d'onde de la prise, dessinée sous la voix originale. Décodée ici, prête à réécouter.
const takeWave = shallowRef<{ peaks: number[]; startMs: number } | null>(null)
watch(currentLineTake, async (take) => {
  takeWave.value = null
  if (!take) return
  const buffer = await loadVoiceTrack(take.blob)
  if (buffer && currentLineTake.value === take) {
    takeWave.value = { peaks: peaksFromBuffer(buffer), startMs: take.startMs }
  }
})

const isReviewing = ref(false)

const initUnassignedIntervals = (roomState: any) => {
  const sceneLines = lines.value || []

  // Personnages assignés à n'importe quel joueur
  const assignedCharIds = new Set<string>()
  roomState.players.forEach((p: any) => {
    if (p.characterIds) {
      p.characterIds.forEach((id: string) => assignedCharIds.add(id))
    }
  })

  const unassignedIntervals = sceneLines
    .filter((l) => !assignedCharIds.has(l.characterId))
    .map((l) => ({ startMs: l.startMs, endMs: l.endMs }))

  setUnassignedIntervals(unassignedIntervals)
}

const loadVoice = async (sceneId: string) => {
  try {
    voice.value = decodeVoice(await $fetch(`/api/scenes/${sceneId}/waveform`))
  } catch (err) {
    console.warn('Voix originale non analysée, le texte suit le créneau', err)
  }
}

onMounted(async () => {
  const scene = roomInfo.value?.scene
  if (!scene) return
  await Promise.all([
    scene.audioVocalsUrl ? loadVocalsTrack(scene.audioVocalsUrl) : null,
    scene.audioMeUrl ? loadMeTrack(scene.audioMeUrl) : null,
    loadVoice(scene.id),
    requestPermission(),
  ])
  isStudioReady.value = true
})

// Identifie la partie en cours pour retrouver ses prises après un rechargement
const takesSession = ref('')

const restoreTakes = async (session: string) => {
  for (const line of myLines.value) {
    const saved: Take | Blob | undefined = await loadTake(session, line.id)
    if (!saved || recordedTakes.value[line.id]) continue
    // Prises d'avant la mise à jour : elles commençaient avec la réplique
    recordedTakes.value[line.id] =
      saved instanceof Blob ? { blob: saved, startMs: line.startMs } : saved
  }
  const nextTodo = lines.value.findIndex(
    (l) => myCharIds.value.includes(l.characterId) && !recordedTakes.value[l.id]
  )
  if (nextTodo !== -1 && !isRecording.value && !pendingTake.value) {
    activeLineIndex.value = nextTodo
  }
}

const saveCurrentTake = (lineId: string, take: Take) => {
  recordedTakes.value[lineId] = take
  if (takesSession.value) saveTake(takesSession.value, lineId, { ...take })
}

listen('room_state_update', (roomState: any) => {
  if (roomState.status === 'waiting') {
    router.push(`/room/${code}`)
    return
  }
  if (roomState.status === 'mixing' || roomState.status === 'finished') {
    router.push(`/room/${code}/playback`)
    return
  }

  state.value = roomState

  // Mettre à jour les intervalles non assignés pour garder le son original
  initUnassignedIntervals(roomState)

  const me = roomState.players.find((p: any) => p.userId === userId.value)
  myCharIds.value = me?.characterIds ?? []

  // Se placer sur sa première réplique une seule fois : les mises à jour suivantes
  // (arrivée ou départ d'un joueur) ne doivent pas déplacer la réplique en cours.
  if (!takesSession.value && myCharIds.value.length > 0) {
    const firstMine = lines.value.findIndex((l) => myCharIds.value.includes(l.characterId))
    if (firstMine !== -1) activeLineIndex.value = firstMine
    takesSession.value = `${code}-${roomState.round}`
    restoreTakes(takesSession.value)
  }
})

// ─── NAVIGATION ────────────────────────────────────────────────────────────
const seekTo = (ms: number) => {
  if (videoRef.value) videoRef.value.currentTime = ms / 1000
}

// L'image et la bande suivent la réplique choisie
const rewind = () => {
  if (activeWindow.value && !isPlaying.value && !isRecording.value) {
    seekTo(activeWindow.value.startMs)
  }
}
watch([activeLine, isStudioReady], rewind)

const isMyTurn = computed(
  () => !!activeLine.value && myCharIds.value.includes(activeLine.value.characterId)
)

const moveLine = (step: 1 | -1) => {
  for (let i = activeLineIndex.value + step; i >= 0 && i < lines.value.length; i += step) {
    if (myCharIds.value.length === 0 || myCharIds.value.includes(lines.value[i]!.characterId)) {
      selectLine(i)
      return
    }
  }
}

const onKeydown = (e: KeyboardEvent) => {
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
  if (!isStudioReady.value || isUploading.value || isFinishOpen.value) return
  const target = e.target as HTMLElement
  if (target.closest('input, textarea, select')) return
  // Un bouton atteint au clavier garde Espace et Entrée pour lui
  if (target.closest('button, a') && (e.code === 'Space' || e.key === 'Enter')) return

  const isBusy = isRecording.value || countdown.value !== null
  const key = e.key.toLowerCase()

  if (e.code === 'Space') {
    e.preventDefault()
    if (!isBusy && !isReviewing.value) playReference()
  } else if (key === 'arrowleft') moveLine(-1)
  else if (key === 'arrowright') moveLine(1)
  else if (!isMyTurn.value) return
  else if (key === 'r') {
    if (isBusy) stopTake()
    else if (!isReviewing.value) recordTake()
  } else if (key === 'e' && !isBusy) {
    if (isReviewing.value) stopPreview()
    else playMyTake()
  } else if (key === 'enter' && !isBusy && !isReviewing.value) {
    // Sinon la même frappe activerait le bouton du dialogue qui s'ouvre
    e.preventDefault()
    validateTake()
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => window.removeEventListener('keydown', onKeydown))

// Détecte quand un nouvel enregistrement micro est disponible
watch(recordedBlob, (blob) => {
  // Annulé avant le départ de la vidéo : rien à garder
  if (blob && takeStartMs.value !== null) {
    pendingTake.value = { blob, startMs: takeStartMs.value }
  }
})

// ─── WORKFLOW LIGNE PAR LIGNE ──────────────────────────────────────────────

// 1. Écouter la référence originale
const playReference = () => {
  if (!activeLine.value || isRecording.value) return
  stopPreview()
  playSegment({ ...activeWindow.value!, mode: 'listen', onEnd: rewind })
}

// 2. Enregistrer
const COUNTDOWN_SECONDS = 3
// Le micro s'ouvre juste avant l'extrait, pour ne pas couper une attaque
const RECORD_LEAD_MS = 300
// Position du début de la prise dans la scène, connue une fois la vidéo partie
const takeStartMs = ref<number | null>(null)
const countdown = ref<number | null>(null)
let countdownTimer: ReturnType<typeof setInterval> | null = null

// Pendant le compte à rebours, la bande défile déjà : le texte arrive sous la barre au départ
const cue = ref<{ startMs: number; at: number } | null>(null)

const recordTake = async () => {
  if (!activeLine.value || countdown.value !== null) return
  stopPreview()

  // Efface l'ancienne prise (fait disparaître la courbe verte instantanément)
  pendingTake.value = null
  // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
  delete recordedTakes.value[activeLine.value.id]
  if (takesSession.value) deleteTake(takesSession.value, activeLine.value.id)

  await requestPermission()
  if (!hasPermission.value) return

  // Se caler sur la première image, puis lancer le compte à rebours
  const { startMs, endMs } = activeWindow.value!
  const leadMs = Math.min(RECORD_LEAD_MS, startMs)
  takeStartMs.value = null
  seekTo(startMs)
  cue.value = { startMs, at: performance.now() + COUNTDOWN_SECONDS * 1000 }
  countdown.value = COUNTDOWN_SECONDS
  countdownTimer = setInterval(() => {
    const remaining = (cue.value?.at ?? 0) - performance.now()
    if (remaining <= leadMs && !isRecording.value) startRecording()
    if (remaining > 0) {
      countdown.value = Math.ceil(remaining / 1000)
      return
    }
    stopCountdownTimer()

    // Fond M&E seul ou muet, jusqu'à la fin de l'extrait
    playSegment({
      startMs,
      endMs,
      mode: 'record',
      onStart: (at) => {
        // La bande suivait le compte à rebours, elle suit maintenant la vidéo
        cue.value = null
        takeStartMs.value = Math.max(0, Math.round(startMs - (at - getRecordingStart())))
      },
      onEnd: () => {
        cue.value = null
        stopRecording()
        rewind()
      },
    })
  }, 15)
}

const stopCountdownTimer = () => {
  if (countdownTimer) clearInterval(countdownTimer)
  countdownTimer = null
  countdown.value = null
}

const clearCountdown = () => {
  stopCountdownTimer()
  cue.value = null
}

// 2b. Arrêter manuellement l'enregistrement (ou annuler le compte à rebours)
const stopTake = () => {
  clearCountdown()
  stopRecording()
  pause()
  rewind()
}

// 3. Écouter ma propre prise
const playMyTake = async () => {
  const take = currentLineTake.value
  if (!take || !activeWindow.value || isRecording.value) return
  isReviewing.value = true
  await playSegment({
    ...activeWindow.value,
    mode: 'review',
    voiceStartMs: take.startMs,
    onEnd: stopPreview,
  })
}

const stopPreview = () => {
  if (!isReviewing.value) return
  pause()
  isReviewing.value = false
  rewind()
}

// 4. Valider la prise
const validateTake = () => {
  if (!activeLine.value || !currentLineTake.value) return
  stopPreview()

  saveCurrentTake(activeLine.value.id, currentLineTake.value)
  pendingTake.value = null

  // Passer à la prochaine ligne de l'un de mes personnages
  const nextMine = lines.value.findIndex(
    (l, i) => i > activeLineIndex.value && myCharIds.value.includes(l.characterId)
  )
  if (nextMine !== -1) {
    activeLineIndex.value = nextMine
  } else {
    // Dernière réplique : on revient à celles qui manquent, sinon on propose d'envoyer
    const missing = lines.value.findIndex(
      (l) => myCharIds.value.includes(l.characterId) && !recordedTakes.value[l.id]
    )
    if (missing !== -1) activeLineIndex.value = missing
    else isFinishOpen.value = true
  }
}

const selectLine = (index: number) => {
  showMobileSidebar.value = false
  if (isRecording.value || countdown.value !== null) return
  stopPreview()
  pause()

  // Sauvegarde automatique de la prise non validée si on change de ligne
  if (pendingTake.value && activeLine.value) {
    saveCurrentTake(activeLine.value.id, pendingTake.value)
  }

  activeLineIndex.value = index
  pendingTake.value = null
}

// ─── MES RÉPLIQUES ─────────────────────────────────────────────────────────
const myLines = computed(() => {
  if (!myCharIds.value.length) return []
  return lines.value.filter((l) => myCharIds.value.includes(l.characterId))
})

const completedLinesCount = computed(() => {
  return myLines.value.filter((l) => recordedTakes.value[l.id]).length
})

// ─── FIN & UPLOAD ──────────────────────────────────────────────────────────
const isUploading = ref(false)
let hasLeft = false
onUnmounted(() => (hasLeft = true))

const isFinishOpen = ref(false)
const finishDialog = ref<HTMLDialogElement | null>(null)
// Après le rendu : l'autofocus dépend du nombre de répliques manquantes
watch(
  isFinishOpen,
  (open) => {
    if (open) finishDialog.value?.showModal()
    else finishDialog.value?.close()
  },
  { flush: 'post' }
)
const missingCount = computed(() => myLines.value.length - completedLinesCount.value)

const askToFinish = () => {
  // La prise en cours compte, même si elle n'a pas été validée
  if (pendingTake.value && activeLine.value) {
    saveCurrentTake(activeLine.value.id, pendingTake.value)
    pendingTake.value = null
  }
  isFinishOpen.value = true
}

const handleEnd = async () => {
  isFinishOpen.value = false
  stopPreview()
  pause()
  stopRecording()

  // Sauvegarde automatique de la dernière prise
  if (pendingTake.value && activeLine.value) {
    saveCurrentTake(activeLine.value.id, pendingTake.value)
    pendingTake.value = null
  }

  if (!myCharIds.value.length) {
    router.push(`/room/${code}/playback`)
    return
  }

  isUploading.value = true
  try {
    const takesEntries = Object.entries(recordedTakes.value)
    const chunks: { key: string; startMs: number }[] = []

    for (const [lineId, { blob, startMs }] of takesEntries) {
      if (!lines.value.some((l) => l.id === lineId)) continue

      const { presignedUrl, key } = await $fetch<{ presignedUrl: string; key: string }>(
        '/api/recordings/upload',
        {
          method: 'POST',
          body: { roomCode: code, contentType: blob.type, size: blob.size },
          // Le serveur peut être en train de redémarrer
          retry: 5,
          retryDelay: 2000,
        }
      )

      await new Promise<void>((resolve, reject) => {
        const xhr = new XMLHttpRequest()
        xhr.onload = () => (xhr.status === 200 ? resolve() : reject(new Error('Upload failed')))
        xhr.onerror = () => reject(new Error('Network error'))
        xhr.open('PUT', presignedUrl)
        xhr.setRequestHeader('Content-Type', blob.type)
        xhr.send(blob)
      })

      chunks.push({ key, startMs })
    }

    // Notifier le salon avec tous les chunks
    await emitUntilSaved('audio_uploaded_chunks', { roomCode: code, chunks })
    clearTakes()

    router.push(`/room/${code}/playback`)
  } catch (e) {
    console.error(e)
    // La partie a continué sans nous (retour au salon par l'hôte)
    if (hasLeft) return
    showError("L'envoi a échoué. Vos prises sont gardées, réessayez.")
  } finally {
    isUploading.value = false
  }
}

const getChar = (charId: string): Character | undefined => {
  return (roomInfo.value?.scene?.characters as Character[])?.find((c) => c.id === charId)
}

onUnmounted(() => {
  stopPreview()
  stopTake()
  stop()
  releaseMicrophone()
})

const leaveStudio = () => {
  stopPreview()
  stopTake()
  disconnect()
  router.push('/')
}
</script>

<template>
  <div class="studio-page">
    <div v-if="!isStudioReady" class="overlay loading-overlay">
      <div class="spinner" />
      <p>Préparation du studio...</p>
    </div>

    <div v-if="showMobileSidebar" class="backdrop" @click="showMobileSidebar = false" />
    <StudioLineList
      :title="roomInfo?.scene?.title ?? ''"
      :lines="lines"
      :characters="roomInfo?.scene?.characters ?? []"
      :my-char-ids="myCharIds"
      :active-index="activeLineIndex"
      :done-ids="Object.keys(recordedTakes)"
      :is-open="showMobileSidebar"
      @select="selectLine"
      @close="showMobileSidebar = false"
    />

    <main class="workspace">
      <header class="workspace-header">
        <button class="btn-sm-ghost" @click="leaveStudio"><ArrowLeft :size="16" /> Quitter</button>
        <button class="btn-sm-ghost menu-btn" @click="showMobileSidebar = true">
          <Menu :size="16" /> <span class="menu-label">Répliques</span> {{ completedLinesCount }}/{{
            myLines.length
          }}
        </button>
        <div class="spacer" />
        <button
          v-if="myLines.length > 0"
          class="btn-finish"
          :class="{ 'is-complete': missingCount === 0 }"
          :disabled="
            isRecording ||
            isUploading ||
            countdown !== null ||
            (!completedLinesCount && !pendingTake)
          "
          @click="askToFinish"
        >
          <Rocket :size="16" /> Terminer
        </button>
        <ColorModeToggle />
      </header>

      <div class="stage">
        <video
          ref="videoRef"
          :src="roomInfo?.scene?.videoUrl"
          class="scene-video"
          preload="auto"
          muted
          playsinline
        />
        <div v-if="isRecording" class="rec-badge"><span class="rec-dot" /> Enregistrement</div>
        <div v-if="countdown !== null" :key="countdown" class="visual-countdown" role="status">
          {{ countdown }}
        </div>
      </div>

      <StudioRythmoBand
        :lines="lines"
        :timings="timings"
        :peaks="voicePeaks"
        :take="takeWave"
        :characters="roomInfo?.scene?.characters ?? []"
        :my-char-ids="myCharIds"
        :active-line-id="activeLine?.id"
        :video="videoRef"
        :cue="cue"
        :is-recording="isRecording"
      />

      <div class="desk">
        <div v-if="activeLine" class="current-line">
          <span
            class="char-badge"
            :style="{ '--char-color': getChar(activeLine.characterId)?.color }"
          >
            {{ getChar(activeLine.characterId)?.name || 'Personnage' }}
          </span>
          <p class="main-text">{{ activeLine.text }}</p>
        </div>

        <div v-if="isStudioReady && isMyTurn && !hasPermission" class="mic-blocked" role="alert">
          <MicOff :size="20" />
          <p>Le micro est bloqué. Autorisez-le dans votre navigateur pour enregistrer.</p>
          <button class="btn-secondary" @click="requestPermission">Réessayer</button>
        </div>
        <StudioTakeControls
          v-else-if="isMyTurn"
          :has-take="!!currentLineTake"
          :is-recording="isRecording"
          :is-reviewing="isReviewing"
          :is-counting="countdown !== null"
          :audio-level="audioLevel"
          @listen="playReference"
          @record="recordTake"
          @stop="stopTake"
          @review="playMyTake"
          @stop-review="stopPreview"
          @validate="validateTake"
        />
        <div v-else-if="activeLine" class="not-my-turn">
          <p>
            {{
              myCharIds.length > 0
                ? `Cette réplique est à ${getChar(activeLine.characterId)?.name}.`
                : 'Vous regardez cette partie sans personnage.'
            }}
          </p>
          <div class="turn-actions">
            <button class="btn-secondary btn-listen" :disabled="isPlaying" @click="playReference">
              Écouter l'extrait
            </button>
            <button
              v-if="myCharIds.length > 0"
              class="btn-primary"
              @click="selectLine(lines.findIndex((l) => l.id === myLines[0]?.id))"
            >
              Revenir à mes répliques
            </button>
          </div>
        </div>
      </div>
    </main>

    <dialog ref="finishDialog" class="finish-dialog" @close="isFinishOpen = false">
      <template v-if="missingCount > 0">
        <h2>Il manque {{ missingCount }} réplique{{ missingCount > 1 ? 's' : '' }}</h2>
        <p>Dans la vidéo finale, on n'entendra personne à ces moments-là.</p>
      </template>
      <template v-else>
        <h2>Tout est en boîte !</h2>
        <p>Vous pouvez encore refaire une prise. Une fois envoyées, elles ne changent plus.</p>
      </template>
      <div class="dialog-actions">
        <button class="btn-secondary" @click="isFinishOpen = false">
          {{ missingCount > 0 ? 'Continuer' : 'Revoir mes prises' }}
        </button>
        <button class="btn-primary btn-send" :autofocus="missingCount === 0" @click="handleEnd">
          Envoyer au mix
        </button>
      </div>
    </dialog>

    <div v-if="isUploading" class="overlay">
      <div class="spinner" />
      <p>Envoi de vos prises...</p>
    </div>
  </div>
</template>

<style scoped>
.studio-page {
  display: grid;
  grid-template-columns: 320px minmax(0, 1fr);
  height: 100vh;
  height: 100dvh;
  overflow: hidden;
  background: var(--bg-main);
}
.workspace {
  display: grid;
  /* Hauteurs fixes autour de la vidéo : rien ne bouge pendant l'enregistrement */
  grid-template-rows: auto minmax(0, 1fr) auto auto;
  min-height: 0;
}
.workspace-header {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.6rem 1rem;
}
.menu-btn {
  display: none;
}
.spacer {
  flex: 1;
}
.btn-finish {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  min-height: 40px;
  padding: 0 1rem;
  border-radius: var(--radius);
  border: 1px solid var(--border-color);
  background: transparent;
  color: var(--text-main);
  font-weight: 600;
  cursor: pointer;
}
.btn-finish.is-complete {
  background: var(--theme-accent);
  border-color: var(--theme-accent);
  color: var(--on-accent);
}
.btn-finish:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

/* ─── IMAGE ─── */
.stage {
  position: relative;
  min-height: 0;
  background: #000;
}
.scene-video {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.rec-badge {
  position: absolute;
  top: 1rem;
  left: 1rem;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0.35rem 0.8rem;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.7);
  color: #fff;
  font-size: 0.85rem;
  font-weight: 600;
}
.rec-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--rec);
  animation: blink 1.2s infinite;
}
@keyframes blink {
  50% {
    opacity: 0.3;
  }
}
.visual-countdown {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
  font-family: 'Cinzel', serif;
  font-size: clamp(5rem, 18vh, 10rem);
  font-weight: 800;
  color: #fff;
  text-shadow: 0 2px 24px rgba(0, 0, 0, 0.9);
  animation: count 1s ease-out;
}
@keyframes count {
  from {
    transform: scale(1.25);
    opacity: 0.4;
  }
  30% {
    transform: none;
    opacity: 1;
  }
}

/* ─── PUPITRE ─── */
.desk {
  display: grid;
  gap: 0.75rem;
  width: 100%;
  max-width: 980px;
  margin: 0 auto;
  padding: 0.9rem 1rem max(1rem, env(safe-area-inset-bottom));
}
.current-line {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  height: 3.2rem;
}
.char-badge {
  flex-shrink: 0;
  max-width: 35%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 0.2rem 0.7rem;
  border-radius: 999px;
  border: 2px solid var(--char-color, var(--border-color));
  font-size: 0.85rem;
  font-weight: 700;
}
.main-text {
  font-size: 1.15rem;
  font-weight: 600;
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.not-my-turn,
.mic-blocked {
  min-height: 118px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.6rem;
  text-align: center;
  color: var(--text-muted);
}
.mic-blocked {
  color: var(--danger);
}
.turn-actions,
.dialog-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: center;
  gap: 0.6rem;
}

/* ─── DIALOGUE ET CHARGEMENT ─── */
.finish-dialog {
  margin: auto;
  width: min(92vw, 440px);
  padding: 1.75rem;
  border: 1px solid var(--border-color);
  border-radius: var(--radius-lg);
  background: var(--bg-card);
  color: var(--text-main);
  text-align: center;
}
.finish-dialog::backdrop {
  background: rgba(0, 0, 0, 0.6);
}
.finish-dialog p {
  margin: 0.6rem 0 1.4rem;
  color: var(--text-muted);
}
.overlay {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 1.25rem;
  background: var(--bg-main);
}
.spinner {
  width: 44px;
  height: 44px;
  border: 4px solid var(--border-color);
  border-left-color: var(--theme-accent);
  border-radius: 50%;
  animation: spin 1s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.backdrop {
  position: fixed;
  inset: 0;
  z-index: 55;
  background: rgba(0, 0, 0, 0.5);
}

@media (max-width: 899px) {
  .menu-btn {
    white-space: nowrap;
  }
  .studio-page {
    grid-template-columns: minmax(0, 1fr);
  }
  .menu-btn {
    display: inline-flex;
  }
  .workspace-header {
    padding: 0.4rem 0.5rem;
    gap: 0.25rem;
  }
  .desk {
    gap: 0.5rem;
    padding-top: 0.6rem;
  }
  .main-text {
    font-size: 1rem;
  }
}

@media (max-width: 480px) {
  .menu-label {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }
}
</style>
