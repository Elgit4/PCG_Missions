import * as Dialog from "@radix-ui/react-dialog";
import { Pause, Play, RotateCcw, Volume2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

const WELCOME_AUDIO_SRC = "/audio/staff-welcome.mp3";

const guideTopics = [
  "Your role in the ministry",
  "Following up with people",
  "Privacy and safe ministry",
  "Getting help",
];

type Playback = "idle" | "playing" | "paused" | "finished" | "unavailable";

export function StaffWelcomeAudio({ onComplete }: { onComplete: () => void }) {
  const [playback, setPlayback] = useState<Playback>("idle");
  const [progress, setProgress] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const startPlayback = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio) return;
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
    audioRef.current = audio;
    const onTimeUpdate = () => {
      if (audio.duration > 0) setProgress(Math.min(1, audio.currentTime / audio.duration));
    };
    const onPlay = () => setPlayback("playing");
    const onPause = () => setPlayback((current) => (current === "playing" ? "paused" : current));
    const onEnded = () => { setProgress(1); setPlayback("finished"); };
    const onError = () => setPlayback("unavailable");
    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("error", onError);
    return () => {
      audio.pause();
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("error", onError);
      if (audioRef.current === audio) audioRef.current = null;
    };
  }, []);

  const play = () => {
    const audio = audioRef.current;
    if (!audio || playback === "unavailable") return;
    if (playback === "finished") { audio.currentTime = 0; setProgress(0); }
    void startPlayback();
  };
  const pause = () => { audioRef.current?.pause(); };
  const replay = () => {
    const audio = audioRef.current;
    if (!audio || playback === "unavailable") return;
    audio.currentTime = 0;
    setProgress(0);
    void startPlayback();
  };
  const skip = () => { audioRef.current?.pause(); onComplete(); };

  const isPlaying = playback === "playing";
  const isFinished = playback === "finished";
  const statusText = isFinished
    ? "You're ready to get started"
    : playback === "paused"
      ? "Welcome message paused"
      : isPlaying
        ? "Playing your welcome message"
        : playback === "unavailable"
          ? "Welcome message unavailable"
          : "A short guide to your ministry workspace";
  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) skip(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="pcg-welcome-overlay" />
        <Dialog.Content className="pcg-welcome-dialog" aria-describedby="pcg-welcome-description" onEscapeKeyDown={(event) => event.preventDefault()}>
          <div className="pcg-welcome-stage">
            <div className="pcg-welcome-orbit pcg-welcome-orbit-one" />
            <div className="pcg-welcome-orbit pcg-welcome-orbit-two" />
            <div className="pcg-welcome-glow" />
            <div className="pcg-welcome-brand"><span className="pcg-welcome-brand-mark" aria-hidden="true">✚</span><span>PCG Missions</span></div>
            <button className="pcg-welcome-close" type="button" aria-label="Close welcome guide" onClick={skip}><X size={19} /></button>
            <div className="pcg-welcome-player">
              <div className={"pcg-welcome-pulse" + (isPlaying ? " is-playing" : "")} aria-hidden="true" />
              <button className="pcg-welcome-play" type="button" disabled={playback === "unavailable"} onClick={isPlaying ? pause : play} aria-label={isPlaying ? "Pause welcome message" : "Play welcome message"}>
                {isPlaying ? <Pause size={27} fill="currentColor" /> : <Play size={27} fill="currentColor" />}
              </button>
              <p aria-live="polite">{statusText}</p>
              <div className="pcg-welcome-progress" role="progressbar" aria-label="Welcome message progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
                <span style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
            </div>
            <div className="pcg-welcome-sparks" aria-hidden="true"><i /><i /><i /><i /><i /><i /><i /></div>
          </div>
          <div className="pcg-welcome-body">
            <div className="pcg-welcome-heading">
              <p className="pcg-welcome-eyebrow">YOUR FIRST VISIT</p>
              <Dialog.Title className="pcg-welcome-title">Welcome to PCG Missions</Dialog.Title>
              <Dialog.Description id="pcg-welcome-description" className="pcg-welcome-description">Take a moment to learn how to use your staff workspace safely and confidently.</Dialog.Description>
            </div>
            <ol className="pcg-welcome-chapters">
              {guideTopics.map((title, index) => (
                <li key={title} className={isFinished ? "is-done" : ""}>
                  <span className="pcg-welcome-step" aria-hidden="true">{isFinished ? "✓" : index + 1}</span>
                  <span>{title}</span>
                </li>
              ))}
            </ol>
            <div className="pcg-welcome-audio-note"><Volume2 size={16} /><span>Listen to the recorded welcome message. Headphones are recommended if you are somewhere busy.</span></div>
            {playback === "unavailable" ? <p className="pcg-welcome-fallback" role="status">The recorded welcome message could not be played in this browser. You can still read the guide topics above and continue.</p> : null}
            <div className="pcg-welcome-actions">
              <button type="button" className="pcg-welcome-skip" onClick={skip}>Skip for now</button>
              <div className="pcg-welcome-action-group">
                <button type="button" className="pcg-welcome-replay" disabled={playback === "unavailable"} onClick={replay} aria-label="Replay welcome message"><RotateCcw size={16} /></button>
                <button type="button" className="pcg-welcome-continue" onClick={onComplete}>Go to dashboard</button>
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
