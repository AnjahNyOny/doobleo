import type { H3Event } from 'h3'

interface Counter {
  count: number
  resetAt: number
}

/** Compteur à fenêtre fixe, en mémoire (suffisant tant qu'il n'y a qu'un serveur). */
export class RateLimiter {
  private counters = new Map<string, Counter>()
  private max: number
  private windowMs: number

  constructor(max: number, windowMs: number) {
    this.max = max
    this.windowMs = windowMs
  }

  isBlocked(key: string, now = Date.now()): boolean {
    const counter = this.counters.get(key)
    return !!counter && counter.resetAt > now && counter.count >= this.max
  }

  hit(key: string, now = Date.now()) {
    const counter = this.counters.get(key)
    if (counter && counter.resetAt > now) {
      counter.count++
      return
    }
    if (this.counters.size > 10_000) this.prune(now)
    this.counters.set(key, { count: 1, resetAt: now + this.windowMs })
  }

  reset(key: string) {
    this.counters.delete(key)
  }

  private prune(now: number) {
    for (const [key, counter] of this.counters) {
      if (counter.resetAt <= now) this.counters.delete(key)
    }
  }
}

export const clientIp = (event: H3Event) =>
  getRequestIP(event, { xForwardedFor: true }) ?? 'inconnue'

export const tooManyRequests = () =>
  createError({ statusCode: 429, message: 'Trop de tentatives. Réessayez dans quelques minutes.' })

/** Compte l'appel et refuse au-delà de la limite. */
export function enforceRateLimit(limiter: RateLimiter, key: string) {
  if (limiter.isBlocked(key)) throw tooManyRequests()
  limiter.hit(key)
}
