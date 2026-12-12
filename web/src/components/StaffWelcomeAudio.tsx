import * as Dialog from "@radix-ui/react-dialog";
import { Pause, Play, RotateCcw, Rewind, Volume2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";

const WELCOME_AUDIO_SRC = "/audio/staff-welcome.mp3";

const guideTopics = [
  "Your role in the ministry",
  "Following up with people",
  "Privacy and safe ministry",
  "Getting help",
];

type Playback = "idle" | "playing" | "paused" | "finished" | "unavailable";

function applyWelcomePlaybackRate(audio: HTMLAudioElement) {
  audio.defaultPlaybackRate = 1.25;
  audio.playbackRate = 1.25;
}

function formatTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const wholeSeconds = Math.floor(seconds);
  return `${Math.floor(wholeSeconds / 60)}:${String(wholeSeconds % 60).padStart(2, "0")}`;
}

export function StaffWelcomeAudio({ staffName, onComplete }: { staffName: string; onComplete: () => void }) {
  const firstName = staffName.trim().split(/\s+/)[0] || "there";
  const [playback, setPlayback] = useState<Playback>("idle");
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const startPlayback = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio) return;
    applyWelcomePlaybackRate(audio);
    try {
      await audio.play();
    } catch (error) {
      if (!(error instanceof DOMException) || error.name !== "AbortError") {
        setPlayback("unavailable");
      }
    }
  }, []);

  useEffect(() => {
    const audio = new Audio(WELCOME_AUDIO_SRC);
    audio.preload = "metadata";
    applyWelcomePlaybackRate(audio);
    audioRef.current = audio;

    const syncDuration = () => {
      applyWelcomePlaybackRate(audio);
      if (Number.isFinite(audio.duration)) setDuration(audio.duration);
    };
    const syncTime = () => setCurrentTime(audio.currentTime);
    const onPlay = () => {
      applyWelcomePlaybackRate(audio);
      setPlayback("playing");
    };
    const onPause = () => setPlayback((current) => current === "playing" ? "paused" : current);
    const onEnded = () => {
      setCurrentTime(Number.isFinite(audio.duration) ? audio.duration : 0);
      setPlayback("finished");
    };
    const onError = () => setPlayback("unavailable");

    audio.addEventListener("loadedmetadata", syncDuration);
    audio.addEventListener("durationchange", syncDuration);
    audio.addEventListener("timeupdate", syncTime);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);

    return () => {
      audio.removeEventListener("loadedmetadata", syncDuration);
      audio.removeEventListener("durationchange", syncDuration);
      audio.removeEventListener("timeupdate", syncTime);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      audio.pause();
      if (audioRef.current === audio) audioRef.current = null;
    };
  }, []);

  const play = () => {
    const audio = audioRef.current;
    if (!audio || playback === "unavailable") return;
    if (playback === "finished") {
      audio.currentTime = 0;
      setCurrentTime(0);
    }
    void startPlayback();
  };

  const pause = () => audioRef.current?.pause();

  const replay = () => {
    const audio = audioRef.current;
    if (!audio || playback === "unavailable") return;
    audio.currentTime = 0;
    setCurrentTime(0);
    void startPlayback();
  };

  const seek = (nextTime: number) => {
    const audio = audioRef.current;
    if (!audio || !Number.isFinite(audio.duration)) return;
    const safeTime = Math.max(0, Math.min(audio.duration, nextTime));
    audio.currentTime = safeTime;
    setCurrentTime(safeTime);
    if (playback === "finished" && safeTime < audio.duration) setPlayback("paused");
  };

  const rewind = () => seek((audioRef.current?.currentTime ?? currentTime) - 10);

  const complete = () => {
    audioRef.current?.pause();
    onComplete();
  };

  const isPlaying = playback === "playing";
  const isFinished = playback === "finished";
  const isUnavailable = playback === "unavailable";
  const progress = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const statusText = isFinished
    ? "You're ready to get started"
    : playback === "paused"
      ? "Welcome message paused"
      : isPlaying
        ? "Playing your welcome message"
        : isUnavailable
          ? "Welcome message unavailable"
          : "A short guide to your ministry workspace";

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) complete(); }}>
      <Dialog.Portal container={document.body}>
        <div className="pcg-welcome-layer">
          <Dialog.Overlay className="pcg-welcome-overlay" />
          <Dialog.Content className="pcg-welcome-dialog" aria-describedby="pcg-welcome-description">
          <div className="pcg-welcome-stage">
            <div className="pcg-welcome-orbit pcg-welcome-orbit-one" />
            <div className="pcg-welcome-orbit pcg-welcome-orbit-two" />
            <div className="pcg-welcome-glow" />
            <div className="pcg-welcome-brand"><span className="pcg-welcome-brand-mark" aria-hidden="true">✚</span><span>PCG Missions</span></div>
            <button className="pcg-welcome-close" type="button" aria-label="Close welcome guide" onClick={complete}><X size={19} /></button>
            <div className="pcg-welcome-player">
              <div className={"pcg-welcome-pulse" + (isPlaying ? " is-playing" : "")} aria-hidden="true" />
              <div className="pcg-welcome-transport">
                <button className="pcg-welcome-rewind" type="button" disabled={isUnavailable || currentTime <= 0} onClick={rewind} aria-label="Go back 10 seconds" title="Back 10 seconds">
                  <Rewind size={19} />
                  <span>10</span>
                </button>
                <button className="pcg-welcome-play" type="button" disabled={isUnavailable} onClick={isPlaying ? pause : play} aria-label={isPlaying ? "Pause welcome message" : "Play welcome message"}>
                  {isPlaying ? <Pause size={27} fill="currentColor" /> : <Play size={27} fill="currentColor" />}
                </button>
                <button className="pcg-welcome-rewind pcg-welcome-replay" type="button" disabled={isUnavailable} onClick={replay} aria-label="Replay welcome message" title="Start again">
                  <RotateCcw size={18} />
                </button>
              </div>
              <p aria-live="polite">{statusText}</p>
              <label className="pcg-welcome-seek-label" htmlFor="pcg-welcome-seek">Audio progress</label>
              <input
                id="pcg-welcome-seek"
                className="pcg-welcome-seek"
                type="range"
                min={0}
                max={duration || 0}
                step={0.1}
                value={Math.min(currentTime, duration || 0)}
                disabled={isUnavailable || duration <= 0}
                onChange={(event) => seek(Number(event.target.value))}
                style={{ "--pcg-welcome-progress": `${progress}%` } as CSSProperties}
                aria-valuetext={`${formatTime(currentTime)} of ${formatTime(duration)}`}
              />
              <div className="pcg-welcome-time"><span>{formatTime(currentTime)}</span><span>1.25× speed</span><span>{formatTime(duration)}</span></div>
            </div>
            <div className="pcg-welcome-sparks" aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /></div>
          </div>
          <div className="pcg-welcome-body">
            <div className="pcg-welcome-heading">
              <p className="pcg-welcome-eyebrow">YOUR FIRST VISIT</p>
              <Dialog.Title className="pcg-welcome-title">Welcome, {firstName}</Dialog.Title>
              <Dialog.Description id="pcg-welcome-description" className="pcg-welcome-description">We're glad you're here. Take a moment to learn how to use your PCG Missions staff workspace safely and confidently.</Dialog.Description>
            </div>
            <ul className="pcg-welcome-topics" aria-label="Topics covered in the welcome recording">
              {guideTopics.map((title) => (
                <li key={title}>
                  <span className="pcg-welcome-topic-dot" aria-hidden="true" />
                  <span>{title}</span>
                </li>
              ))}
            </ul>
            <div className="pcg-welcome-audio-note"><Volume2 size={16} /><span>Listen to the recorded welcome message. Headphones are recommended if you are somewhere busy.</span><a className="pcg-welcome-open-player" href="/staff-welcome-audio/" target="_blank" rel="noreferrer">Open full player</a></div>
            {isUnavailable ? <p className="pcg-welcome-fallback" role="status">The recorded welcome message could not be played. You can still read the guide topics above and continue.</p> : null}
            <div className="pcg-welcome-actions">
              <button type="button" className="pcg-welcome-continue" onClick={complete}>Go to dashboard</button>
            </div>
          </div>
          </Dialog.Content>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
