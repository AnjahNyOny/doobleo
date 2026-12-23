export interface CurrentPlayer {
  id: string
  username: string
  avatarUrl: string | null
}

/** Joueur courant, avec ou sans compte. Son identité est attribuée par le serveur. */
export const usePlayer = () => {
  const { user, session, fetch: refreshSession } = useUserSession()

  const player = computed<CurrentPlayer | null>(() => {
    if (user.value) return user.value
    const guest = session.value?.guest
    return guest ? { ...guest, avatarUrl: null } : null
  })

  /** Crée l'identité d'invité, ou met à jour son pseudo. */
  const setGuestName = async (username: string) => {
    if (session.value?.guest?.username === username) return
    await $fetch('/api/auth/guest', { method: 'POST', body: { username } })
    await refreshSession()
  }

  return { player, setGuestName }
}
