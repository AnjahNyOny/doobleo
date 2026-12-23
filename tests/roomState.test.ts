import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fromRow, toSnapshot, type RoomState } from '../server/services/roomState.ts'

const row = { id: 'r1', code: 'ABC123', hostUserId: 'alice', sceneId: 's2', maxPlayers: 6 }

const room = (values: Partial<RoomState>): RoomState => ({
  ...fromRow({ ...row, liveState: null }),
  sceneId: 's1',
  round: 42,
  players: [
    {
      userId: 'alice',
      username: 'Alice',
      socketId: 'abc',
      isConnected: true,
      isReady: false,
      characterIds: ['c1'],
      chunks: [{ key: 'k', startMs: 1000 }],
      hasUploaded: true,
    },
  ],
  ...values,
})

const restart = (state: RoomState, now?: number) =>
  fromRow({ ...row, liveState: JSON.parse(JSON.stringify(toSnapshot(state))) }, now)

test('une partie reprend avec ses joueurs, leurs prises et sa manche', () => {
  const restored = restart(room({ status: 'playing' }))
  assert.equal(restored.status, 'playing')
  assert.equal(restored.round, 42)
  assert.equal(restored.sceneId, 's1')
  assert.deepEqual(restored.players[0]!.chunks, [{ key: 'k', startMs: 1000 }])
  assert.equal(restored.players[0]!.isConnected, false)
  assert.equal(restored.players[0]!.socketId, '')
})

test('un décompte interrompu passe directement à la partie', () => {
  assert.equal(restart(room({ status: 'countdown' })).status, 'playing')
})

test('au salon, la scène choisie entre-temps est conservée', () => {
  assert.equal(restart(room({ status: 'waiting' })).sceneId, 's2')
})

test('un salon vide repart de zéro', () => {
  assert.equal(toSnapshot(room({ players: [] })), null)
})

test('une vidéo est retrouvée jusqu’à son expiration', () => {
  const finished = room({ status: 'finished', mixKey: 'mix', mixExpiresAt: 1000 })
  assert.equal(restart(finished, 999).mixKey, 'mix')
  assert.equal(restart(finished, 1000).status, 'waiting')
})
