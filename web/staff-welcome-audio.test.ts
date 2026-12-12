import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const componentSource = readFileSync(new URL("./src/components/StaffWelcomeAudio.tsx", import.meta.url), "utf8");
const standaloneSource = readFileSync(new URL("./public/staff-welcome-audio/index.html", import.meta.url), "utf8");
const popupStyles = readFileSync(new URL("./src/staff-welcome-audio.css", import.meta.url), "utf8");
const dialogStyles = popupStyles.match(/\.pcg-welcome-dialog\{[^}]*\}/)?.[0] ?? "";

describe("staff welcome audio experience", () => {
  it("renders the welcome dialog in a viewport-level portal layer on every screen size", () => {
    expect(componentSource).toContain('<div className="pcg-welcome-layer">');
    expect(componentSource).toContain("<Dialog.Portal container={document.body}>");
    expect(popupStyles).toContain(".pcg-welcome-layer{position:fixed;inset:0;z-index:2147483000");
    expect(popupStyles).toContain("display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr);place-items:center");
    expect(popupStyles).toContain(".pcg-welcome-overlay{position:absolute;inset:0;z-index:0");
    expect(popupStyles).toContain(".pcg-welcome-dialog{position:relative;z-index:1;inset:auto;margin:0");
    expect(popupStyles).toContain("max-height:100%;min-height:0;overflow-y:auto");
    expect(popupStyles).toContain("@keyframes pcg-welcome-rise{from{opacity:0}to{opacity:1}}");
    expect(dialogStyles).not.toContain("left:50%;top:50%");
    expect(dialogStyles).not.toContain("translate:-50%");
    expect(dialogStyles).not.toContain("transform:translate(-50%");
    expect(popupStyles).toContain("env(safe-area-inset-bottom)");
    expect(popupStyles).toContain("@media(max-width:520px){.pcg-welcome-dialog{width:100%");
  });

  it("keeps the standalone player focused on essential playback controls", () => {
    expect(standaloneSource).toContain('id="toggle"');
    expect(standaloneSource).toContain('id="seek"');
    expect(standaloneSource).toContain('id="elapsed"');
    expect(standaloneSource).toContain('id="duration"');
    expect(standaloneSource).not.toContain('class="topics"');
    expect(standaloneSource).not.toContain("Headphones are recommended");
    expect(standaloneSource).not.toContain("YOUR FIRST VISIT");
  });

  it("shows a restrained animated waveform only while audio is playing", () => {
    expect(standaloneSource).toContain('class="visualizer"');
    expect(standaloneSource).toContain('id="visualizer"');
    expect(standaloneSource).toContain("visualizer.classList.toggle(\"is-playing\", playing)");
    expect(standaloneSource).toContain("@keyframes voice-beat");
    expect(standaloneSource).toContain("@media(prefers-reduced-motion:reduce)");
    expect(standaloneSource).toContain("length: 56");
    expect(standaloneSource).toContain('class="sound-stage"');
    expect(standaloneSource).toContain('class="sound-orbit"');
    expect(standaloneSource).toContain("@keyframes orbit-turn");
    expect(standaloneSource).toContain("@keyframes halo-breathe");
  });

  it("uses exactly one play-pause icon that changes with playback state", () => {
    expect(standaloneSource).toContain('id="toggle-icon"');
    expect(standaloneSource).toContain("icon.innerHTML = playing ? pauseMarkup : playMarkup");
    expect(standaloneSource).toContain('aria-label", playing ? "Pause welcome message" : "Play welcome message"');
    expect(standaloneSource).not.toContain('id="play-icon"');
    expect(standaloneSource).not.toContain('id="pause-icon"');
  });

  it("does not claim chapter completion from guessed percentages", () => {
    expect(standaloneSource).not.toContain("const marks =");
    expect(standaloneSource).not.toContain('classList.toggle("active"');
    expect(standaloneSource).not.toContain('classList.toggle("done"');
    expect(componentSource).not.toContain("pcg-welcome-step");
  });

  it("provides an accessible label for the standalone seek control", () => {
    expect(standaloneSource).toContain('for="seek"');
    expect(standaloneSource).toContain('id="seek"');
    expect(standaloneSource).toContain("clip:rect(0,0,0,0)");
  });

  it("enforces 1.25x playback after audio metadata loads and when playback starts", () => {
    expect(standaloneSource).toContain("audio.playbackRate = 1.25");
    expect(componentSource).toContain("function applyWelcomePlaybackRate");
    expect(componentSource).toContain("applyWelcomePlaybackRate(audio);");
  });

  it("uses a single primary return action on the standalone player", () => {
    expect(standaloneSource).toContain("Back to PCG Missions");
    expect(standaloneSource).not.toContain("Skip for now");
    expect(standaloneSource).not.toContain("Go to dashboard");
  });

  it("styles the popup's topic list without the removed stepper", () => {
    expect(popupStyles).toContain(".pcg-welcome-topics{");
    expect(popupStyles).not.toContain(".pcg-welcome-chapters");
    expect(popupStyles).not.toContain(".pcg-welcome-skip");
  });
});
