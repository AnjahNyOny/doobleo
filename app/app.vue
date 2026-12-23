<script setup lang="ts">
const route = useRoute()

useHead({
  htmlAttrs: { lang: 'fr' },
  title: () => (route.meta.title as string) || 'Doobleo',
  meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' }],
})
useSeoMeta({
  description:
    'Redoublez vos scènes de films préférées entre amis, directement dans le navigateur, et repartez avec la vidéo.',
  ogTitle: () => (route.meta.title as string) || 'Doobleo',
  ogDescription: 'Prêtez votre voix : doublez une scène de film entre amis.',
  ogType: 'website',
  ogLocale: 'fr_FR',
})
</script>

<template>
  <div>
    <NuxtRouteAnnouncer />
    <NuxtLayout>
      <NuxtPage />
    </NuxtLayout>
    <!-- Les pages qui ont leur propre en-tête y placent le bouton elles-mêmes -->
    <div v-if="!route.meta.hasThemeToggle" class="global-theme-toggle">
      <ColorModeToggle />
    </div>
    <AppToasts />
  </div>
</template>

<style>
.global-theme-toggle {
  position: fixed;
  top: 1.5rem;
  right: 1.5rem;
  z-index: 9999;
  background: var(--bg-card);
  border-radius: 50%;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.1);
  border: 1px solid var(--border-color);
}
</style>
