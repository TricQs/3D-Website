import { ArchiveTrack } from "./animeArchiveData";

export interface ResolvedExternalMedia {
  posterUrl?: string;
  bannerUrl?: string;
  youtubeId?: string;
  songPreviewUrl?: string;
}

export type AudioPlaybackStatus = "idle" | "buffering" | "playing" | "blocked";

export interface TrackProgressPayload {
  progress: number;
  currentTimeSec: number;
  durationSec: number;
  levels: number[];
}

export interface AudioEngineSnapshot extends TrackProgressPayload {
  status: AudioPlaybackStatus;
  trackKey: string | null;
}

interface YTPlayerInstance {
  loadVideoById: (opts: { videoId: string; startSeconds?: number }) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  stopVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  setVolume: (vol: number) => void;
  getVolume: () => number;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  mute: () => void;
  unMute: () => void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        el: HTMLElement | string,
        opts: {
          height?: string | number;
          width?: string | number;
          videoId?: string;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: () => void;
            onStateChange?: (e: { data: number }) => void;
            onError?: (e: { data: number }) => void;
          };
        }
      ) => YTPlayerInstance;
      PlayerState?: {
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
        BUFFERING: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let sharedAudioCtx: AudioContext | null = null;
let activeSynthInterval: ReturnType<typeof setInterval> | null = null;
let activeProgressInterval: ReturnType<typeof setInterval> | null = null;
let htmlAudioPlayer: HTMLAudioElement | null = null;
let ytPlayer: YTPlayerInstance | null = null;
let ytReady = false;
let ytScriptRequested = false;
let ytPendingLaunch: (() => void) | null = null;
let ytBlockCheckTimer: ReturnType<typeof setTimeout> | null = null;

let fadeFrameId: number | null = null;
let currentSynthDurationSec = 24;
let currentSynthElapsedSec = 0;
let currentSynthLastTick = 0;
let activeMode: "none" | "youtube" | "html" | "synth" = "none";
const currentTargetVolume = 0.78;
let currentPlayingTrackKey: string | null = null;
let currentLoopMode = false;
let currentTrackObj: ArchiveTrack | null = null;
let currentFallbackUrl: string | undefined = undefined;

let progressListener: ((payload: TrackProgressPayload) => void) | undefined = undefined;
let endedListener: (() => void) | undefined = undefined;
let blockedListener: (() => void) | undefined = undefined;

const snapshotSubscribers = new Set<(snap: AudioEngineSnapshot) => void>();
let currentSnapshot: AudioEngineSnapshot = {
  status: "idle",
  trackKey: null,
  progress: 0,
  currentTimeSec: 0,
  durationSec: 0,
  levels: []
};

function emitSnapshot(partial: Partial<AudioEngineSnapshot>) {
  currentSnapshot = { ...currentSnapshot, ...partial };
  snapshotSubscribers.forEach((fn) => fn(currentSnapshot));
}

export function getAudioEngineSnapshot(): AudioEngineSnapshot {
  return currentSnapshot;
}

export function subscribeAudioEngine(
  listener: (snap: AudioEngineSnapshot) => void
): () => void {
  snapshotSubscribers.add(listener);
  listener(currentSnapshot);
  return () => {
    snapshotSubscribers.delete(listener);
  };
}

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  if (!sharedAudioCtx) {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx) {
      sharedAudioCtx = new AudioCtx();
    }
  }
  if (sharedAudioCtx && sharedAudioCtx.state === "suspended") {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

export function formatTimeMMSS(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function getCurrentPlayingTrackKey(): string | null {
  return activeMode !== "none" ? currentPlayingTrackKey : null;
}

export function isTrackKeyCurrentlyPlaying(trackKey: string): boolean {
  return activeMode !== "none" && currentPlayingTrackKey === trackKey;
}

export function setCurrentTrackLoop(loop: boolean) {
  currentLoopMode = loop;
  if (htmlAudioPlayer) {
    htmlAudioPlayer.loop = loop;
  }
}

/**
 * Re-attaches UI progress/ended callbacks to the ALREADY playing track without restarting it!
 * Enables seamless shelf <-> detail view continuity.
 */
export function attachTrackProgressListener(
  onProgress?: (payload: TrackProgressPayload) => void,
  onEnded?: () => void
) {
  progressListener = onProgress;
  endedListener = onEnded;
}

function animateScalarVolume(
  setter: (vol: number) => void,
  from: number,
  to: number,
  durationMs: number,
  onDone?: () => void
) {
  if (fadeFrameId !== null && typeof cancelAnimationFrame !== "undefined") {
    cancelAnimationFrame(fadeFrameId);
    fadeFrameId = null;
  }
  const start = performance.now();
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  setter(clamp(from));

  const step = (now: number) => {
    const t = Math.min(1, (now - start) / Math.max(1, durationMs));
    const eased = t * t * (3 - 2 * t);
    setter(clamp(from + (to - from) * eased));
    if (t < 1) {
      fadeFrameId = requestAnimationFrame(step);
    } else {
      fadeFrameId = null;
      onDone?.();
    }
  };
  fadeFrameId = requestAnimationFrame(step);
}

function ensureYouTubeAudioDeck(onReadyCb: () => void) {
  if (typeof window === "undefined") return;
  if (ytReady && ytPlayer) {
    onReadyCb();
    return;
  }

  ytPendingLaunch = onReadyCb;

  const createDeck = () => {
    if (ytPlayer || !window.YT?.Player) return;
    let host = document.getElementById("disc-archive-yt-audio-deck");
    if (!host) {
      host = document.createElement("div");
      host.id = "disc-archive-yt-audio-deck";
      host.style.position = "fixed";
      host.style.left = "-9999px";
      host.style.top = "-9999px";
      host.style.width = "1px";
      host.style.height = "1px";
      host.style.opacity = "0";
      host.style.pointerEvents = "none";
      document.body.appendChild(host);
    }

    const inner = document.createElement("div");
    host.innerHTML = "";
    host.appendChild(inner);

    ytPlayer = new window.YT.Player(inner, {
      height: "1",
      width: "1",
      playerVars: {
        autoplay: 1,
        controls: 0,
        disablekb: 1,
        fs: 0,
        iv_load_policy: 3,
        modestbranding: 1,
        playsinline: 1,
        rel: 0,
        origin: window.location.origin
      },
      events: {
        onReady: () => {
          ytReady = true;
          const pending = ytPendingLaunch;
          ytPendingLaunch = null;
          pending?.();
        },
        onStateChange: (ev) => {
          if (ev.data === 3 && activeMode === "youtube") {
            emitSnapshot({ status: "buffering" });
          }
          if (ev.data === 1 && activeMode === "youtube") {
            if (ytBlockCheckTimer) {
              clearTimeout(ytBlockCheckTimer);
              ytBlockCheckTimer = null;
            }
            emitSnapshot({ status: "playing" });
          }
          if (ev.data === 0) {
            if (activeMode !== "youtube") return;
            if (currentLoopMode && ytPlayer) {
              ytPlayer.seekTo(0, true);
              ytPlayer.playVideo();
            } else {
              const cb = endedListener;
              stopAllTrackPreviews(0);
              cb?.();
            }
          }
        },
        onError: () => {
          if (activeMode === "youtube" && currentTrackObj) {
            if (ytBlockCheckTimer) {
              clearTimeout(ytBlockCheckTimer);
              ytBlockCheckTimer = null;
            }
            launchHtmlOrSynthFallback(currentTrackObj, currentFallbackUrl, 0, 320);
          }
        }
      }
    });
  };

  if (window.YT?.Player) {
    createDeck();
    return;
  }

  if (!ytScriptRequested) {
    ytScriptRequested = true;
    const prevReady = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prevReady?.();
      createDeck();
    };
    const tag = document.createElement("script");
    tag.src = "https://www.youtube.com/iframe_api";
    tag.async = true;
    document.head.appendChild(tag);
  }
}

export function playMechanicalStepSound(enabled = true) {
  if (!enabled) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.setValueAtTime(195, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.028);
    gain.gain.setValueAtTime(0.045, now);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.03);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.032);
  } catch {}
}

