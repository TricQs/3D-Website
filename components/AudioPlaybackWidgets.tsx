"use client";

import React, { memo, useEffect, useMemo, useRef, useState } from "react";
import { AnimeRelease, ArchiveTrack } from "@/lib/animeArchiveData";
import {
  AudioEngineSnapshot,
  formatTimeMMSS,
  generateWaveformBars,
  getAudioEngineSnapshot,
  seekTrackPreview,
  subscribeAudioEngine
} from "@/lib/webAudioEngine";

function parseDurationSec(durStr: string): number {
  const parts = durStr.split(":").map(Number);
  if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
    return Math.max(10, parts[0] * 60 + parts[1]);
  }
  return 210;
}

export function LiveEqualizerBars({ paused = false }: { paused?: boolean }) {
  return (
    <span className={`eq-bars shrink-0 ${paused ? "eq-paused" : ""}`} aria-hidden="true">
      <span className="eq-bar eq-bar-1" />
      <span className="eq-bar eq-bar-2" />
      <span className="eq-bar eq-bar-3" />
      <span className="eq-bar eq-bar-4" />
    </span>
  );
}

interface ShelfRadioBarProps {
  activeRelease: AnimeRelease;
  soundEnabled: boolean;
  blockedNeedsGesture: boolean;
  onToggleSound: () => void;
}

/**
 * Isolated memoized shelf Radio HUD bar:
 * Subscribes directly to 80ms audio engine snapshots so playback progress & buffering state
 * update smoothly without ever re-rendering the 3D WebGL scene or parent HUD.
 */
export const ShelfRadioBar = memo(function ShelfRadioBar({
  activeRelease,
  soundEnabled,
  blockedNeedsGesture,
  onToggleSound
}: ShelfRadioBarProps) {
  const [snap, setSnap] = useState<AudioEngineSnapshot>(() => getAudioEngineSnapshot());

  useEffect(() => subscribeAudioEngine(setSnap), []);

  const isBuffering = soundEnabled && !blockedNeedsGesture && snap.status === "buffering";
  const isBlocked = soundEnabled && (blockedNeedsGesture || snap.status === "blocked");
  const isPlaying = soundEnabled && !isBlocked && snap.status === "playing";
  const track0 = activeRelease.tracks[0];
  const fallbackDur = track0 ? parseDurationSec(track0.duration) : 210;
  const shownDur = snap.durationSec > 0 ? snap.durationSec : fallbackDur;
  const progressPct = isPlaying ? Math.max(0, Math.min(100, snap.progress * 100)) : 0;

  return (
    <div className="fixed top-[108px] left-1/2 -translate-x-1/2 w-[calc(100vw-24px)] max-w-[356px] lg:top-20 lg:left-auto lg:translate-x-0 lg:right-9 lg:w-auto lg:max-w-[348px] z-20 overflow-hidden bg-[#181818] text-[#FAF9F6] border border-white/10 rounded-[3px] font-mono text-[10px] md:text-[11px] uppercase tracking-wider shadow-[0_12px_32px_rgba(0,0,0,0.22)] transition-all">
      <div className="flex items-center justify-between gap-3 px-3.5 sm:px-4 py-2.5">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {isBuffering ? (
            <span
              className="w-3.5 h-3.5 rounded-full border-[2px] border-white/25 border-t-[#E05A3A] animate-spin shrink-0"
              aria-label="Loading audio"
            />
          ) : (
            <LiveEqualizerBars paused={!isPlaying} />
          )}

          <div className="flex flex-col leading-tight min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-bold text-[#FFFFFF]">
                ♪ {activeRelease.songTitle}
              </span>
              {isPlaying && (
                <span className="text-[9.5px] text-[#E05A3A] font-bold tabular-nums shrink-0">
                  {formatTimeMMSS(snap.currentTimeSec)} / {formatTimeMMSS(shownDur)}
                </span>
              )}
            </div>

            <span className="text-[10px] text-[#D8D8D4] truncate mt-0.5">
              {isBlocked
                ? `${activeRelease.songArtist} • CLICK ANYWHERE TO UNMUTE`
                : isBuffering
                ? `LOADING FULL OST • ${activeRelease.songArtist}`
                : !soundEnabled
                ? `MUTED • ${activeRelease.songArtist}`
                : `${activeRelease.songArtist} • ${activeRelease.shortTitle}`}
            </span>
          </div>
        </div>

        <button
          type="button"
          onClick={onToggleSound}
          title="Toggle audio (Space)"
          className="px-2.5 py-1.5 rounded-[2px] bg-[#E05A3A] hover:bg-[#FFFFFF] hover:text-[#181818] text-[#FFFFFF] font-bold text-[10px] tracking-widest transition-all active:scale-95 shrink-0"
        >
          {soundEnabled ? "MUTE" : "PLAY"}
        </button>
      </div>

      {/* Sleek 2px Live Playback Progress / Buffering Strip */}
      <div className="relative w-full h-[2.5px] bg-white/10 overflow-hidden">
        {isBuffering ? (
          <div className="radio-buffer-bar absolute inset-y-0 w-1/3 bg-[#E05A3A]" />
        ) : (
          <div
            className="h-full bg-[#E05A3A] transition-[width] duration-150 ease-linear"
            style={{ width: `${progressPct}%` }}
          />
        )}
      </div>
    </div>
  );
});

