<script setup lang="ts">
/**
 * Bande rythmo : le texte défile et chaque syllabe se dit quand elle passe sous la barre.
 * Chaque réplique est étirée ou resserrée pour occuper exactement sa durée.
 */
interface Line {
  id: string
  characterId: string
  text: string
  startMs: number
  endMs: number
}

const props = defineProps<{
  lines: Line[]
  characters: { id: string; name: string; color: string }[]
  myCharIds: string[]
  activeLineId?: string
  video: HTMLVideoElement | null
  /** Pendant le compte à rebours : instant (performance.now) où la réplique démarre. */
  cue: { startMs: number; at: number } | null
  isRecording: boolean
}>()

const MIN_PX_PER_SEC = 150
const MAX_PX_PER_SEC = 420
const MIN_PX_PER_CHAR = 11
const GAP_PX = 6

// Assez rapide pour que la réplique la plus dense reste lisible
const pxPerSec = computed(() => {
  const densest = props.lines.reduce((max, l) => {
    const seconds = Math.max(0.3, (l.endMs - l.startMs) / 1000)
    return Math.max(max, (l.text.length * MIN_PX_PER_CHAR) / seconds)
  }, MIN_PX_PER_SEC)
  return Math.min(densest, MAX_PX_PER_SEC)
})

// Deux répliques qui se chevauchent passent sur deux lignes
const items = computed(() => {
  const laneEnds: number[] = []
  return [...props.lines]
    .sort((a, b) => a.startMs - b.startMs)
    .map((line) => {
      let lane = laneEnds.findIndex((end) => end <= line.startMs)
      if (lane === -1) lane = laneEnds.length < 2 ? laneEnds.length : 1
      laneEnds[lane] = Math.max(laneEnds[lane] ?? 0, line.endMs)
      const width = Math.max(24, ((line.endMs - line.startMs) / 1000) * pxPerSec.value - GAP_PX)
      return {
        ...line,
        lane,
        width,
        left: (line.startMs / 1000) * pxPerSec.value,
        color: props.characters.find((c) => c.id === line.characterId)?.color ?? 'currentColor',
        isMine: props.myCharIds.includes(line.characterId),
      }
    })
})
const laneCount = computed(() => Math.max(1, ...items.value.map((i) => i.lane + 1)))

const track = ref<HTMLElement | null>(null)
let frame = 0
let lastVideoTime = -1
let lastChangeAt = 0

// `currentTime` n'avance pas à chaque image sur tous les navigateurs : on lisse entre deux valeurs
const videoTime = (now: number) => {
  const video = props.video
  if (!video) return 0
  if (video.currentTime !== lastVideoTime) {
    lastVideoTime = video.currentTime
    lastChangeAt = now
  }
  return video.paused ? lastVideoTime : lastVideoTime + Math.min(0.1, (now - lastChangeAt) / 1000)
}

const draw = (now: number) => {
  const seconds = props.cue
    ? (props.cue.startMs - Math.max(0, props.cue.at - now)) / 1000
    : videoTime(now)
  if (track.value) {
    track.value.style.transform = `translate3d(${-seconds * pxPerSec.value}px, 0, 0)`
  }
  frame = requestAnimationFrame(draw)
}

onMounted(() => (frame = requestAnimationFrame(draw)))
onUnmounted(() => cancelAnimationFrame(frame))
</script>

<template>
  <div
    class="band"
    :class="{ recording: isRecording, 'two-lanes': laneCount > 1 }"
    aria-hidden="true"
  >
    <div class="origin">
      <div ref="track" class="track">
        <div
          v-for="item in items"
          :key="item.id"
          class="line"
          :class="{ mine: item.isMine, active: item.id === activeLineId }"
          :style="{
            left: `${item.left}px`,
            width: `${item.width}px`,
            top: `${(item.lane / laneCount) * 100}%`,
            height: `${100 / laneCount}%`,
            '--line-color': item.color,
          }"
        >
          <svg width="100%" height="100%">
            <text
              x="4"
              y="50%"
              dominant-baseline="central"
              :textLength="item.width - 8"
              lengthAdjust="spacingAndGlyphs"
            >
              {{ item.text }}
            </text>
          </svg>
        </div>
      </div>
    </div>
    <div class="sync-bar" />
  </div>
</template>

<style scoped>
.band {
  --sync: 28%;
  position: relative;
  height: 64px;
  overflow: hidden;
  background: var(--band-bg);
  border-block: 1px solid var(--border-color);
}
.band.two-lanes {
  height: 84px;
}
.origin {
  position: absolute;
  inset: 0 auto 0 var(--sync);
}
.track {
  position: relative;
  height: 100%;
  will-change: transform;
}
.line {
  position: absolute;
  border-left: 2px solid var(--line-color);
  opacity: 0.45;
}
.line.mine {
  opacity: 1;
  background: color-mix(in srgb, var(--line-color) 16%, transparent);
}
.line.active {
  box-shadow: inset 0 -3px 0 var(--line-color);
}
.line text {
  fill: var(--text-main);
  font-family: 'DM Sans', sans-serif;
  font-size: 28px;
  font-weight: 600;
}
.two-lanes .line text {
  font-size: 22px;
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
@media (max-width: 600px) {
  .band {
    --sync: 22%;
    height: 56px;
  }
  .line text {
    font-size: 24px;
  }
}
</style>
