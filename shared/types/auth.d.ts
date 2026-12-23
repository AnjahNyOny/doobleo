declare module '#auth-utils' {
  interface User {
    id: string
    username: string
    email: string
    avatarUrl: string | null
    role: 'player' | 'admin'
  }

  interface UserSession {
    // Joueur sans compte : identité attribuée par le serveur
    guest?: { id: string; username: string }
  }
}

export {}
