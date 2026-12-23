<script setup lang="ts">
import { Check, Headphones, Mic, Pause, Play, Square } from 'lucide-vue-next'

const props = defineProps<{
  hasTake: boolean
  isRecording: boolean
  isReviewing: boolean
  isCounting: boolean
  audioLevel: number
}>()

defineEmits<{ listen: []; record: []; stop: []; review: []; stopReview: []; validate: [] }>()

const isBusy = computed(() => props.isRecording || props.isCounting)

// Après un clic de souris, on rend le clavier aux raccourcis du studio
const releaseFocus = (e: MouseEvent) => {
  if (e.detail > 0) (document.activeElement as HTMLElement | null)?.blur()
}
</script>

<template>
  <div class="controls" @click="releaseFocus">
    <button class="action btn-listen" :disabled="isBusy || isReviewing" @click="$emit('listen')">
      <span class="action-icon"><Play :size="20" /></span>
      <span class="action-label">Écouter</span>
      <kbd>Espace</kbd>
    </button>

    <button
      class="action btn-record"
      :class="{ 'is-live': isBusy }"
      :disabled="isReviewing"
      :style="{ '--level': isRecording ? audioLevel / 100 : 0 }"
      @click="isBusy ? $emit('stop') : $emit('record')"
    >
      <span class="action-icon">
        <Square v-if="isBusy" :size="24" fill="currentColor" />
        <Mic v-else :size="28" />
      </span>
      <span class="action-label">
        {{ isCounting ? 'Annuler' : isRecording ? 'Arrêter' : hasTake ? 'Refaire' : 'Enregistrer' }}
      </span>
      <kbd>R</kbd>
    </button>

    <button
      class="action btn-review"
      :disabled="!hasTake || isBusy"
      @click="isReviewing ? $emit('stopReview') : $emit('review')"
    >
      <span class="action-icon">
        <Pause v-if="isReviewing" :size="20" />
        <Headphones v-else :size="20" />
      </span>
      <span class="action-label">{{ isReviewing ? 'Pause' : 'Réécouter' }}</span>
      <kbd>E</kbd>
    </button>

    <button
      class="action btn-validate"
      :class="{ 'is-ready': hasTake && !isBusy }"
      :disabled="!hasTake || isBusy || isReviewing"
      @click="$emit('validate')"
    >
      <span class="action-icon"><Check :size="20" /></span>
      <span class="action-label">Valider</span>
      <kbd>Entrée</kbd>
    </button>
  </div>
</template>

<style scoped>
.controls {
  display: grid;
  grid-template-columns: repeat(4, minmax(72px, 108px));
  justify-content: center;
  align-items: end;
  gap: 0.25rem;
}
.action {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.35rem;
  background: none;
  border: none;
  color: var(--text-main);
  cursor: pointer;
  border-radius: var(--radius);
  padding: 0.25rem;
}
.action:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}
.action-icon {
  width: 48px;
  height: 48px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: var(--bg-card);
  border: 1px solid var(--border-color);
  transition:
    background 0.15s,
    border-color 0.15s;
}
.action:hover:not(:disabled) .action-icon {
  border-color: var(--text-main);
}
.action-label {
  font-size: 0.85rem;
  font-weight: 600;
}
kbd {
  font-family: inherit;
  font-size: 0.7rem;
  color: var(--text-muted);
}
.btn-record .action-icon {
  width: 68px;
  height: 68px;
  background: var(--rec);
  border-color: var(--rec);
  color: #fff;
  /* L'anneau suit le niveau du micro */
  box-shadow: 0 0 0 calc(var(--level) * 14px) color-mix(in srgb, var(--rec) 35%, transparent);
  transition: box-shadow 0.08s linear;
}
.btn-record.is-live .action-icon {
  background: var(--bg-card);
  color: var(--rec);
}
.btn-validate.is-ready .action-icon {
  background: var(--success);
  border-color: var(--success);
  color: var(--on-success);
}
@media (hover: none), (max-width: 899px) {
  kbd {
    display: none;
  }
}
</style>
