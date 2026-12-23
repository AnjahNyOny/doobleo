<script setup lang="ts">
/**
 * Bande rythmo : le texte et la voix originale défilent ensemble. Chaque mot se dit quand il
 * passe sous la barre. C'est le seul repère de temps du studio.
 */
const props = defineProps<{
  lines: { id: string; characterId: string }[]
  timings: Map<string, LineTiming>
  characters: { id: string; name: string; color: string }[]
  myCharIds: string[]
  activeLineId?: string
  video: HTMLVideoElement | null
  /** Tant que la vidéo n'a pas démarré : instant (performance.now) où l'extrait commence. */
  cue: { startMs: number; at: number } | null
  isRecording: boolean
  /** Voix originale, un pic par centième de seconde. */
  peaks: number[] | null
  take: { peaks: number[]; startMs: number } | null
}>()

const MIN_PX_PER_SEC = 170
const MAX_PX_PER_SEC = 420
const MIN_SQUEEZE = 0.8 // resserrement accepté pour la réplique la plus dense
const MAX_STRETCH = 1.15 // au-delà, le mot garde sa forme et un trait montre qu'il est tenu
const WORD_GAP_PX = 6
const BAR_PX = 3
const WAVE_HEIGHT = 44

const canvas = ref<HTMLCanvasElement | null>(null)
const width = ref(0)
const areFontsReady = ref(false)
const fontSize = computed(() => (width.value < 600 ? 22 : 26))
const laneHeight = computed(() => fontSize.value + 22)
const font = computed(() => `600 ${fontSize.value}px 'DM Sans', sans-serif`)

const measured = computed(() => {
  const ctx = import.meta.client ? document.createElement('canvas').getContext('2d') : null
  // `areFontsReady` : les largeurs changent quand la police arrive
  if (ctx && areFontsReady.value !== null) ctx.font = font.value
  const laneEnds: number[] = []

  return props.lines
    .flatMap((line) => {
      const timing = props.timings.get(line.id)
      return timing ? [{ line, timing }] : []
    })
    .sort((a, b) => a.timing.speech.startMs - b.timing.speech.startMs)
    .map(({ line, timing }) => {
      const { speech } = timing
      // Deux répliques dites en même temps passent sur deux lignes
      let lane = laneEnds.findIndex((end) => end <= speech.startMs + 50)
      if (lane === -1) lane = laneEnds.length < 2 ? laneEnds.length : 1
      laneEnds[lane] = Math.max(laneEnds[lane] ?? 0, speech.endMs)
      return {
        id: line.id,
        lane,
        speech,
        color: props.characters.find((c) => c.id === line.characterId)?.color ?? '#888888',
        isMine: props.myCharIds.includes(line.characterId),
        words: timing.words.map((w) => ({ ...w, width: ctx?.measureText(w.text).width ?? 0 })),
      }
    })
})
const laneCount = computed(() => Math.max(1, ...measured.value.map((i) => i.lane + 1)))
const height = computed(() => laneCount.value * laneHeight.value + WAVE_HEIGHT)

// Assez rapide pour que la réplique la plus dense reste lisible
const pxPerSec = computed(() => {
  const densest = measured.value.map(({ words }) => {
    const natural = words.reduce((sum, w) => sum + w.width + WORD_GAP_PX, 0)
    const spokenMs = words.reduce((sum, w) => sum + w.endMs - w.startMs, 0)
    return (natural * MIN_SQUEEZE) / Math.max(0.2, spokenMs / 1000)
  })
  return Math.min(MAX_PX_PER_SEC, Math.max(MIN_PX_PER_SEC, ...densest))
})

// Chaque réplique est ramenée à la même hauteur : une voix basse se lit aussi bien qu'un cri
const wave = computed(() => {
  const peaks = props.peaks
  if (!peaks) return null
  const loudest = peaks.reduce((max, p) => Math.max(max, p), 0.001)
  const levels = peaks.map((p) => p / loudest)
  for (const { speech } of measured.value) {
    const from = Math.floor((speech.startMs / 1000) * PEAKS_PER_SECOND)
    const to = Math.ceil((speech.endMs / 1000) * PEAKS_PER_SECOND)
    const top = peaks.slice(from, to).reduce((max, p) => Math.max(max, p), 0.001)
    for (let i = from; i < Math.min(to, peaks.length); i++) levels[i] = peaks[i]! / top
  }
  return levels
})
const takeWave = computed(() => {
  if (!props.take) return null
  const top = props.take.peaks.reduce((max, p) => Math.max(max, p), 0.01)
  return { levels: props.take.peaks.map((p) => p / top), startMs: props.take.startMs }
})

