<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed, watch } from 'vue'
import WaveSurfer from 'wavesurfer.js'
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
const waveformContainerRef = ref<HTMLElement | null>(null)
let wavesurfer: WaveSurfer | null = null

// Init WaveSurfer when elements are ready
watch(
  [videoRef, waveformContainerRef],
  async ([videoEl, containerEl]) => {
    if (videoEl && containerEl && roomInfo.value?.scene?.videoUrl && !wavesurfer) {
      wavesurfer = WaveSurfer.create({
        container: containerEl,
        waveColor: 'rgba(203, 153, 126, 0.55)',
        progressColor: 'rgba(203, 153, 126, 0.55)',
        cursorColor: 'transparent', // On cache le curseur puisque c'est statique pour la durée
        height: 48,
        normalize: true,
        barWidth: 2,
        barGap: 1,
        barRadius: 2,
        hideScrollbar: true, // Cache la scrollbar
        interact: false, // Statistique
      })

      const { id, audioVocalsUrl, videoUrl } = roomInfo.value.scene
      try {
        // Calculée par le serveur : inutile de télécharger et décoder la piste une fois de plus
        const { peaks, durationMs } = await $fetch(`/api/scenes/${id}/waveform`)
        const values = Array.from(atob(peaks), (c) => c.charCodeAt(0) / 255)
        await wavesurfer?.load('', [values], durationMs / 1000)
      } catch (err) {
        console.warn("Forme d'onde du serveur indisponible", err)
        await wavesurfer?.load(audioVocalsUrl || videoUrl).catch(() => {})
      }
    }
  },
  { immediate: true }
)

// Synchroniser le zoom de la Waveform sur la réplique active
const activeLineIndex = ref(0)
const lines = ref<Line[]>((roomInfo.value?.scene?.lines as Line[]) || [])
const activeLine = computed<Line | undefined>(() => lines.value[activeLineIndex.value])

watch(
  [activeLine, () => wavesurfer],
  ([line, ws]) => {
    if (line && ws && waveformContainerRef.value) {
      const durationSec = (line.endMs - line.startMs) / 1000
      if (durationSec > 0) {
        const width = waveformContainerRef.value.clientWidth || 800
        const pxPerSec = width / durationSec
        ws.setOptions({ minPxPerSec: pxPerSec })

        // Petit délai pour laisser le zoom s'appliquer avant de scroller
        setTimeout(() => {
          ws.setScrollTime(line.startMs / 1000)
        }, 50)
      }
    }
  },
  { immediate: true }
)

onUnmounted(() => {
  if (wavesurfer) {
    wavesurfer.destroy()
    wavesurfer = null
  }
  if (wavesurferRecorded) {
    wavesurferRecorded.destroy()
    wavesurferRecorded = null
  }
})

const {
  isPlaying,
  currentTimeMs,
  loadMeTrack,
  loadVocalsTrack,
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
  requestPermission,
  audioLevel,
  hasPermission,
  cleanup: releaseMicrophone,
} = useMicrophone()

const isStudioReady = ref(false)
const showMobileSidebar = ref(false)
// Prises validées (lineId -> Blob)
const recordedTakes = ref<Record<string, Blob>>({})

// Prise temporaire pour la réplique sélectionnée (Blob)
const pendingBlob = ref<Blob | null>(null)

// Prise actuelle pour la réplique sélectionnée (soit validée, soit tout juste enregistrée)
const currentLineTake = computed<Blob | null>(() => {
  if (!activeLine.value) return null
  return pendingBlob.value || recordedTakes.value[activeLine.value.id] || null
})

// Init WaveSurfer recorded (Vert)
const waveformRecordedRef = ref<HTMLElement | null>(null)
let wavesurferRecorded: WaveSurfer | null = null

