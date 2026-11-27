"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import gsap from "gsap";
import {
  ALL_ANIME_RELEASES,
  AnimeRelease,
  ArchiveTrack,
  CURRENTLY_WATCHING_RELEASES,
  getCorsSafeArtworkUrl,
  WATCHED_ANIME_RELEASES
} from "@/lib/animeArchiveData";
import {
  attachTrackProgressListener,
  formatTimeMMSS,
  generateWaveformBars,
  isTrackKeyCurrentlyPlaying,
  playBounceSwapSound,
  playDiveTransitionSound,
  playMechanicalStepSound,
  seekTrackPreview,
  setCurrentTrackLoop,
  startTrackSynthPreview,
  stopAllTrackPreviews
} from "@/lib/webAudioEngine";

const TurntableScene = dynamic(() => import("./TurntableScene"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-full flex flex-col items-center justify-center gap-3 font-mono text-xs uppercase tracking-[0.2em] text-[#4E4E4A]">
      <div className="w-9 h-9 rounded-full border-2 border-[#181818]/20 border-t-[#E05A3A] animate-spin" />
      <span>PREPARING 3D STUDIO TURNTABLE...</span>
    </div>
  )
});

type CategoryFilter = "all" | "TV Series" | "Movie" | "watching";
type ActiveModal = "none" | "releases" | "artists";
type DetailMediaMode = "key-visual" | "trailer";

const RULER_YEARS = [
  2006, 2007, 2008, 2009, 2010, 2011, 2012, 2013, 2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022,
  2023, 2024, 2025, 2026
];

const CATEGORY_TABS: { id: CategoryFilter; label: string; shortLabel: string }[] = [
  { id: "all", label: "ALL (26)", shortLabel: "ALL" },
  { id: "TV Series", label: "SERIES (22)", shortLabel: "SERIES" },
  { id: "Movie", label: "FILMS (4)", shortLabel: "FILMS" },
  { id: "watching", label: "ON-GOING (2)", shortLabel: "ON-GOING" }
];

function formatRulerYear(yr: number): string {
  if (yr === 2006 || yr === 2011 || yr === 2016 || yr === 2020 || yr === 2026) {
    return String(yr);
  }
  return `'${String(yr).slice(2)}`;
}

function parseTrackDurationSec(durStr: string): number {
  const parts = durStr.split(":").map(Number);
  if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
    return Math.max(10, parts[0] * 60 + parts[1]);
  }
  return 210;
}

function getRatingTier(score: number): { label: string; badgeClass: string } {
  if (score >= 10) {
    return { label: "MASTERPIECE", badgeClass: "bg-[#E05A3A] text-white" };
  }
  if (score >= 9.0) {
    return { label: "ESSENTIAL", badgeClass: "bg-[#181818] text-[#FAF9F6]" };
  }
  if (score >= 8.5) {
    return { label: "HIGHLY RATED", badgeClass: "bg-[#181818]/85 text-[#FAF9F6]" };
  }
  if (score >= 8.0) {
    return { label: "GREAT WATCH", badgeClass: "bg-[#181818]/15 text-[#181818]" };
  }
  return { label: "SOLID PICK", badgeClass: "bg-[#181818]/10 text-[#4E4E4A]" };
}

function LiveEqualizerBars({ paused = false }: { paused?: boolean }) {
  return (
    <span className={`eq-bars shrink-0 ${paused ? "eq-paused" : ""}`} aria-hidden="true">
      <span className="eq-bar eq-bar-1" />
      <span className="eq-bar eq-bar-2" />
      <span className="eq-bar eq-bar-3" />
      <span className="eq-bar eq-bar-4" />
    </span>
  );
}