// ─── HORLOGE ───────────────────────────────────────────────────────────────
let lastVideoTime = -1
let lastChangeAt = 0

// `currentTime` n'avance pas à chaque image sur tous les navigateurs : on complète entre deux valeurs
const targetTime = (now: number) => {
  if (props.cue) return (props.cue.startMs + now - props.cue.at) / 1000
  const video = props.video
  if (!video) return 0
  if (video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime
    lastChangeAt = now
  }
  return video.paused ? lastVideoTime : lastVideoTime + Math.min(0.1, (now - lastChangeAt) / 1000)
}

let shown = 0
let lastFrameAt = 0
// Les petits écarts (départ de la vidéo) sont rattrapés en douceur, les sauts sont immédiats
const smoothTime = (now: number) => {
  const target = targetTime(now)
  const isMoving = !!props.cue || (!!props.video && !props.video.paused)
  const expected = shown + (now - lastFrameAt) / 1000
  lastFrameAt = now
  const gap = target - expected
  shown = isMoving && Math.abs(gap) < 0.25 ? expected + gap * 0.15 : target
  return shown
}

// ─── DESSIN ────────────────────────────────────────────────────────────────
let colors = { text: '', wave: '', take: '' }
let colorsReadAt = -Infinity
const readColors = (el: HTMLElement, now: number) => {
  if (now - colorsReadAt < 500) return
  colorsReadAt = now
  const style = getComputedStyle(el)
  const get = (name: string) => style.getPropertyValue(name).trim()
  colors = { text: get('--text-main'), wave: get('--text-muted'), take: get('--success') }
}

const drawWave = (ctx: CanvasRenderingContext2D, seconds: number, origin: number) => {
  const middle = laneCount.value * laneHeight.value + WAVE_HEIGHT / 2
  const half = WAVE_HEIGHT / 2 - 3
  const levelAt = (levels: number[], ms: number) =>
    levels[Math.round((ms / 1000) * PEAKS_PER_SECOND)] ?? 0
  const taken = takeWave.value
  const first = Math.floor((seconds * pxPerSec.value - origin) / BAR_PX)

  for (let k = Math.max(0, first); k <= first + width.value / BAR_PX + 1; k++) {
    const ms = ((k * BAR_PX) / pxPerSec.value) * 1000
    const x = k * BAR_PX - seconds * pxPerSec.value + origin
    const line = measured.value.find((i) => ms >= i.speech.startMs && ms <= i.speech.endMs)
    const isPast = x < origin

    const size = Math.max(1, Math.pow(wave.value ? levelAt(wave.value, ms) : 0, 0.7) * half)
    ctx.globalAlpha = (line?.isMine ? 0.95 : 0.4) * (isPast ? 0.45 : 1)
    ctx.fillStyle = line?.color ?? colors.wave
    // Avec une prise : la voix originale au-dessus, la vôtre en dessous
    ctx.fillRect(x, middle - size, BAR_PX - 1, taken ? size : size * 2)

    const takeMs = taken ? ms - taken.startMs : -1
    if (taken && takeMs >= 0 && takeMs < (taken.levels.length / PEAKS_PER_SECOND) * 1000) {
      const takeSize = Math.max(1, Math.pow(levelAt(taken.levels, takeMs), 0.7) * half)
      ctx.globalAlpha = isPast ? 0.5 : 1
      ctx.fillStyle = colors.take
      ctx.fillRect(x, middle + 1, BAR_PX - 1, takeSize)
    }
  }
}