export function playBounceSwapSound(enabled = true) {
  if (!enabled) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(340, now + 0.14);
    osc.frequency.exponentialRampToValueAtTime(180, now + 0.34);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.055, now + 0.06);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.36);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.38);
  } catch {}
}

export function playDiveTransitionSound(divingIn = true, enabled = true) {
  if (!enabled) return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const sub = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = "sawtooth";
    sub.type = "sine";
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(divingIn ? 220 : 1400, now);
    filter.frequency.exponentialRampToValueAtTime(divingIn ? 1850 : 180, now + 0.65);

    osc.frequency.setValueAtTime(divingIn ? 88 : 280, now);
    osc.frequency.exponentialRampToValueAtTime(divingIn ? 280 : 82, now + 0.65);
    sub.frequency.setValueAtTime(divingIn ? 55 : 140, now);
    sub.frequency.exponentialRampToValueAtTime(divingIn ? 140 : 48, now + 0.65);

    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.042, now + 0.14);
    gain.gain.exponentialRampToValueAtTime(0.0008, now + 0.72);

    osc.connect(filter);
    sub.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    sub.start(now);
    osc.stop(now + 0.74);
    sub.stop(now + 0.74);
  } catch {}
}

export function stopAllTrackPreviews(fadeOutMs = 0) {
  ytPendingLaunch = null;
  if (ytBlockCheckTimer) {
    clearTimeout(ytBlockCheckTimer);
    ytBlockCheckTimer = null;
  }
  if (activeSynthInterval) {
    clearInterval(activeSynthInterval);
    activeSynthInterval = null;
  }
  if (activeProgressInterval) {
    clearInterval(activeProgressInterval);
    activeProgressInterval = null;
  }
  if (htmlAudioPlayer) {
    const audio = htmlAudioPlayer;
    if (fadeOutMs > 0 && !audio.paused && audio.volume > 0.01) {
      animateScalarVolume(
        (v) => {
          audio.volume = v;
        },
        audio.volume,
        0,
        fadeOutMs,
        () => {
          audio.pause();
        }
      );
    } else {
      if (fadeFrameId !== null && typeof cancelAnimationFrame !== "undefined") {
        cancelAnimationFrame(fadeFrameId);
        fadeFrameId = null;
      }
      audio.pause();
      audio.currentTime = 0;
    }
  }
  if (ytPlayer && ytReady) {
    try {
      if (fadeOutMs > 0 && activeMode === "youtube") {
        const startVol = (ytPlayer.getVolume?.() ?? 75) / 100;
        const p = ytPlayer;
        animateScalarVolume(
          (v) => {
            try {
              p.setVolume(Math.round(v * 100));
            } catch {}
          },
          startVol,
          0,
          fadeOutMs,
          () => {
            try {
              p.pauseVideo();
            } catch {}
          }
        );
      } else {
        ytPlayer.pauseVideo();
      }
    } catch {}
  }
  activeMode = "none";
  currentPlayingTrackKey = null;
  emitSnapshot({
    status: "idle",
    trackKey: null,
    progress: 0,
    currentTimeSec: 0,
    levels: []
  });
}

