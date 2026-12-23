import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTicket, verifyTicket } from '../server/utils/ticket.ts'
import { RateLimiter } from '../server/utils/rateLimit.ts'

const secret = 'un-secret-de-test-suffisamment-long'
const player = { id: 'guest_1', username: 'Zoé' }

test('un billet valide rend l’identité du joueur', () => {
  assert.deepEqual(verifyTicket(createTicket(player, secret), secret), player)
})

test('un billet falsifié, expiré ou d’un autre serveur est refusé', () => {
  const ticket = createTicket(player, secret)
  const forged = Buffer.from(JSON.stringify({ id: 'autre', username: 'x', exp: 9e15 }))
  assert.equal(
    verifyTicket(`${forged.toString('base64url')}.${ticket.split('.')[1]}`, secret),
    null
  )
  assert.equal(verifyTicket(createTicket(player, secret, -1), secret), null)
  assert.equal(verifyTicket(ticket, 'autre-secret'), null)
  assert.equal(verifyTicket(createTicket(player, ''), ''), null)
  assert.equal(verifyTicket(undefined, secret), null)
  assert.equal(verifyTicket('n’importe.quoi', secret), null)
})

test('le limiteur bloque après la limite puis se libère', () => {
  const limiter = new RateLimiter(2, 1000)
  limiter.hit('a', 0)
  assert.equal(limiter.isBlocked('a', 1), false)
  limiter.hit('a', 1)
  assert.equal(limiter.isBlocked('a', 2), true)
  assert.equal(limiter.isBlocked('b', 2), false)
  assert.equal(limiter.isBlocked('a', 1001), false)
})
