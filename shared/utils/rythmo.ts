// Analyse de la voix originale : retrouver, dans le créneau d'une réplique, les moments où le
// comédien parle vraiment, et y répartir les mots. Les créneaux des scènes contiennent souvent
// du silence avant et après : étirer le texte dessus donnerait un rythme faux.

export const PEAKS_PER_SECOND = 100
const FRAME_MS = 1000 / PEAKS_PER_SECOND

// Racine carrée : les voix faibles gardent assez de nuances sur un seul octet
export const encodePeak = (amplitude: number) =>
  Math.min(255, Math.round(Math.sqrt(Math.max(0, amplitude)) * 255))
const decodeBytes = (base64: string) => Array.from(atob(base64), (c) => c.charCodeAt(0) / 255)

/** Lit l'analyse envoyée par le serveur (un octet par valeur, en base64). */
export const decodeVoice = (stored: { peaks: string; speech: string; frameMs: number }) => ({
  peaks: decodeBytes(stored.peaks).map((v) => v ** 2),
  speech: decodeBytes(stored.speech),
  frameMs: stored.frameMs,
})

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

/** Analyse du son d'une scène, faite une fois par le serveur. */
export interface VoiceTrack {
  /** Probabilité de parole (0 à 1), trame par trame. */
  speech: number[]
  frameMs: number
  /** Amplitude, un pic par centième de seconde. */
  peaks: number[]
}

const LEAD_MS = 400
const MERGE_GAP_MS = 150
const MIN_RUN_MS = 90
const MAX_DRIFT_MS = 700 // la parole peut déborder un peu du créneau prévu
const SLOT_MARGIN_MS = 200
const MAX_CHARS_PER_SEC = 40

const length = (s: Span) => s.endMs - s.startMs
const overlap = (a: Span, b: Span) =>
  Math.max(0, Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs))
const clip = (a: Span, b: Span): Span => ({
  startMs: Math.max(a.startMs, b.startMs),
  endMs: Math.min(a.endMs, b.endMs),
})

/** Passages parlés de la scène. */
export const findSpeech = ({ speech, frameMs }: VoiceTrack): Span[] => {
  const runs: Span[] = []
  let isSpeaking = false
  speech.forEach((probability, i) => {
    // Deux seuils : une syllabe faible au milieu d'une phrase ne la coupe pas
    isSpeaking = probability > (isSpeaking ? 0.35 : 0.5)
    if (!isSpeaking) return
    const startMs = i * frameMs
    const previous = runs.at(-1)
    if (previous && startMs - previous.endMs < 80) previous.endMs = startMs + frameMs
    else runs.push({ startMs, endMs: startMs + frameMs })
  })
  return runs.filter((r) => length(r) >= MIN_RUN_MS)
}

/** Retire la marge de chaque côté, en gardant au moins le milieu. */
const shrink = (line: Span, padding: number): Span => {
  const inset = Math.min(padding, Math.max(0, (length(line) - 300) / 2))
  return { startMs: line.startMs + inset, endMs: line.endMs - inset }
}

/**
 * Silence ajouté autour des répliques au montage (souvent 1 s, parfois rien) : on garde la valeur
 * pour laquelle les créneaux ressemblent le plus aux passages parlés.
 */
export const estimatePadding = (lines: Span[], runs: Span[], frameMs = 32) => {
  const lastMs = Math.max(0, ...lines.map((l) => l.endMs))
  const paint = (spans: Span[]) => {
    const frames = new Uint8Array(Math.ceil(lastMs / frameMs))
    for (const s of spans) {
      frames.fill(1, Math.round(s.startMs / frameMs), Math.round(s.endMs / frameMs))
    }
    return frames
  }
  const allowed = paint(lines)
  const spoken = paint(runs)
  let best = 0
  let bestScore = -1
  for (let padding = 0; padding <= 1200; padding += 100) {
    const covered = paint(lines.map((l) => shrink(l, padding)))
    let score = 0
    allowed.forEach((isAllowed, i) => (score += isAllowed && covered[i] === spoken[i] ? 1 : 0))
    if (score > bestScore) {
      bestScore = score
      best = padding
    }
  }
  return best
}