function parseDurationString(durStr: string): number {
  const parts = durStr.split(":").map(Number);
  if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
    return Math.max(10, parts[0] * 60 + parts[1]);
  }
  return 210;
}

/**
 * Seeks the currently playing Full-Length YouTube Track, HTML Audio, or Synth directly to ratio (0..1)
 */
export function seekTrackPreview(ratio0to1: number): { currentTimeSec: number; durationSec: number } {
  const clamped = Math.max(0, Math.min(0.995, ratio0to1));
  if (activeMode === "youtube" && ytPlayer && ytReady) {
    try {
      const dur = ytPlayer.getDuration() || currentSynthDurationSec;
      const target = clamped * dur;
      ytPlayer.seekTo(target, true);
      emitSnapshot({ progress: clamped, currentTimeSec: target, durationSec: dur });
      return { currentTimeSec: target, durationSec: dur };
    } catch {}
  }
  if (activeMode === "html" && htmlAudioPlayer && htmlAudioPlayer.duration > 0) {
    const target = clamped * htmlAudioPlayer.duration;
    htmlAudioPlayer.currentTime = target;
    emitSnapshot({
      progress: clamped,
      currentTimeSec: target,
      durationSec: htmlAudioPlayer.duration
    });
    return { currentTimeSec: target, durationSec: htmlAudioPlayer.duration };
  }
  currentSynthElapsedSec = clamped * currentSynthDurationSec;
  currentSynthLastTick = performance.now();
  emitSnapshot({
    progress: clamped,
    currentTimeSec: currentSynthElapsedSec,
    durationSec: currentSynthDurationSec
  });
  return { currentTimeSec: currentSynthElapsedSec, durationSec: currentSynthDurationSec };
}

