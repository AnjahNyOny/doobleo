import { defineConfig } from 'drizzle-kit'
import 'dotenv/config'

export default defineConfig({
  schema: './server/db/schema/index.ts',
  out: './server/db/migrations',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env.DATABASE_URL!,
  },
  verbose: true,
  // Render n’a pas de terminal : une confirmation bloquerait le déploiement.
  // Les changements qui perdraient des données restent refusés.
  strict: false,
})
