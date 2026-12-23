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

  let segmentEndTimer: ReturnType<typeof setTimeout> | null = null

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
  }

  const loadVoiceTrack = async (blob: Blob) => {
    initContext()
    if (!audioContext.value) return
    try {
      const arrayBuffer = await blob.arrayBuffer()
      voiceBuffer = await audioContext.value.decodeAudioData(arrayBuffer)
    } catch (e) {
      console.warn('Failed to load Voice track via decodeAudioData:', e)
    }
  }

  const clearVoiceTrack = () => {
    voiceBuffer = null
  }

  const playSegment = (
    startMs: number,
    endMs: number,
    recording: boolean = false,
    onEndedCallback?: () => void
  ) => {
    initContext()
    if (!videoElement.value) return

    stopAudioSources()
    if (segmentEndTimer) {
      clearTimeout(segmentEndTimer)
      segmentEndTimer = null
    }

    isFullPlayback = false
    isRecordingMode.value = recording
    const startTimeSec = Math.max(0, startMs / 1000)
    const durationSec = Math.max(0.3, (endMs - startMs) / 1000)

    videoElement.value.currentTime = startTimeSec

    // Si on a des pistes audio séparées (Web Audio API)
    if (meBuffer || vocalsBuffer) {
      // On mute la vidéo si on a TOUTES les pistes nécessaires,
      // ou si on est en mode enregistrement (pour éviter que le micro capte le son)
      const hasFullSeparation = meBuffer && vocalsBuffer
      videoElement.value.muted = recording || !!hasFullSeparation

      if (audioContext.value) {
        // M&E : inutile si la vidéo joue déjà sa bande originale complète
        if (meBuffer && videoElement.value.muted) {
          meSource = audioContext.value.createBufferSource()
          meSource.buffer = meBuffer

          meGainNode = audioContext.value.createGain()
          meGainNode.gain.value = 1

          meSource.connect(meGainNode)
          meGainNode.connect(audioContext.value.destination)

          meSource.start(0, startTimeSec, durationSec)
        }

        // Vocals track (seulement si pas en enregistrement)
        if (vocalsBuffer && !recording) {
          vocalsSource = audioContext.value.createBufferSource()
          vocalsSource.buffer = vocalsBuffer
          vocalsSource.connect(audioContext.value.destination)
          vocalsSource.start(0, startTimeSec, durationSec)
        }

        // Voice track (review)
        if (voiceBuffer && !recording) {
          voiceSource = audioContext.value.createBufferSource()
          voiceSource.buffer = voiceBuffer
          voiceSource.connect(audioContext.value.destination)
          voiceSource.start(0, 0, durationSec)
        }
      }
    } else {
      // Fallback si pas de pistes séparées :
      // En écoute de référence -> on unmute la vidéo originale pour entendre les voix
      // En enregistrement -> on mute la vidéo pour que le micro n'attrape pas la voix d'origine
      videoElement.value.muted = recording
    }

    videoElement.value
      .play()
      .then(() => {
        isPlaying.value = true
      })
      .catch((err) => {
        console.warn('Erreur lecture vidéo:', err)
      })

    segmentEndTimer = setTimeout(() => {
      pause()
      if (onEndedCallback) {
        onEndedCallback()
      }
    }, durationSec * 1000)
  }

  const play = () => {
    initContext()
    if (!videoElement.value) return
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
    if (segmentEndTimer) {
      clearTimeout(segmentEndTimer)
      segmentEndTimer = null
    }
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
    if (segmentEndTimer) {
      clearTimeout(segmentEndTimer)
      segmentEndTimer = null
    }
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
