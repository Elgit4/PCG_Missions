import * as Dialog from "@radix-ui/react-dialog";
import { Pause, Play, RotateCcw, Volume2, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";

const chapters = [
  { title: "Your role in the ministry", text: "Welcome to PCG Missions. This is your staff workspace. Your access is based on the role and ministry responsibilities assigned to you. Use the dashboard to see the work available to you and keep your information secure." },
  { title: "Following up with people", text: "When a visitor or contact is assigned to you, follow up with care and respect. Record each meaningful attempt, outcome and agreed next step promptly. Keep notes factual, helpful and appropriate. If a task is not assigned to you, do not take ownership of it." },
  { title: "Privacy and safe ministry", text: "Treat every person's contact details and personal circumstances as confidential. Only view information needed for your assigned work. Never share account credentials or ministry information outside approved channels. Handle prayer and pastoral information with particular care." },
  { title: "Getting help", text: "If you cannot access a task, notice incorrect information or need help, contact your team leader or an administrator. Thank you for serving faithfully. Welcome to PCG Missions." },
];

type Playback = "idle" | "playing" | "paused" | "finished" | "unavailable";

export function StaffWelcomeAudio({ onComplete }: { onComplete: () => void }) {
  const [playback, setPlayback] = useState<Playback>("idle");
  const [activeChapter, setActiveChapter] = useState(0);
  const [spoken, setSpoken] = useState(false);
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const mountedRef = useRef(true);

  const speakChapter = useCallback((index: number) => {
    if (!("speechSynthesis" in window) || !("SpeechSynthesisUtterance" in window)) {
      setPlayback("unavailable");
      return;
    }
    if (index >= chapters.length) {
      setPlayback("finished");
      utteranceRef.current = null;
      return;
    }
    setActiveChapter(index);
    const utterance = new SpeechSynthesisUtterance(chapters[index].text);
    utterance.lang = "en-GH";
    utterance.rate = 0.94;
    utterance.pitch = 1;
    const voices = window.speechSynthesis.getVoices();
    const voice = voices.find((item) => item.lang.toLowerCase() === "en-gh")
      ?? voices.find((item) => item.lang.toLowerCase().startsWith("en-gb"))
      ?? voices.find((item) => item.lang.toLowerCase().startsWith("en"));
    if (voice) utterance.voice = voice;
    utterance.onend = () => { if (mountedRef.current) speakChapter(index + 1); };
    utterance.onerror = (event) => {
      if (!mountedRef.current || event.error === "canceled" || event.error === "interrupted") return;
      setPlayback("unavailable");
    };
    utteranceRef.current = utterance;
    setPlayback("playing");
    window.speechSynthesis.speak(utterance);
  }, []);

  const play = () => {
    if (!("speechSynthesis" in window)) { setPlayback("unavailable"); return; }
    if (playback === "paused") { window.speechSynthesis.resume(); setPlayback("playing"); return; }
    if (playback === "finished") { window.speechSynthesis.cancel(); setSpoken(true); speakChapter(0); return; }
    if (playback === "idle") { setSpoken(true); speakChapter(0); }
  };
  const pause = () => { if ("speechSynthesis" in window) { window.speechSynthesis.pause(); setPlayback("paused"); } };
  const replay = () => { if ("speechSynthesis" in window) { window.speechSynthesis.cancel(); setSpoken(true); speakChapter(0); } };
  const skip = () => { if ("speechSynthesis" in window) window.speechSynthesis.cancel(); onComplete(); };

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; if ("speechSynthesis" in window) window.speechSynthesis.cancel(); };
  }, []);
  useEffect(() => {
    if (!("speechSynthesis" in window) || !spoken) return;
    const refreshVoices = () => window.speechSynthesis.getVoices();
    window.speechSynthesis.addEventListener?.("voiceschanged", refreshVoices);
    return () => window.speechSynthesis.removeEventListener?.("voiceschanged", refreshVoices);
  }, [spoken]);

  const isPlaying = playback === "playing";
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
              <button className="pcg-welcome-play" type="button" onClick={isPlaying ? pause : play} aria-label={isPlaying ? "Pause welcome narration" : "Play welcome narration"}>
                {isPlaying ? <Pause size={27} fill="currentColor" /> : <Play size={27} fill="currentColor" />}
              </button>
              <p aria-live="polite">{playback === "finished" ? "You're ready to get started" : playback === "paused" ? "Welcome guide paused" : isPlaying ? chapters[activeChapter].title : "A short guide to your ministry workspace"}</p>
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
              {chapters.map((chapter, index) => (
                <li key={chapter.title} className={index === activeChapter && isPlaying ? "is-active" : index < activeChapter || playback === "finished" ? "is-done" : ""}>
                  <span className="pcg-welcome-step" aria-hidden="true">{index < activeChapter || playback === "finished" ? "✓" : index + 1}</span>
                  <span>{chapter.title}</span>
                  {index === activeChapter && isPlaying ? <span className="pcg-welcome-listening">LISTENING</span> : null}
                </li>
              ))}
            </ol>
            <div className="pcg-welcome-audio-note"><Volume2 size={16} /><span>Narration uses your device's built-in English speech voice. Voice quality may vary by device.</span></div>
            {playback === "unavailable" ? <p className="pcg-welcome-fallback" role="status">Audio playback is not available in this browser. You can still read the guide topics above and continue.</p> : null}
            <div className="pcg-welcome-actions">
              <button type="button" className="pcg-welcome-skip" onClick={skip}>Skip for now</button>
              <div className="pcg-welcome-action-group">
                <button type="button" className="pcg-welcome-replay" onClick={replay} aria-label="Replay welcome narration"><RotateCcw size={16} /></button>
                <button type="button" className="pcg-welcome-continue" onClick={onComplete}>Go to dashboard</button>
              </div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