function startProgressTicker(track: ArchiveTrack) {
  if (activeProgressInterval) {
    clearInterval(activeProgressInterval);
    activeProgressInterval = null;
  }

  activeProgressInterval = setInterval(() => {
    const now = performance.now();
    let currentTimeSec = currentSynthElapsedSec;
    let durationSec = currentSynthDurationSec;

    if (activeMode === "youtube" && ytPlayer && ytReady) {
      try {
        const ytDur = ytPlayer.getDuration();
        const ytCur = ytPlayer.getCurrentTime();
        if (ytDur > 0) {
          durationSec = ytDur;
          currentSynthDurationSec = ytDur;
        }
        if (Number.isFinite(ytCur) && ytCur >= 0) {
          currentTimeSec = ytCur;
        }
      } catch {}
    } else if (activeMode === "html" && htmlAudioPlayer && htmlAudioPlayer.duration > 0) {
      currentTimeSec = htmlAudioPlayer.currentTime;
      durationSec = htmlAudioPlayer.duration;
    } else if (activeMode === "synth") {
      const dtSec = (now - currentSynthLastTick) / 1000;
      currentSynthLastTick = now;
      currentSynthElapsedSec += dtSec;
      currentTimeSec = currentSynthElapsedSec;
    }

    const progress = Math.min(1, currentTimeSec / Math.max(1, durationSec));
    const t = now * 0.0075;
    const levels = Array.from({ length: 28 }, (_, i) => {
      const wave =
        Math.sin(t + i * 0.45 + track.waveformSeed) * 0.36 +
        Math.cos(t * 1.8 - i * 0.31) * 0.28 +
        0.46;
      return Math.max(0.14, Math.min(1, wave));
    });

    const payload: TrackProgressPayload = { progress, currentTimeSec, durationSec, levels };
    progressListener?.(payload);
    emitSnapshot(payload);

    if (activeMode === "synth" && progress >= 1) {
      if (currentLoopMode) {
        currentSynthElapsedSec = 0;
      } else {
        const cb = endedListener;
        stopAllTrackPreviews();
        cb?.();
      }
    }
  }, 80);
}

function launchHtmlOrSynthFallback(
  track: ArchiveTrack,
  url: string | undefined,
  startRatio: number,
  fadeInMs: number
) {
  const ctx = getAudioContext();
  if (url && typeof window !== "undefined") {
    try {
      if (!htmlAudioPlayer) {
        htmlAudioPlayer = new Audio();
        htmlAudioPlayer.crossOrigin = "anonymous";
      }
      const audio = htmlAudioPlayer;
      audio.loop = currentLoopMode;
      audio.src = url;
      audio.volume = 0;
      activeMode = "html";
      emitSnapshot({ status: "buffering" });

      audio.onloadedmetadata = () => {
        if (startRatio > 0 && audio.duration > 0) {
          audio.currentTime = startRatio * audio.duration;
        }
      };

      audio.onended = () => {
        if (!audio.loop) {
          const cb = endedListener;
          stopAllTrackPreviews();
          cb?.();
        }
      };

      audio
        .play()
        .then(() => {
          emitSnapshot({ status: "playing" });
          animateScalarVolume(
            (v) => {
              audio.volume = v;
            },
            0,
            currentTargetVolume,
            fadeInMs
          );
        })
        .catch(() => {
          activeMode = "none";
          emitSnapshot({ status: "blocked" });
          blockedListener?.();
        });
      startProgressTicker(track);
      return;
    } catch {}
  }

  activeMode = "synth";
  emitSnapshot({ status: "playing" });
  runProceduralSynthLoop(ctx, track);
  startProgressTicker(track);
}

