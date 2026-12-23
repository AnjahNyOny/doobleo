import { ref, type Ref } from 'vue'

export const usePlaybackSync = (videoElement: Ref<HTMLVideoElement | null>) => {
  const isPlaying = ref(false)
  const currentTimeMs = ref(0)
  const durationMs = ref(0)
  const isRecordingMode = ref(false) // Si true, on mute les vocals originaux

  const audioContext = ref<AudioContext | null>(null)

  const unassignedIntervals = ref<{ start: number; end: number }[]>([])
  const setUnassignedIntervals = (intervals: { startMs: number; endMs: number }[]) => {
    unassignedIntervals.value = intervals.map((i) => ({
      start: i.startMs / 1000,
      end: i.endMs / 1000,
    }))
  }

  let meBuffer: AudioBuffer | null = null
  let meSource: AudioBufferSourceNode | null = null
  let meGainNode: GainNode | null = null

  // Vrai pendant play() : la scène complète alterne entre voix originales et M&E.
  // Pendant playSegment(), c'est le segment qui décide du son de la vidéo.
  let isFullPlayback = false
  let frameId: number | null = null

  const loopTimeUpdate = () => {
    if (frameId !== null) cancelAnimationFrame(frameId)
    frameId = null
    if (videoElement.value) {
      currentTimeMs.value = Math.round(videoElement.value.currentTime * 1000)

      // Dynamic Mute/Unmute for unassigned intervals during full playback
      if (isFullPlayback && !isRecordingMode.value) {
        const ct = videoElement.value.currentTime
        const isUnassigned = unassignedIntervals.value.some((i) => ct >= i.start && ct <= i.end)

        // Si non assigné, on écoute la vidéo (voix originales) et on coupe le M&E
        if (isUnassigned) {
          videoElement.value.muted = false
          if (meGainNode) meGainNode.gain.value = 0
        } else {
          // Sinon (assigné ou hors réplique), on mute la vidéo (pour entendre les joueurs ou M&E seul)
          videoElement.value.muted = true
          if (meGainNode) meGainNode.gain.value = 1
        }
      }
    }
    if (videoElement.value && !videoElement.value.paused) {
      frameId = requestAnimationFrame(loopTimeUpdate)
    }
  }

  // S'attacher nativement aux événements de la vidéo pour garantir un curseur toujours fluide
  watch(
    videoElement,
    (el, oldEl) => {
      if (oldEl) {
        oldEl.removeEventListener('play', loopTimeUpdate)
        oldEl.removeEventListener('pause', loopTimeUpdate)
        oldEl.removeEventListener('seeked', loopTimeUpdate)
        oldEl.removeEventListener('timeupdate', updateTime)
      }
      if (el) {
        el.addEventListener('play', loopTimeUpdate)
        el.addEventListener('pause', loopTimeUpdate)
        el.addEventListener('seeked', loopTimeUpdate)
        el.addEventListener('timeupdate', updateTime)
      }
    },
    { immediate: true }
  )

  // Variables moved up for loopTimeUpdate access

  let vocalsBuffer: AudioBuffer | null = null
  let vocalsSource: AudioBufferSourceNode | null = null

  let voiceBuffer: AudioBuffer | null = null
  let voiceSource: AudioBufferSourceNode | null = null

  let segmentTimer: ReturnType<typeof setInterval> | null = null

  const initContext = () => {
    if (!audioContext.value && typeof window !== 'undefined') {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const AudioContextClass = window.AudioContext || (window as any).webkitAudioContext
      if (AudioContextClass) {
        audioContext.value = new AudioContextClass()
      }
    }
    if (audioContext.value && audioContext.value.state === 'suspended') {
      audioContext.value.resume()
    }
  }

  const loadTrack = async (url: string): Promise<AudioBuffer | null> => {
    if (!url) return null
    initContext()
    if (!audioContext.value) return null
    try {
      const response = await fetch(url)
      const arrayBuffer = await response.arrayBuffer()
      return await audioContext.value.decodeAudioData(arrayBuffer)
    } catch (e) {
      console.warn('Failed to load audio track:', url, e)
      return null
    }
  }

  const loadMeTrack = async (url: string) => {
    meBuffer = await loadTrack(url)
  }

  const loadVocalsTrack = async (url: string) => {
    vocalsBuffer = await loadTrack(url)
    return vocalsBuffer
  }

  /** Décode la prise d'un joueur et la garde pour la réécoute. */
  const loadVoiceTrack = async (blob: Blob): Promise<AudioBuffer | null> => {
    initContext()
    if (!audioContext.value) return null
    try {
      voiceBuffer = await audioContext.value.decodeAudioData(await blob.arrayBuffer())
    } catch (e) {
      console.warn('Failed to load Voice track via decodeAudioData:', e)
      voiceBuffer = null
    }
    return voiceBuffer
  }

  const clearVoiceTrack = () => {
    voiceBuffer = null
  }

  // ─── LECTURE D'UN EXTRAIT ──────────────────────────────────────────────────
  // La vidéo met un temps variable à démarrer : on attend qu'elle bouge vraiment, puis on
  // programme le son pour qu'il tombe exactement sur l'image.

  let segmentId = 0
  let detachStallHandlers: (() => void) | null = null

  const seekAndWait = async (video: HTMLVideoElement, ms: number) => {
    if (Math.abs(video.currentTime * 1000 - ms) < 1 && !video.seeking) return
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timeout)
        video.removeEventListener('seeked', done)
        resolve()
      }
      const timeout = setTimeout(done, 3000)
      video.addEventListener('seeked', done)
      video.currentTime = ms / 1000
    })
  }

  /** Instant (performance.now) où la vidéo est passée, ou passera, à la position 0. */
  const findVideoOrigin = (video: HTMLVideoElement) =>
    new Promise<number>((resolve) => {
      const from = video.currentTime
      let frames = 0
      let handle = 0
      const hasFrameCallback = 'requestVideoFrameCallback' in video
      const finish = (origin: number) => {
        clearInterval(poll)
        if (hasFrameCallback) video.cancelVideoFrameCallback(handle)
        resolve(origin)
      }
      const onFrame = (_now: number, frame: VideoFrameCallbackMetadata) => {
        // La première image affichée peut être celle d'avant le départ
        if (++frames >= 2 && frame.mediaTime > from) {
          finish(frame.expectedDisplayTime - frame.mediaTime * 1000)
        } else handle = video.requestVideoFrameCallback(onFrame)
      }
      if (hasFrameCallback) handle = video.requestVideoFrameCallback(onFrame)
      // Navigateur sans cette fonction, ou onglet masqué
      const patience = hasFrameCallback ? 0.4 : 0.03
      const poll = setInterval(() => {
        if (video.currentTime > from + patience) {
          finish(performance.now() - video.currentTime * 1000)
        }
      }, 10)
      setTimeout(() => finish(performance.now() - video.currentTime * 1000), 4000)
    })

  /**
   * Programme une piste pour que sa position `bufferMs` s'entende quand la vidéo passe à `videoMs`.
   */
  const scheduleTrack = (
    buffer: AudioBuffer | null,
    origin: number,
    at: { videoMs: number; bufferMs: number; endMs: number },
    volume = 1
  ) => {
    const ctx = audioContext.value
    if (!ctx || !buffer) return null
    // Un casque Bluetooth restitue le son en retard : on l'envoie d'autant plus tôt
    const latencyMs = Math.min(400, (ctx.outputLatency || ctx.baseLatency || 0) * 1000)
    const delayMs = origin + at.videoMs - latencyMs - performance.now()
    // Déjà passé : on prend la piste en cours de route
    const lateMs = Math.max(0, -delayMs)
    const offsetMs = at.bufferMs + lateMs
    const durationMs = at.endMs - at.videoMs - lateMs
    if (durationMs <= 0 || offsetMs / 1000 >= buffer.duration) return null

    const source = ctx.createBufferSource()
    source.buffer = buffer
    const gain = ctx.createGain()
    gain.gain.value = volume
    source.connect(gain).connect(ctx.destination)
    source.start(
      ctx.currentTime + Math.max(0, delayMs) / 1000,
      Math.max(0, offsetMs) / 1000,
      durationMs / 1000
    )
    return source
  }

  /**
   * Joue un extrait de la scène.
   * - `listen` : la scène d'origine
   * - `record` : l'ambiance seule, pour ne pas reprendre la voix d'origine au micro
   * - `review` : l'ambiance et la prise chargée par `loadVoiceTrack`
   */
  const playSegment = async (options: {
    startMs: number
    endMs: number
    mode: 'listen' | 'record' | 'review'
    /** Position du début de la prise dans la scène (mode `review`). */
    voiceStartMs?: number
    /** Reçoit l'instant (performance.now) où la vidéo est passée à `startMs`. */
    onStart?: (at: number) => void
    onEnd?: () => void
  }) => {
    const video = videoElement.value
    if (!video) return
    const { startMs, endMs, mode, voiceStartMs = startMs } = options

    pause()
    const id = ++segmentId
    initContext()
    isFullPlayback = false
    isRecordingMode.value = mode === 'record'
    isPlaying.value = true

    // Sans les deux pistes séparées, la scène d'origine vient de la vidéo elle-même
    const hasBothTracks = !!meBuffer && !!vocalsBuffer
    video.muted = mode !== 'listen' || hasBothTracks

    const startTracks = (origin: number) => {
      const range = { videoMs: startMs, bufferMs: startMs, endMs }
      if (mode !== 'listen' || hasBothTracks) meSource = scheduleTrack(meBuffer, origin, range)
      if (mode === 'listen' && hasBothTracks) {
        vocalsSource = scheduleTrack(vocalsBuffer, origin, range)
      }
      if (mode === 'review') {
        // La prise peut commencer un peu avant l'extrait
        const bufferMs = Math.max(0, startMs - voiceStartMs)
        const videoMs = Math.max(startMs, voiceStartMs)
        voiceSource = scheduleTrack(voiceBuffer, origin, { videoMs, bufferMs, endMs }, 1.5)
      }
    }

    try {
      await seekAndWait(video, startMs)
      if (id !== segmentId) return
      await video.play()
      const origin = await findVideoOrigin(video)
      if (id !== segmentId) return
      startTracks(origin)
      options.onStart?.(origin + startMs)
    } catch (err) {
      if (id !== segmentId) return
      console.warn('Erreur lecture vidéo:', err)
      pause()
      options.onEnd?.()
      return
    }

    // Réseau lent : si l'image s'arrête, le son aussi, puis on se recale
    const onWaiting = () => stopAudioSources()
    const onPlaying = async () => {
      stopAudioSources()
      const origin = await findVideoOrigin(video)
      if (id === segmentId) startTracks(origin)
    }
    video.addEventListener('waiting', onWaiting)
    video.addEventListener('playing', onPlaying)
    detachStallHandlers = () => {
      video.removeEventListener('waiting', onWaiting)
      video.removeEventListener('playing', onPlaying)
    }

    segmentTimer = setInterval(() => {
      if (video.currentTime * 1000 < endMs && !video.ended) return
      pause()
      options.onEnd?.()
    }, 15)
  }

  const stopSegment = () => {
    segmentId++
    if (segmentTimer) clearInterval(segmentTimer)
    segmentTimer = null
    detachStallHandlers?.()
    detachStallHandlers = null
  }

  const play = () => {
    initContext()
    if (!videoElement.value) return
    stopSegment()
    stopAudioSources()
    isFullPlayback = true

    const startTimeSec = videoElement.value.currentTime

    if (meBuffer && audioContext.value) {
      meSource = audioContext.value.createBufferSource()
      meSource.buffer = meBuffer

      meGainNode = audioContext.value.createGain()
      meGainNode.gain.value = 1

      meSource.connect(meGainNode)
      meGainNode.connect(audioContext.value.destination)

      meSource.start(0, startTimeSec)
    }

    if (vocalsBuffer && !isRecordingMode.value && audioContext.value) {
      vocalsSource = audioContext.value.createBufferSource()
      vocalsSource.buffer = vocalsBuffer
      vocalsSource.connect(audioContext.value.destination)
      vocalsSource.start(0, startTimeSec)
    }

    videoElement.value.play().catch((err) => console.warn('Erreur play:', err))
    isPlaying.value = true
  }

  const pause = () => {
    if (videoElement.value) {
      videoElement.value.pause()
      videoElement.value.muted = true
    }
    stopAudioSources()
    stopSegment()
    isPlaying.value = false
    isRecordingMode.value = false
  }

  const stop = () => {
    if (videoElement.value) {
      videoElement.value.pause()
      videoElement.value.currentTime = 0
      videoElement.value.muted = true
    }
    stopAudioSources()
    stopSegment()
    isPlaying.value = false
    isRecordingMode.value = false
  }

  const seek = (timeSeconds: number) => {
    if (videoElement.value) videoElement.value.currentTime = timeSeconds
    if (isPlaying.value) play()
  }

  const stopAudioSources = () => {
    ;[meSource, vocalsSource, voiceSource].forEach((source) => {
      if (source) {
        try {
          source.stop()
        } catch {
          /* ignore */
        }
        source.disconnect()
      }
    })
    meSource = null
    vocalsSource = null
    voiceSource = null
  }

  const updateTime = () => {
    if (videoElement.value) currentTimeMs.value = Math.round(videoElement.value.currentTime * 1000)
  }

  const updateDuration = () => {
    if (videoElement.value) durationMs.value = Math.round(videoElement.value.duration * 1000)
  }

  const onEnded = () => {
    pause()
  }

  return {
    isPlaying,
    currentTimeMs,
    durationMs,
    isRecordingMode,
    hasMeTrack: () => !!meBuffer,
    hasVocalsTrack: () => !!vocalsBuffer,
    loadMeTrack,
    loadVocalsTrack,
    loadVoiceTrack,
    clearVoiceTrack,
    play,
    playSegment,
    pause,
    stop,
    seek,
    updateTime,
    updateDuration,
    onEnded,
    setUnassignedIntervals,
  }
}