watch(
  [activeLine, waveformRecordedRef, currentLineTake],
  async ([line, containerEl, takeBlob]) => {
    if (!line || !containerEl) return

    if (!wavesurferRecorded) {
      wavesurferRecorded = WaveSurfer.create({
        container: containerEl,
        waveColor: 'rgba(47, 158, 100, 0.75)', // Vert translucide
        progressColor: 'rgba(47, 158, 100, 1)',
        cursorColor: 'transparent',
        height: 48,
        normalize: true,
        barWidth: 2,
        barGap: 1,
        barRadius: 2,
        hideScrollbar: true,
        interact: false,
      })
    }

    // Sync la largeur / échelle avec l'original
    const durationSec = (line.endMs - line.startMs) / 1000
    if (durationSec > 0) {
      const width = containerEl.clientWidth || 800
      const pxPerSec = width / durationSec
      wavesurferRecorded.setOptions({ minPxPerSec: pxPerSec })
    }

    if (takeBlob) {
      try {
        await wavesurferRecorded.loadBlob(takeBlob)
      } catch (err) {
        console.warn('Erreur chargement prise', err)
      }
    } else {
      wavesurferRecorded.empty()
    }
  },
  { immediate: true }
)

// L'audio player (previewAudio) est maintenant géré par wavesurferRecorded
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

onMounted(async () => {
  await requestPermission()

  if (roomInfo.value?.scene?.audioMeUrl) {
    await loadMeTrack(roomInfo.value.scene.audioMeUrl)
  }
  if (roomInfo.value?.scene?.audioVocalsUrl) {
    await loadVocalsTrack(roomInfo.value.scene.audioVocalsUrl)
  }

  isStudioReady.value = true
})

// Identifie la partie en cours pour retrouver ses prises après un rechargement
const takesSession = ref('')

const restoreTakes = async (session: string) => {
  for (const line of myLines.value) {
    const blob = await loadTake(session, line.id)
    if (blob && !recordedTakes.value[line.id]) recordedTakes.value[line.id] = blob
  }
  const nextTodo = lines.value.findIndex(
    (l) => myCharIds.value.includes(l.characterId) && !recordedTakes.value[l.id]
  )
  if (nextTodo !== -1 && !isRecording.value && !pendingBlob.value) {
    activeLineIndex.value = nextTodo
  }
}

const saveCurrentTake = (lineId: string, blob: Blob) => {
  recordedTakes.value[lineId] = blob
  if (takesSession.value) saveTake(takesSession.value, lineId, blob)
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
watch([activeLine, isStudioReady], ([line]) => {
  if (line && !isPlaying.value && !isRecording.value) seekTo(line.startMs)
})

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
  if (blob) {
    pendingBlob.value = blob
  }
})

// ─── WORKFLOW LIGNE PAR LIGNE ──────────────────────────────────────────────

// 1. Écouter la référence originale
const playReference = () => {
  if (!activeLine.value || isRecording.value) return
  stopPreview()
  playSegment(activeLine.value.startMs, activeLine.value.endMs, false)
}

// 2. Enregistrer
const COUNTDOWN_SECONDS = 3
const countdown = ref<number | null>(null)
let countdownTimer: ReturnType<typeof setInterval> | null = null

// Pendant le compte à rebours, la bande défile déjà : le texte arrive sous la barre au départ
const cue = ref<{ startMs: number; at: number } | null>(null)

const recordTake = async () => {
  if (!activeLine.value || countdown.value !== null) return
  stopPreview()

  // Efface l'ancienne prise (fait disparaître la courbe verte instantanément)
  pendingBlob.value = null
  // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
  delete recordedTakes.value[activeLine.value.id]
  if (takesSession.value) deleteTake(takesSession.value, activeLine.value.id)

  await requestPermission()
  if (!hasPermission.value) return

  // Se caler sur la première image, puis lancer le compte à rebours
  const line = activeLine.value
  seekTo(line.startMs)
  cue.value = { startMs: line.startMs, at: performance.now() + COUNTDOWN_SECONDS * 1000 }
  countdown.value = COUNTDOWN_SECONDS
  countdownTimer = setInterval(() => {
    const remaining = (cue.value?.at ?? 0) - performance.now()
    if (remaining > 0) {
      countdown.value = Math.ceil(remaining / 1000)
      return
    }
    clearCountdown()

    // Démarrer réellement l'enregistrement (fond M&E seul ou muet), jusqu'à la fin du timecode
    startRecording()
    playSegment(line.startMs, line.endMs, true, stopRecording)
  }, 30)
}

const clearCountdown = () => {
  if (countdownTimer) clearInterval(countdownTimer)
  countdownTimer = null
  countdown.value = null
  cue.value = null
}

