import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findVoice, placeWords, timeLines, type Span } from '../shared/utils/rythmo.ts'

const track = (seconds: number, voices: [number, number][], level = 0.3) =>
  Array.from({ length: seconds * 100 }, (_, i) =>
    voices.some(([a, b]) => i >= a * 100 && i < b * 100) ? level : 0.001
  )
const near = (actual: number, expected: number, tolerance = 40) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} au lieu de ${expected}`)

test('le texte se cale sur la parole, pas sur le silence autour', () => {
  const line = { id: 'a', text: 'Restez tranquille.', startMs: 1000, endMs: 5000 }
  const timing = timeLines([line], track(6, [[2, 4]])).get('a')!
  near(timing.speech.startMs, 2000)
  near(timing.speech.endMs, 4000)
  near(timing.window.startMs, 1600)
  near(timing.window.endMs, 4400)
})

test('une voix très faible est repérée aussi', () => {
  assert.ok(findVoice(track(4, [[1, 2]], 0.012), { startMs: 0, endMs: 4000 }))
})

test('une pause tombe après la virgule', () => {
  const voice: Span[] = [
    { startMs: 0, endMs: 400 },
    { startMs: 1000, endMs: 2200 },
  ]
  const words = placeWords('Allons, restez tranquille.', voice)
  assert.deepEqual(
    words.map((w) => w.text),
    ['Allons,', 'restez', 'tranquille.']
  )
  near(words[0]!.endMs, 400)
  near(words[1]!.startMs, 1000)
  near(words[2]!.endMs, 2200)
})

test('deux créneaux qui se chevauchent sont séparés dans le silence', () => {
  const lines = [
    { id: 'a', text: 'Mais ça fait mal !', startMs: 1000, endMs: 4000 },
    { id: 'b', text: 'Si vous restiez tranquille', startMs: 2300, endMs: 6000 },
  ]
  const timings = timeLines(
    lines,
    track(7, [
      [2, 3],
      [3.3, 5],
    ])
  )
  near(timings.get('a')!.speech.endMs, 3000)
  near(timings.get('b')!.speech.startMs, 3300)
})

test('sans voix distincte, le texte occupe tout le créneau', () => {
  const line = { id: 'a', text: 'Un deux', startMs: 1000, endMs: 3000 }
  const music = Array.from({ length: 500 }, () => 0.4)
  for (const peaks of [music, null, track(5, [])]) {
    const { speech } = timeLines([line], peaks).get('a')!
    assert.deepEqual(speech, { startMs: 1000, endMs: 3000 })
  }
})

test('la ponctuation reste avec son mot, et un texte vide ne casse rien', () => {
  const voice = [{ startMs: 0, endMs: 1000 }]
  assert.equal(placeWords('Ça fait mal !', voice).at(-1)!.text, 'mal\u00a0!')
  assert.deepEqual(placeWords('  ', voice), [])
})
