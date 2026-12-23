/** Amplitude la plus forte par centième de seconde, comme le calcul fait par le serveur. */
export const peaksFromBuffer = (buffer: AudioBuffer): number[] => {
  const samples = buffer.getChannelData(0)
  const step = buffer.sampleRate / PEAKS_PER_SECOND
  return Array.from({ length: Math.ceil(samples.length / step) }, (_, i) => {
    let max = 0
    const end = Math.min(samples.length, (i + 1) * step)
    for (let j = Math.floor(i * step); j < end; j++) max = Math.max(max, Math.abs(samples[j]!))
    return max
  })
}
