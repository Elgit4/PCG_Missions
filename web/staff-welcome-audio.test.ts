import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const componentSource = readFileSync(new URL("./src/components/StaffWelcomeAudio.tsx", import.meta.url), "utf8");
const standaloneSource = readFileSync(new URL("./public/staff-welcome-audio/index.html", import.meta.url), "utf8");
const popupStyles = readFileSync(new URL("./src/staff-welcome-audio.css", import.meta.url), "utf8");

function extractComponentTopics(source: string) {
  const match = source.match(/const guideTopics = \[([\s\S]*?)\];/);
  if (!match) throw new Error("The staff welcome topic list is missing.");
  return Array.from(match[1].matchAll(/"([^"]+)"/g), (item) => item[1]);
}

function extractStandaloneTopics(source: string) {
  const match = source.match(/<ul class="topics"[\s\S]*?<\/ul>/);
  if (!match) throw new Error("The standalone welcome topic list is missing.");
  return Array.from(
    match[0].matchAll(/<li><span class="topic-dot" aria-hidden="true"><\/span><span>([^<]+)<\/span><\/li>/g),
    (item) => item[1],
  );
}

describe("staff welcome audio experience", () => {
  it("keeps the popup and standalone player topics identical", () => {
    expect(extractStandaloneTopics(standaloneSource)).toEqual(extractComponentTopics(componentSource));
  });

  it("does not claim chapter completion from guessed percentages", () => {
    expect(standaloneSource).not.toContain("const marks =");
    expect(standaloneSource).not.toContain('classList.toggle("active"');
    expect(standaloneSource).not.toContain('classList.toggle("done"');
    expect(componentSource).not.toContain("pcg-welcome-step");
  });

  it("provides a visually hidden accessible label for the standalone seek control", () => {
    expect(standaloneSource).toContain(".visually-hidden{");
    expect(standaloneSource).toContain('for="seek" class="visually-hidden"');
    expect(standaloneSource).toContain('id="seek"');
  });

  it("enforces 1.25x playback after audio metadata loads and when playback starts", () => {
    expect(standaloneSource).toContain("audio.playbackRate = 1.25");
    expect(componentSource).toContain("function applyWelcomePlaybackRate");
    expect(componentSource).toContain("applyWelcomePlaybackRate(audio);");
  });

  it("uses a single primary return action on the standalone player", () => {
    expect(standaloneSource).toContain("Return to PCG Missions");
    expect(standaloneSource).not.toContain("Skip for now");
    expect(standaloneSource).not.toContain("Go to dashboard");
  });

  it("styles the new topic list instead of the removed stepper", () => {
    expect(popupStyles).toContain(".pcg-welcome-topics{");
    expect(popupStyles).not.toContain(".pcg-welcome-chapters");
    expect(popupStyles).not.toContain(".pcg-welcome-skip");
  });
});
