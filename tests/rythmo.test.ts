import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  estimatePadding,
  findSpeech,
  placeWords,
  timeLines,
  type Span,
  type VoiceTrack,
} from '../shared/utils/rythmo.ts'

const FRAME_MS = 32
const track = (seconds: number, voices: [number, number][]): VoiceTrack => {
  const isVoiced = (s: number) => voices.some(([a, b]) => s >= a && s < b)
  return {
    frameMs: FRAME_MS,
    speech: Array.from({ length: (seconds * 1000) / FRAME_MS }, (_, i) =>
      isVoiced((i * FRAME_MS) / 1000) ? 0.95 : 0.02
    ),
    peaks: Array.from({ length: seconds * 100 }, (_, i) => (isVoiced(i / 100) ? 0.3 : 0.2)),
  }
}
const near = (actual: number, expected: number, tolerance = 60) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} au lieu de ${expected}`)

test('le texte se cale sur la parole, pas sur le silence autour', () => {
  const line = { id: 'a', text: 'Restez tranquille.', startMs: 1000, endMs: 5000 }
  const { speech, window } = timeLines([line], track(6, [[2, 4]])).get('a')!
  near(speech.startMs, 2000)
  near(speech.endMs, 4000)
  near(window.startMs, 1600)
  near(window.endMs, 4400)
})

test('une syllabe faible ne coupe pas une phrase', () => {
  const speech = [0, 0.9, 0.9, 0.4, 0.9, 0.9, 0.1, 0.1, 0.1, 0.1]
  assert.equal(findSpeech({ speech, frameMs: FRAME_MS, peaks: [] }).length, 1)
})

test('la marge ajoutée au montage est retrouvée', () => {
  const runs = [
    { startMs: 2000, endMs: 3000 },
    { startMs: 6000, endMs: 8000 },
  ]
  const padded = runs.map((r) => ({ startMs: r.startMs - 1000, endMs: r.endMs + 1000 }))
  assert.equal(estimatePadding(padded, runs), 1000)
  assert.equal(estimatePadding(runs, runs), 0)
})

test('un cri dans la marge n’est pas pris pour le texte', () => {
  // Cas réel : la Bête rugit juste avant « Mais ça fait mal ! »
  const lines = [
    { id: 'a', text: 'Ne bougez pas.', startMs: 1000, endMs: 4000 },
    { id: 'b', text: 'Mais ça fait mal !', startMs: 5000, endMs: 8000 },
  ]
  const voice = track(9, [
    [2, 3],
    [4.4, 5.3],
    [6, 7],
  ])
  const timings = timeLines(lines, voice)
  near(timings.get('a')!.speech.endMs, 3000)
  near(timings.get('b')!.speech.startMs, 6000)
})

test('deux créneaux qui se chevauchent sont séparés dans le silence', () => {
  const lines = [
    { id: 'a', text: 'Mais ça fait mal !', startMs: 1000, endMs: 4000 },
    { id: 'b', text: 'Si vous restiez tranquille', startMs: 2300, endMs: 6000 },
  ]
  const voice = track(7, [
    [2, 3],
    [3.3, 5],
  ])
  const timings = timeLines(lines, voice)
  near(timings.get('a')!.speech.endMs, 3000)
  near(timings.get('b')!.speech.startMs, 3300)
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

test('sans parole, ou trop peu pour le texte, le créneau sert de repère', () => {
  const line = {
    id: 'a',
    text: 'Un texte assez long pour deux secondes',
    startMs: 1000,
    endMs: 3000,
  }
  for (const voice of [null, track(5, [])]) {
    const { speech } = timeLines([line], voice).get('a')!
    assert.deepEqual(speech, { startMs: 1000, endMs: 3000 })
  }
  const { speech } = timeLines([line], track(5, [[2, 2.2]])).get('a')!
  assert.ok(speech.endMs - speech.startMs > 250)
})

test('la ponctuation reste avec son mot, et un texte vide ne casse rien', () => {
  const voice = [{ startMs: 0, endMs: 1000 }]
  assert.equal(placeWords('Ça fait mal !', voice).at(-1)!.text, 'mal\u00a0!')
  assert.deepEqual(placeWords('  ', voice), [])
})
