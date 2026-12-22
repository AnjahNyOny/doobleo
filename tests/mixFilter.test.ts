import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildMixFilter } from '../server/utils/mixFilter.ts'

const lines = [
  { characterId: 'a', startMs: 1000, endMs: 3000 },
  { characterId: 'b', startMs: 5000, endMs: 7000 },
  { characterId: 'c', startMs: 9000, endMs: 11000 },
]

test('avec M&E, l’original ne joue que sur les répliques non doublées', () => {
  const filter = buildMixFilter({
    hasMe: true,
    lines,
    assignedCharacterIds: ['a', 'b'],
    chunkStartsMs: [1000, 5000],
  })
  assert.match(filter, /\[0:a\]volume=0:enable='not\(between\(t,9,11\)\)'\[vorig\]/)
  assert.match(filter, /\[1:a\]volume=0:enable='between\(t,9,11\)'\[me\]/)
  assert.match(filter, /\[2:a\]volume=1\.5,adelay=1000/)
  assert.match(filter, /\[3:a\]volume=1\.5,adelay=5000/)
  assert.match(filter, /amix=inputs=4/)
})

test('avec M&E et tous les rôles doublés, l’original est coupé partout', () => {
  const filter = buildMixFilter({
    hasMe: true,
    lines,
    assignedCharacterIds: ['a', 'b', 'c'],
    chunkStartsMs: [],
  })
  assert.match(filter, /\[0:a\]volume=0:enable='not\(0\)'/)
  assert.match(filter, /\[1:a\]volume=0:enable='0'/)
})

test('sans M&E, l’original est coupé sur toutes les répliques doublées', () => {
  const filter = buildMixFilter({
    hasMe: false,
    lines,
    assignedCharacterIds: ['a', 'b'],
    chunkStartsMs: [1000],
  })
  assert.match(filter, /\[0:a\]volume=0:enable='between\(t,1,3\)\+between\(t,5,7\)'\[vorig\]/)
  assert.match(filter, /\[1:a\]volume=1\.5,adelay=1000/)
  assert.match(filter, /amix=inputs=2/)
})
