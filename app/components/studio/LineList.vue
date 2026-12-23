<script setup lang="ts">
import { Check, X } from 'lucide-vue-next'

const props = defineProps<{
  title: string
  lines: { id: string; characterId: string; text: string; startMs: number }[]
  characters: { id: string; name: string; color: string }[]
  myCharIds: string[]
  activeIndex: number
  doneIds: string[]
  isOpen: boolean
}>()
defineEmits<{ select: [index: number]; close: [] }>()

const mine = computed(() => props.lines.filter((l) => props.myCharIds.includes(l.characterId)))
const doneCount = computed(() => mine.value.filter((l) => props.doneIds.includes(l.id)).length)
const characterOf = (id: string) => props.characters.find((c) => c.id === id)

const list = ref<HTMLElement | null>(null)
watch(
  () => props.activeIndex,
  async (index) => {
    await nextTick()
    list.value?.children[index]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }
)
</script>

<template>
  <aside class="line-list" :class="{ 'is-open': isOpen }">
    <div class="list-header">
      <div class="title-row">
        <h2 class="scene-title">{{ title }}</h2>
        <button class="close" aria-label="Fermer la liste des répliques" @click="$emit('close')">
          <X :size="20" />
        </button>
      </div>
      <template v-if="mine.length > 0">
        <p class="progression-pill">{{ doneCount }} / {{ mine.length }} validées</p>
        <div class="progress">
          <div :style="{ width: `${(doneCount / mine.length) * 100}%` }" />
        </div>
      </template>
    </div>

    <div ref="list" class="rows">
      <button
        v-for="(line, index) in lines"
        :key="line.id"
        class="line-row"
        :class="{
          'is-active': activeIndex === index,
          'not-mine': !myCharIds.includes(line.characterId),
        }"
        :aria-current="activeIndex === index"
        :style="{ '--char-color': characterOf(line.characterId)?.color }"
        @click="$emit('select', index)"
      >
        <span class="line-char">
          <span class="dot" />
          {{ characterOf(line.characterId)?.name }}
          <span class="time">{{ formatDuration(line.startMs) }}</span>
          <Check v-if="doneIds.includes(line.id)" :size="16" class="done" aria-label="Validée" />
        </span>
        <span class="line-text">{{ line.text }}</span>
      </button>
    </div>
  </aside>
</template>

<style scoped>
.line-list {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--bg-card);
  border-right: 1px solid var(--border-color);
}
.list-header {
  padding: 1.25rem;
  border-bottom: 1px solid var(--border-color);
}
.title-row {
  display: flex;
  justify-content: space-between;
  align-items: start;
}
.scene-title {
  font-size: 1.15rem;
}
.close {
  display: none;
  background: none;
  border: none;
  color: var(--text-main);
  padding: 0.25rem;
  cursor: pointer;
}
.progression-pill {
  color: var(--text-muted);
  font-size: 0.85rem;
  margin-top: 0.5rem;
}
.progress {
  height: 4px;
  margin-top: 0.4rem;
  border-radius: 2px;
  background: var(--border-color);
  overflow: hidden;
}
.progress div {
  height: 100%;
  background: var(--success);
  transition: width 0.3s;
}
.rows {
  flex: 1;
  overflow-y: auto;
  padding: 0.5rem;
  scrollbar-width: thin;
}
.line-row {
  display: block;
  width: 100%;
  text-align: left;
  background: none;
  border: none;
  border-radius: var(--radius);
  padding: 0.7rem 0.8rem;
  color: var(--text-main);
  cursor: pointer;
}
.line-row:hover {
  background: var(--bg-hover);
}
.line-row.is-active {
  background: var(--bg-hover);
  box-shadow: inset 0 0 0 1px var(--char-color);
}
.line-row.not-mine .line-text {
  color: var(--text-muted);
}
.line-char {
  display: flex;
  align-items: center;
  gap: 0.4rem;
  font-size: 0.8rem;
  font-weight: 600;
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: var(--char-color);
}
.time {
  color: var(--text-muted);
  font-weight: 400;
  font-variant-numeric: tabular-nums;
}
.done {
  margin-left: auto;
  color: var(--success);
}
.line-text {
  display: block;
  margin-top: 0.2rem;
  font-size: 0.9rem;
  line-height: 1.4;
}
@media (max-width: 899px) {
  .line-list {
    position: fixed;
    inset: 0 auto 0 0;
    z-index: 60;
    width: min(340px, 88vw);
    transform: translateX(-100%);
    visibility: hidden;
    transition:
      transform 0.25s ease,
      visibility 0.25s;
    box-shadow: var(--shadow-md);
  }
  .line-list.is-open {
    transform: none;
    visibility: visible;
  }
  .close {
    display: block;
  }
}
</style>