// 2b. Arrêter manuellement l'enregistrement (ou annuler le compte à rebours)
const stopTake = () => {
  clearCountdown()
  stopRecording()
  pause()
}

// 3. Écouter ma propre prise
const playMyTake = () => {
  if (!activeLine.value || !currentLineTake.value || isRecording.value) return
  stopPreview()

  isReviewing.value = true

  // Lancer la vidéo au bon endroit
  if (videoRef.value) {
    videoRef.value.currentTime = activeLine.value.startMs / 1000
    videoRef.value.muted = true
    videoRef.value.play().catch(() => {})
  }

  if (wavesurferRecorded) {
    wavesurferRecorded.play()
    wavesurferRecorded.once('finish', () => {
      stopPreview()
    })
  }
}

const stopPreview = () => {
  if (wavesurferRecorded && wavesurferRecorded.isPlaying()) {
    wavesurferRecorded.pause()
    wavesurferRecorded.setTime(0)
  }
  if (isReviewing.value) {
    pause()
    isReviewing.value = false
  }
}

// ─── CURSEUR DE LECTURE ────────────────────────────────────────────────────
const playheadProgress = computed(() => {
  if (!activeLine.value || !currentTimeMs.value) return -1

  if (!isRecording.value && !isPlaying.value && !isReviewing.value) return -1

  const total = activeLine.value.endMs - activeLine.value.startMs
  if (total <= 0) return -1

  const relativeTime = currentTimeMs.value - activeLine.value.startMs

  if (relativeTime < 0 || relativeTime > total) return -1

  return Math.min(Math.max((relativeTime / total) * 100, 0), 100)
})

// 4. Valider la prise
const validateTake = () => {
  if (!activeLine.value || !currentLineTake.value) return
  stopPreview()

  saveCurrentTake(activeLine.value.id, currentLineTake.value)
  pendingBlob.value = null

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
  if (pendingBlob.value && activeLine.value) {
    saveCurrentTake(activeLine.value.id, pendingBlob.value)
  }

  activeLineIndex.value = index
  pendingBlob.value = null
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
  if (pendingBlob.value && activeLine.value) {
    saveCurrentTake(activeLine.value.id, pendingBlob.value)
    pendingBlob.value = null
  }
  isFinishOpen.value = true
}

const handleEnd = async () => {
  isFinishOpen.value = false
  stopPreview()
  pause()
  stopRecording()

  // Sauvegarde automatique de la dernière prise
  if (pendingBlob.value && activeLine.value) {
    saveCurrentTake(activeLine.value.id, pendingBlob.value)
    pendingBlob.value = null
  }

  if (!myCharIds.value.length) {
    router.push(`/room/${code}/playback`)
    return
  }

  isUploading.value = true
  try {
    const takesEntries = Object.entries(recordedTakes.value)
    const chunks: { key: string; startMs: number }[] = []

    for (const [lineId, blob] of takesEntries) {
      const line = lines.value.find((l) => l.id === lineId)
      if (!line) continue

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

      chunks.push({ key, startMs: line.startMs })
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
            (!completedLinesCount && !pendingBlob)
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

        <div class="waveforms" :class="{ 'has-take': currentLineTake }">
          <div ref="waveformContainerRef" class="waveform" />
          <div ref="waveformRecordedRef" class="waveform waveform-take" />
          <div
            v-show="playheadProgress >= 0"
            class="playhead"
            :style="{ left: playheadProgress + '%' }"
          />
          <p class="waveform-legend">
            <span class="legend-ref">Voix originale</span>
            <span v-if="currentLineTake" class="legend-take">Votre prise</span>
          </p>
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
.waveforms {
  position: relative;
  height: 48px;
  margin-bottom: 1.2rem;
}
.waveform {
  position: absolute;
  inset: 0;
}
.has-take .waveform:not(.waveform-take) {
  opacity: 0.45;
}
.playhead {
  position: absolute;
  inset-block: 0;
  width: 2px;
  background: var(--rec);
}
.waveform-legend {
  position: absolute;
  top: 100%;
  left: 0;
  display: flex;
  gap: 1rem;
  font-size: 0.8rem;
  color: var(--text-muted);
}
.waveform-legend span::before {
  content: '';
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: 0.35rem;
  border-radius: 2px;
  background: var(--theme-accent);
}
.legend-take::before {
  background: var(--success) !important;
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
