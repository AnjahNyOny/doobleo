import { PEAKS_PER_SECOND, encodePeak } from '../../shared/utils/rythmo.ts'

/** Réduit un flux PCM 16 bits mono à un octet par intervalle, d'après l'amplitude la plus forte. */
export class PeakCollector {
  private readonly samplesPerPeak: number
  private readonly peaks: number[] = []
  private carry: Buffer = Buffer.alloc(0)
  private max = 0
  private count = 0

  constructor(sampleRate: number) {
    this.samplesPerPeak = Math.round(sampleRate / PEAKS_PER_SECOND)
  }

  push(chunk: Buffer) {
    // Un échantillon peut être coupé entre deux morceaux du flux
    const data = this.carry.length > 0 ? Buffer.concat([this.carry, chunk]) : chunk
    const end = data.length - (data.length % 2)
    for (let i = 0; i < end; i += 2) {
      const amplitude = Math.abs(data.readInt16LE(i))
      if (amplitude > this.max) this.max = amplitude
      if (++this.count === this.samplesPerPeak) this.closePeak()
    }
    this.carry = data.subarray(end)
  }

  finish(): Buffer {
    if (this.count > 0) this.closePeak()
    return Buffer.from(this.peaks)
  }

  private closePeak() {
    this.peaks.push(encodePeak(this.max / 32768))
    this.max = 0
    this.count = 0
  }
}
