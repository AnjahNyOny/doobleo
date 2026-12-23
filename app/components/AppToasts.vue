<script setup lang="ts">
const { toasts } = useToast()
</script>

<template>
  <div class="toasts" role="status" aria-live="polite">
    <TransitionGroup name="toast">
      <div v-for="toast in toasts" :key="toast.id" class="toast" :class="toast.type">
        {{ toast.message }}
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.toasts {
  position: fixed;
  left: 50%;
  bottom: 1.5rem;
  z-index: 10000;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 0.5rem;
  width: min(92vw, 420px);
  pointer-events: none;
}
.toast {
  background: var(--text-main);
  color: var(--bg-main);
  border-radius: var(--radius);
  padding: 0.75rem 1.1rem;
  font-size: 0.95rem;
  font-weight: 500;
  text-align: center;
  box-shadow: var(--shadow-md);
}
.toast.error {
  background: var(--danger-solid);
  color: #fff;
}
.toast-enter-active,
.toast-leave-active {
  transition: all 0.2s ease;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateY(8px);
}
</style>
