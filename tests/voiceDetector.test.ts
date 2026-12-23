import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { VOICE_SAMPLE_RATE, createVoiceDetector } from '../server/utils/voiceDetector.ts'

const weights = readFileSync(new URL('../server/assets/silero-vad.bin', import.meta.url))

test('ni le silence ni une note de musique ne sont de la parole', async () => {
  const seconds = 2
  const silence = new Int16Array(seconds * VOICE_SAMPLE_RATE)
  const note = silence.map((_, i) => 8000 * Math.sin((2 * Math.PI * 440 * i) / VOICE_SAMPLE_RATE))
  for (const pcm of [silence, note]) {
    const speech = await createVoiceDetector(weights).analyse(pcm)
    assert.equal(speech.length, Math.ceil(pcm.length / 512))
    assert.ok(Math.max(...speech.slice(5)) < 0.35, `maximum ${Math.max(...speech)}`)
  }
})
