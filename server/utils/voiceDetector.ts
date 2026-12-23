/**
 * Détecteur de parole Silero VAD v5 (https://github.com/snakers4/silero-vad, licence MIT,
 * © 2020-présent Silero Team), réécrit ici sans dépendance.
 *
 * Contrairement au volume, il distingue la voix de la musique et des bruits : il fonctionne
 * directement sur le son d'une vidéo, sans piste de voix séparée.
 */
export const VOICE_SAMPLE_RATE = 16000
const FRAME = 512
const CONTEXT = 64
const WINDOW = 256
const HOP = 128
const BINS = WINDOW / 2 + 1
const HIDDEN = 128
export const VOICE_FRAME_MS = (FRAME / VOICE_SAMPLE_RATE) * 1000

interface Conv {
  inputs: number
  outputs: number
  stride: number
  weight: Float32Array // [sortie][décalage][entrée]
  bias: Float32Array
}

/** Poids stockés tenseur par tenseur : une échelle (float32), puis des entiers 16 bits. */
const readWeights = (file: Uint8Array) => {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength)
  let offset = 0
  return (size: number) => {
    const scale = view.getFloat32(offset, true)
    offset += 4
    const values = Float32Array.from(
      { length: size },
      (_, i) => view.getInt16(offset + i * 2, true) * scale
    )
    offset = Math.ceil((offset + size * 2) / 4) * 4
    return values
  }
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x))