/** Limite entre deux répliques qui se suivent : un silence si possible, sinon l'instant le plus faible. */
const findCut = (a: Span, b: Span, runs: Span[], peaks: number[]) => {
  const from = Math.min(a.endMs, b.startMs)
  const to = Math.max(a.endMs, b.startMs)
  const middle = (from + to) / 2
  let cut = -1
  let best = 0
  for (let i = 1; i < runs.length; i++) {
    const gap = { startMs: runs[i - 1]!.endMs, endMs: runs[i]!.startMs }
    // Distance entre le silence et la limite prévue
    const distance = Math.max(0, gap.startMs - to, from - gap.endMs)
    if (distance > 500) continue
    const score = Math.min(400, length(gap)) + 100 - distance
    if (score > best) {
      best = score
      cut = Math.min(gap.endMs, Math.max(gap.startMs, middle))
      // Au milieu du silence, sauf s'il est long : la limite prévue compte alors davantage
      if (length(gap) < 600) cut = (gap.startMs + gap.endMs) / 2
    }
  }
  if (cut >= 0) return cut

  let quietest = Infinity
  const center = Math.round(middle / FRAME_MS)
  for (let i = Math.max(3, center - 25); i <= center + 25; i++) {
    const level = peaks.slice(i - 3, i + 4).reduce((sum, p) => sum + p, 0)
    if (level < quietest) {
      quietest = level
      cut = i * FRAME_MS
    }
  }
  return cut >= 0 ? cut : middle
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
export const timeLines = (
  lines: TimedLine[],
  voice: VoiceTrack | null
): Map<string, LineTiming> => {
  const runs = voice ? findSpeech(voice) : []
  const padding = runs.length > 0 ? estimatePadding(lines, runs) : 0
  const items = lines
    .map((line) => ({ line, core: shrink(line, padding), from: 0, to: Infinity }))
    .sort((a, b) => a.core.startMs - b.core.startMs)

  if (voice && runs.length > 0) {
    for (let i = 1; i < items.length; i++) {
      const a = items[i - 1]!
      const b = items[i]!
      // Répliques dites ensemble : rien à séparer
      const shorter = Math.min(length(a.core), length(b.core))
      if (overlap(a.core, b.core) > shorter * 0.5) continue
      a.to = b.from = findCut(a.core, b.core, runs, voice.peaks)
    }
  }

  return new Map(
    items.map(({ line, core, from, to }) => {
      const bounds = clip(
        { startMs: core.startMs - MAX_DRIFT_MS, endMs: core.endMs + MAX_DRIFT_MS },
        { startMs: from, endMs: to }
      )
      const candidates = runs.map((r) => clip(r, bounds)).filter((r) => length(r) >= 60)
      // Un soupir ou un cri isolé dans la marge n'est pas le texte
      const near = { startMs: core.startMs - 150, endMs: core.endMs + 150 }
      const spoken = candidates.filter((r) => overlap(r, near) > 0)

      // Trop court pour ce texte (chuchotement, voix couverte) : mieux vaut le créneau prévu
      const spokenMs = spoken.reduce((sum, r) => sum + length(r), 0)
      const isPlausible = spokenMs > 0 && line.text.length / (spokenMs / 1000) <= MAX_CHARS_PER_SEC

      const words = placeWords(line.text, isPlausible ? spoken : [core])
      const speech = {
        startMs: words[0]?.startMs ?? core.startMs,
        endMs: words.at(-1)?.endMs ?? core.endMs,
      }
      const slot = clip(
        { startMs: line.startMs - SLOT_MARGIN_MS, endMs: line.endMs + SLOT_MARGIN_MS },
        { startMs: from, endMs: to }
      )
      const window = {
        startMs: Math.max(0, Math.round(speech.startMs - LEAD_MS)),
        endMs: Math.round(speech.endMs + LEAD_MS),
      }
      return [line.id, { words, speech, slot, window }]
    })
  )
}
