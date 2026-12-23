import assert from 'node:assert/strict'
import { test } from 'node:test'
import { computePeaks } from '../server/utils/peaks.ts'

test('garde l’amplitude la plus forte de chaque intervalle', () => {
  // 400 Hz : 4 échantillons par pic
  const pcm = Int16Array.from([0, 100, -32768, 5, 0, 0, 0, 0, 16384])
  assert.deepEqual([...computePeaks(pcm, 400)], [255, 0, 180])
})
