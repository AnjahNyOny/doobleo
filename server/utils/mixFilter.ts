export interface MixLine {
  characterId: string
  startMs: number
  endMs: number
}

const buildEnableExpr = (lines: MixLine[]) =>
  lines.length === 0
    ? '0' // Jamais vrai
    : lines.map((l) => `between(t,${l.startMs / 1000},${l.endMs / 1000})`).join('+')

/**
 * Construit le filtre FFmpeg du mix final.
 * Entrées attendues : 0 = vidéo, 1 = piste M&E (si `hasMe`), puis une entrée par prise.
 *
 * - Avec M&E : la M&E joue partout, sauf sur les répliques non doublées où l'on garde l'original.
 * - Sans M&E : l'original joue partout, sauf sur les répliques doublées.
 */
export function buildMixFilter(options: {
  hasMe: boolean
  lines: MixLine[]
  assignedCharacterIds: Iterable<string>
  chunkStartsMs: number[]
}): string {
  const { hasMe, lines, chunkStartsMs } = options
  const assigned = new Set(options.assignedCharacterIds)
  const dubbed = buildEnableExpr(lines.filter((l) => assigned.has(l.characterId)))
  const original = buildEnableExpr(lines.filter((l) => !assigned.has(l.characterId)))

  const filters: string[] = []
  const labels: string[] = []

  if (hasMe) {
    filters.push(`[0:a]volume=0:enable='not(${original})'[vorig]`)
    filters.push(`[1:a]volume=0:enable='${original}'[me]`)
    labels.push('[vorig]', '[me]')
  } else {
    filters.push(`[0:a]volume=0:enable='${dubbed}'[vorig]`)
    labels.push('[vorig]')
  }

  const firstChunkInput = hasMe ? 2 : 1
  chunkStartsMs.forEach((startMs, i) => {
    const input = firstChunkInput + i
    filters.push(`[${input}:a]volume=1.5,adelay=${startMs}:all=1,apad[a${input}]`)
    labels.push(`[a${input}]`)
  })

  // normalize=0 pour ne pas baisser le volume en fonction du nombre d'entrées
  filters.push(
    `${labels.join('')}amix=inputs=${labels.length}:duration=first:dropout_transition=2:normalize=0[aout]`
  )
  return filters.join(';')
}