interface DetailTracklistProps {
  activeRelease: AnimeRelease;
  playingTrackNum: string | null;
  onTrackPlayOrSeek: (track: ArchiveTrack, seekRatio?: number) => void;
}

/**
 * Isolated memoized Detail View Full-Length OP/ED Tracklist:
 * Handles 80ms waveform ticks, buffering spinners, and pointer-drag scrubbing internally
 * so parent Detail View & 3D stage never re-render while listening or scrubbing.
 */
export const DetailTracklist = memo(function DetailTracklist({
  activeRelease,
  playingTrackNum,
  onTrackPlayOrSeek
}: DetailTracklistProps) {
  const [snap, setSnap] = useState<AudioEngineSnapshot>(() => getAudioEngineSnapshot());
  const [hoverSeekLabel, setHoverSeekLabel] = useState<{
    trackNum: string;
    time: string;
    pct: number;
  } | null>(null);
  const draggingWaveformRef = useRef<{ track: ArchiveTrack; el: HTMLDivElement } | null>(null);

  useEffect(() => subscribeAudioEngine(setSnap), []);

  // Precompute static waveform seeds per anime so 80ms ticks don't re-allocate arrays
  const waveformByTrackNum = useMemo(() => {
    const map: Record<string, number[]> = {};
    activeRelease.tracks.forEach((tr) => {
      map[tr.number] = generateWaveformBars(tr.waveformSeed, 44);
    });
    return map;
  }, [activeRelease]);

  // Global drag scrub support for waveform bars
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const drag = draggingWaveformRef.current;
      if (!drag) return;
      const rect = drag.el.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(0.99, (e.clientX - rect.left) / rect.width));
      const { durationSec } = seekTrackPreview(ratio);
      setHoverSeekLabel({
        trackNum: drag.track.number,
        time: formatTimeMMSS(ratio * durationSec),
        pct: ratio * 100
      });
    };
    const onUp = () => {
      if (draggingWaveformRef.current) {
        draggingWaveformRef.current = null;
        setHoverSeekLabel(null);
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    return () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
  }, []);

  return (
    <div className="mt-8">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b-2 border-[#181818]">
        <span className="font-mono text-xs font-bold uppercase tracking-[0.15em] text-[#181818]">
          OFFICIAL OP &amp; ED TRACKLIST ({activeRelease.tracks.length} FULL TRACKS)
        </span>
        <span className="font-mono text-[11px] uppercase text-[#E05A3A] font-bold">
          FULL SONG • CLICK OR DRAG WAVEFORM TO SEEK
        </span>
      </div>

      <div className="divide-y divide-[#181818]/15">
        {activeRelease.tracks.map((track) => {
          const expectedKey = `${activeRelease.id}::${track.number}`;
          const isSelected = playingTrackNum === track.number;
          const isSnapMatch = snap.trackKey === expectedKey;
          const isBuffering = isSelected && isSnapMatch && snap.status === "buffering";
          const isLivePlaying = isSelected && (!isSnapMatch || snap.status === "playing");
          const trackProgress = isSelected && isSnapMatch ? snap.progress : 0;
          const trackCurrentSec = isSelected && isSnapMatch ? snap.currentTimeSec : 0;
          const trackDurationSec =
            isSelected && isSnapMatch && snap.durationSec > 0
              ? snap.durationSec
              : parseDurationSec(track.duration);
          const bars = waveformByTrackNum[track.number] || [];
          const activeHover =
            hoverSeekLabel?.trackNum === track.number ? hoverSeekLabel : null;

          return (
            <div
              key={track.number}
              className={`py-3.5 px-2.5 -mx-1 rounded-[3px] flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-all duration-200 ${
                isSelected
                  ? "bg-white/90 shadow-sm border-l-[3px] border-[#E05A3A] pl-3"
                  : "hover:bg-white/55 border-l-[3px] border-transparent"
              }`}
            >
              {/* Play/Pause Button & Track Title */}
              <div
                onClick={() => onTrackPlayOrSeek(track)}
                className="flex items-center gap-3.5 min-w-0 cursor-pointer flex-1"
              >
                <button
                  type="button"
                  aria-label={isSelected ? "Stop Track" : "Play Track"}
                  className={`w-9 h-9 rounded-full border flex items-center justify-center font-mono text-xs shrink-0 transition-all active:scale-95 ${
                    isSelected
                      ? "border-[#E05A3A] bg-[#E05A3A] text-white shadow-sm"
                      : "border-[#181818]/35 bg-white/75 text-[#181818] hover:border-[#181818] hover:bg-[#181818] hover:text-white"
                  }`}
                >
                  {isBuffering ? (
                    <span className="w-3.5 h-3.5 rounded-full border-2 border-white/35 border-t-white animate-spin" />
                  ) : isSelected ? (
                    "■"
                  ) : (
                    "▶"
                  )}
                </button>

                <span className="font-mono text-xs font-semibold text-[#52524E] w-6 shrink-0 tabular-nums">
                  {track.number}
                </span>

                <div className="min-w-0 flex-1">
                  <div className="font-bold text-[14.5px] text-[#181818] truncate flex items-center gap-2">
                    <span className="truncate">{track.title}</span>
                    {track.isOfficialOst && (
                      <span className="px-1.5 py-0.5 rounded-[2px] text-[9.5px] font-mono font-bold uppercase bg-[#E05A3A] text-white shrink-0">
                        OFFICIAL
                      </span>
                    )}
                    {isLivePlaying && <LiveEqualizerBars />}
                    {isBuffering && (
                      <span className="font-mono text-[9.5px] uppercase tracking-wider text-[#E05A3A] font-bold shrink-0">
                        LOADING
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-[11.5px] text-[#4E4E4A] truncate mt-0.5">
                    {track.role} • {track.bpm} BPM
                  </div>
                </div>
              </div>

              {/* INTERACTIVE CLICK & DRAG SEEKABLE WAVEFORM TIMELINE BAR */}
              <div className="flex items-center gap-3 self-end sm:self-center shrink-0">
                <div
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    const el = e.currentTarget;
                    const rect = el.getBoundingClientRect();
                    const ratio = Math.max(
                      0,
                      Math.min(0.99, (e.clientX - rect.left) / rect.width)
                    );
                    onTrackPlayOrSeek(track, ratio);
                    draggingWaveformRef.current = { track, el };
                  }}
                  onMouseMove={(e) => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    const ratio = Math.max(
                      0,
                      Math.min(1, (e.clientX - rect.left) / rect.width)
                    );
                    setHoverSeekLabel({
                      trackNum: track.number,
                      time: formatTimeMMSS(ratio * trackDurationSec),
                      pct: ratio * 100
                    });
                  }}
                  onMouseLeave={() => {
                    if (!draggingWaveformRef.current) setHoverSeekLabel(null);
                  }}
                  title="Click or drag anywhere on waveform to jump to timestamp"
                  className={`relative flex items-end gap-[2px] h-9 w-36 sm:w-44 px-2 py-1.5 rounded-[2px] border cursor-ew-resize transition-colors select-none ${
                    isSelected
                      ? "bg-[#EAEAE8]/90 border-[#E05A3A]/70"
                      : "bg-[#181818]/[0.05] border-[#181818]/20 hover:border-[#E05A3A]"
                  }`}
                >
                  {bars.map((barH, bIdx) => {
                    const ratio = bIdx / Math.max(1, bars.length);
                    const activeBar = isSelected && ratio <= trackProgress;
                    const dynamicH =
                      isLivePlaying && snap.levels.length > 0
                        ? snap.levels[bIdx % snap.levels.length] || barH
                        : barH;
                    return (
                      <span
                        key={bIdx}
                        style={{ height: `${Math.round(dynamicH * 100)}%` }}
                        className={`flex-1 rounded-t-[1px] pointer-events-none transition-all duration-75 ${
                          activeBar
                            ? "bg-[#E05A3A]"
                            : isSelected
                            ? "bg-[#181818]/45"
                            : "bg-[#575752]/50"
                        }`}
                      />
                    );
                  })}

                  {/* Active Coral Playhead Line */}
                  {isSelected && (
                    <span
                      className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-[#E05A3A] shadow-[0_0_6px_rgba(224,90,58,0.65)]"
                      style={{ left: `${trackProgress * 100}%` }}
                    />
                  )}

                  {/* Hover / Drag Seek Timestamp Tooltip */}
                  {activeHover && (
                    <span
                      className="pointer-events-none absolute -top-7 -translate-x-1/2 px-2 py-0.5 bg-[#181818] text-white font-mono text-[10px] font-bold rounded-[2px] shadow-md tabular-nums"
                      style={{ left: `${activeHover.pct}%` }}
                    >
                      {activeHover.time}
                    </span>
                  )}
                </div>

                <span className="font-mono text-[11.5px] font-semibold text-[#454540] whitespace-nowrap min-w-[84px] text-right tabular-nums shrink-0">
                  {isSelected
                    ? `${formatTimeMMSS(trackCurrentSec)} / ${formatTimeMMSS(trackDurationSec)}`
                    : track.duration}
                </span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
});
