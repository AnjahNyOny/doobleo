import { PEAKS_PER_SECOND, encodePeak } from '../../shared/utils/rythmo.ts'

/** Un octet par centième de seconde, d'après l'amplitude la plus forte. */
export const computePeaks = (pcm: Int16Array, sampleRate: number): Buffer => {
  const step = sampleRate / PEAKS_PER_SECOND
  const peaks = Buffer.alloc(Math.ceil(pcm.length / step))
  for (let p = 0; p < peaks.length; p++) {
    let max = 0
    const end = Math.min(pcm.length, Math.round((p + 1) * step))
    for (let i = Math.round(p * step); i < end; i++) max = Math.max(max, Math.abs(pcm[i]!))
    peaks[p] = encodePeak(max / 32768)
  }
  return peaks
}