/**
 * Starts Full-Length Official YouTube OP/ED Audio (plays entire track to the very end!),
 * with seamless continuity when trackKey matches, smooth crossfade, and automatic fallback.
 */
export function startTrackSynthPreview(
  track: ArchiveTrack,
  options: {
    trackKey?: string;
    youtubeId?: string;
    useRealOstUrl?: string;
    fadeInMs?: number;
    fadeOutPrevMs?: number;
    startRatio?: number;
    loop?: boolean;
    onProgress?: (payload: TrackProgressPayload) => void;
    onEnded?: () => void;
    onPlayBlocked?: () => void;
  } = {}
) {
  const fadeInMs = options.fadeInMs ?? 520;
  const fadeOutPrevMs = options.fadeOutPrevMs ?? 200;
  const startRatio = Math.max(0, Math.min(0.98, options.startRatio ?? 0));
  const resolvedTrackKey = options.trackKey || `${track.number}::${track.title}`;
  const ytId = options.youtubeId || track.youtubeId;

  // SEAMLESS CONTINUITY: If this exact track is ALREADY playing & no explicit seek was requested, keep playing!
  if (
    activeMode !== "none" &&
    currentPlayingTrackKey === resolvedTrackKey &&
    options.startRatio === undefined
  ) {
    currentLoopMode = Boolean(options.loop);
    if (htmlAudioPlayer) htmlAudioPlayer.loop = currentLoopMode;
    progressListener = options.onProgress;
    endedListener = options.onEnded;
    blockedListener = options.onPlayBlocked;
    return;
  }

  progressListener = options.onProgress;
  endedListener = options.onEnded;
  blockedListener = options.onPlayBlocked;
  currentLoopMode = Boolean(options.loop);
  currentTrackObj = track;
  currentFallbackUrl = options.useRealOstUrl || track.previewUrl;
  currentPlayingTrackKey = resolvedTrackKey;

  if (ytBlockCheckTimer) {
    clearTimeout(ytBlockCheckTimer);
    ytBlockCheckTimer = null;
  }
  if (activeSynthInterval) {
    clearInterval(activeSynthInterval);
    activeSynthInterval = null;
  }
  if (activeProgressInterval) {
    clearInterval(activeProgressInterval);
    activeProgressInterval = null;
  }

  const estimatedDur = parseDurationString(track.duration);
  currentSynthDurationSec = estimatedDur;
  currentSynthElapsedSec = startRatio * estimatedDur;
  currentSynthLastTick = performance.now();

  emitSnapshot({
    status: "buffering",
    trackKey: resolvedTrackKey,
    progress: startRatio,
    currentTimeSec: startRatio * estimatedDur,
    durationSec: estimatedDur
  });

  const launchNext = () => {
    if (ytId && typeof window !== "undefined") {
      if (htmlAudioPlayer) {
        htmlAudioPlayer.pause();
      }
      activeMode = "youtube";
      startProgressTicker(track);

      ensureYouTubeAudioDeck(() => {
        if (!ytPlayer || activeMode !== "youtube" || currentPlayingTrackKey !== resolvedTrackKey) {
          return;
        }
        try {
          ytPlayer.unMute();
          ytPlayer.setVolume(0);
          ytPlayer.loadVideoById({
            videoId: ytId,
            startSeconds: startRatio > 0 ? Math.floor(startRatio * estimatedDur) : 0
          });
          ytPlayer.playVideo();

          const p = ytPlayer;
          animateScalarVolume(
            (v) => {
              try {
                p.setVolume(Math.round(v * 100));
              } catch {}
            },
            0,
            currentTargetVolume,
            fadeInMs
          );

          // Autoplay-blocked watchdog: if YT stays unstarted (-1), cued (5), or paused (2) after 1.8s, notify UI
          ytBlockCheckTimer = setTimeout(() => {
            if (activeMode !== "youtube" || currentPlayingTrackKey !== resolvedTrackKey) return;
            try {
              const st = ytPlayer?.getPlayerState?.();
              if (st === -1 || st === 5 || st === 2) {
                emitSnapshot({ status: "blocked" });
                blockedListener?.();
              }
            } catch {}
          }, 1800);
        } catch {
          launchHtmlOrSynthFallback(track, currentFallbackUrl, startRatio, fadeInMs);
        }
      });
    } else {
      if (ytPlayer && ytReady) {
        try {
          ytPlayer.pauseVideo();
        } catch {}
      }
      launchHtmlOrSynthFallback(track, currentFallbackUrl, startRatio, fadeInMs);
    }
  };

  // Smooth fade-out of previous track before switching to new track
  if (activeMode === "youtube" && ytPlayer && ytReady && fadeOutPrevMs > 0) {
    const startVol = (ytPlayer.getVolume?.() ?? 70) / 100;
    const p = ytPlayer;
    animateScalarVolume(
      (v) => {
        try {
          p.setVolume(Math.round(v * 100));
        } catch {}
      },
      startVol,
      0,
      fadeOutPrevMs,
      () => {
        launchNext();
      }
    );
  } else if (
    activeMode === "html" &&
    htmlAudioPlayer &&
    !htmlAudioPlayer.paused &&
    htmlAudioPlayer.volume > 0.02 &&
    fadeOutPrevMs > 0
  ) {
    const prevAudio = htmlAudioPlayer;
    animateScalarVolume(
      (v) => {
        prevAudio.volume = v;
      },
      prevAudio.volume,
      0,
      fadeOutPrevMs,
      () => {
        prevAudio.pause();
        launchNext();
      }
    );
  } else {
    if (htmlAudioPlayer) htmlAudioPlayer.pause();
    launchNext();
  }
}