export default function DiscArchiveShowcase() {
  const [category, setCategory] = useState<CategoryFilter>("all");
  const [categoryWaveKey, setCategoryWaveKey] = useState<number>(0);
  // Start near chronological center (2016 Your Name.) for symmetrical left/right spine stacks
  const [activeIndex, setActiveIndex] = useState<number>(6);
  const [diveState, setDiveState] = useState<"shelf" | "diving-in" | "detail" | "diving-out">("shelf");
  const [diveVeilOpacity, setDiveVeilOpacity] = useState<number>(0);
  const [activeModal, setActiveModal] = useState<ActiveModal>("none");
  const [hoveredSpineRelease, setHoveredSpineRelease] = useState<AnimeRelease | null>(null);
  const [hasInteracted, setHasInteracted] = useState<boolean>(false);
  const [showDisclaimerPopup, setShowDisclaimerPopup] = useState<boolean>(false);

  useEffect(() => {
    try {
      if (localStorage.getItem("disc_archive_disclaimer_seen") !== "1") {
        setShowDisclaimerPopup(true);
      }
    } catch {
      setShowDisclaimerPopup(true);
    }
  }, []);

  const dismissDisclaimerPopup = useCallback(() => {
    setShowDisclaimerPopup(false);
    try {
      localStorage.setItem("disc_archive_disclaimer_seen", "1");
    } catch {
      // ignore storage errors
    }
  }, []);

  // Radio is ON by default on website load, playing the active disc's Official Theme Song with smooth crossfade
  const [radioActive, setRadioActive] = useState<boolean>(true);
  const [radioBlockedNeedsGesture, setRadioBlockedNeedsGesture] = useState<boolean>(false);
  const [soundEnabled, setSoundEnabled] = useState<boolean>(true);

  // Release Detail View & Interactive Seekable Audio state
  const [playingTrackNum, setPlayingTrackNum] = useState<string | null>(null);
  const [trackProgress, setTrackProgress] = useState<number>(0);
  const [trackCurrentSec, setTrackCurrentSec] = useState<number>(0);
  const [trackDurationSec, setTrackDurationSec] = useState<number>(30);
  const [liveWaveLevels, setLiveWaveLevels] = useState<number[]>([]);
  const [detailMediaMode, setDetailMediaMode] = useState<DetailMediaMode>("key-visual");
  const [hoverSeekLabel, setHoverSeekLabel] = useState<{ trackNum: string; time: string; pct: number } | null>(
    null
  );

  // Detail View Next / Prev Spinning Vinyl Bounce Transition State (NO 20% video overlay!)
  const [isDetailSwitching, setIsDetailSwitching] = useState<boolean>(false);
  const [bounceDiscRelease, setBounceDiscRelease] = useState<AnimeRelease | null>(null);
  const bounceDiscRef = useRef<HTMLDivElement>(null);
  const bounceSpinRef = useRef<HTMLDivElement>(null);

  // Global full-window timeline hold & drag state
  const [isHoldingTimeline, setIsHoldingTimeline] = useState<boolean>(false);

  // Loaded CORS-safe official anime artwork images (covers + wide banners) & OP video cache
  const [loadedPosterImages, setLoadedPosterImages] = useState<Record<string, HTMLImageElement>>({});
  const [loadedBannerImages, setLoadedBannerImages] = useState<Record<string, HTMLImageElement>>({});
  const [opVideoMap, setOpVideoMap] = useState<Record<string, string | null>>({});

  // Releases & Artists Drawer Search / Filter / Sort state
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [genreFilter, setGenreFilter] = useState<string>("All");
  const [sortBy, setSortBy] = useState<"year-asc" | "rating-desc" | "year-desc" | "title-asc">("year-asc");
  const [artistSearchQuery, setArtistSearchQuery] = useState<string>("");

  const headerRef = useRef<HTMLElement>(null);
  const timelineRef = useRef<HTMLDivElement>(null);
  const captionRef = useRef<HTMLDivElement>(null);
  const detailContainerRef = useRef<HTMLDivElement>(null);
  const releasesDrawerRef = useRef<HTMLDivElement>(null);
  const artistsDrawerRef = useRef<HTMLDivElement>(null);
  const isScrubbingTimelineRef = useRef<boolean>(false);
  const draggingWaveformRef = useRef<{ track: ArchiveTrack; el: HTMLDivElement } | null>(null);
  const wheelCooldownRef = useRef<boolean>(false);
  const loadingPosterIdsRef = useRef<Set<string>>(new Set());
  const loadingBannerIdsRef = useRef<Set<string>>(new Set());
  const fetchingOpIdsRef = useRef<Set<string>>(new Set());

  // Strictly chronologically sorted (2006 left -> 2026 right) filtered shelf list
  const releases = useMemo(() => {
    let list: AnimeRelease[];
    if (category === "Movie") {
      list = WATCHED_ANIME_RELEASES.filter((r) => r.category === "Movie");
    } else if (category === "TV Series") {
      list = WATCHED_ANIME_RELEASES.filter((r) => r.category === "TV Series");
    } else if (category === "watching") {
      list = CURRENTLY_WATCHING_RELEASES;
    } else {
      list = WATCHED_ANIME_RELEASES;
    }
    return [...list].sort((a, b) => {
      if (a.releaseYear !== b.releaseYear) return a.releaseYear - b.releaseYear;
      return a.catalogCode.localeCompare(b.catalogCode);
    });
  }, [category]);

  const safeIndex = Math.max(0, Math.min(releases.length - 1, activeIndex));
  const activeRelease = releases[safeIndex] || releases[0];

  // Archive Summary Stats for Releases Drawer
  const archiveStats = useMemo(() => {
    const avg =
      WATCHED_ANIME_RELEASES.reduce((sum, r) => sum + r.rating, 0) /
      Math.max(1, WATCHED_ANIME_RELEASES.length);
    const masterpiece =
      WATCHED_ANIME_RELEASES.find((r) => r.rating >= 10) || WATCHED_ANIME_RELEASES[0];
    return {
      watchedCount: WATCHED_ANIME_RELEASES.length,
      ongoingCount: CURRENTLY_WATCHING_RELEASES.length,
      averageRating: avg.toFixed(2),
      masterpiece
    };
  }, []);

  // Subtle choreographed header reveal on initial page load
  useEffect(() => {
    if (!headerRef.current) return;
    gsap.fromTo(
      headerRef.current,
      { y: -14, opacity: 0 },
      { y: 0, opacity: 1, duration: 0.65, ease: "expo.out", clearProps: "transform" }
    );
  }, []);

  // Preload CORS-safe official anime cover & wide banner images for 3D sleeves + 20% vinyl OP motion reel
  const loadCorsSafeMediaImages = useCallback((rel: AnimeRelease) => {
    if (rel.coverUrl && !loadingPosterIdsRef.current.has(rel.id)) {
      loadingPosterIdsRef.current.add(rel.id);
      const primaryUrl = getCorsSafeArtworkUrl(rel.coverUrl);
      const fallbackUrl = `https://wsrv.nl/?url=${encodeURIComponent(rel.coverUrl)}&w=900&output=webp`;
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => setLoadedPosterImages((prev) => ({ ...prev, [rel.id]: img }));
      img.onerror = () => {
        if (img.src !== fallbackUrl) img.src = fallbackUrl;
      };
      img.src = primaryUrl;
    }

    if (rel.bannerUrl && !loadingBannerIdsRef.current.has(rel.id)) {
      loadingBannerIdsRef.current.add(rel.id);
      const primaryBanner = getCorsSafeArtworkUrl(rel.bannerUrl);
      const fallbackBanner = `https://wsrv.nl/?url=${encodeURIComponent(rel.bannerUrl)}&w=900&output=webp`;
      const bImg = new Image();
      bImg.crossOrigin = "anonymous";
      bImg.onload = () => setLoadedBannerImages((prev) => ({ ...prev, [rel.id]: bImg }));
      bImg.onerror = () => {
        if (bImg.src !== fallbackBanner) bImg.src = fallbackBanner;
      };
      bImg.src = primaryBanner;
    }
  }, []);

  useEffect(() => {
    if (!releases.length) return;
    const priorityOrder: AnimeRelease[] = [];
    for (let offset = 0; offset < releases.length; offset++) {
      const right = releases[safeIndex + offset];
      const left = offset > 0 ? releases[safeIndex - offset] : undefined;
      if (right) priorityOrder.push(right);
      if (left) priorityOrder.push(left);
    }
    priorityOrder.slice(0, 12).forEach(loadCorsSafeMediaImages);
    const timer = setTimeout(() => {
      ALL_ANIME_RELEASES.forEach(loadCorsSafeMediaImages);
    }, 300);
    return () => clearTimeout(timer);
  }, [releases, safeIndex, loadCorsSafeMediaImages]);

  // Fetch direct creditless AnimeThemes .webm OP video for active disc's 20%-opacity spinning vinyl overlay
  useEffect(() => {
    if (!activeRelease || fetchingOpIdsRef.current.has(activeRelease.id)) return;
    fetchingOpIdsRef.current.add(activeRelease.id);

    fetch(`/api/op-video?q=${encodeURIComponent(activeRelease.jikanQuery || activeRelease.titleRomaji)}`)
      .then((res) => (res.ok ? res.json() : { videoUrl: null }))
      .then((json: { videoUrl?: string | null }) => {
        setOpVideoMap((prev) => ({ ...prev, [activeRelease.id]: json?.videoUrl || null }));
      })
      .catch(() => {
        setOpVideoMap((prev) => ({ ...prev, [activeRelease.id]: null }));
      });
  }, [activeRelease]);

  // Smooth GSAP Editorial Text Reveal Animation whenever the active shelf title changes
  useEffect(() => {
    if (!captionRef.current || diveState !== "shelf") return;
    const targets = captionRef.current.querySelectorAll(".caption-anim-line");
    gsap.fromTo(
      targets,
      { y: 16, opacity: 0, filter: "blur(2.5px)" },
      {
        y: 0,
        opacity: 1,
        filter: "blur(0px)",
        duration: 0.42,
        stagger: 0.05,
        ease: "expo.out",
        overwrite: true
      }
    );
  }, [activeRelease?.id, diveState]);

  // Smooth GSAP Drawer Entrance Choreography when opening Releases or Artists Index
  useEffect(() => {
    const targetRef =
      activeModal === "releases"
        ? releasesDrawerRef.current
        : activeModal === "artists"
        ? artistsDrawerRef.current
        : null;
    if (!targetRef) return;

    const items = targetRef.querySelectorAll(".drawer-stagger");
    gsap.fromTo(
      targetRef,
      { opacity: 0, y: 18 },
      { opacity: 1, y: 0, duration: 0.36, ease: "power3.out", clearProps: "transform" }
    );
    if (items.length > 0) {
      gsap.fromTo(
        items,
        { opacity: 0, y: 14 },
        {
          opacity: 1,
          y: 0,
          duration: 0.38,
          stagger: 0.035,
          ease: "expo.out",
          clearProps: "transform"
        }
      );
    }
  }, [activeModal]);

  // Play the currently viewed disc's own Official Theme Song seamlessly (no restart if already playing!)
  const playActiveDiscRadio = useCallback(
    (rel: AnimeRelease | undefined, fadeOutPrevMs = 260) => {
      if (!soundEnabled || !radioActive || !rel) return;

      const track = rel.tracks[0];
      if (!track) return;
      const trackKey = `${rel.id}::${track.number}`;

      // If this exact disc's Track 01 is ALREADY playing (e.g. returning from Detail View), continue seamlessly!
      if (isTrackKeyCurrentlyPlaying(trackKey)) {
        setCurrentTrackLoop(true);
        attachTrackProgressListener(undefined, undefined);
        return;
      }

      startTrackSynthPreview(track, {
        trackKey,
        youtubeId: track.youtubeId,
        useRealOstUrl: track.previewUrl || rel.songPreviewUrl,
        fadeInMs: 620,
        fadeOutPrevMs,
        loop: true,
        onPlayBlocked: () => {
          setRadioBlockedNeedsGesture(true);
        }
      });
    },
    [radioActive, soundEnabled]
  );

  // Trigger Radio automatically on initial load & crossfade cleanly when activeRelease changes on the shelf
  useEffect(() => {
    if (diveState !== "shelf" || !radioActive || !soundEnabled || !activeRelease) return;
    playActiveDiscRadio(activeRelease, 280);
  }, [diveState, radioActive, activeRelease, soundEnabled, playActiveDiscRadio]);

  // One-time browser autoplay unlock on first user click/scroll/keypress so Radio fades in seamlessly
  useEffect(() => {
    if (!radioBlockedNeedsGesture || !radioActive || !soundEnabled || diveState !== "shelf") return;
    const unlock = () => {
      setRadioBlockedNeedsGesture(false);
      playActiveDiscRadio(activeRelease, 0);
    };
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    window.addEventListener("wheel", unlock, { once: true });
    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
      window.removeEventListener("wheel", unlock);
    };
  }, [radioBlockedNeedsGesture, radioActive, soundEnabled, diveState, activeRelease, playActiveDiscRadio]);

  const selectReleaseIndex = useCallback(
    (nextIndex: number) => {
      if (releases.length === 0) return;
      const clamped = Math.max(0, Math.min(releases.length - 1, nextIndex));
      if (clamped !== activeIndex) {
        setHasInteracted(true);
        setActiveIndex(clamped);
        playMechanicalStepSound(soundEnabled);
      }
    },
    [activeIndex, releases.length, soundEnabled]
  );

  /**
   * INSIDE RELEASE DETAIL VIEW: Spinning Black Vinyl Disc Scale-In -> Elastic Bounce Swap -> Scale-Down Exit
   * (NO 20% video layer on this transition disc — pure crisp glossy vinyl & anime center label!)
   */
  const transitionDetailToIndex = useCallback(
    (nextIdx: number, direction: "next" | "prev") => {
      if (isDetailSwitching || releases.length === 0) return;
      const clamped = Math.max(0, Math.min(releases.length - 1, nextIdx));
      if (clamped === safeIndex) return;

      const currentRel = releases[safeIndex];
      const nextRel = releases[clamped];
      if (!currentRel || !nextRel) return;

      setIsDetailSwitching(true);
      setBounceDiscRelease(currentRel);
      stopAllTrackPreviews(200);
      setPlayingTrackNum(null);
      setDetailMediaMode("key-visual");
      playBounceSwapSound(soundEnabled);

      requestAnimationFrame(() => {
        const discEl = bounceDiscRef.current;
        const spinEl = bounceSpinRef.current;
        const detailEl = detailContainerRef.current;
        if (!discEl || !spinEl) {
          setActiveIndex(clamped);
          setIsDetailSwitching(false);
          setBounceDiscRelease(null);
          return;
        }

        const tl = gsap.timeline({
          onComplete: () => {
            setIsDetailSwitching(false);
            setBounceDiscRelease(null);
            if (soundEnabled) {
              const tr = nextRel.tracks[0];
              if (tr) {
                setPlayingTrackNum(tr.number);
                startTrackSynthPreview(tr, {
                  trackKey: `${nextRel.id}::${tr.number}`,
                  youtubeId: tr.youtubeId,
                  useRealOstUrl: tr.previewUrl || nextRel.songPreviewUrl,
                  fadeInMs: 520,
                  fadeOutPrevMs: 0,
                  onProgress: ({ progress, currentTimeSec, durationSec, levels }) => {
                    setTrackProgress(progress);
                    setTrackCurrentSec(currentTimeSec);
                    setTrackDurationSec(durationSec);
                    setLiveWaveLevels(levels);
                  },
                  onEnded: () => setPlayingTrackNum(null)
                });
              }
            }
          }
        });

        if (detailEl) {
          tl.to(
            detailEl,
            {
              opacity: 0.18,
              scale: 0.95,
              x: direction === "next" ? -28 : 28,
              duration: 0.28,
              ease: "power2.in"
            },
            0
          );
        }

        tl.fromTo(
          discEl,
          { scale: 0.12, opacity: 0, y: 40 },
          { scale: 1.05, opacity: 1, y: 0, duration: 0.34, ease: "back.out(1.45)" },
          0
        );
        tl.fromTo(
          spinEl,
          { rotation: 0 },
          { rotation: direction === "next" ? 420 : -420, duration: 0.92, ease: "power2.inOut" },
          0
        );

        tl.to(
          discEl,
          {
            scale: 1.24,
            duration: 0.13,
            ease: "power2.out",
            onComplete: () => {
              setBounceDiscRelease(nextRel);
              setActiveIndex(clamped);
            }
          },
          0.34
        );
        tl.to(discEl, { scale: 0.92, duration: 0.12, ease: "power2.inOut" }, 0.47);
        tl.to(discEl, { scale: 1.04, duration: 0.1, ease: "power2.out" }, 0.59);

        tl.to(
          discEl,
          { scale: 0.08, opacity: 0, duration: 0.28, ease: "power3.in" },
          0.69
        );

        if (detailEl) {
          tl.fromTo(
            detailEl,
            { opacity: 0.18, scale: 0.96, x: direction === "next" ? 36 : -36 },
            {
              opacity: 1,
              scale: 1,
              x: 0,
              duration: 0.42,
              ease: "expo.out",
              clearProps: "transform"
            },
            0.58
          );
        }
      });
    },
    [isDetailSwitching, releases, safeIndex, soundEnabled]
  );

  // Trigger Signature GSAP Spindle-Hole Camera Dive (KEEP active disc audio playing seamlessly!)
  const handleTriggerDive = useCallback(() => {
    if (diveState !== "shelf") return;
    setHasInteracted(true);
    setHoveredSpineRelease(null);
    playDiveTransitionSound(true, soundEnabled);
    setDetailMediaMode("key-visual");
    setDiveState("diving-in");
  }, [diveState, soundEnabled]);

  const handleDiveInComplete = useCallback(() => {
    setDiveState("detail");
    if (soundEnabled && activeRelease) {
      const tr = activeRelease.tracks[0];
      if (!tr) return;
      const trackKey = `${activeRelease.id}::${tr.number}`;
      setPlayingTrackNum(tr.number);

      const handleProgress = ({
        progress,
        currentTimeSec,
        durationSec,
        levels
      }: {
        progress: number;
        currentTimeSec: number;
        durationSec: number;
        levels: number[];
      }) => {
        setTrackProgress(progress);
        setTrackCurrentSec(currentTimeSec);
        setTrackDurationSec(durationSec);
        setLiveWaveLevels(levels);
      };

      const handleEnded = () => {
        setPlayingTrackNum(null);
      };

      // SEAMLESS CONTINUITY: If Track 01 is ALREADY playing from the shelf, DO NOT replay it — just sync UI!
      if (isTrackKeyCurrentlyPlaying(trackKey)) {
        setCurrentTrackLoop(false);
        attachTrackProgressListener(handleProgress, handleEnded);
        return;
      }

      setTrackProgress(0);
      setTrackCurrentSec(0);
      setTrackDurationSec(parseTrackDurationSec(tr.duration));
      startTrackSynthPreview(tr, {
        trackKey,
        youtubeId: tr.youtubeId,
        useRealOstUrl: tr.previewUrl || activeRelease.songPreviewUrl,
        fadeInMs: 560,
        fadeOutPrevMs: 180,
        onProgress: handleProgress,
        onEnded: handleEnded
      });
    }
  }, [activeRelease, soundEnabled]);

  // Choreographed GSAP Entrance & Animated Rating Bar Sweep inside Release Detail View
  useEffect(() => {
    if (diveState !== "detail" || !detailContainerRef.current || isDetailSwitching) return;

    const elements = detailContainerRef.current.querySelectorAll(".detail-stagger");
    gsap.fromTo(
      elements,
      { opacity: 0, y: 20, scale: 0.99 },
      {
        opacity: 1,
        y: 0,
        scale: 1,
        duration: 0.5,
        stagger: 0.055,
        ease: "expo.out",
        clearProps: "transform"
      }
    );

    const ratingBars = detailContainerRef.current.querySelectorAll(".rating-bar-fill");
    if (ratingBars.length > 0) {
      gsap.fromTo(
        ratingBars,
        { scaleX: 0 },
        {
          scaleX: 1,
          duration: 0.72,
          stagger: 0.065,
          delay: 0.14,
          ease: "power3.out",
          transformOrigin: "left center"
        }
      );
    }
  }, [diveState, activeRelease?.id, isDetailSwitching]);

  // Reverse GSAP Camera Dive back out through the spinning spindle hole
  const handleBackToShelf = useCallback(() => {
    if (diveState !== "detail" || isDetailSwitching) return;
    const isSameMainTrackPlaying =
      radioActive &&
      soundEnabled &&
      activeRelease?.tracks[0] &&
      isTrackKeyCurrentlyPlaying(`${activeRelease.id}::${activeRelease.tracks[0].number}`);

    if (isSameMainTrackPlaying) {
      // Keep Track 01 playing seamlessly when returning to the 3D shelf!
      setCurrentTrackLoop(true);
      attachTrackProgressListener(undefined, undefined);
    } else {
      stopAllTrackPreviews(240);
    }
    setPlayingTrackNum(null);
    playDiveTransitionSound(false, soundEnabled);

    if (detailContainerRef.current) {
      gsap.to(detailContainerRef.current, {
        opacity: 0,
        scale: 0.96,
        duration: 0.22,
        ease: "power2.in",
        onComplete: () => {
          setDiveState("diving-out");
        }
      });
    } else {
      setDiveState("diving-out");
    }
  }, [activeRelease, diveState, isDetailSwitching, radioActive, soundEnabled]);

  const handleDiveOutComplete = useCallback(() => {
    setDiveState("shelf");
  }, []);

  // Mouse Wheel & Keyboard navigation (including Left/Right arrow vinyl bounce inside Detail View)
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (diveState !== "shelf" || activeModal !== "none") return;
      if (Math.abs(e.deltaY) < 8 && Math.abs(e.deltaX) < 8) return;
      if (wheelCooldownRef.current) return;
      wheelCooldownRef.current = true;
      const dir = (e.deltaY || e.deltaX) > 0 ? 1 : -1;
      selectReleaseIndex(safeIndex + dir);
      setTimeout(() => {
        wheelCooldownRef.current = false;
      }, 130);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // Allow typing cleanly inside search inputs
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        if (e.key === "Escape") {
          setActiveModal("none");
        }
        return;
      }

      if (activeModal !== "none") {
        if (e.key === "Escape") setActiveModal("none");
        return;
      }
      if (diveState === "detail") {
        if (e.key === "Escape") handleBackToShelf();
        if (e.key === "ArrowRight") transitionDetailToIndex(safeIndex + 1, "next");
        if (e.key === "ArrowLeft") transitionDetailToIndex(safeIndex - 1, "prev");
        return;
      }
      if (diveState === "shelf") {
        if (e.key === "ArrowRight" || e.key === "ArrowDown") {
          e.preventDefault();
          selectReleaseIndex(safeIndex + 1);
        } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
          e.preventDefault();
          selectReleaseIndex(safeIndex - 1);
        } else if (e.key === "Enter") {
          e.preventDefault();
          handleTriggerDive();
        }
      }
    };

    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    activeModal,
    diveState,
    handleBackToShelf,
    handleTriggerDive,
    safeIndex,
    selectReleaseIndex,
    transitionDetailToIndex
  ]);

  // Monotonic timeline positions (0..100%) for chronologically sorted shelf
  const releaseTimelinePositions = useMemo(() => {
    const minY = RULER_YEARS[0];
    const maxY = RULER_YEARS[RULER_YEARS.length - 1];
    const span = maxY - minY;

    const countsByYear: Record<number, number> = {};
    releases.forEach((r) => {
      countsByYear[r.releaseYear] = (countsByYear[r.releaseYear] || 0) + 1;
    });
    const seenByYear: Record<number, number> = {};

    return releases.map((r) => {
      const totalInYr = countsByYear[r.releaseYear] || 1;
      const posInYr = seenByYear[r.releaseYear] || 0;
      seenByYear[r.releaseYear] = posInYr + 1;
      const subOffset = totalInYr > 1 ? (posInYr / (totalInYr - 1) - 0.5) * 0.65 : 0;
      const exactYear = Math.max(minY, Math.min(maxY, r.releaseYear + subOffset));
      return Math.max(1.5, Math.min(98.5, ((exactYear - minY) / span) * 100));
    });
  }, [releases]);

  const activeNeedlePercent = releaseTimelinePositions[safeIndex] ?? 50;

  const scrubTimelineAtClientX = useCallback(
    (clientX: number) => {
      const bar = timelineRef.current;
      if (!bar || releases.length === 0) return;
      const rect = bar.getBoundingClientRect();
      const targetPct = Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100));

      let bestIdx = 0;
      let bestDist = Infinity;
      releaseTimelinePositions.forEach((pct, idx) => {
        const dist = Math.abs(pct - targetPct);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = idx;
        }
      });
      selectReleaseIndex(bestIdx);
    },
    [releaseTimelinePositions, releases.length, selectReleaseIndex]
  );

  // GLOBAL FULL-WINDOW HOLD & DRAG FOR BOTTOM YEAR TIMELINE + DRAGGABLE TRACK WAVEFORM SCRUB
  useEffect(() => {
    const onWinPointerMove = (e: PointerEvent) => {
      if (isScrubbingTimelineRef.current) {
        scrubTimelineAtClientX(e.clientX);
      }
      if (draggingWaveformRef.current) {
        const { track, el } = draggingWaveformRef.current;
        const rect = el.getBoundingClientRect();
        const ratio = Math.max(0, Math.min(0.99, (e.clientX - rect.left) / rect.width));
        const { currentTimeSec, durationSec } = seekTrackPreview(ratio);
        setTrackProgress(ratio);
        setTrackCurrentSec(currentTimeSec);
        setTrackDurationSec(durationSec);
        setHoverSeekLabel({
          trackNum: track.number,
          time: formatTimeMMSS(ratio * durationSec),
          pct: ratio * 100
        });
      }
    };
    const onWinPointerUp = () => {
      if (isScrubbingTimelineRef.current) {
        isScrubbingTimelineRef.current = false;
        setIsHoldingTimeline(false);
      }
      if (draggingWaveformRef.current) {
        draggingWaveformRef.current = null;
        setHoverSeekLabel(null);
      }
    };

    window.addEventListener("pointermove", onWinPointerMove);
    window.addEventListener("pointerup", onWinPointerUp);
    window.addEventListener("pointercancel", onWinPointerUp);
    return () => {
      window.removeEventListener("pointermove", onWinPointerMove);
      window.removeEventListener("pointerup", onWinPointerUp);
      window.removeEventListener("pointercancel", onWinPointerUp);
    };
  }, [scrubTimelineAtClientX]);

  const timelineWaveformTicks = useMemo(() => {
    const count = 128;
    const minY = RULER_YEARS[0];
    const maxY = RULER_YEARS[RULER_YEARS.length - 1];
    const releaseYearsSet = new Set(releases.map((r) => r.releaseYear));

    return Array.from({ length: count }, (_, i) => {
      const ratio = i / (count - 1);
      const approxYear = Math.round(minY + ratio * (maxY - minY));
      const hasRelease = releaseYearsSet.has(approxYear);
      const isMajorYear = i % 6 === 0;
      const wave =
        Math.abs(Math.sin(i * 0.55) * 0.52 + Math.cos(i * 0.23) * 0.38) *
        (hasRelease ? 1.0 : 0.65);
      const heightPx = isMajorYear ? 22 : Math.round(7 + wave * 15);
      return { index: i, ratio, approxYear, hasRelease, isMajorYear, heightPx };
    });
  }, [releases]);

  // Play, Pause, OR Seek directly to any minute:second on a track's interactive waveform timeline
  const handleTrackPlayOrSeek = (track: ArchiveTrack, seekRatio?: number) => {
    const isSameTrack = playingTrackNum === track.number;

    if (isSameTrack && seekRatio !== undefined) {
      const { currentTimeSec, durationSec } = seekTrackPreview(seekRatio);
      setTrackProgress(seekRatio);
      setTrackCurrentSec(currentTimeSec);
      setTrackDurationSec(durationSec);
      return;
    }

    if (isSameTrack && seekRatio === undefined) {
      stopAllTrackPreviews(160);
      setPlayingTrackNum(null);
      return;
    }

    const estDur = parseTrackDurationSec(track.duration);
    setPlayingTrackNum(track.number);
    setTrackProgress(seekRatio ?? 0);
    setTrackCurrentSec((seekRatio ?? 0) * estDur);
    setTrackDurationSec(estDur);
    startTrackSynthPreview(track, {
      trackKey: `${activeRelease.id}::${track.number}`,
      youtubeId: track.youtubeId,
      useRealOstUrl: track.previewUrl || activeRelease.songPreviewUrl,
      fadeInMs: 280,
      fadeOutPrevMs: 120,
      startRatio: seekRatio ?? 0,
      onProgress: ({ progress, currentTimeSec, durationSec, levels }) => {
        setTrackProgress(progress);
        setTrackCurrentSec(currentTimeSec);
        setTrackDurationSec(durationSec);
        setLiveWaveLevels(levels);
      },
      onEnded: () => {
        // Auto-advance to the next OP/ED track in this anime's full tracklist!
        const curIdx = activeRelease.tracks.findIndex((t) => t.number === track.number);
        const nextTr = curIdx >= 0 ? activeRelease.tracks[curIdx + 1] : undefined;
        if (nextTr) {
          handleTrackPlayOrSeek(nextTr, 0);
        } else {
          setPlayingTrackNum(null);
        }
      }
    });
  };

  const allGenres = useMemo(() => {
    const set = new Set<string>();
    ALL_ANIME_RELEASES.forEach((r) => r.genres.forEach((g) => set.add(g)));
    return ["All", ...Array.from(set).sort()];
  }, []);

  const filteredCatalogList = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return WATCHED_ANIME_RELEASES.filter((r) => {
      if (genreFilter !== "All" && !r.genres.includes(genreFilter)) return false;
      if (q) {
        const hit =
          r.titleRomaji.toLowerCase().includes(q) ||
          r.titleEnglish.toLowerCase().includes(q) ||
          r.shortTitle.toLowerCase().includes(q) ||
          r.songArtist.toLowerCase().includes(q) ||
          r.studio.toLowerCase().includes(q) ||
          r.catalogCode.toLowerCase().includes(q) ||
          r.genres.some((g) => g.toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    }).sort((a, b) => {
      if (sortBy === "rating-desc") return b.rating - a.rating;
      if (sortBy === "year-desc") return b.releaseYear - a.releaseYear;
      if (sortBy === "title-asc") return a.titleEnglish.localeCompare(b.titleEnglish);
      return a.releaseYear - b.releaseYear || a.catalogCode.localeCompare(b.catalogCode);
    });
  }, [genreFilter, searchQuery, sortBy]);

  const filteredArtistsList = useMemo(() => {
    const q = artistSearchQuery.toLowerCase().trim();
    if (!q) return ALL_ANIME_RELEASES;
    return ALL_ANIME_RELEASES.filter(
      (r) =>
        r.songArtist.toLowerCase().includes(q) ||
        r.songTitle.toLowerCase().includes(q) ||
        r.studio.toLowerCase().includes(q) ||
        r.titleEnglish.toLowerCase().includes(q) ||
        r.titleRomaji.toLowerCase().includes(q) ||
        r.catalogCode.toLowerCase().includes(q)
    );
  }, [artistSearchQuery]);

  const ratingBreakdown = useMemo(() => {
    if (!activeRelease) return [];
    const base = activeRelease.rating;
    const seed = activeRelease.catalogCode.charCodeAt(4) || 7;
    const clampScore = (v: number) => Math.min(10, Math.max(6.5, Math.round(v * 10) / 10));
    return [
      { label: "NARRATIVE & PACING", score: base >= 10 ? 10.0 : clampScore(base + ((seed % 3) - 1) * 0.2) },
      { label: "CHARACTER CHEMISTRY", score: base >= 10 ? 10.0 : clampScore(base + 0.2) },
      { label: "DIRECTION & VISUAL ART", score: base >= 10 ? 10.0 : clampScore(base + (seed % 2) * 0.1) },
      { label: "OST & THEME DIRECTION", score: base >= 10 ? 10.0 : clampScore(base + 0.3) },
      { label: "PERSONAL VERDICT", score: base }
    ];
  }, [activeRelease]);

  // Kinetic Category Switcher (triggers 3D shelf wave stagger unfold animation)
  const handleCategorySwitch = (nextCat: CategoryFilter, targetIndex?: number) => {
    if (nextCat === category && targetIndex === undefined) return;
    setHasInteracted(true);
    setHoveredSpineRelease(null);
    setCategory(nextCat);
    const defaultStart = nextCat === "all" ? 6 : 0;
    const finalIdx = targetIndex !== undefined ? targetIndex : defaultStart;
    setActiveIndex(finalIdx);
    setCategoryWaveKey((k) => k + 1);
    playMechanicalStepSound(soundEnabled);
    if (diveState === "detail") {
      setDiveState("shelf");
    }
  };

  const activeTier = activeRelease ? getRatingTier(activeRelease.rating) : getRatingTier(8.0);
  const shelfProgressPct =
    releases.length > 1 ? Math.round((safeIndex / (releases.length - 1)) * 100) : 100;

  return (
    <div
      className="relative w-screen h-screen overflow-hidden select-none text-[#181818] font-sans"
      style={{
        background: "radial-gradient(circle at 50% 34%, #EDEDEB 0%, #E4E4E1 56%, #D2D2CF 100%)"
      }}
    >
      {/* Subtle Studio Paper Grain */}
      <div
        className="pointer-events-none fixed inset-0 z-10 opacity-[0.026]"
        style={{
          backgroundImage:
            "radial-gradient(#181818 0.75px, transparent 0.75px), radial-gradient(#181818 0.75px, #EAEAE8 0.75px)",
          backgroundSize: "24px 24px",
          backgroundPosition: "0 0, 12px 12px"
        }}
      />

      {/* Smooth Cinema Aperture Transition Veil during Spindle-Hole Dive */}
      <div
        className="pointer-events-none fixed inset-0 bg-[#EAEAE8]"
        style={{ opacity: diveVeilOpacity, zIndex: 35 }}
      />

      {/* Full-Screen Subtle Vertical Scrubber Guide when Holding & Dragging Timeline Anywhere on Screen */}
      {isHoldingTimeline && diveState === "shelf" && (
        <div
          className="pointer-events-none fixed top-16 bottom-16 w-[1.5px] bg-[#E05A3A]/45 transition-all duration-75"
          style={{ left: `${activeNeedlePercent}%`, zIndex: 25 }}
        />
      )}

      {/* ====================================================================
          1. CLEAN SINGLE-LINE TOP NAVIGATION BAR (HIGH READABILITY)
          ==================================================================== */}
      <header
        ref={headerRef}
        className="fixed top-0 left-0 right-0 z-30 flex items-center justify-between px-4 sm:px-6 md:px-9 h-16 border-b border-[#181818]/15 bg-[#EAEAE8]/95 backdrop-blur-md shadow-[0_1px_12px_rgba(24,24,24,0.04)]"
      >
        {/* Top-Left: DISC ARCHIVE + Kinetic Category Filter Tabs */}
        <div className="flex items-center gap-3.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              setActiveModal("none");
              if (diveState === "detail") handleBackToShelf();
            }}
            className="font-mono text-xs md:text-[13px] font-bold tracking-[0.18em] uppercase text-[#181818] hover:text-[#E05A3A] transition-colors flex items-center gap-2 whitespace-nowrap active:scale-[0.98]"
          >
            <span className="inline-block w-2 h-2 rounded-full bg-[#181818]" aria-hidden="true" />
            <span>DISC ARCHIVE</span>
            <span className="text-[11px] text-[#4E4E4A] font-medium hidden xl:inline">/ ANIME RATING</span>
          </button>

          <div
            role="tablist"
            aria-label="Filter anime categories"
            className="hidden lg:flex items-center gap-1 pl-3.5 border-l border-[#181818]/15 font-mono text-[11px]"
          >
            {CATEGORY_TABS.map((tab) => {
              const active = category === tab.id;
              return (
                <button
                  key={tab.id}
                  role="tab"
                  aria-selected={active}
                  type="button"
                  onClick={() => handleCategorySwitch(tab.id)}
                  className={`px-2.5 py-1.5 rounded-[2px] uppercase tracking-wider whitespace-nowrap transition-all duration-200 active:scale-95 ${
                    active
                      ? "bg-[#181818] text-[#FAF9F6] font-semibold shadow-sm"
                      : "text-[#4E4E4A] hover:text-[#181818] hover:bg-[#181818]/[0.07]"
                  }`}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Top-Center: Coral Dot (●) + ON THE PLATTER — ACTIVE RELEASE & SCORE */}
        <div className="hidden md:flex items-center gap-2 font-mono text-[11px] tracking-[0.12em] uppercase whitespace-nowrap min-w-0 px-3">
          <span className="inline-block w-2 h-2 rounded-full bg-[#E05A3A] animate-pulse shrink-0" />
          <span className="text-[#52524E] hidden xl:inline">ON THE PLATTER —</span>
          <span className="font-bold text-[#181818] truncate max-w-[200px] lg:max-w-[270px]">
            {activeRelease?.catalogCode} {activeRelease?.shortTitle} ({activeRelease?.releaseYear})
          </span>
          <span
            className={`px-2 py-0.5 rounded-[2px] text-[10px] font-bold shrink-0 tabular-nums ${
              activeRelease?.rating >= 10
                ? "bg-[#E05A3A] text-white"
                : "bg-[#181818]/15 text-[#181818]"
            }`}
          >
            {activeRelease?.rating >= 10 ? "👑 10.0" : `★ ${activeRelease?.rating.toFixed(1)}`}
          </span>
        </div>

        {/* Top-Right: Clean Releases / Artists / Radio Navigation Links */}
        <nav aria-label="Archive navigation" className="flex items-center gap-4 sm:gap-6 md:gap-7 text-[13px] font-medium tracking-tight shrink-0">
          <button
            type="button"
            onClick={() => setActiveModal(activeModal === "releases" ? "none" : "releases")}
            className={`relative py-1.5 transition-colors active:scale-95 ${
              activeModal === "releases"
                ? "text-[#E05A3A] font-semibold after:content-[''] after:absolute after:left-0 after:right-0 after:bottom-0 after:h-[2px] after:bg-[#E05A3A]"
                : "text-[#181818] hover:text-[#E05A3A]"
            }`}
          >
            Releases
          </button>

          <button
            type="button"
            onClick={() => setActiveModal(activeModal === "artists" ? "none" : "artists")}
            className={`relative py-1.5 transition-colors active:scale-95 ${
              activeModal === "artists"
                ? "text-[#E05A3A] font-semibold after:content-[''] after:absolute after:left-0 after:right-0 after:bottom-0 after:h-[2px] after:bg-[#E05A3A]"
                : "text-[#181818] hover:text-[#E05A3A]"
            }`}
          >
            Artists
          </button>

          <button
            type="button"
            onClick={() => {
              const next = !radioActive;
              setRadioActive(next);
              if (!next) {
                stopAllTrackPreviews(240);
                setPlayingTrackNum(null);
              } else if (diveState === "shelf") {
                setSoundEnabled(true);
              }
            }}
            className={`inline-flex items-center gap-1.5 py-1.5 transition-colors active:scale-95 ${
              radioActive ? "text-[#E05A3A] font-semibold" : "text-[#181818] hover:text-[#E05A3A]"
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                radioActive && soundEnabled ? "bg-[#E05A3A] animate-ping" : "bg-[#6E6E6A]"
              }`}
            />
            <span>Radio</span>
          </button>
        </nav>
      </header>

      {/* Mobile & Tablet Compact Category Filter Bar (Accessible below 1024px) */}
      {diveState === "shelf" && activeModal === "none" && (
        <div className="lg:hidden fixed top-[68px] left-0 right-0 z-[25] flex justify-center px-3 pointer-events-none">
          <div className="pointer-events-auto inline-flex items-center gap-1 p-1 bg-[#EAEAE8]/95 backdrop-blur-md border border-[#181818]/15 rounded-sm shadow-sm font-mono text-[10px]">
            {CATEGORY_TABS.map((tab) => {
              const active = category === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleCategorySwitch(tab.id)}
                  className={`px-2.5 py-1 rounded-[2px] uppercase tracking-wider whitespace-nowrap transition-all ${
                    active
                      ? "bg-[#181818] text-[#FAF9F6] font-bold"
                      : "text-[#4E4E4A] hover:text-[#181818]"
                  }`}
                >
                  {tab.shortLabel}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* ====================================================================
          2. CORE 3D REACT THREE FIBER SCENE (CLEAN STUDIO PLATTER + SHELF)
          ==================================================================== */}
      <main
        className={`relative w-full h-full transition-opacity duration-300 ${
          diveState === "detail" ? "opacity-0 pointer-events-none" : "opacity-100"
        }`}
      >
        <TurntableScene
          releases={releases}
          activeIndex={safeIndex}
          categoryWaveKey={categoryWaveKey}
          onSelectIndex={selectReleaseIndex}
          onHoverReleaseChange={setHoveredSpineRelease}
          onTriggerDive={handleTriggerDive}
          diveState={diveState}
          onDiveInComplete={handleDiveInComplete}
          onDiveOutComplete={handleDiveOutComplete}
          onDiveVeilChange={setDiveVeilOpacity}
          loadedPosterImages={loadedPosterImages}
          loadedBannerImages={loadedBannerImages}
          activeOpVideoUrl={opVideoMap[activeRelease?.id] ?? null}
        />

        {/* Top-Left Chronological Shelf Counter, Score Readout & Subtle Controls Guide */}
        <div
          className={`pointer-events-none fixed top-20 left-5 md:left-9 z-20 hidden lg:flex flex-col gap-1.5 px-3.5 py-2.5 rounded-[3px] bg-[#EAEAE8]/85 backdrop-blur-sm border border-[#181818]/10 shadow-sm font-mono text-[11px] uppercase tracking-[0.14em] text-[#4E4E4A] transition-opacity duration-300 ${
            diveState === "shelf" ? "opacity-100" : "opacity-0"
          }`}
        >
          <div className="flex items-center gap-2 tabular-nums">
            <span>SLOT</span>
            <span className="text-[#181818] font-bold">
              {String(safeIndex + 1).padStart(2, "0")} / {String(releases.length).padStart(2, "0")}
            </span>
            <span className="text-[#181818]/35">•</span>
            <span className="font-semibold text-[#181818]">{activeRelease?.releaseYear}</span>
          </div>

          <div className="w-40 h-[2px] bg-[#181818]/15 overflow-hidden rounded-full">
            <div
              className="h-full bg-[#E05A3A] transition-all duration-300 ease-out"
              style={{ width: `${shelfProgressPct}%` }}
            />
          </div>

          <div className="flex items-center gap-2 pt-0.5">
            <span>SCORE:</span>
            <span className="text-[#181818] font-bold">
              {activeRelease?.rating >= 10
                ? "👑 10.0 / 10 MASTERPIECE"
                : `★ ${activeRelease?.rating.toFixed(1)} / 10`}
            </span>
          </div>

          {activeRelease?.isOngoing && (
            <div className="inline-flex items-center gap-1.5 text-[#E05A3A] font-bold">
              <span className="w-1.5 h-1.5 rounded-full bg-[#E05A3A] animate-pulse" />
              <span>
                WATCHING EP {activeRelease.currentEpisode} / {activeRelease.totalEpisodes}
              </span>
            </div>
          )}

          <div
            className={`pt-1 text-[10px] tracking-[0.12em] text-[#5C5C57] transition-opacity duration-700 ${
              hasInteracted ? "opacity-45" : "opacity-90"
            }`}
          >
            DRAG / SCROLL / ← → • ENTER TO OPEN
          </div>
        </div>

        {/* Floating Side-Spine Hover Preview Pill (Shows full title & score when hovering an inactive lifted spine!) */}
        {hoveredSpineRelease && diveState === "shelf" && activeModal === "none" && (
          <div
            aria-live="polite"
            className="pointer-events-none fixed top-[106px] lg:top-20 left-1/2 z-[25] animate-pillPop flex items-center gap-3 px-3.5 py-2 bg-[#181818]/95 text-[#FAF9F6] border border-white/15 rounded-[3px] shadow-xl max-w-[90vw]"
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={hoveredSpineRelease.coverUrl}
              alt={hoveredSpineRelease.shortTitle}
              className="w-6 h-8 object-cover rounded-[1px] border border-white/20 shrink-0"
            />
            <div className="flex flex-col leading-tight min-w-0">
              <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-wider text-[#E05A3A] font-bold">
                <span>CLICK TO VIEW</span>
                <span className="text-white/40">•</span>
                <span className="text-[#D8D8D4]">
                  {hoveredSpineRelease.catalogCode} ({hoveredSpineRelease.releaseYear})
                </span>
              </div>
              <div className="text-xs sm:text-[13px] font-bold text-white truncate max-w-[230px] sm:max-w-[300px]">
                {hoveredSpineRelease.titleEnglish}
              </div>
            </div>
            <span className="px-2 py-0.5 bg-[#E05A3A] text-white font-mono text-[11px] font-bold rounded-[2px] shrink-0 tabular-nums">
              {hoveredSpineRelease.rating >= 10 ? "👑 10.0" : `★ ${hoveredSpineRelease.rating.toFixed(1)}`}
            </span>
          </div>
        )}

        {/* Top-Right High-Contrast Active Disc Official OST Radio Bar (ON by Default!) */}
        {radioActive && diveState === "shelf" && activeRelease && (
          <div className="fixed top-[108px] lg:top-20 right-4 sm:right-5 md:right-9 z-20 flex items-center gap-3 px-3.5 sm:px-4 py-2.5 bg-[#181818] text-[#FAF9F6] border border-white/10 rounded-[3px] font-mono text-[10px] md:text-[11px] uppercase tracking-wider shadow-[0_12px_32px_rgba(0,0,0,0.22)] transition-all">
            <LiveEqualizerBars paused={!soundEnabled || radioBlockedNeedsGesture} />
            <div className="flex flex-col leading-tight max-w-[175px] sm:max-w-[240px]">
              <span className="truncate font-bold text-[#FFFFFF]">
                ♪ {activeRelease.songTitle}
              </span>
              <span className="text-[10px] text-[#D8D8D4] truncate mt-0.5">
                {activeRelease.songArtist} • {activeRelease.shortTitle}
                {radioBlockedNeedsGesture ? " • CLICK TO UNMUTE" : ""}
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                const nextSound = !soundEnabled;
                setSoundEnabled(nextSound);
                if (!nextSound) {
                  stopAllTrackPreviews(200);
                } else {
                  setRadioBlockedNeedsGesture(false);
                  playActiveDiscRadio(activeRelease, 0);
                }
              }}
              className="px-2.5 py-1.5 rounded-[2px] bg-[#E05A3A] hover:bg-[#FFFFFF] hover:text-[#181818] text-[#FFFFFF] font-bold text-[10px] tracking-widest transition-all active:scale-95 shrink-0"
            >
              {soundEnabled ? "MUTE" : "PLAY"}
            </button>
          </div>
        )}

        {/* ====================================================================
            3. LEFT & RIGHT EDGE SHELF NAVIGATION BUTTONS (← PREV / NEXT →)
            ==================================================================== */}
        <button
          type="button"
          onClick={() => selectReleaseIndex(safeIndex - 1)}
          disabled={safeIndex <= 0}
          aria-label="Previous Release"
          className={`fixed left-3 sm:left-5 md:left-8 top-1/2 -translate-y-1/2 z-20 w-11 h-11 sm:w-12 sm:h-12 rounded-full bg-[#EAEAE8]/90 backdrop-blur-sm border border-[#181818]/30 shadow-md flex items-center justify-center text-[#181818] hover:border-[#181818] hover:bg-[#181818] hover:text-[#FAF9F6] hover:scale-105 disabled:opacity-25 disabled:pointer-events-none transition-all active:scale-95 ${
            diveState === "shelf" ? "opacity-100" : "opacity-0 pointer-events-none"
          }`}
        >
          <span className="text-lg leading-none font-semibold">←</span>
        </button>

        <button
          type="button"
          onClick={() => selectReleaseIndex(safeIndex + 1)}
          disabled={safeIndex >= releases.length - 1}
          aria-label="Next Release"
          className={`fixed right-3 sm:right-5 md:right-8 top-1/2 -translate-y-1/2 z-20 w-11 h-11 sm:w-12 sm:h-12 rounded-full bg-[#EAEAE8]/90 backdrop-blur-sm border border-[#181818]/30 shadow-md flex items-center justify-center text-[#181818] hover:border-[#181818] hover:bg-[#181818] hover:text-[#FAF9F6] hover:scale-105 disabled:opacity-25 disabled:pointer-events-none transition-all active:scale-95 ${
            diveState === "shelf" ? "opacity-100" : "opacity-0 pointer-events-none"
          }`}
        >
          <span className="text-lg leading-none font-semibold">→</span>
        </button>

        {/* ====================================================================
            3B. CLEAN FLOATING EDITORIAL RELEASE CAPTION + GSAP TEXT REVEAL
            (NO boxy card, NO chunky blocks behind — pure Swiss clarity!)
            ==================================================================== */}
        <section
          aria-label="Active Release Caption"
          className={`pointer-events-none fixed bottom-[86px] md:bottom-[92px] left-0 right-0 z-20 flex items-center justify-center px-4 transition-all duration-300 ${
            diveState === "shelf" ? "opacity-100 translate-y-0" : "opacity-0 translate-y-4"
          }`}
        >
          <div className="pointer-events-auto flex items-center justify-center w-full max-w-2xl">
            {/* Pure Floating Swiss Editorial Typography (Zero Box, Animated via GSAP!) */}
            <div
              ref={captionRef}
              onClick={handleTriggerDive}
              className="flex flex-col items-center text-center cursor-pointer group overflow-hidden py-1 min-w-0"
              title="Click active cover or disc to dive into full dossier, trailer & official OST"
            >
              <div
                className="caption-anim-line flex flex-wrap items-center justify-center gap-2 font-mono text-[11px] md:text-xs tracking-[0.15em] uppercase text-[#242421] font-semibold"
                style={{ textShadow: "0 1px 12px rgba(234, 234, 232, 0.95)" }}
              >
                <span className="inline-block w-2 h-2 rounded-full bg-[#E05A3A]" />
                <span>
                  {activeRelease?.catalogCode} — {activeRelease?.genres.slice(0, 2).join(" / ").toUpperCase()}
                </span>
                <span className="text-[#E05A3A] font-bold tabular-nums">
                  {activeRelease?.rating >= 10
                    ? "👑 10.0"
                    : `★ ${activeRelease?.rating.toFixed(1)}`}
                </span>
              </div>

              <h1
                className="caption-anim-line mt-0.5 text-2xl sm:text-3xl md:text-[35px] font-extrabold tracking-tight text-[#111111] group-hover:text-[#E05A3A] transition-colors line-clamp-1 leading-tight"
                style={{ textShadow: "0 2px 16px rgba(234, 234, 232, 0.95)" }}
              >
                {activeRelease?.titleEnglish}
              </h1>

              <p
                className="caption-anim-line mt-0.5 text-xs sm:text-[13.5px] text-[#3B3B37] font-medium line-clamp-1"
                style={{ textShadow: "0 1px 12px rgba(234, 234, 232, 0.95)" }}
              >
                {activeRelease?.titleRomaji} • ♪ {activeRelease?.songArtist}, {activeRelease?.releaseYear}
              </p>

              <span
                className="caption-anim-line mt-1 font-mono text-[10.5px] uppercase tracking-[0.18em] text-[#4E4E4A] group-hover:text-[#E05A3A] font-semibold transition-colors"
                style={{ textShadow: "0 1px 10px rgba(234, 234, 232, 0.95)" }}
              >
                [ CLICK COVER OR DISC TO OPEN DOSSIER ↗ ]
              </span>
            </div>
          </div>
        </section>

        {/* ====================================================================
            4. BOTTOM INTERACTIVE CHRONOLOGICAL YEAR WAVEFORM TIMELINE
            (Hold & drag anywhere all the way to the top of the website!)
            ==================================================================== */}
        <footer
          className={`fixed bottom-0 left-0 right-0 z-20 h-[80px] px-4 md:px-10 pb-2.5 pt-1.5 bg-gradient-to-t from-[#CFCFCC]/95 via-[#EAEAE8]/90 to-transparent backdrop-blur-[2px] flex flex-col justify-end transition-opacity duration-300 ${
            diveState === "shelf" ? "opacity-100" : "opacity-0"
          }`}
        >
          <div
            ref={timelineRef}
            onPointerDown={(e) => {
              e.stopPropagation();
              isScrubbingTimelineRef.current = true;
              setIsHoldingTimeline(true);
              setHasInteracted(true);
              scrubTimelineAtClientX(e.clientX);
            }}
            className="relative w-full h-14 cursor-ew-resize flex flex-col justify-end select-none"
          >
            {/* Coral Needle Indicator Aligned Monotonically to Active Release Year */}
            <div
              className={`pointer-events-none absolute top-0 bottom-4 z-20 ${
                isHoldingTimeline ? "transition-none" : "transition-all duration-300 ease-out"
              }`}
              style={{ left: `${activeNeedlePercent}%` }}
            >
              <div className="relative -translate-x-1/2 flex flex-col items-center">
                <div
                  className={`px-2 py-0.5 rounded-[2px] bg-[#E05A3A] text-[#FFFFFF] font-mono text-[10.5px] font-bold tracking-wider shadow-md transition-transform tabular-nums ${
                    isHoldingTimeline ? "scale-110 ring-2 ring-[#E05A3A]/30" : "scale-100"
                  }`}
                >
                  {activeRelease?.releaseYear}
                </div>
                <div className="w-[2px] h-8 bg-[#E05A3A]" />
              </div>
            </div>

            {/* Dense Vertical Waveform Tick Marks */}
            <div className="w-full flex items-end justify-between h-6 px-1 border-b border-[#181818]/25">
              {timelineWaveformTicks.map((tick) => {
                const isNearActiveYear = tick.approxYear === activeRelease?.releaseYear;
                return (
                  <div
                    key={tick.index}
                    style={{ height: `${tick.heightPx}px` }}
                    className={`w-[1.5px] transition-colors duration-200 ${
                      isNearActiveYear
                        ? "bg-[#E05A3A]"
                        : tick.hasRelease
                        ? "bg-[#181818]/75"
                        : "bg-[#5A5A56]/35"
                    }`}
                  />
                );
              })}
            </div>

            {/* Chronological Year Labels Row (2006 -> 2026) */}
            <div className="w-full flex items-center justify-between pt-1.5 font-mono text-[10px] md:text-[11px] tracking-wider uppercase text-[#4E4E4A] tabular-nums">
              {RULER_YEARS.map((yr) => {
                const isCurrentYear = activeRelease?.releaseYear === yr;
                const hasAnimeInYear = releases.some((r) => r.releaseYear === yr);
                return (
                  <button
                    key={yr}
                    type="button"
                    onPointerDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      const idx = releases.findIndex((r) => r.releaseYear === yr);
                      if (idx >= 0) selectReleaseIndex(idx);
                    }}
                    className={`relative px-0.5 transition-colors ${
                      isCurrentYear
                        ? "text-[#E05A3A] font-bold"
                        : hasAnimeInYear
                        ? "text-[#181818] font-semibold hover:text-[#E05A3A]"
                        : "text-[#5C5C57]/55 hover:text-[#181818]"
                    }`}
                  >
                    {formatRulerYear(yr)}
                  </button>
                );
              })}
            </div>
          </div>
        </footer>
      </main>

      {/* ====================================================================
          5. RELEASE DETAIL VIEW (NO SWISS SLEEVE TAB + SEEKABLE OST + VINYL BOUNCE!)
          ==================================================================== */}
      {diveState === "detail" && activeRelease && (
        <section
          aria-label="Anime Release Detail and Soundtrack Dossier"
          className="fixed inset-x-0 top-16 bottom-0 z-40 overflow-y-auto bg-[#EAEAE8]"
        >
          {/* NEXT / PREV SPINNING VINYL DISC BOUNCE TRANSITION OVERLAY (PURE GLOSSY BLACK VINYL, NO 20% VIDEO!) */}
          {bounceDiscRelease && (
            <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center">
              <div
                ref={bounceDiscRef}
                className="relative w-64 h-64 sm:w-80 sm:h-80 rounded-full shadow-[0_28px_70px_rgba(0,0,0,0.45)] flex items-center justify-center"
              >
                <div
                  ref={bounceSpinRef}
                  className="w-full h-full rounded-full relative flex items-center justify-center border-2 border-[#2A2A28]"
                  style={{
                    background:
                      "conic-gradient(from 35deg, #111110 0deg, #272725 42deg, #111110 85deg, #111110 180deg, #272725 222deg, #111110 265deg, #111110 360deg)"
                  }}
                >
                  <div className="absolute inset-4 rounded-full border border-white/10" />
                  <div className="absolute inset-8 rounded-full border border-white/10" />
                  <div className="absolute inset-12 rounded-full border border-white/10" />
                  <div className="absolute inset-16 rounded-full border border-white/10" />

                  <div className="relative w-28 h-28 sm:w-36 sm:h-36 rounded-full overflow-hidden border-[3px] border-[#E05A3A] shadow-inner flex items-center justify-center bg-[#181818]">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={bounceDiscRelease.coverUrl}
                      alt={bounceDiscRelease.shortTitle}
                      className="w-full h-full object-cover opacity-85"
                    />
                    <div className="absolute inset-0 bg-[#141413]/40 flex flex-col items-center justify-between py-2.5 text-center font-mono text-[9px] sm:text-[10px] font-bold text-white">
                      <span>{bounceDiscRelease.catalogCode}</span>
                      <span className="truncate max-w-[90%]">{bounceDiscRelease.shortTitle}</span>
                    </div>
                    <div className="absolute w-6 h-6 sm:w-7 sm:h-7 rounded-full bg-[#EAEAE8] border-2 border-[#B8B9B4] shadow-inner" />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Sticky Detail Sub-Header so Back / Prev / Next remain effortlessly accessible while scrolling */}
          <div className="sticky top-0 z-20 bg-[#EAEAE8]/95 backdrop-blur-md border-b border-[#181818]/15">
            <div className="max-w-6xl mx-auto px-5 md:px-10 py-3.5 flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={handleBackToShelf}
                className="inline-flex items-center gap-2.5 px-4 py-2 rounded-[2px] border border-[#181818] bg-[#181818] text-[#FAF9F6] hover:bg-[#E05A3A] hover:border-[#E05A3A] font-mono text-xs uppercase tracking-[0.15em] transition-all shadow-sm active:scale-95"
              >
                <span>←</span>
                <span>Back to Shelf</span>
              </button>

              <div className="flex flex-wrap items-center gap-2 font-mono text-xs uppercase tracking-wider">
                <span className="px-2.5 py-1 rounded-[2px] bg-white/75 border border-[#181818]/20 text-[#181818] font-bold tabular-nums">
                  {activeRelease.catalogCode} • {activeRelease.releaseYear}
                </span>
                <span className="px-2.5 py-1 rounded-[2px] bg-[#E05A3A] text-white font-bold shadow-sm tabular-nums">
                  {activeRelease.rating >= 10
                    ? "👑 10.0 / 10 MASTERPIECE"
                    : `PERSONAL RATING: ★ ${activeRelease.rating.toFixed(1)} / 10`}
                </span>
                {activeRelease.isOngoing && (
                  <span className="px-2.5 py-1 rounded-[2px] bg-[#181818] text-[#FAF9F6] font-semibold">
                    EP {activeRelease.currentEpisode} / {activeRelease.totalEpisodes}
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2 font-mono text-xs">
                <button
                  type="button"
                  onClick={() => transitionDetailToIndex(safeIndex - 1, "prev")}
                  disabled={safeIndex <= 0 || isDetailSwitching}
                  className="px-3.5 py-1.5 rounded-[2px] bg-white/60 border border-[#181818]/25 text-[#181818] font-semibold hover:bg-[#181818] hover:text-[#FAF9F6] hover:border-[#181818] disabled:opacity-30 transition-all active:scale-95"
                >
                  ← PREV
                </button>
                <button
                  type="button"
                  onClick={() => transitionDetailToIndex(safeIndex + 1, "next")}
                  disabled={safeIndex >= releases.length - 1 || isDetailSwitching}
                  className="px-3.5 py-1.5 rounded-[2px] bg-white/60 border border-[#181818]/25 text-[#181818] font-semibold hover:bg-[#181818] hover:text-[#FAF9F6] hover:border-[#181818] disabled:opacity-30 transition-all active:scale-95"
                >
                  NEXT →
                </button>
              </div>
            </div>
          </div>

          <div ref={detailContainerRef} className="max-w-6xl mx-auto px-5 md:px-10 py-8 md:py-10">
            {/* Two-Column Swiss Editorial Dossier */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 md:gap-11">
              {/* LEFT COLUMN (5 Cols): Official Key Visual + Playable Trailer/OP Video + Rating Audit */}
              <div className="detail-stagger lg:col-span-5 flex flex-col gap-6">
                <div className="flex items-center justify-between border-b border-[#181818]/15 font-mono text-xs uppercase tracking-wider">
                  <div className="flex items-center">
                    <button
                      type="button"
                      onClick={() => setDetailMediaMode("key-visual")}
                      className={`px-4 py-2.5 border-b-2 transition-colors ${
                        detailMediaMode === "key-visual"
                          ? "border-[#E05A3A] text-[#181818] font-bold"
                          : "border-transparent text-[#52524E] hover:text-[#181818]"
                      }`}
                    >
                      Official Key Visual
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        stopAllTrackPreviews(160);
                        setPlayingTrackNum(null);
                        setDetailMediaMode("trailer");
                      }}
                      className={`px-4 py-2.5 border-b-2 transition-colors flex items-center gap-1.5 ${
                        detailMediaMode === "trailer"
                          ? "border-[#E05A3A] text-[#E05A3A] font-bold"
                          : "border-transparent text-[#181818] hover:text-[#E05A3A]"
                      }`}
                    >
                      <span>▶</span>
                      <span>Play Trailer / OP</span>
                    </button>
                  </div>
                </div>

                {/* Artwork / Playable YouTube Trailer & OP Cinema Frame */}
                <div
                  className={`relative w-full rounded-[3px] ${
                    detailMediaMode === "trailer" ? "aspect-video" : "aspect-square"
                  } bg-[#141413] overflow-hidden border border-[#181818]/20 shadow-[0_18px_42px_rgba(24,24,24,0.16)] transition-all duration-300`}
                >
                  {detailMediaMode === "key-visual" && (
                    <div key="key-visual" className="w-full h-full relative group animate-fadeIn">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={activeRelease.coverUrl}
                        alt={activeRelease.titleEnglish}
                        className="w-full h-full object-cover object-top transition-transform duration-700 group-hover:scale-[1.03]"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          stopAllTrackPreviews(160);
                          setPlayingTrackNum(null);
                          setDetailMediaMode("trailer");
                        }}
                        className="absolute inset-0 bg-[#181818]/0 group-hover:bg-[#181818]/50 flex items-center justify-center transition-all"
                      >
                        <span className="opacity-0 group-hover:opacity-100 scale-95 group-hover:scale-100 transition-all duration-200 px-5 py-2.5 rounded-[2px] bg-[#E05A3A] text-white font-mono text-xs font-bold uppercase tracking-widest shadow-xl">
                          ▶ PLAY OFFICIAL TRAILER / OP
                        </span>
                      </button>

                      {/* Always-Visible Subtle Trailer Cue + High-Contrast Footer Caption */}
                      <div className="pointer-events-none absolute top-3 right-3 px-2.5 py-1 rounded-[2px] bg-[#141413]/85 backdrop-blur-sm text-white font-mono text-[10px] font-semibold uppercase tracking-wider flex items-center gap-1.5 border border-white/15">
                        <span className="text-[#E05A3A]">▶</span>
                        <span>TRAILER READY</span>
                      </div>

                      <div className="pointer-events-none absolute bottom-3 left-3 right-3 px-3 py-2 rounded-[2px] bg-[#141413]/90 backdrop-blur-sm text-[#FAF9F6] font-mono text-[11px] uppercase tracking-wider flex justify-between gap-2 border border-white/10">
                        <span className="truncate font-medium">{activeRelease.titleRomaji}</span>
                        <span className="shrink-0 text-[#D8D8D4] font-semibold">{activeRelease.studio}</span>
                      </div>
                    </div>
                  )}

                  {detailMediaMode === "trailer" && (
                    <div key="trailer" className="w-full h-full bg-[#111110] flex flex-col animate-fadeIn">
                      <iframe
                        key={activeRelease.youtubeId}
                        title={`${activeRelease.titleEnglish} Official Trailer / OP`}
                        src={`https://www.youtube-nocookie.com/embed/${activeRelease.youtubeId}?autoplay=1&rel=0&modestbranding=1&playsinline=1`}
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                        referrerPolicy="strict-origin-when-cross-origin"
                        allowFullScreen
                        className="w-full h-full border-0"
                      />
                    </div>
                  )}
                </div>

                {detailMediaMode === "trailer" && (
                  <div className="flex items-center justify-between font-mono text-xs text-[#4E4E4A] -mt-2">
                    <span>OFFICIAL PV / OPENING STREAM</span>
                    <a
                      href={`https://www.youtube.com/watch?v=${activeRelease.youtubeId}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[#181818] hover:text-[#E05A3A] font-bold underline underline-offset-4 transition-colors"
                    >
                      OPEN ON YOUTUBE ↗
                    </a>
                  </div>
                )}

                {/* Elevated Anime Personal Rating Audit Card with GSAP Animated Score Bars */}
                <div className="p-5 rounded-[3px] border border-[#181818]/15 bg-white/65 shadow-sm">
                  <div className="flex items-center justify-between gap-2 pb-3.5 mb-4 border-b border-[#181818]/15">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-bold uppercase tracking-[0.14em] text-[#181818]">
                        RATING AUDIT
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-[2px] font-mono text-[10px] font-bold tracking-wider ${activeTier.badgeClass}`}
                      >
                        {activeTier.label}
                      </span>
                    </div>
                    <span className="font-mono text-sm font-extrabold text-[#181818] tabular-nums">
                      ★ {activeRelease.rating.toFixed(1)} / 10
                    </span>
                  </div>

                  <div className="space-y-3.5">
                    {ratingBreakdown.map((item) => (
                      <div key={item.label} className="space-y-1.5">
                        <div className="flex justify-between font-mono text-[11.5px]">
                          <span className="text-[#454540] font-medium">{item.label}</span>
                          <span className="font-bold text-[#181818] tabular-nums">{item.score.toFixed(1)}</span>
                        </div>
                        <div className="w-full h-2 rounded-full bg-[#181818]/10 overflow-hidden">
                          <div
                            className="rating-bar-fill h-full rounded-full bg-[#E05A3A]"
                            style={{ width: `${(item.score / 10) * 100}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* RIGHT COLUMN (7 Cols): Banner, Title, Synopsis & INTERACTIVE SEEKABLE OFFICIAL OST TRACKLIST */}
              <div className="detail-stagger lg:col-span-7 flex flex-col justify-between gap-7">
                <div>
                  {activeRelease.bannerUrl && (
                    <div className="mb-5 w-full h-32 sm:h-40 rounded-[3px] overflow-hidden border border-[#181818]/15 relative shadow-sm group bg-[#181818]">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={activeRelease.bannerUrl}
                        alt={`${activeRelease.titleEnglish} Wallpaper`}
                        className="w-full h-full object-cover object-center transition-transform duration-700 group-hover:scale-[1.03]"
                      />
                      {/* Guaranteed High-Contrast Scrim + Dark Glass Pill for ANY Bright/Patterned Banner */}
                      <div className="absolute inset-0 bg-gradient-to-t from-[#111110]/80 via-[#111110]/20 to-transparent" />
                      <div className="absolute bottom-3 left-3.5 inline-flex items-center gap-2 px-3 py-1 rounded-[2px] bg-[#141413]/90 backdrop-blur-sm border border-white/15 font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-white shadow">
                        <span className="w-1.5 h-1.5 rounded-full bg-[#E05A3A]" />
                        <span>
                          {activeRelease.catalogCode} — {activeRelease.studio} ({activeRelease.releaseYear})
                        </span>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-2 font-mono text-xs uppercase tracking-[0.14em] text-[#E05A3A] font-semibold">
                    <span>●</span>
                    <span>{activeRelease.genres.join(" / ")}</span>
                    <span className="text-[#6E6E6A]">—</span>
                    <span className="text-[#3E3E3A]">
                      {activeRelease.releaseYear} • {activeRelease.bpm} BPM • {activeRelease.keySignature}
                    </span>
                  </div>

                  <h1 className="mt-2 text-3xl sm:text-4xl md:text-[46px] font-extrabold tracking-tight text-[#111111] leading-[1.1]">
                    {activeRelease.titleEnglish}
                  </h1>
                  <p className="mt-2 text-base md:text-[17px] text-[#454540] leading-snug">
                    {activeRelease.titleRomaji} —{" "}
                    <span className="text-[#181818] font-bold">♪ {activeRelease.songTitle}</span>{" "}
                    <span className="text-[#4E4E4A]">({activeRelease.songArtist})</span>
                  </p>

                  <p className="mt-5 text-[15px] md:text-base leading-[1.72] text-[#222220]">
                    {activeRelease.synopsis}
                  </p>

                  <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <blockquote className="p-4 rounded-[2px] border-l-[3px] border-[#E05A3A] bg-white/60 shadow-[0_1px_4px_rgba(0,0,0,0.03)] font-mono text-[11.5px] leading-relaxed uppercase tracking-wide text-[#181818]">
                      “{activeRelease.quote1}”
                    </blockquote>
                    <blockquote className="p-4 rounded-[2px] border-l-[3px] border-[#181818] bg-white/60 shadow-[0_1px_4px_rgba(0,0,0,0.03)] font-mono text-[11.5px] leading-relaxed uppercase tracking-wide text-[#181818]">
                      “{activeRelease.quote2}”
                    </blockquote>
                  </div>

                  {/* PLAYABLE & SEEKABLE FULL-LENGTH OFFICIAL OP & ED TRACKLIST */}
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
                        const isPlaying = playingTrackNum === track.number;
                        const bars = generateWaveformBars(track.waveformSeed, 44);
                        const activeHover =
                          hoverSeekLabel?.trackNum === track.number ? hoverSeekLabel : null;

                        return (
                          <div
                            key={track.number}
                            className={`py-3.5 px-2.5 -mx-1 rounded-[3px] flex flex-col sm:flex-row sm:items-center justify-between gap-3 transition-colors ${
                              isPlaying
                                ? "bg-white/85 shadow-sm border-l-2 border-[#E05A3A]"
                                : "hover:bg-white/50"
                            }`}
                          >
                            {/* Play/Pause Button & Track Title */}
                            <div
                              onClick={() => handleTrackPlayOrSeek(track)}
                              className="flex items-center gap-3.5 min-w-0 cursor-pointer flex-1"
                            >
                              <button
                                type="button"
                                aria-label={isPlaying ? "Stop Track" : "Play Track"}
                                className={`w-9 h-9 rounded-full border flex items-center justify-center font-mono text-xs shrink-0 transition-all active:scale-95 ${
                                  isPlaying
                                    ? "border-[#E05A3A] bg-[#E05A3A] text-white shadow-sm"
                                    : "border-[#181818]/35 bg-white/70 text-[#181818] hover:border-[#181818] hover:bg-[#181818] hover:text-white"
                                }`}
                              >
                                {isPlaying ? "■" : "▶"}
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
                                  {isPlaying && <LiveEqualizerBars />}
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
                                  handleTrackPlayOrSeek(track, ratio);
                                  draggingWaveformRef.current = { track, el };
                                }}
                                onMouseMove={(e) => {
                                  const rect = e.currentTarget.getBoundingClientRect();
                                  const ratio = Math.max(
                                    0,
                                    Math.min(1, (e.clientX - rect.left) / rect.width)
                                  );
                                  const estDur = isPlaying
                                    ? trackDurationSec
                                    : parseTrackDurationSec(track.duration);
                                  setHoverSeekLabel({
                                    trackNum: track.number,
                                    time: formatTimeMMSS(ratio * estDur),
                                    pct: ratio * 100
                                  });
                                }}
                                onMouseLeave={() => {
                                  if (!draggingWaveformRef.current) setHoverSeekLabel(null);
                                }}
                                title="Click or drag anywhere on waveform to jump to timestamp"
                                className={`relative flex items-end gap-[2px] h-9 w-36 sm:w-44 px-2 py-1.5 rounded-[2px] border cursor-ew-resize transition-colors select-none ${
                                  isPlaying
                                    ? "bg-[#EAEAE8]/90 border-[#E05A3A]/70"
                                    : "bg-[#181818]/[0.05] border-[#181818]/20 hover:border-[#E05A3A]"
                                }`}
                              >
                                {bars.map((barH, bIdx) => {
                                  const ratio = bIdx / bars.length;
                                  const activeBar = isPlaying && ratio <= trackProgress;
                                  const dynamicH = isPlaying
                                    ? liveWaveLevels[bIdx % liveWaveLevels.length] || barH
                                    : barH;
                                  return (
                                    <span
                                      key={bIdx}
                                      style={{ height: `${Math.round(dynamicH * 100)}%` }}
                                      className={`flex-1 rounded-t-[1px] pointer-events-none transition-all duration-75 ${
                                        activeBar
                                          ? "bg-[#E05A3A]"
                                          : isPlaying
                                          ? "bg-[#181818]/45"
                                          : "bg-[#575752]/50"
                                      }`}
                                    />
                                  );
                                })}

                                {/* Active Coral Playhead Line */}
                                {isPlaying && (
                                  <span
                                    className="pointer-events-none absolute top-0 bottom-0 w-[2px] bg-[#E05A3A] shadow-[0_0_6px_rgba(224,90,58,0.6)]"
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
                                {isPlaying
                                  ? `${formatTimeMMSS(trackCurrentSec)} / ${formatTimeMMSS(trackDurationSec)}`
                                  : track.duration}
                              </span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Elevated Archival Credits & Specifications Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-4 font-mono text-xs">
                  <div className="p-3.5 rounded-[3px] bg-white/60 border border-[#181818]/15">
                    <div className="text-[10px] text-[#52524E] uppercase tracking-wider">CATALOG / FORMAT</div>
                    <div className="mt-1 font-bold text-[#181818]">
                      {activeRelease.catalogCode} • {activeRelease.category}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-[3px] bg-white/60 border border-[#181818]/15">
                    <div className="text-[10px] text-[#52524E] uppercase tracking-wider">ANIMATION STUDIO</div>
                    <div className="mt-1 font-bold text-[#181818] truncate">{activeRelease.studio}</div>
                  </div>
                  <div className="p-3.5 rounded-[3px] bg-white/60 border border-[#181818]/15">
                    <div className="text-[10px] text-[#52524E] uppercase tracking-wider">RELEASE / AGE</div>
                    <div className="mt-1 font-bold text-[#181818]">
                      {activeRelease.releaseYear} • {activeRelease.ageRating}
                    </div>
                  </div>
                  <div className="p-3.5 rounded-[3px] bg-white/60 border border-[#181818]/15">
                    <div className="text-[10px] text-[#52524E] uppercase tracking-wider">ARCHIVE SCORE</div>
                    <div className="mt-1 font-extrabold text-[#E05A3A] tabular-nums">
                      ★ {activeRelease.rating.toFixed(1)} / 10
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* ====================================================================
          6. "RELEASES" FULL ARCHIVE INDEX & CURRENTLY WATCHING DRAWER
          ==================================================================== */}
      {activeModal === "releases" && (
        <aside
          aria-label="Complete Anime Rating Releases Index"
          className="fixed inset-x-0 top-16 bottom-0 z-50 bg-[#EAEAE8] overflow-y-auto"
        >
          <div ref={releasesDrawerRef} className="max-w-6xl mx-auto px-5 md:px-10 py-8">
            <div className="drawer-stagger flex flex-wrap items-center justify-between gap-4 pb-6 border-b border-[#181818]/15">
              <div>
                <div className="font-mono text-xs font-bold uppercase tracking-[0.18em] text-[#E05A3A]">
                  ● COMPLETE DISC ARCHIVE &amp; ANIME WATCHLIST (2006 → 2026)
                </div>
                <h2 className="mt-1 text-2xl md:text-3xl font-extrabold tracking-tight text-[#111111]">
                  26 Watched Releases &amp; 2 On-Going Series
                </h2>
              </div>

              <button
                type="button"
                onClick={() => setActiveModal("none")}
                className="px-4 py-2 rounded-[2px] border border-[#181818] bg-[#181818] text-[#FAF9F6] hover:bg-[#E05A3A] hover:border-[#E05A3A] font-mono text-xs font-semibold uppercase tracking-widest transition-all active:scale-95"
              >
                Close Index ✕
              </button>
            </div>

            {/* Curated Archive Snapshot Metrics */}
            <div className="drawer-stagger mt-6 grid grid-cols-2 md:grid-cols-4 gap-3 font-mono">
              <div className="p-4 rounded-[3px] bg-white/70 border border-[#181818]/15">
                <div className="text-[10.5px] uppercase tracking-wider text-[#52524E]">COMPLETED ARCHIVE</div>
                <div className="mt-1 text-2xl font-extrabold text-[#181818] tabular-nums">
                  {archiveStats.watchedCount} <span className="text-xs font-medium text-[#52524E]">TITLES</span>
                </div>
              </div>
              <div className="p-4 rounded-[3px] bg-white/70 border border-[#181818]/15">
                <div className="text-[10.5px] uppercase tracking-wider text-[#52524E]">CURRENTLY WATCHING</div>
                <div className="mt-1 text-2xl font-extrabold text-[#E05A3A] tabular-nums">
                  {archiveStats.ongoingCount} <span className="text-xs font-medium text-[#52524E]">SERIES</span>
                </div>
              </div>
              <div className="p-4 rounded-[3px] bg-white/70 border border-[#181818]/15">
                <div className="text-[10.5px] uppercase tracking-wider text-[#52524E]">MEAN RATING</div>
                <div className="mt-1 text-2xl font-extrabold text-[#181818] tabular-nums">
                  ★ {archiveStats.averageRating}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const idx = WATCHED_ANIME_RELEASES.findIndex(
                    (r) => r.id === archiveStats.masterpiece.id
                  );
                  setActiveModal("none");
                  handleCategorySwitch("all", Math.max(0, idx));
                }}
                className="p-4 rounded-[3px] bg-[#181818] text-[#FAF9F6] border border-[#181818] hover:bg-[#E05A3A] hover:border-[#E05A3A] transition-colors text-left group"
              >
                <div className="text-[10.5px] uppercase tracking-wider text-[#D8D8D4] group-hover:text-white/90">
                  👑 10/10 MASTERPIECE
                </div>
                <div className="mt-1 text-base sm:text-lg font-extrabold truncate">
                  {archiveStats.masterpiece.shortTitle} →
                </div>
              </button>
            </div>

            {/* Currently Watching Section */}
            <div className="drawer-stagger mt-7">
              <div className="flex items-center gap-2 font-mono text-xs font-bold uppercase tracking-[0.16em] text-[#181818] mb-3.5">
                <span className="w-2 h-2 rounded-full bg-[#E05A3A] animate-pulse" />
                <span>CURRENTLY WATCHING (ON-GOING PERSONAL PROGRESS)</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {CURRENTLY_WATCHING_RELEASES.map((cw, idx) => {
                  const pct = Math.min(
                    100,
                    Math.round(((cw.currentEpisode || 1) / (cw.totalEpisodes || 12)) * 100)
                  );
                  return (
                    <div
                      key={cw.id}
                      onClick={() => {
                        setActiveModal("none");
                        handleCategorySwitch("watching", idx);
                      }}
                      className="p-4 rounded-[3px] border border-[#181818]/20 bg-white/75 hover:border-[#E05A3A] hover:-translate-y-0.5 hover:shadow-md cursor-pointer transition-all group flex gap-4"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={cw.coverUrl}
                        alt={cw.titleEnglish}
                        className="w-16 h-24 object-cover rounded-[2px] border border-[#181818]/20 shrink-0"
                      />
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between font-mono text-[11px]">
                          <span className="text-[#E05A3A] font-bold">● {cw.catalogCode} — ON-GOING</span>
                          <span className="font-bold text-[#181818] tabular-nums">
                            Ep {cw.currentEpisode}/{cw.totalEpisodes} ({pct}%)
                          </span>
                        </div>
                        <h3 className="mt-1 text-lg font-bold text-[#181818] group-hover:text-[#E05A3A] truncate transition-colors">
                          {cw.titleEnglish}
                        </h3>
                        <p className="text-xs text-[#4E4E4A] truncate">{cw.titleRomaji}</p>
                        <div className="mt-2.5 w-full h-2 rounded-full bg-[#181818]/10 overflow-hidden">
                          <div className="h-full rounded-full bg-[#E05A3A]" style={{ width: `${pct}%` }} />
                        </div>
                        <div className="mt-2.5 flex items-center justify-between font-mono text-[11px] text-[#4E4E4A]">
                          <span className="truncate">♪ {cw.songTitle} — {cw.songArtist}</span>
                          <span className="text-[#181818] font-bold shrink-0 ml-2 tabular-nums">
                            ★ {cw.rating.toFixed(1)}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Search, Genre & Sort Toolbar */}
            <div className="drawer-stagger mt-8 flex flex-wrap items-center gap-3 pb-4 border-b-2 border-[#181818]">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search title, Romaji, studio, catalog code, or artist..."
                className="flex-1 min-w-[220px] px-3.5 py-2.5 rounded-[2px] bg-white/85 border border-[#181818]/25 font-mono text-xs text-[#181818] placeholder:text-[#5C5C57] focus:outline-none focus:border-[#E05A3A]"
              />
              <select
                value={genreFilter}
                onChange={(e) => setGenreFilter(e.target.value)}
                className="px-3.5 py-2.5 rounded-[2px] bg-white/85 border border-[#181818]/25 font-mono text-xs text-[#181818] font-medium"
              >
                {allGenres.map((g) => (
                  <option key={g} value={g}>
                    {g === "All" ? "All Genres" : g}
                  </option>
                ))}
              </select>
              <select
                value={sortBy}
                onChange={(e) =>
                  setSortBy(e.target.value as "year-asc" | "rating-desc" | "year-desc" | "title-asc")
                }
                className="px-3.5 py-2.5 rounded-[2px] bg-white/85 border border-[#181818]/25 font-mono text-xs text-[#181818] font-medium"
              >
                <option value="year-asc">Sort: Chronological (2006 → 2026)</option>
                <option value="rating-desc">Sort: Highest Rated (10.0 → 7.0)</option>
                <option value="year-desc">Sort: Newest Release Year</option>
                <option value="title-asc">Sort: Title (A → Z)</option>
              </select>
              <span className="font-mono text-[11px] font-semibold text-[#4E4E4A] px-2 tabular-nums">
                {filteredCatalogList.length} / {WATCHED_ANIME_RELEASES.length}
              </span>
            </div>

            {filteredCatalogList.length === 0 ? (
              <div className="py-14 text-center font-mono text-xs text-[#4E4E4A] space-y-3">
                <p>No anime releases match your current search filter.</p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setGenreFilter("All");
                  }}
                  className="px-4 py-2 rounded-[2px] bg-[#181818] text-white hover:bg-[#E05A3A] transition-colors uppercase tracking-wider"
                >
                  Reset Filters
                </button>
              </div>
            ) : (
              <div className="divide-y divide-[#181818]/15 font-mono text-xs">
                {filteredCatalogList.map((rel) => {
                  const watchedIdx = WATCHED_ANIME_RELEASES.findIndex((x) => x.id === rel.id);
                  return (
                    <div
                      key={rel.id}
                      onClick={() => {
                        setActiveModal("none");
                        handleCategorySwitch("all", watchedIdx >= 0 ? watchedIdx : 0);
                      }}
                      className="py-3.5 px-3 rounded-[2px] flex flex-wrap sm:flex-nowrap items-center justify-between gap-4 hover:bg-white/75 cursor-pointer transition-all group"
                    >
                      <div className="flex items-center gap-3.5 min-w-0">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={rel.coverUrl}
                          alt={rel.shortTitle}
                          className="w-9 h-12 object-cover rounded-[2px] border border-[#181818]/20 shrink-0 shadow-sm"
                        />
                        <span className="text-[#4E4E4A] font-semibold w-16 shrink-0">{rel.catalogCode}</span>
                        <div className="min-w-0 font-sans">
                          <div className="font-bold text-[15px] text-[#181818] group-hover:text-[#E05A3A] truncate transition-colors">
                            {rel.titleEnglish}
                          </div>
                          <div className="text-xs text-[#4E4E4A] truncate">
                            {rel.titleRomaji} • {rel.studio}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-4 sm:gap-5 shrink-0">
                        <span className="hidden md:inline text-[#4E4E4A]">
                          {rel.genres.slice(0, 2).join(" / ")}
                        </span>
                        <span className="hidden sm:inline text-[#181818] font-semibold tabular-nums">
                          {rel.releaseYear} • {rel.category}
                        </span>
                        <span
                          className={`px-2.5 py-1 rounded-[2px] font-bold tabular-nums ${
                            rel.rating >= 10
                              ? "bg-[#E05A3A] text-white"
                              : "bg-[#181818]/15 text-[#181818]"
                          }`}
                        >
                          {rel.rating >= 10 ? "👑 10.0 / 10" : `★ ${rel.rating.toFixed(1)}`}
                        </span>
                        <span className="hidden sm:inline text-[#E05A3A] opacity-0 group-hover:opacity-100 -translate-x-1 group-hover:translate-x-0 transition-all font-bold">
                          →
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="drawer-stagger mt-10 p-6 rounded-[3px] border border-[#181818]/20 bg-white/65 space-y-2.5 text-[14.5px] leading-relaxed text-[#181818]">
              <p>
                <strong>💡 FYI / Archivist Note:</strong> Honestly, there are still so many other anime I&apos;ve
                watched that have slipped my mind! Whenever I remember their titles, I&apos;ll definitely add them to
                this archive—and I might even rewatch some of these series and movies just for the nostalgia!
              </p>
              <p className="text-[#4E4E4A]">
                ✨ Thank you for visiting my personal Anime Rating Disc Archive! Hope you found your next great watch
                here.
              </p>
            </div>
          </div>
        </aside>
      )}

      {/* ====================================================================
          7. "ARTISTS" OST & ANIME THEME SONG DIRECTORY DRAWER
          ==================================================================== */}
      {activeModal === "artists" && (
        <aside
          aria-label="Anime OST Artists and Theme Song Directory"
          className="fixed inset-x-0 top-16 bottom-0 z-50 bg-[#EAEAE8] overflow-y-auto"
        >
          <div ref={artistsDrawerRef} className="max-w-6xl mx-auto px-5 md:px-10 py-8">
            <div className="drawer-stagger flex flex-wrap items-center justify-between gap-4 pb-6 border-b border-[#181818]/15">
              <div>
                <div className="font-mono text-xs font-bold uppercase tracking-[0.18em] text-[#E05A3A]">
                  ● ANIME SOUNDTRACK ARTISTS &amp; STUDIOS
                </div>
                <h2 className="mt-1 text-2xl md:text-3xl font-extrabold tracking-tight text-[#111111]">
                  Official Opening Themes, Composers &amp; Studios
                </h2>
              </div>

              <button
                type="button"
                onClick={() => setActiveModal("none")}
                className="px-4 py-2 rounded-[2px] border border-[#181818] bg-[#181818] text-[#FAF9F6] hover:bg-[#E05A3A] hover:border-[#E05A3A] font-mono text-xs font-semibold uppercase tracking-widest transition-all active:scale-95"
              >
                Close Artists ✕
              </button>
            </div>

            {/* Artist / Song / Studio Live Filter */}
            <div className="drawer-stagger mt-6 flex flex-wrap items-center gap-3">
              <input
                type="text"
                value={artistSearchQuery}
                onChange={(e) => setArtistSearchQuery(e.target.value)}
                placeholder="Search artist, theme song, anime title, or studio..."
                className="flex-1 min-w-[240px] px-3.5 py-2.5 rounded-[2px] bg-white/85 border border-[#181818]/25 font-mono text-xs text-[#181818] placeholder:text-[#5C5C57] focus:outline-none focus:border-[#E05A3A]"
              />
              <span className="font-mono text-[11px] font-semibold text-[#4E4E4A] tabular-nums">
                {filteredArtistsList.length} / {ALL_ANIME_RELEASES.length} SOUNDTRACKS
              </span>
            </div>

            {filteredArtistsList.length === 0 ? (
              <div className="py-14 text-center font-mono text-xs text-[#4E4E4A] space-y-3">
                <p>No soundtrack artists match &ldquo;{artistSearchQuery}&rdquo;.</p>
                <button
                  type="button"
                  onClick={() => setArtistSearchQuery("")}
                  className="px-4 py-2 rounded-[2px] bg-[#181818] text-white hover:bg-[#E05A3A] transition-colors uppercase tracking-wider"
                >
                  Clear Search
                </button>
              </div>
            ) : (
              <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                {filteredArtistsList.map((rel) => {
                  const isOngoing = Boolean(rel.isOngoing);
                  const targetCat: CategoryFilter = isOngoing ? "watching" : "all";
                  const idxInCat = isOngoing
                    ? CURRENTLY_WATCHING_RELEASES.findIndex((x) => x.id === rel.id)
                    : WATCHED_ANIME_RELEASES.findIndex((x) => x.id === rel.id);

                  return (
                    <div
                      key={rel.id}
                      onClick={() => {
                        setActiveModal("none");
                        handleCategorySwitch(targetCat, Math.max(0, idxInCat));
                      }}
                      className="drawer-stagger p-4 rounded-[3px] border border-[#181818]/20 bg-white/75 hover:border-[#E05A3A] hover:-translate-y-0.5 hover:shadow-md cursor-pointer transition-all flex gap-3.5 group"
                    >
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={rel.coverUrl}
                        alt={rel.shortTitle}
                        className="w-[52px] h-[72px] object-cover rounded-[2px] border border-[#181818]/20 shrink-0 shadow-sm"
                      />
                      <div className="flex-1 min-w-0 flex flex-col justify-between">
                        <div>
                          <div className="flex items-center justify-between font-mono text-[10.5px] text-[#4E4E4A]">
                            <span className="truncate font-medium">
                              {rel.catalogCode} • {rel.studio}
                            </span>
                            <span className="text-[#E05A3A] font-bold shrink-0 ml-1 tabular-nums">
                              {rel.bpm} BPM
                            </span>
                          </div>
                          <div className="mt-1 text-base font-extrabold text-[#181818] group-hover:text-[#E05A3A] truncate transition-colors">
                            {rel.songArtist}
                          </div>
                          <div className="font-mono text-xs font-medium text-[#2A2A27] truncate mt-0.5">
                            ♪ “{rel.songTitle}”
                          </div>
                        </div>

                        <div className="pt-2 mt-2.5 border-t border-[#181818]/15 flex items-center justify-between font-mono text-[11px] text-[#4E4E4A]">
                          <span className="truncate">
                            {rel.shortTitle} ({rel.releaseYear})
                          </span>
                          <span className="text-[#181818] font-bold shrink-0 tabular-nums">
                            {rel.rating >= 10 ? "👑 10.0" : `★ ${rel.rating.toFixed(1)}`}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      )}
      {/* ====================================================================
          8. FIRST-VISIT PERSONAL OPINION DISCLAIMER POP-UP BOX
          ==================================================================== */}
      {showDisclaimerPopup && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="disclaimer-title-en"
          onClick={dismissDisclaimerPopup}
          className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-[#181818]/45 backdrop-blur-sm animate-fadeIn"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white border border-[#181818]/15 rounded-[4px] p-6 sm:p-7 shadow-[0_24px_60px_rgba(0,0,0,0.22)] text-center"
          >
            <div className="inline-flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.18em] text-[#E05A3A]">
              <span>●</span>
              <span>DISC ARCHIVE NOTE</span>
            </div>

            <p
              id="disclaimer-title-en"
              className="mt-3 text-lg sm:text-xl font-bold text-[#181818] leading-snug"
            >
              Every anime rating in this archive is my personal opinion.
            </p>

            <p className="mt-2 text-xs sm:text-sm text-[#6E6E6A] leading-relaxed">
              Ini adalah pendapat pribadi saya untuk setiap rating animenya.
            </p>

            <button
              type="button"
              onClick={dismissDisclaimerPopup}
              className="mt-6 w-full py-2.5 px-4 rounded-[2px] bg-[#181818] hover:bg-[#E05A3A] text-white font-mono text-xs font-bold uppercase tracking-[0.16em] transition-colors active:scale-[0.99]"
            >
              Enter Archive →
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
