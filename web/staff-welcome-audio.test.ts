import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const appSource = readFileSync(new URL("./src/App.tsx", import.meta.url), "utf8");
const componentSource = readFileSync(new URL("./src/components/StaffWelcomeAudio.tsx", import.meta.url), "utf8");
const standaloneSource = readFileSync(new URL("./public/staff-welcome-audio/index.html", import.meta.url), "utf8");
const popupStyles = readFileSync(new URL("./src/staff-welcome-audio.css", import.meta.url), "utf8");
const dialogStyles = popupStyles.match(/\.pcg-welcome-dialog\{[^}]*\}/)?.[0] ?? "";

describe("staff welcome audio experience", () => {

  it("keeps the first-login welcome pending until the staff member completes it", () => {
    expect(appSource).toContain('window.localStorage.setItem(pendingKey, "1")');
    expect(appSource).toContain('window.localStorage.getItem(pendingKey) === "1"');
    expect(appSource).toContain('window.localStorage.removeItem(pendingKey)');
    expect(appSource).toContain('await loadStaffSession({ showWelcome: true })');
    expect(appSource).not.toContain("sessionStorage.getItem(pendingKey)");
    expect(appSource).not.toContain("sessionStorage.setItem(pendingKey");
  });

  it("uses clear, staff-focused welcome copy without a redundant second player link", () => {
    expect(componentSource).toContain("You're part of the PCG Missions team.");
    expect(componentSource).toContain("Your responsibilities on the team");
    expect(componentSource).toContain("Protecting personal information");
    expect(componentSource).not.toContain("pcg-welcome-open-player");
  });

  it("centers the dialog with fixed insets without transform-dependent positioning", () => {
    expect(popupStyles).toContain("position:fixed;z-index:1001;inset:12px;margin:auto");
    expect(popupStyles).toContain("height:max-content;max-height:calc(100dvh - 24px);overflow-y:auto");
    expect(popupStyles).toContain("@keyframes pcg-welcome-rise{from{opacity:0}to{opacity:1}}");
    expect(dialogStyles).not.toContain("left:50%;top:50%");
    expect(dialogStyles).not.toContain("translate:-50%");
    expect(dialogStyles).not.toContain("transform:translate(-50%");
    expect(popupStyles).toContain("@media(max-width:520px){.pcg-welcome-dialog{inset:8px;width:calc(100vw - 16px)");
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