const drawLines = (ctx: CanvasRenderingContext2D, seconds: number, origin: number) => {
  const toX = (ms: number) => (ms / 1000 - seconds) * pxPerSec.value + origin
  const nowMs = seconds * 1000
  ctx.font = font.value
  ctx.textBaseline = 'middle'

  for (const item of measured.value) {
    const left = toX(item.speech.startMs)
    const right = toX(item.speech.endMs)
    if (right < 0 || left > width.value) continue
    const top = item.lane * laneHeight.value
    const middle = top + laneHeight.value / 2
    const strength = item.isMine ? 1 : 0.5

    ctx.fillStyle = item.color
    ctx.globalAlpha = item.isMine ? 0.14 : 0.05
    ctx.fillRect(left, top, right - left, laneHeight.value)
    ctx.globalAlpha = strength
    ctx.fillRect(left, top, 2, laneHeight.value)
    if (item.id === props.activeLineId) {
      ctx.fillRect(left, top + laneHeight.value - 3, right - left, 3)
    }

    for (const word of item.words) {
      const x = toX(word.startMs)
      const box = toX(word.endMs) - x
      if (x > width.value || x + box < 0) continue
      const isCurrent = nowMs >= word.startMs && nowMs < word.endMs
      if (isCurrent && item.isMine) {
        ctx.globalAlpha = 0.4
        ctx.fillStyle = item.color
        ctx.fillRect(x, top + 5, box, laneHeight.value - 10)
      }

      const room = Math.max(4, box - WORD_GAP_PX)
      const scale = Math.min(MAX_STRETCH, room / Math.max(1, word.width))
      ctx.globalAlpha = strength * (nowMs >= word.endMs ? 0.4 : 1)
      ctx.fillStyle = colors.text
      ctx.save()
      ctx.translate(x + WORD_GAP_PX - 1, middle)
      ctx.scale(scale, 1)
      ctx.fillText(word.text, 0, 1)
      ctx.restore()

      const drawn = word.width * scale
      if (room - drawn > 10) {
        ctx.globalAlpha *= 0.4
        ctx.fillRect(x + drawn + WORD_GAP_PX + 3, middle + 6, room - drawn - 6, 2)
      }
    }
  }
}

let frame = 0
const draw = (now: number) => {
  frame = requestAnimationFrame(draw)
  const seconds = smoothTime(now)
  const el = canvas.value
  const ctx = el?.getContext('2d')
  if (!el || !ctx || width.value === 0) return

  readColors(el, now)
  const ratio = window.devicePixelRatio || 1
  const targetWidth = Math.round(width.value * ratio)
  const targetHeight = Math.round(height.value * ratio)
  if (el.width !== targetWidth || el.height !== targetHeight) {
    el.width = targetWidth
    el.height = targetHeight
  }
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  ctx.clearRect(0, 0, width.value, height.value)
  const origin = width.value * SYNC
  drawWave(ctx, seconds, origin)
  drawLines(ctx, seconds, origin)
}

const SYNC = 0.28
let observer: ResizeObserver | null = null
onMounted(() => {
  observer = new ResizeObserver(([entry]) => (width.value = entry!.contentRect.width))
  observer.observe(canvas.value!)
  document.fonts.load("600 26px 'DM Sans'").finally(() => (areFontsReady.value = true))
  frame = requestAnimationFrame(draw)
})
onUnmounted(() => {
  cancelAnimationFrame(frame)
  observer?.disconnect()
})
</script>

<template>
  <div
    class="band"
    :class="{ recording: isRecording }"
    :style="{ height: `${height + 2}px`, '--sync': `${SYNC * 100}%` }"
    aria-hidden="true"
  >
    <canvas ref="canvas" />
    <div class="sync-bar" />
    <div class="legend" :style="{ height: `${WAVE_HEIGHT}px` }">
      <span>Voix originale</span>
      <span v-if="take" class="legend-take">Votre prise</span>
    </div>
  </div>
</template>

<style scoped>
.band {
  position: relative;
  overflow: hidden;
  background: var(--band-bg);
  border-block: 1px solid var(--border-color);
}
canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.sync-bar {
  position: absolute;
  inset: 0 auto 0 var(--sync);
  width: 3px;
  margin-left: -1.5px;
  background: var(--theme-accent);
  transition: background 0.15s;
}
.recording .sync-bar {
  background: var(--rec);
  box-shadow: 0 0 12px var(--rec);
}
.legend {
  position: absolute;
  bottom: 0;
  left: 0;
  display: flex;
  flex-direction: column;
  justify-content: space-evenly;
  padding: 0 1.25rem 0 0.75rem;
  background: linear-gradient(to right, var(--band-bg) 80%, transparent);
  color: var(--text-muted);
  font-size: 0.75rem;
  line-height: 1.2;
}
.legend-take {
  color: var(--success);
}
@media (max-width: 600px) {
  .legend {
    display: none;
  }
}
</style>