export const createVoiceDetector = (file: Uint8Array) => {
  const read = readWeights(file)
  const conv = (inputs: number, outputs: number, stride: number): Conv => {
    // Rangé par [sortie][entrée][décalage] dans le fichier : on regroupe les entrées, lues ensemble
    const stored = read(inputs * outputs * 3)
    const weight = new Float32Array(stored.length)
    for (let o = 0; o < outputs; o++) {
      for (let i = 0; i < inputs; i++) {
        for (let k = 0; k < 3; k++) {
          weight[(o * 3 + k) * inputs + i] = stored[(o * inputs + i) * 3 + k]!
        }
      }
    }
    return { inputs, outputs, stride, weight, bias: read(outputs) }
  }
  const encoder = [conv(BINS, 128, 1), conv(128, 64, 2), conv(64, 64, 2), conv(64, HIDDEN, 1)]
  const inputWeight = read(4 * HIDDEN * HIDDEN)
  const stateWeight = read(4 * HIDDEN * HIDDEN)
  const inputBias = read(4 * HIDDEN)
  const stateBias = read(4 * HIDDEN)
  const outputWeight = read(HIDDEN)
  const outputBias = read(1)[0]!

  // Transformée de Fourier rapide (radix 2) sur une fenêtre de Hann
  const hann = Float32Array.from(
    { length: WINDOW },
    (_, n) => 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / WINDOW)
  )
  const bits = Math.log2(WINDOW)
  const reversed = Array.from({ length: WINDOW }, (_, n) =>
    parseInt(n.toString(2).padStart(bits, '0').split('').reverse().join(''), 2)
  )
  const re = new Float64Array(WINDOW)
  const im = new Float64Array(WINDOW)
  const transform = (samples: Float32Array, start: number) => {
    for (let n = 0; n < WINDOW; n++) {
      re[n] = samples[start + reversed[n]!]! * hann[reversed[n]!]!
      im[n] = 0
    }
    for (let size = 2; size <= WINDOW; size *= 2) {
      const half = size / 2
      for (let k = 0; k < half; k++) {
        const cos = Math.cos((2 * Math.PI * k) / size)
        const sin = -Math.sin((2 * Math.PI * k) / size)
        for (let a = k; a < WINDOW; a += size) {
          const b = a + half
          const x = re[b]! * cos - im[b]! * sin
          const y = re[b]! * sin + im[b]! * cos
          re[b] = re[a]! - x
          im[b] = im[a]! - y
          re[a]! += x
          im[a]! += y
        }
      }
    }
  }

  const spectrum = (samples: Float32Array) => {
    const steps = (samples.length - WINDOW) / HOP + 1
    const out = new Float32Array(BINS * steps)
    for (let t = 0; t < steps; t++) {
      transform(samples, t * HOP)
      for (let k = 0; k < BINS; k++) out[t * BINS + k] = Math.sqrt(re[k]! ** 2 + im[k]! ** 2)
    }
    return out
  }

  // Convolution de largeur 3, bords complétés par des zéros, puis ReLU
  const applyConv = (x: Float32Array, { inputs, outputs, stride, weight, bias }: Conv) => {
    const steps = x.length / inputs
    const outSteps = Math.floor((steps - 1) / stride) + 1
    const out = new Float32Array(outputs * outSteps)
    for (let o = 0; o < outputs; o++) {
      for (let t = 0; t < outSteps; t++) {
        let sum = bias[o]!
        for (let k = 0; k < 3; k++) {
          const at = t * stride + k - 1
          if (at < 0 || at >= steps) continue
          const row = (o * 3 + k) * inputs
          const column = at * inputs
          for (let i = 0; i < inputs; i++) sum += weight[row + i]! * x[column + i]!
        }
        out[t * outputs + o] = sum > 0 ? sum : 0
      }
    }
    return out
  }

  let hidden = new Float32Array(HIDDEN)
  let cell = new Float32Array(HIDDEN)
  const applyLstm = (x: Float32Array) => {
    const gates = new Float32Array(4 * HIDDEN)
    for (let g = 0; g < 4 * HIDDEN; g++) {
      let sum = inputBias[g]! + stateBias[g]!
      const row = g * HIDDEN
      for (let i = 0; i < HIDDEN; i++) {
        sum += inputWeight[row + i]! * x[i]! + stateWeight[row + i]! * hidden[i]!
      }
      gates[g] = sum
    }
    const nextHidden = new Float32Array(HIDDEN)
    const nextCell = new Float32Array(HIDDEN)
    for (let i = 0; i < HIDDEN; i++) {
      const input = sigmoid(gates[i]!)
      const forget = sigmoid(gates[HIDDEN + i]!)
      const candidate = Math.tanh(gates[2 * HIDDEN + i]!)
      const output = sigmoid(gates[3 * HIDDEN + i]!)
      nextCell[i] = forget * cell[i]! + input * candidate
      nextHidden[i] = output * Math.tanh(nextCell[i]!)
    }
    hidden = nextHidden
    cell = nextCell
  }

  const context = new Float32Array(CONTEXT)
  /** Probabilité de parole dans la trame suivante (512 échantillons). */
  const next = (samples: Float32Array) => {
    const padded = new Float32Array(CONTEXT + FRAME + CONTEXT)
    padded.set(context)
    padded.set(samples, CONTEXT)
    const end = CONTEXT + FRAME
    for (let i = 0; i < CONTEXT; i++) padded[end + i] = padded[end - 2 - i]! // miroir
    context.set(samples.subarray(FRAME - CONTEXT))

    let x = spectrum(padded)
    for (const layer of encoder) x = applyConv(x, layer)
    applyLstm(x)
    let sum = outputBias
    for (let i = 0; i < HIDDEN; i++) sum += outputWeight[i]! * Math.max(0, hidden[i]!)
    return sigmoid(sum)
  }

  /** Probabilité de parole de chaque trame d'un enregistrement 16 bits mono à 16 kHz. */
  const analyse = async (pcm: Int16Array): Promise<number[]> => {
    const result: number[] = []
    const samples = new Float32Array(FRAME)
    for (let start = 0; start < pcm.length; start += FRAME) {
      for (let i = 0; i < FRAME; i++) samples[i] = (pcm[start + i] ?? 0) / 32768
      result.push(next(samples))
      // Laisse le serveur répondre aux joueurs pendant l'analyse
      if (result.length % 8 === 0) await new Promise((resolve) => setImmediate(resolve))
    }
    return result
  }

  return { analyse }
}
