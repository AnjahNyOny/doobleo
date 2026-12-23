import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PeakCollector } from '../server/utils/peaks.ts'

const pcm = (samples: number[]) => {
  const buffer = Buffer.alloc(samples.length * 2)
  samples.forEach((s, i) => buffer.writeInt16LE(s, i * 2))
  return buffer
}

test('garde l’amplitude la plus forte de chaque intervalle', () => {
  const collector = new PeakCollector(400) // 4 échantillons par pic
  collector.push(pcm([0, 100, -32768, 5, 0, 0, 0, 0, 16384]))
  assert.deepEqual([...collector.finish()], [255, 0, 128])
})

test('le découpage du flux ne change pas le résultat', () => {
  const data = pcm(Array.from({ length: 50 }, (_, i) => i * 600 - 15000))
  const whole = new PeakCollector(400)
  whole.push(data)
  const split = new PeakCollector(400)
  for (let i = 0; i < data.length; i += 3) split.push(data.subarray(i, i + 3))
  assert.deepEqual(split.finish(), whole.finish())
})