function runProceduralSynthLoop(ctx: AudioContext | null, track: ArchiveTrack) {
  if (!ctx) return;
  const stepMs = Math.max(180, Math.round((60 / track.bpm) * 500));
  let step = 0;

  const triggerStep = () => {
    try {
      const now = ctx.currentTime;
      const notes = track.notes;
      const freq = notes[step % notes.length];
      const bassFreq = notes[0] * 0.5;

      const osc = ctx.createOscillator();
      const sub = ctx.createOscillator();
      const filter = ctx.createBiquadFilter();
      const gain = ctx.createGain();

      osc.type = step % 4 === 0 ? "triangle" : "sine";
      sub.type = "sine";
      osc.frequency.setValueAtTime(freq, now);
      sub.frequency.setValueAtTime(bassFreq, now);

      filter.type = "lowpass";
      filter.frequency.setValueAtTime(1450, now);

      gain.gain.setValueAtTime(0.0008, now);
      gain.gain.linearRampToValueAtTime(0.032, now + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0006, now + stepMs * 0.0014);

      osc.connect(filter);
      sub.connect(filter);
      filter.connect(gain);
      gain.connect(ctx.destination);

      osc.start(now);
      sub.start(now);
      osc.stop(now + stepMs * 0.0015);
      sub.stop(now + stepMs * 0.0015);
      step++;
    } catch {}
  };

  triggerStep();
  activeSynthInterval = setInterval(triggerStep, stepMs);
}

export function generateWaveformBars(seed: number, count = 44): number[] {
  return Array.from({ length: count }, (_, idx) => {
    const val =
      Math.abs(
        Math.sin(seed * 1.7 + idx * 0.42) * 0.58 +
          Math.cos(seed * 0.9 - idx * 0.27) * 0.34
      ) + 0.16;
    return Math.max(0.16, Math.min(1, val));
  });
}
