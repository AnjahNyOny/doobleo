// Analyse de la voix originale : retrouver, dans le créneau d'une réplique, les moments où le
// comédien parle vraiment, et y répartir les mots. Les créneaux des scènes contiennent souvent
// du silence avant et après : étirer le texte dessus donnerait un rythme faux.

export const PEAKS_PER_SECOND = 100
const FRAME_MS = 1000 / PEAKS_PER_SECOND

// Racine carrée : les voix faibles gardent assez de nuances sur un seul octet
export const encodePeak = (amplitude: number) =>
  Math.min(255, Math.round(Math.sqrt(Math.max(0, amplitude)) * 255))
export const decodePeaks = (base64: string): number[] =>
  Array.from(atob(base64), (c) => (c.charCodeAt(0) / 255) ** 2)

export interface TimedLine {
  id: string
  text: string
  startMs: number
  endMs: number
}

export interface Span {
  startMs: number
  endMs: number
}

export interface TimedWord extends Span {
  text: string
}

export interface LineTiming {
  words: TimedWord[]
  /** Du premier au dernier mot. */
  speech: Span
  /** Créneau de la réplique, séparé de ses voisines. */
  slot: Span
  /** Extrait à lire ou à enregistrer : la parole, avec un peu d'air autour. */
  window: Span
}

const SEARCH_MARGIN_MS = 200 // le créneau peut être un peu trop court
const LEAD_MS = 400
const MERGE_GAP_MS = 150
const MIN_RUN_MS = 70
const MIN_CUT_GAP_MS = 60
const MIN_LEVEL = 0.004 // en dessous, c'est du silence

const length = (s: Span) => s.endMs - s.startMs

/** Passages où une voix se détache du fond, ou null si rien ne se détache. */
export const findVoice = (peaks: number[], span: Span): Span[] | null => {
  const first = Math.max(0, Math.floor(span.startMs / FRAME_MS))
  const last = Math.min(peaks.length, Math.ceil(span.endMs / FRAME_MS))
  if (last - first < 5) return null

  const levels: number[] = []
  for (let i = first; i < last; i++)
    levels.push(Math.max(...peaks.slice(Math.max(0, i - 2), i + 3)))
  const sorted = [...levels].sort((a, b) => a - b)
  const floor = sorted[Math.floor(sorted.length * 0.1)]!
  const top = sorted[Math.floor(sorted.length * 0.95)]!
  if (top < MIN_LEVEL) return null
  // Musique ou bruit continu : impossible de distinguer la voix
  if (floor > top * 0.4) return null
  const threshold = Math.max(MIN_LEVEL, floor + (top - floor) * 0.12)

  const runs: Span[] = []
  levels.forEach((level, i) => {
    if (level < threshold) return
    const startMs = (first + i) * FRAME_MS
    const previous = runs.at(-1)
    if (previous && startMs - previous.endMs < MIN_CUT_GAP_MS) previous.endMs = startMs + FRAME_MS
    else runs.push({ startMs, endMs: startMs + FRAME_MS })
  })
  const kept = runs.filter((r) => length(r) >= MIN_RUN_MS)
  return kept.length > 0 ? kept : null
}

/** Sépare deux répliques dont les créneaux se chevauchent, de préférence dans un silence. */
const findCut = (peaks: number[], a: Span, b: Span) => {
  const middle = (b.startMs + a.endMs) / 2
  const runs = findVoice(peaks, { startMs: a.startMs, endMs: b.endMs }) ?? []
  let cut = middle
  let best = 0
  for (let i = 1; i < runs.length; i++) {
    const gap = { startMs: runs[i - 1]!.endMs, endMs: runs[i]!.startMs }
    const center = (gap.startMs + gap.endMs) / 2
    if (center < b.startMs || center > a.endMs) continue
    const score = length(gap) - 0.3 * Math.abs(center - middle)
    if (score > best) {
      best = score
      cut = center
    }
  }
  return cut
}

const countSyllables = (word: string) => {
  const groups = word.toLowerCase().match(/[aeiouyàâäéèêëîïôöùûüœæ]+/g)?.length ?? 0
  const hasMuteEnding = groups > 1 && /[^aeiouyéèê](e|es|ent)[^\p{L}]*$/iu.test(word)
  return Math.max(1, hasMuteEnding ? groups - 0.7 : groups)
}

// Les syllabes donnent la durée dite, les lettres gardent un texte aussi régulier que possible
const durationWeight = (word: string) => countSyllables(word) / 2 + word.length / 2.5

/** Répartit les mots sur les passages parlés : une pause tombe entre deux mots, si possible après une ponctuation. */
export const placeWords = (text: string, voice: Span[]): TimedWord[] => {
  // « ! » et « ? » restent collés au mot qui précède
  const words = text
    .trim()
    .replace(/\s+([!?:;»…]+)/g, '\u00a0$1')
    .split(/[^\S\u00a0]+/)
    .filter(Boolean)
  if (words.length === 0 || voice.length === 0) return []

  // On réunit les passages les plus proches jusqu'à en avoir au plus un par mot
  const runs = voice.map((v) => ({ ...v }))
  for (;;) {
    let closest = -1
    let gap = Infinity
    for (let i = 1; i < runs.length; i++) {
      const silence = runs[i]!.startMs - runs[i - 1]!.endMs
      if (silence < gap) {
        gap = silence
        closest = i
      }
    }
    if (closest === -1 || (gap >= MERGE_GAP_MS && runs.length <= words.length)) break
    runs[closest - 1]!.endMs = runs[closest]!.endMs
    runs.splice(closest, 1)
  }

  const weights = words.map(durationWeight)
  const before = [0]
  weights.forEach((w) => before.push(before.at(-1)! + w))
  const totalWeight = before.at(-1)!
  const totalMs = runs.reduce((sum, r) => sum + length(r), 0)

  // cost[r][n] : meilleur écart en plaçant les n premiers mots sur les r premiers passages
  const cost = runs.map(() => new Array<number>(words.length + 1).fill(Infinity))
  const from = runs.map(() => new Array<number>(words.length + 1).fill(0))
  runs.forEach((run, r) => {
    const share = length(run) / totalMs
    for (let n = r + 1; n <= words.length - (runs.length - 1 - r); n++) {
      for (let k = r === 0 ? 0 : r; k < (r === 0 ? 1 : n); k++) {
        const previous = r === 0 ? 0 : cost[r - 1]![k]!
        const isAfterPunctuation = k === 0 || /[,.;:!?…»]$/.test(words[k - 1]!)
        const value =
          previous +
          ((before[n]! - before[k]!) / totalWeight - share) ** 2 +
          (isAfterPunctuation ? 0 : 0.02)
        if (value < cost[r]![n]!) {
          cost[r]![n] = value
          from[r]![n] = k
        }
      }
    }
  })

  const placed: TimedWord[] = []
  let end = words.length
  for (let r = runs.length - 1; r >= 0; r--) {
    const start = from[r]![end]!
    const run = runs[r]!
    const msPerWeight = length(run) / (before[end]! - before[start]!)
    const part = words.slice(start, end).map((word, i) => ({
      text: word,
      startMs: run.startMs + (before[start + i]! - before[start]!) * msPerWeight,
      endMs: run.startMs + (before[start + i + 1]! - before[start]!) * msPerWeight,
    }))
    placed.unshift(...part)
    end = start
  }
  return placed
}

/** Calage de toutes les répliques d'une scène sur la voix originale. */
export const timeLines = (lines: TimedLine[], peaks: number[] | null): Map<string, LineTiming> => {
  const sorted = [...lines].sort((a, b) => a.startMs - b.startMs)
  const spans = sorted.map((l) => ({
    startMs: Math.max(0, l.startMs - SEARCH_MARGIN_MS),
    endMs: l.endMs + SEARCH_MARGIN_MS,
  }))

  if (peaks) {
    for (let i = 1; i < spans.length; i++) {
      const a = spans[i - 1]!
      const b = spans[i]!
      // Répliques dites ensemble : rien à séparer
      if (b.startMs >= a.endMs || b.startMs - a.startMs < 300 || b.endMs <= a.endMs) continue
      const cut = findCut(peaks, a, b)
      a.endMs = cut
      b.startMs = cut
    }
  }

  return new Map(
    sorted.map((line, i) => {
      const voice = peaks && findVoice(peaks, spans[i]!)
      const words = placeWords(line.text, voice ?? [{ startMs: line.startMs, endMs: line.endMs }])
      const speech = {
        startMs: words[0]?.startMs ?? line.startMs,
        endMs: words.at(-1)?.endMs ?? line.endMs,
      }
      const window = {
        startMs: Math.max(0, Math.round(speech.startMs - LEAD_MS)),
        endMs: Math.round(speech.endMs + LEAD_MS),
      }
      return [line.id, { words, speech, slot: spans[i]!, window }]
    })
  )
}
