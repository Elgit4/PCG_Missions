import { chromium } from "playwright";
import { readFileSync } from "node:fs";
import { createBrowserAcceptanceD1 } from "./browser_acceptance_d1.mjs";

// Browser acceptance covers the staff workspace and public visitor experience.
const credentialsPath = process.env.PCG_BROWSER_CREDENTIALS_PATH;
const baseUrl = process.env.PCG_BROWSER_BASE_URL || "http://localhost:8788";
const databaseName = process.env.DB_NAME || "pcg-missions-local-acceptance";
const persistTo = process.env.PCG_D1_PERSIST_TO || ".wrangler/acceptance-state";
const wranglerConfig = process.env.PCG_WRANGLER_CONFIG || "wrangler.restore-rehearsal.toml";
const d1Mode = process.env.PCG_D1_MODE || "local";

if (!credentialsPath) {
  throw new Error("Browser acceptance requires its temporary credentials file.");
}

const credentials = JSON.parse(readFileSync(credentialsPath, "utf8"));
if (!credentials.email || !credentials.password || !credentials.userId) {
  throw new Error("The temporary browser credentials file is incomplete.");
}

const d1 = createBrowserAcceptanceD1({
  mode: d1Mode,
  databaseName,
  persistTo,
  wranglerConfig,
});

function assert(condition, message) {
  if (!condition) throw new Error(message);
}


async function evaluateWithNavigationRetry(page, pageFunction, argument = undefined) {
  let lastError;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await page.waitForLoadState("load", { timeout: 10_000 }).catch(() => undefined);
      return await page.evaluate(pageFunction, argument);
    } catch (cause) {
      lastError = cause;
      const message = cause instanceof Error ? cause.message : String(cause);
      const navigationRace = /execution context was destroyed|context.*destroyed|cannot find context/i.test(message);
      if (!navigationRace || attempt === 4) throw cause;
      await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => undefined);
      await page.waitForTimeout(250).catch(() => undefined);
    }
  }
  throw lastError ?? new Error("Page evaluation did not stabilize after navigation retries.");
}

async function waitForStablePageNavigation(page, diagnostics, timeoutMs = 10_000, quietMs = 500) {
  // Browser acceptance deliberately blocks service workers. The local Pages
  // harness is an online UI/API test, not an offline-cache test; allowing the
  // PWA activation handler to navigate the tab makes this test depend on
  // browser-specific service-worker lifecycle timing rather than app behavior.
  await page.waitForLoadState("load", { timeout: timeoutMs });
  const deadline = Date.now() + timeoutMs;
  let lastNavigationCount = diagnostics.navigations.length;
  let stableSince = Date.now();

  while (Date.now() < deadline) {
    const state = await evaluateWithNavigationRetry(page, () => document.readyState)
      .catch(() => "loading");
    const navigationCount = diagnostics.navigations.length;
    if (navigationCount !== lastNavigationCount) {
      lastNavigationCount = navigationCount;
      stableSince = Date.now();
    }
    if (state === "complete" && Date.now() - stableSince >= quietMs) return;
    await page.waitForTimeout(100);
  }

  throw new Error(
    "The Pages document did not settle after its initial navigation. "
    + "Main-frame navigations observed: " + diagnostics.navigations.length,
  );
}

async function assertDarkRootPalette(page) {
  const palette = await evaluateWithNavigationRetry(page, () => {
    const root = document.documentElement;
    const style = getComputedStyle(root);
    return {
      theme: root.dataset.theme,
      page: style.getPropertyValue("--cmi-page").trim(),
      surface: style.getPropertyValue("--cmi-surface").trim(),
      primary: style.getPropertyValue("--cmi-primary").trim(),
      danger: style.getPropertyValue("--cmi-danger").trim(),
      themeColor: document.querySelector('meta[name="theme-color"]')?.content,
    };
  });
  assert(palette.theme === "dark", "The saved dark theme was not applied before the application rendered.");
  assert(palette.page === "#000000", "Dark page canvas token is not OLED black.");
  assert(palette.surface === "#121212", "Dark elevated surface token is not charcoal.");
  assert(palette.primary === "#3B82F6", "Dark primary interaction token is not royal blue.");
  assert(palette.danger === "#EF4444", "Dark danger token is not crimson.");
  assert(palette.themeColor === "#000000", "Browser theme-colour metadata does not follow dark mode.");
}
async function assertBluePrimaryAction(page, selector) {
  const result = await evaluateWithNavigationRetry(page, (targetSelector) => {
    const element = document.querySelector(targetSelector);
    if (!element) return null;
    const style = getComputedStyle(element);
    const icon = element.querySelector("svg");
    return {
      background: style.backgroundColor,
      foreground: style.color,
      iconForeground: icon ? getComputedStyle(icon).color : null,
    };
  }, selector);
  assert(result !== null, "Primary action button did not render.");
  assert(result.background === "rgb(59, 130, 246)", "Primary action is not using the approved blue fill.");
  assert(result.foreground === "rgb(0, 0, 0)", "Primary blue action does not use the accessible black foreground.");
  assert(result.iconForeground === null || result.iconForeground === "rgb(0, 0, 0)", "Primary blue action icon does not use the accessible black foreground.");
}


async function assertStaffLoginPrimaryAction(page) {
  const result = await evaluateWithNavigationRetry(page, () => {
    const element = document.querySelector(".pcg-auth-form button.pcg-auth-submit");
    if (!element) return null;
    const style = getComputedStyle(element);
    return {
      theme: document.documentElement.dataset.theme,
      background: style.backgroundColor,
      foreground: style.color,
    };
  });
  assert(result !== null, "Staff login primary action did not render.");
  // Dark mode follows the approved OLED/royal-blue system; light mode keeps
  // its existing navy/white treatment for contrast.
  const expected = result.theme === "dark"
    ? { background: "rgb(59, 130, 246)", foreground: "rgb(0, 0, 0)" }
    : { background: "rgb(23, 46, 75)", foreground: "rgb(255, 255, 255)" };
  assert(
    result.background === expected.background && result.foreground === expected.foreground,
    "Staff login primary action does not match the approved theme-aware login palette: " + JSON.stringify(result),
  );
}

async function assertMobileOverviewWorkspace(page) {
  // Assert the actual workspace heading, not a duplicate desktop navigation label.
  await page.getByRole("heading", { name: "Overview", exact: true })
    .waitFor({ state: "visible", timeout: 30_000 });

  const mobileNavigation = page.getByRole("navigation", { name: "Primary navigation" });
  await mobileNavigation.waitFor({ state: "visible", timeout: 10_000 });
  const homeButton = mobileNavigation.getByRole("button", { name: "Home", exact: true });
  await homeButton.waitFor({ state: "visible", timeout: 10_000 });
  assert(
    await homeButton.getAttribute("aria-current") === "page",
    "The mobile navigation did not mark Overview as the current page.",
  );
}

async function assertMobileViewportGeometry(page, label) {
  const result = await evaluateWithNavigationRetry(page, () => {
    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden"
        && Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
    };
    const inIntentionalHorizontalScroller = (element) => Boolean(element.closest(
      ".cmi-table-wrap, .cmi-table-scroll, .cmi-directory-table-wrap, "
      + ".cmi-data-table-wrap, .cmi-operations-tabs, .cmi-structure-tabs"
    ));
    const clippedControls = Array.from(document.querySelectorAll(
      "button, a, input, select, textarea, [role='button']"
    )).filter((element) => {
      if (!visible(element) || inIntentionalHorizontalScroller(element)) return false;
      const rect = element.getBoundingClientRect();
      return rect.left < -1 || rect.right > window.innerWidth + 1;
    }).map((element) => {
      const rect = element.getBoundingClientRect();
      return {
        tag: element.tagName,
        text: (element.innerText || element.getAttribute("aria-label") || "").trim().slice(0, 70),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        width: Math.round(rect.width),
      };
    }).slice(0, 20);
    const containers = Array.from(document.querySelectorAll(
      ".cmi-panel, .cmi-task-row, .cmi-followup-task-row, .cmi-structure-person, "
      + ".cmi-notification-panel, .cmi-mobile-more, .visitor-dialog"
    )).filter(visible).filter((element) => !inIntentionalHorizontalScroller(element));
    const clippedContainers = containers.filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left < -1 || rect.right > window.innerWidth + 1 || rect.width > window.innerWidth + 1;
    }).map((element) => ({
      className: typeof element.className === "string" ? element.className : element.tagName,
      left: Math.round(element.getBoundingClientRect().left),
      right: Math.round(element.getBoundingClientRect().right),
      width: Math.round(element.getBoundingClientRect().width),
    })).slice(0, 20);
    const topbarBrand = document.querySelector(".cmi-topbar-brand-row");
    const topbarActions = document.querySelector(".cmi-topbar-actions");
    const actionGroups = Array.from(document.querySelectorAll(".cmi-topbar-action-group")).filter(visible);
    const actionGroupsOverlap = actionGroups.some((first, index) => actionGroups.slice(index + 1).some((second) => {
      const a = first.getBoundingClientRect();
      const b = second.getBoundingClientRect();
      return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    }));
    const visitorBrand = document.querySelector(".visitor-brand");
    const visitorActions = document.querySelector(".visitor-header-actions");
    const overlaps = (first, second) => {
      if (!first || !second || !visible(first) || !visible(second)) return false;
      const a = first.getBoundingClientRect();
      const b = second.getBoundingClientRect();
      const verticalOverlap = a.top < b.bottom && a.bottom > b.top;
      const horizontalOverlap = a.left < b.right && a.right > b.left;
      return verticalOverlap && horizontalOverlap;
    };
    return {
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      clippedControls,
      clippedContainers,
      actionGroupCount: actionGroups.length,
      actionGroupsOverlap,
      headerOverlap: overlaps(topbarBrand, topbarActions) || overlaps(visitorBrand, visitorActions),
    };
  });
  assert(
    result.documentWidth <= result.viewportWidth + 1,
    label + " has document-level horizontal overflow at " + result.viewportWidth + "px.",
  );
  assert(
    result.clippedControls.length === 0,
    label + " has interactive controls outside the viewport at " + result.viewportWidth + "px: "
      + JSON.stringify(result.clippedControls),
  );
  assert(
    result.clippedContainers.length === 0,
    label + " has cards or overlays outside the viewport at " + result.viewportWidth + "px: "
      + JSON.stringify(result.clippedContainers),
  );
  assert(!result.headerOverlap, label + " header brand and actions overlap at " + result.viewportWidth + "px.");
  if (result.actionGroupCount > 0) {
    assert(result.actionGroupCount === 2, label + " staff header does not expose its two action groups.");
    assert(!result.actionGroupsOverlap, label + " staff header action groups overlap.");
  }
}

const browser = await chromium.launch({
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage"],
});

try {
  const context = await browser.newContext({
    viewport: { width: 414, height: 896 },
    deviceScaleFactor: 2,
    serviceWorkers: "block",
  });
  await context.addInitScript(() => {
    // Seed dark mode only when no valid preference exists. This script runs
    // before every document, so unconditional writes would overwrite a later
    // user-selected light theme when the test navigates to /visit.
    try {
      const saved = localStorage.getItem("pcg-missions-theme");
      if (saved !== "dark" && saved !== "light") {
        localStorage.setItem("pcg-missions-theme", "dark");
      }
    } catch { /* Browser storage may be restricted. */ }
  });
  const page = await context.newPage();
  const diagnostics = {
    pageErrors: [],
    consoleErrors: [],
    failedRequests: [],
    httpErrors: [],
    navigations: [],
  };
  page.on("pageerror", (error) => diagnostics.pageErrors.push(error.message));
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) diagnostics.navigations.push(frame.url());
  });
  page.on("console", (message) => {
    if (message.type() === "error") diagnostics.consoleErrors.push(message.text().slice(0, 500));
  });
  page.on("requestfailed", (request) => {
    diagnostics.failedRequests.push({
      path: new URL(request.url()).pathname,
      error: request.failure()?.errorText ?? "unknown",
    });
  });
  page.on("response", (response) => {
    if (response.status() >= 400 && new URL(response.url()).origin === new URL(baseUrl).origin) {
      diagnostics.httpErrors.push({ path: new URL(response.url()).pathname, status: response.status() });
    }
  });

  const initialResponse = await page.goto(baseUrl, { waitUntil: "domcontentloaded" });
  assert(initialResponse?.ok(), "The Pages application did not load successfully.");
  // A fresh production-mode context installs the PWA service worker. Its activate
  // handler claims the page and performs one same-URL navigation so the tab uses
  // a single HTML/asset release. Wait for that navigation to settle before
  // asserting the login controls; otherwise the first locator can attach to the
  // document that the service worker is about to replace.
  await waitForStablePageNavigation(page, diagnostics);

  // Diagnose the actual rendered DOM before a generic locator timeout can hide
  // whether the issue is a React mount failure, a stuck bootstrap loader,
  // an asset/MIME error, or a misrouted local Pages request.
  try {
    // Use the accessible control contract rather than a retired layout class.
    // The login page was redesigned; its semantic label remains stable across layouts.
    await page.getByLabel("Email address", { exact: true }).waitFor({ state: "visible", timeout: 30_000 });
    await page.getByLabel("Password", { exact: true }).waitFor({ state: "visible", timeout: 5_000 });
  } catch (cause) {
    const dom = await evaluateWithNavigationRetry(page, () => ({
      url: location.href,
      title: document.title,
      readyState: document.readyState,
      rootText: document.querySelector("#root")?.innerText?.slice(0, 2_000) ?? null,
      rootHtml: document.querySelector("#root")?.innerHTML?.slice(0, 6_000) ?? null,
      scripts: Array.from(document.scripts).map((script) => ({ src: script.src, type: script.type })),
      stylesheets: Array.from(document.querySelectorAll('link[rel="stylesheet"]')).map((link) => link.href),
      resources: performance.getEntriesByType("resource")
        .map((entry) => ({ name: entry.name, initiatorType: entry.initiatorType, duration: Math.round(entry.duration) }))
        .filter((entry) => entry.name.startsWith(location.origin))
        .slice(-80),
    })).catch((error) => ({
      url: page.url(),
      evaluationError: error instanceof Error ? error.message : String(error),
    }));
    const screenshotPath = process.env.PCG_BROWSER_DIAGNOSTICS_PATH;
    if (screenshotPath) {
      await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => undefined);
    }
    console.error("BROWSER_LOGIN_RENDER_DIAGNOSTICS " + JSON.stringify({ dom, ...diagnostics }));
    throw new Error("The staff sign-in form did not render: " + (cause instanceof Error ? cause.message : String(cause)));
  }

  try {
    await assertDarkRootPalette(page);
  } catch (cause) {
    const dom = await evaluateWithNavigationRetry(page, () => ({
      url: location.href,
      title: document.title,
      readyState: document.readyState,
      rootText: document.querySelector("#root")?.innerText?.slice(0, 2_000) ?? null,
    })).catch((error) => ({ evaluationError: error instanceof Error ? error.message : String(error) }));
    const screenshotPath = process.env.PCG_BROWSER_DIAGNOSTICS_PATH;
    if (screenshotPath) await page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => undefined);
    console.error("BROWSER_THEME_DIAGNOSTICS " + JSON.stringify({ url: page.url(), dom, ...diagnostics }));
    throw cause;
  }
  const loginControlDiagnostics = await evaluateWithNavigationRetry(page, () => ({
    forms: Array.from(document.querySelectorAll("form")).map((form) => ({
      className: form.className,
      text: (form.innerText || "").slice(0, 400),
      submitButtons: Array.from(form.querySelectorAll('button[type="submit"]')).map((button) => ({
        className: button.className,
        text: (button.innerText || "").trim(),
        background: getComputedStyle(button).backgroundColor,
        foreground: getComputedStyle(button).color,
      })),
    })),
    buttons: Array.from(document.querySelectorAll("button")).map((button) => ({
      className: button.className,
      text: (button.innerText || "").trim(),
      type: button.type,
    })).slice(0, 20),
  }));
  console.log("BROWSER_LOGIN_CONTROL_DIAGNOSTICS " + JSON.stringify(loginControlDiagnostics));
  await assertStaffLoginPrimaryAction(page);

  // Inspect the rendered SVG path, not just its source classes, in both themes.
  const loginWordmark = page.locator(".pcg-auth-footer-wordmark");
  const inspectLoginWordmark = () => loginWordmark.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const path = element.querySelector("path");
    const style = getComputedStyle(element);
    return {
      width: bounds.width,
      height: bounds.height,
      display: style.display,
      visibility: style.visibility,
      opacity: style.opacity,
      fill: path ? getComputedStyle(path).fill : "",
      theme: document.documentElement.dataset.theme,
    };
  });
  const darkWordmark = await inspectLoginWordmark();
  assert(
    darkWordmark.theme === "dark" &&
    darkWordmark.width > 0 && darkWordmark.width <= 74 &&
    darkWordmark.height > 0 && darkWordmark.height <= 17 &&
    darkWordmark.display !== "none" && darkWordmark.visibility === "visible" &&
    darkWordmark.opacity === "1" && darkWordmark.fill === "rgb(255, 255, 255)",
    "Dark sign-in wordmark is not visible at the compact size: " + JSON.stringify(darkWordmark),
  );
  await page.getByRole("button", { name: "Switch to light mode" }).click();
  const lightWordmark = await inspectLoginWordmark();
  assert(
    lightWordmark.theme === "light" &&
    lightWordmark.width > 0 && lightWordmark.width <= 74 &&
    lightWordmark.height > 0 && lightWordmark.height <= 17 &&
    lightWordmark.display !== "none" && lightWordmark.visibility === "visible" &&
    lightWordmark.opacity === "1" && lightWordmark.fill === "rgb(255, 255, 255)",
    "Light sign-in wordmark is missing, washed out or oversized: " + JSON.stringify(lightWordmark),
  );
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  console.log("BROWSER_ELTECH_LOGIN_WORDMARK_DIAGNOSTICS " + JSON.stringify({ darkWordmark, lightWordmark }));

  const signInResponsePromise = page.waitForResponse(
    (response) => response.url().includes("/api/auth/sign-in/email") && response.request().method() === "POST",
    { timeout: 30_000 },
  );
  const staffSessionResponsePromise = page.waitForResponse(
    (response) => response.url().includes("/api/v1/me") && response.status() === 200,
    { timeout: 30_000 },
  );

  await page.getByLabel("Email address", { exact: true }).fill(credentials.email);
  await page.getByLabel("Password", { exact: true }).fill(credentials.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();

  const [signInResponse, staffSessionResponse] = await Promise.all([
    signInResponsePromise,
    staffSessionResponsePromise,
  ]);
  assert(signInResponse.status() === 200, "The browser sign-in request did not succeed.");
  assert(staffSessionResponse.status() === 200, "The browser could not load the authenticated staff session.");

  // First entry into the authenticated workspace gets one focused install
  // introduction. Skipping it leaves only the compact 44px toolbar icon.
  await page.locator(".pcg-pwa-install-panel-welcome").waitFor({ state: "visible", timeout: 5_000 });
  await page.getByRole("heading", { name: "Take PCG Missions with you.", exact: true }).waitFor({ state: "visible" });
  await page.getByRole("button", { name: "Not now", exact: true }).click();
  await page.locator(".pcg-pwa-install-panel").waitFor({ state: "detached", timeout: 5_000 });
  const compactInstallButton = page.getByRole("button", { name: "Install PCG Missions", exact: true });
  await compactInstallButton.waitFor({ state: "visible", timeout: 5_000 });
  const compactInstallBounds = await compactInstallButton.boundingBox();
  assert(
    compactInstallBounds !== null &&
    Math.abs(compactInstallBounds.width - 44) <= 1 &&
    Math.abs(compactInstallBounds.height - 44) <= 1,
    "The dismissed install prompt did not collapse to a compact 44px toolbar icon: " + JSON.stringify(compactInstallBounds),
  );


  // Reproduce the first-login welcome flow on the authenticated synthetic
  // Admin/Pastor profile. The dialog must be portalled above the entire
  // workspace tree and remain fully inside desktop and compact phone viewports.
  const staffSessionPayload = await staffSessionResponse.json();
  const welcomeProfileId = staffSessionPayload?.data?.staff?.id;
  assert(typeof welcomeProfileId === "string" && welcomeProfileId.length > 0,
    "The authenticated session did not expose its staff profile for welcome acceptance.");
  await page.evaluate((profileId) => {
    sessionStorage.setItem("pcg-missions:staff-welcome-pending:" + profileId, "1");
    localStorage.removeItem("pcg-missions:staff-welcome:v1:" + profileId);
  }, welcomeProfileId);
  await page.reload({ waitUntil: "domcontentloaded" });
  const welcomeLayer = page.locator(".pcg-welcome-layer");
  const welcomeDialog = page.locator(".pcg-welcome-dialog");
  await welcomeLayer.waitFor({ state: "visible", timeout: 15_000 });
  await page.getByRole("heading", { name: /^Welcome,/ }).waitFor({ state: "visible", timeout: 5_000 });

  for (const viewport of [
    { width: 320, height: 640, label: "320x640 phone" },
    { width: 375, height: 667, label: "375x667 phone" },
    { width: 390, height: 844, label: "390x844 phone" },
    { width: 414, height: 896, label: "414x896 phone" },
    { width: 1440, height: 900, label: "desktop" },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const geometry = await page.evaluate(() => {
      const layer = document.querySelector(".pcg-welcome-layer");
      const overlay = document.querySelector(".pcg-welcome-overlay");
      const dialog = document.querySelector(".pcg-welcome-dialog");
      if (!(layer instanceof HTMLElement) || !(overlay instanceof HTMLElement) ||
          !(dialog instanceof HTMLElement)) return null;
      const layerRect = layer.getBoundingClientRect();
      const overlayRect = overlay.getBoundingClientRect();
      const dialogRect = dialog.getBoundingClientRect();
      const layerStyle = getComputedStyle(layer);
      return {
        mounted: document.body.contains(layer),
        insideAppRoot: Boolean(document.getElementById("root")?.contains(layer)),
        position: layerStyle.position,
        zIndex: Number(layerStyle.zIndex),
        layer: { left: layerRect.left, top: layerRect.top, right: layerRect.right, bottom: layerRect.bottom },
        overlay: { left: overlayRect.left, top: overlayRect.top, right: overlayRect.right, bottom: overlayRect.bottom },
        dialog: { left: dialogRect.left, top: dialogRect.top, right: dialogRect.right, bottom: dialogRect.bottom, width: dialogRect.width, height: dialogRect.height },
        viewport: { width: window.innerWidth, height: window.innerHeight },
        dialogOverflowY: getComputedStyle(dialog).overflowY,
      };
    });
    assert(geometry !== null && geometry.mounted && !geometry.insideAppRoot &&
      geometry.position === "fixed" && geometry.zIndex >= 2147483000,
    "The first-login welcome dialog is not mounted in the top-level viewport portal at " + viewport.label + ": " + JSON.stringify(geometry));
    assert(
      geometry.overlay.left <= 0 && geometry.overlay.top <= 0 &&
      geometry.overlay.right >= geometry.viewport.width && geometry.overlay.bottom >= geometry.viewport.height,
      "The welcome backdrop does not cover the full viewport at " + viewport.label + ": " + JSON.stringify(geometry),
    );
    assert(
      geometry.dialog.width > 0 && geometry.dialog.height > 0 &&
      geometry.dialog.left >= -1 && geometry.dialog.top >= -1 &&
      geometry.dialog.right <= geometry.viewport.width + 1 &&
      geometry.dialog.bottom <= geometry.viewport.height + 1,
      "The welcome dialog is clipped or outside the viewport at " + viewport.label + ": " + JSON.stringify(geometry),
    );
  }

  await page.getByRole("button", { name: "Go to dashboard", exact: true }).click();
  await welcomeLayer.waitFor({ state: "detached", timeout: 5_000 });
  const welcomeCompletion = await page.evaluate((profileId) => ({
    seen: localStorage.getItem("pcg-missions:staff-welcome:v1:" + profileId),
    pending: sessionStorage.getItem("pcg-missions:staff-welcome-pending:" + profileId),
  }), welcomeProfileId);
  assert(welcomeCompletion.seen === "1" && welcomeCompletion.pending === null,
    "Completing the first-login welcome dialog did not persist the per-staff completion state.");
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForLoadState("load", { timeout: 10_000 }).catch(() => undefined);
  await page.waitForTimeout(500);
  assert(await page.locator(".pcg-welcome-layer").count() === 0,
    "The first-login welcome dialog reappeared after the same staff member completed it.");
  console.log("BROWSER_STAFF_WELCOME_DIALOG_VIEWPORT_VISIBILITY_PASSED");

  // The preceding viewport loop ends at desktop width. Restore a phone viewport
  // before asserting the mobile-only navigation; otherwise this tests the desktop
  // layout and fails even when the mobile navigation is correct.
  await page.setViewportSize({ width: 414, height: 896 });
  // At mobile width, the desktop sidebar sign-out control is intentionally hidden.
  // Verify the rendered Overview heading and active mobile Home navigation item.
  await assertMobileOverviewWorkspace(page);
  await assertDarkRootPalette(page);
  const mobileNavigationSurface = await page.getByRole("navigation", { name: "Primary navigation" })
    .evaluate((element) => getComputedStyle(element).backgroundColor);
  assert(mobileNavigationSurface === "rgb(18, 18, 18)", "Mobile navigation is not using the shared charcoal surface.");

  // Cover common compact phone widths; scrollWidth alone is insufficient because
  // overflow-x:hidden/clip can conceal descendants that still render outside cards.
  for (const width of [320, 360, 375, 390, 414]) {
    await page.setViewportSize({ width, height: 780 });
    await assertMobileOverviewWorkspace(page);
    await assertMobileViewportGeometry(page, "Authenticated staff workspace");
    const moreButton = page.getByRole("navigation", { name: "Primary navigation" })
      .getByRole("button", { name: "More", exact: true });
    await moreButton.click();
    await page.locator("#cmi-mobile-more-list").waitFor({ state: "visible", timeout: 5_000 });
    await assertMobileViewportGeometry(page, "Mobile More menu");
    const moreAlignment = await page.locator("#cmi-mobile-more-list").evaluate((element) => {
      const menu = element.getBoundingClientRect();
      const navigation = element.parentElement.getBoundingClientRect();
      return {
        menuCenter: menu.left + menu.width / 2,
        navigationCenter: navigation.left + navigation.width / 2,
      };
    });
    assert(
      Math.abs(moreAlignment.menuCenter - moreAlignment.navigationCenter) <= 2,
      "The mobile More menu is not horizontally centred in the navigation rail.",
    );
    await moreButton.click();

    if (width === 320) {
      const installButton = page.getByRole("button", { name: "Install PCG Missions", exact: true });
      if (await installButton.count()) {
        const installBounds = await installButton.boundingBox();
        assert(
          installBounds !== null && Math.abs(installBounds.width - 44) <= 1 && Math.abs(installBounds.height - 44) <= 1,
          "The compact install action distorts the mobile top bar.",
        );
      }

      const notificationButton = page.getByRole("button", { name: /^Notifications/ });
      if (await notificationButton.count()) {
        await notificationButton.click();
        await page.locator(".cmi-notification-panel").waitFor({ state: "visible", timeout: 5_000 });
        await assertMobileViewportGeometry(page, "Notification panel");
        const closeNotifications = page.locator(".cmi-notification-panel")
          .getByRole("button", { name: "Close notifications", exact: true });
        await closeNotifications.click();
        await page.locator(".cmi-notification-panel").waitFor({ state: "hidden", timeout: 5_000 });
      }
    }
  }
  await page.setViewportSize({ width: 414, height: 896 });

  // Exercise every navigation destination this test account is authorised to see.
  // Layout checks do not depend on whether each page currently has records.
  await page.setViewportSize({ width: 360, height: 780 });
  const mobileNav = page.getByRole("navigation", { name: "Primary navigation" });
  const homeButton = mobileNav.getByRole("button", { name: "Home", exact: true });
  const primaryRoutes = [
    ["People", "Contacts"],
    ["Tasks", "Follow-up tasks"],
    ["Events", "Events"],
  ];
  for (const [navigationLabel, heading] of primaryRoutes) {
    const destination = mobileNav.getByRole("button", { name: navigationLabel, exact: true });
    if (await destination.count() === 0) continue;
    await destination.click();
    // Non-Overview pages intentionally no longer duplicate their title in the
    // global top bar. Verify the active mobile route instead of waiting for
    // the retired heading element.
    await page.waitForFunction((label) => {
      const navigation = document.querySelector('nav[aria-label="Primary navigation"]');
      const button = Array.from(navigation?.querySelectorAll("button") ?? [])
        .find((item) => item.textContent?.trim() === label);
      return button?.getAttribute("aria-current") === "page" || button?.classList.contains("active");
    }, navigationLabel, { timeout: 15_000 });
    const skeleton = page.locator(".cmi-loading-skeleton");
    if (await skeleton.count()) await skeleton.waitFor({ state: "detached", timeout: 20_000 });
    await assertMobileViewportGeometry(page, heading + " workspace");
    if (navigationLabel === "People") {
      const firstContact = page.locator(".cmi-contact-open").first();
      if (await firstContact.count()) {
        await firstContact.click();
        const contactDialog = page.locator(".cmi-detail-dialog");
        await contactDialog.waitFor({ state: "visible", timeout: 10_000 });
        const contactAlignment = await contactDialog.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return { left: rect.left, right: rect.right, center: rect.left + rect.width / 2, viewport: window.innerWidth };
        });
        assert(contactAlignment.left >= 0 && contactAlignment.right <= contactAlignment.viewport + 1,
          "The contact record dialog extends beyond the phone viewport.");
        assert(Math.abs(contactAlignment.center - contactAlignment.viewport / 2) <= 2,
          "The contact record dialog is not centred on the phone viewport.");
        await contactDialog.getByRole("button", { name: "Close contact details", exact: true }).click();
        await contactDialog.waitFor({ state: "hidden", timeout: 5_000 });
      }
    }
    await homeButton.click();
    await page.getByRole("heading", { name: "Overview", exact: true }).waitFor({ state: "visible", timeout: 15_000 });
  }

  const moreRoutes = [
    ["Teams", "Teams"],
    ["Prayer requests", "Prayer"],
    ["Staff", "Staff"],
    ["Access requests", "Access requests"],
    ["SMS sandbox", "SMS sandbox"],
    ["SMS", "SMS"],
  ];
  for (const [navigationLabel, heading] of moreRoutes) {
    const moreButton = mobileNav.getByRole("button", { name: "More", exact: true });
    await moreButton.click();
    await page.locator("#cmi-mobile-more-list").waitFor({ state: "visible", timeout: 5_000 });
    const destination = page.locator("#cmi-mobile-more-list").getByRole("button", { name: navigationLabel, exact: true });
    if (await destination.count() === 0) {
      await moreButton.click();
      continue;
    }
    await destination.click();
    // Workspace titles are intentionally not duplicated in the top bar.
    // Confirm navigation state, then wait for the destination content to settle.
    await page.waitForFunction((label) => {
      const navigation = document.querySelector('nav[aria-label="Primary navigation"]');
      const moreList = document.querySelector("#cmi-mobile-more-list");
      const buttons = [
        ...Array.from(navigation?.querySelectorAll("button") ?? []),
        ...Array.from(moreList?.querySelectorAll("button") ?? []),
      ];
      const button = buttons.find((item) => item.textContent?.trim() === label);
      return button?.getAttribute("aria-current") === "page" || button?.classList.contains("active");
    }, navigationLabel, { timeout: 15_000 });
    const skeleton = page.locator(".cmi-loading-skeleton");
    if (await skeleton.count()) await skeleton.waitFor({ state: "detached", timeout: 20_000 });
    await assertMobileViewportGeometry(page, heading + " workspace");
    if (navigationLabel === "SMS") {
      const unavailable = page.locator(".cmi-sms-unavailable");
      await unavailable.waitFor({ state: "visible", timeout: 5_000 });
      assert(await unavailable.getByText("Not available now", { exact: true }).count() === 1,
        "The live SMS workspace does not clearly display its unavailable status.");
      assert(await unavailable.getByRole("button", { name: /Send SMS/i }).count() === 0,
        "A live SMS send action is exposed while SMS is unavailable.");
    }
    await homeButton.click();
    await page.getByRole("heading", { name: "Overview", exact: true }).waitFor({ state: "visible", timeout: 15_000 });
  }
  await assertMobileViewportGeometry(page, "Overview after workspace navigation");
  await page.setViewportSize({ width: 414, height: 896 });

  // Exercise the actual Pages -> Worker -> Durable Object WebSocket path.
  // This runs against the disposable local D1/DO fixture created by the CI job.
  const chatNavigationButton = mobileNav.getByRole("button", { name: "Chat", exact: true });
  assert(await chatNavigationButton.count() === 1, "The authenticated staff account does not have the Chat navigation item.");
  await chatNavigationButton.click();
  await page.locator(".cmi-chat-workspace").waitFor({ state: "visible", timeout: 20_000 });
  await page.locator(".cmi-chat-staff-list").waitFor({ state: "visible", timeout: 15_000 });
  assert(await page.locator('.cmi-chat-sidebar-tabs [role="tab"][aria-selected="true"]').filter({ hasText: "Staff" }).count() === 1,
    "Opening Chat did not land on the Staff directory tab.");
  assert(await page.locator(".cmi-chat-conversation.is-active").count() === 0,
    "Opening Chat unexpectedly selected an existing conversation.");
  assert(await page.locator(".cmi-chat-composer").count() === 0,
    "Opening Chat unexpectedly opened a message composer before a staff member was selected.");

  // The staff directory must be the usable mobile landing view. The thread is
  // only opened after a staff member chooses a direct conversation.
  await assertMobileViewportGeometry(page, "Chat staff directory landing");
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.locator(".cmi-chat-sidebar").waitFor({ state: "visible", timeout: 10_000 });

  const browserStaffRows = await d1(
    `SELECT sp.id,
      (SELECT sra.branch_id FROM staff_role_assignment sra
       JOIN role r ON r.id=sra.role_id AND r.is_active=1
       WHERE sra.staff_profile_id=sp.id AND sra.revoked_at IS NULL
         AND sra.starts_at<=? AND (sra.ends_at IS NULL OR sra.ends_at>?)
       ORDER BY sra.starts_at DESC, sra.branch_id LIMIT 1) AS branch_id
     FROM staff_profile sp WHERE sp.auth_user_id=? AND sp.account_status='active' LIMIT 1`,
    [new Date().toISOString(), new Date().toISOString(), credentials.userId],
  );
  assert(browserStaffRows[0]?.id && browserStaffRows[0]?.branch_id,
    "The authenticated browser staff profile or active branch was not found in isolated D1.");
  assert(credentials.secondStaff?.email && credentials.secondStaff?.password && credentials.secondStaff?.userId,
    "The second synthetic staff identity is missing from the temporary browser credentials.");
  const workerProfileRows = await d1(
    "SELECT id FROM staff_profile WHERE auth_user_id=? AND account_status='active' LIMIT 1",
    [credentials.secondStaff.userId],
  );
  assert(workerProfileRows[0]?.id, "The second browser staff profile was not found in isolated D1.");
  const browserConversation = await page.evaluate(async ({ targetProfileId, branchId }) => {
    // Raw fetch bypasses CmiApiClient, so it must carry the same explicit
    // branch context header as every normal staff API request.
    const response = await fetch("/api/v1/chat/conversations", {
      credentials: "include",
      headers: { "X-Branch-Id": branchId },
    });
    if (!response.ok) throw new Error("Could not list authenticated KV chat conversations: " + response.status);
    const payload = await response.json();
    return (payload.data ?? []).find((item) =>
      item.conversation_type === "direct" &&
      Array.isArray(item.participant_profile_ids) &&
      item.participant_profile_ids.includes(targetProfileId)) ?? null;
  }, { targetProfileId: workerProfileRows[0].id, branchId: browserStaffRows[0].branch_id });
  const browserConversationId = browserConversation?.id;
  assert(browserConversationId, "Authenticated Chat acceptance did not leave the expected admin/worker direct conversation.");
  const chatsTab = page.locator('.cmi-chat-sidebar-tabs [role="tab"]').filter({ hasText: "Chats" });
  await chatsTab.waitFor({ state: "visible", timeout: 10_000 });
  await chatsTab.click();
  const adminDirectConversation = page.locator('.cmi-chat-conversation[data-conversation-id="' + browserConversationId + '"]');
  await adminDirectConversation.waitFor({ state: "visible", timeout: 15_000 });
  const directConversationSocketPromise = page.waitForEvent("websocket", { timeout: 30_000 });
  await adminDirectConversation.click();
  const directConversationSocket = await directConversationSocketPromise;
  const directConversationSocketPath = new URL(directConversationSocket.url()).pathname;
  assert(directConversationSocketPath === "/api/v1/chat/socket",
    "The admin browser did not open a same-origin WebSocket for the selected direct conversation: " + directConversationSocketPath);
  await page.locator(".cmi-chat-connection.is-connected").waitFor({ state: "visible", timeout: 20_000 });
  assert(await page.locator(".cmi-chat-conversation.is-active").getAttribute("data-conversation-id") === browserConversationId,
    "The admin browser did not select the expected admin/worker direct conversation.");
  const browserChatMessage = "PCG Chat Pages WebSocket browser acceptance " + Date.now();
  const browserSendResponsePromise = page.waitForResponse((response) =>
    response.url().includes("/api/v1/chat/conversations/" + encodeURIComponent(browserConversationId) + "/messages") &&
    response.request().method() === "POST", { timeout: 15_000 });
  await page.getByLabel("Write a message", { exact: true }).fill(browserChatMessage);
  const sendButton = page.getByRole("button", { name: "Send", exact: true });
  await sendButton.waitFor({ state: "visible", timeout: 5_000 });
  await sendButton.waitFor({ state: "attached", timeout: 5_000 });
  await page.waitForFunction(() => {
    const button = Array.from(document.querySelectorAll(".cmi-chat-composer button"))
      .find((item) => item.textContent?.trim() === "Send");
    return Boolean(button && !button.disabled);
  }, undefined, { timeout: 5_000 });
  await sendButton.click();
  const browserSendResponse = await browserSendResponsePromise;
  const browserSendPayload = await browserSendResponse.json().catch(() => null);
  console.log("BROWSER_CHAT_SEND_DIAGNOSTICS " + JSON.stringify({
    status: browserSendResponse.status(),
    hasMessage: browserSendPayload?.data?.body === browserChatMessage,
    messageIdPresent: typeof browserSendPayload?.data?.id === "string",
    delivery: browserSendPayload?.delivery ?? null,
  }));
  assert([200, 201].includes(browserSendResponse.status()) &&
    browserSendPayload?.data?.body === browserChatMessage &&
    typeof browserSendPayload?.data?.id === "string",
    "The browser Chat composer did not receive a successful canonical message-write response.");
  await page.locator(".cmi-chat-bubble p").filter({ hasText: browserChatMessage })
    .waitFor({ state: "visible", timeout: 15_000 });
  const persistedBrowserChatMessage = await page.evaluate(async ({ conversationId, message, branchId }) => {
    const response = await fetch("/api/v1/chat/conversations/" + encodeURIComponent(conversationId) + "/messages", {
      credentials: "include",
      headers: { "X-Branch-Id": branchId },
    });
    if (!response.ok) throw new Error("KV chat history could not be reloaded: " + response.status);
    const payload = await response.json();
    const matches = (payload.data ?? []).filter((item) => item.body === message);
    return { count: matches.length, ids: matches.map((item) => item.id) };
  }, { conversationId: browserConversationId, message: browserChatMessage, branchId: browserStaffRows[0].branch_id });
  console.log("BROWSER_CHAT_HISTORY_DIAGNOSTICS " + JSON.stringify(persistedBrowserChatMessage));
  assert(Number(persistedBrowserChatMessage.count) === 1 &&
    persistedBrowserChatMessage.ids[0] === browserSendPayload.data.id,
    "The browser-sent Chat message was not committed exactly once to KV-backed conversation history.");
  // Verify true two-person delivery over two independently authenticated browser sessions.
  // Both browsers must select the same direct conversation identified from isolated D1.
  const workerContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: "block" });
  const workerPage = await workerContext.newPage();
  try {
    const workerLoginResponsePromise = workerPage.waitForResponse(
      (response) => response.url().includes("/api/auth/sign-in/email") &&
        response.request().method() === "POST" && response.status() === 200,
      { timeout: 30_000 },
    );
    const workerSessionResponsePromise = workerPage.waitForResponse(
      (response) => response.url().includes("/api/v1/me") && response.status() === 200,
      { timeout: 30_000 },
    );
    await workerPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await workerPage.getByLabel("Email address", { exact: true }).waitFor({ state: "visible", timeout: 20_000 });
    await workerPage.getByLabel("Email address", { exact: true }).fill(credentials.secondStaff.email);
    await workerPage.getByLabel("Password", { exact: true }).fill(credentials.secondStaff.password);
    await workerPage.getByRole("button", { name: "Sign in", exact: true }).click();
    await Promise.all([workerLoginResponsePromise, workerSessionResponsePromise]);

    // The worker browser uses desktop width, so navigate through the desktop
    // Communication section rather than the mobile-only bottom navigation.
    const workerNav = workerPage.getByRole("navigation", { name: "communication navigation" });
    const workerChatButton = workerNav.getByRole("button", { name: "PCG Chat", exact: true });
    await workerChatButton.waitFor({ state: "visible", timeout: 15_000 });
    await workerChatButton.click();
    await workerPage.locator(".cmi-chat-workspace").waitFor({ state: "visible", timeout: 20_000 });
    await workerPage.locator(".cmi-chat-staff-list").waitFor({ state: "visible", timeout: 15_000 });
    assert(await workerPage.locator('.cmi-chat-sidebar-tabs [role="tab"][aria-selected="true"]').filter({ hasText: "Staff" }).count() === 1,
      "The second staff browser did not open on the Staff directory.");
    const workerChatsTab = workerPage.locator('.cmi-chat-sidebar-tabs [role="tab"]').filter({ hasText: "Chats" });
    await workerChatsTab.waitFor({ state: "visible", timeout: 10_000 });
    await workerChatsTab.click();

    const workerConversation = workerPage.locator(".cmi-chat-conversation")
      .filter({ hasText: "PCG QA admin" }).first();
    await workerConversation.waitFor({ state: "visible", timeout: 15_000 });
    const workerSocketPromise = workerPage.waitForEvent("websocket", { timeout: 30_000 });
    await workerConversation.click();
    const workerSocket = await workerSocketPromise;
    assert(new URL(workerSocket.url()).pathname === "/api/v1/chat/socket",
      "The second staff browser did not connect through the same-origin Pages gateway.");
    await workerPage.locator(".cmi-chat-connection.is-connected").waitFor({ state: "visible", timeout: 20_000 });
    assert(await workerPage.locator(".cmi-chat-conversation.is-active").getAttribute("data-conversation-id") === browserConversationId,
      "The worker browser did not select the same admin/worker direct conversation as the admin browser.");
    await workerPage.locator(".cmi-chat-thread").waitFor({ state: "visible", timeout: 10_000 });
    await workerPage.locator(".cmi-chat-composer textarea").waitFor({ state: "visible", timeout: 10_000 });
    await workerPage.locator(".cmi-chat-connection.is-connected").waitFor({ state: "visible", timeout: 20_000 });

    const adminToWorker = "PCG Chat live delivery admin to worker " + Date.now();
    const adminSendPromise = page.waitForResponse((response) =>
      response.url().includes("/api/v1/chat/conversations/" + encodeURIComponent(browserConversationId) + "/messages") &&
      response.request().method() === "POST", { timeout: 15_000 });
    await page.getByLabel("Write a message", { exact: true }).fill(adminToWorker);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    const adminSendResponse = await adminSendPromise;
    const adminSendPayload = await adminSendResponse.json();
    assert([200, 201].includes(adminSendResponse.status()) && typeof adminSendPayload?.data?.id === "string",
      "Admin-to-worker Chat message was not committed before notification verification.");
    await workerPage.locator(".cmi-chat-bubble").getByText(adminToWorker, { exact: true }).waitFor({ state: "visible", timeout: 15_000 });
    const workerInboxNotification = await d1(
      "SELECT id,title,body FROM staff_notification WHERE recipient_user_id=? AND idempotency_key=?",
      [credentials.secondStaff.userId, "chat-message:" + adminSendPayload.data.id + ":" + credentials.secondStaff.userId],
    );
    assert(workerInboxNotification.length === 1 && workerInboxNotification[0].title === "New chat message" &&
      workerInboxNotification[0].body.includes("PCG Chat"),
      "An incoming Chat message did not create exactly one recipient inbox notification for the other staff member.");
    const adminSelfNotification = await d1(
      "SELECT id FROM staff_notification WHERE recipient_user_id=? AND idempotency_key=?",
      [credentials.userId, "chat-message:" + adminSendPayload.data.id + ":" + credentials.userId],
    );
    assert(adminSelfNotification.length === 0, "Chat notified the sender about their own message.");

    const workerToAdmin = "PCG Chat live delivery worker to admin " + Date.now();
    const workerSendPromise = workerPage.waitForResponse((response) =>
      response.url().includes("/api/v1/chat/conversations/" + encodeURIComponent(browserConversationId) + "/messages") &&
      response.request().method() === "POST", { timeout: 15_000 });
    await workerPage.getByLabel("Write a message", { exact: true }).fill(workerToAdmin);
    await workerPage.getByRole("button", { name: "Send", exact: true }).click();
    const workerSendResponse = await workerSendPromise;
    const workerSendPayload = await workerSendResponse.json();
    assert([200, 201].includes(workerSendResponse.status()) && typeof workerSendPayload?.data?.id === "string",
      "Worker-to-admin Chat message was not committed before notification verification.");
    await page.locator(".cmi-chat-bubble").getByText(workerToAdmin, { exact: true }).waitFor({ state: "visible", timeout: 15_000 });
 
    // Verify phone-sized Chat layout and contextual message actions using the
    // existing merged coordinator-sequence and long-press implementation.
    const originalViewport = page.viewportSize();
    await page.setViewportSize({ width: 390, height: 844 });
    const mobileOverflow = await page.evaluate(() => ({
      client: document.documentElement.clientWidth,
      scroll: document.documentElement.scrollWidth,
    }));
    assert(mobileOverflow.scroll <= mobileOverflow.client + 1,
      "The Chat thread introduced horizontal page overflow at a 390px mobile viewport.");

    const receivedMessageRow = page.locator(
      '.cmi-chat-message-row[data-message-id="' + workerSendPayload.data.id + '"]',
    );
    await receivedMessageRow.waitFor({ state: "visible", timeout: 10_000 });
    assert(await receivedMessageRow.locator(".cmi-chat-message-actions").count() === 0,
      "Received-message actions were visible before a long-press.");
    await receivedMessageRow.evaluate((row) => {
      const rect = row.getBoundingClientRect();
      row.dispatchEvent(new PointerEvent("pointerdown", {
        bubbles: true, cancelable: true, pointerType: "touch", pointerId: 71,
        isPrimary: true, clientX: rect.left + 12, clientY: rect.top + 12,
      }));
    });
    await page.waitForTimeout(600);
    await receivedMessageRow.evaluate((row) => {
      const rect = row.getBoundingClientRect();
      row.dispatchEvent(new PointerEvent("pointerup", {
        bubbles: true, cancelable: true, pointerType: "touch", pointerId: 71,
        isPrimary: true, clientX: rect.left + 12, clientY: rect.top + 12,
      }));
    });
    await receivedMessageRow.locator(".cmi-chat-message-actions").waitFor({ state: "visible", timeout: 5_000 });
    await receivedMessageRow.locator(".cmi-chat-bubble p").click();
    await receivedMessageRow.locator(".cmi-chat-message-actions").waitFor({ state: "visible", timeout: 5_000 });
    assert(await page.locator(".cmi-chat-message-actions").count() === 1,
      "The long-press toolbar was duplicated instead of being scoped to the selected message.");
    await receivedMessageRow.getByRole("button", { name: "More message actions" }).click();
    await receivedMessageRow.locator(".cmi-chat-message-menu").waitFor({ state: "visible", timeout: 5_000 });
    assert(await receivedMessageRow.getByRole("button", { name: "Edit message", exact: true }).count() === 0 &&
      await receivedMessageRow.getByRole("button", { name: "Delete message", exact: true }).count() === 0,
      "A staff member was offered edit/delete controls for someone else's message.");

    const sentMessageRow = page.locator(
      '.cmi-chat-message-row[data-message-id="' + adminSendPayload.data.id + '"]',
    );
    await sentMessageRow.waitFor({ state: "visible", timeout: 10_000 });
    await sentMessageRow.focus();
    await sentMessageRow.press("Shift+F10");
    await sentMessageRow.locator(".cmi-chat-message-actions").waitFor({ state: "visible", timeout: 5_000 });
    assert(await page.locator(".cmi-chat-message-actions").count() === 1,
      "Keyboard context-menu activation did not move the actions toolbar to the sender's own message.");
    await sentMessageRow.getByRole("button", { name: "More message actions" }).click();
    await sentMessageRow.locator(".cmi-chat-message-menu").waitFor({ state: "visible", timeout: 5_000 });
    await sentMessageRow.getByRole("button", { name: "Edit message", exact: true }).waitFor({ state: "visible" });
    await sentMessageRow.getByRole("button", { name: "Delete message", exact: true }).waitFor({ state: "visible" });
    assert(await receivedMessageRow.getByRole("button", { name: "Edit message", exact: true }).count() === 0 &&
      await receivedMessageRow.getByRole("button", { name: "Delete message", exact: true }).count() === 0,
      "Author-only controls leaked to the received message.");
    if (originalViewport) await page.setViewportSize(originalViewport);
    console.log("BROWSER_CHAT_LONG_PRESS_AND_KEYBOARD_MESSAGE_ACTIONS_PASSED");

    const adminInboxNotification = await d1(
      "SELECT id,title,body FROM staff_notification WHERE recipient_user_id=? AND idempotency_key=?",
      [credentials.userId, "chat-message:" + workerSendPayload.data.id + ":" + credentials.userId],
    );
    assert(adminInboxNotification.length === 1 && adminInboxNotification[0].title === "New chat message" &&
      adminInboxNotification[0].body.includes("PCG Chat"),
      "An incoming Chat message did not create exactly one recipient inbox notification for the other staff member.");
    const workerSelfNotification = await d1(
      "SELECT id FROM staff_notification WHERE recipient_user_id=? AND idempotency_key=?",
      [credentials.secondStaff.userId, "chat-message:" + workerSendPayload.data.id + ":" + credentials.secondStaff.userId],
    );
    assert(workerSelfNotification.length === 0, "Chat notified the sender about their own message.");
    console.log("BROWSER_PCG_CHAT_RECIPIENT_NOTIFICATIONS_AND_SENDER_EXCLUSION_PASSED");

    const persistedTwoWayMessages = await workerPage.evaluate(async ({ conversationId, branchId, expectedBodies }) => {
      const response = await fetch("/api/v1/chat/conversations/" + encodeURIComponent(conversationId) + "/messages", {
        credentials: "include",
        headers: { "X-Branch-Id": branchId },
      });
      if (!response.ok) throw new Error("Second staff session could not reload KV chat history: " + response.status);
      const payload = await response.json();
      return expectedBodies.map((body) => (payload.data ?? []).filter((item) => item.body === body).length);
    }, {
      conversationId: browserConversationId,
      branchId: browserStaffRows[0].branch_id,
      expectedBodies: [adminToWorker, workerToAdmin],
    });
    assert(persistedTwoWayMessages.every((count) => count === 1),
      "Two-staff messages were not each persisted exactly once in canonical KV history: "
        + JSON.stringify(persistedTwoWayMessages));
    console.log("BROWSER_PCG_CHAT_TWO_STAFF_LIVE_DELIVERY_AND_KV_HISTORY_PASSED");
  } finally {
    await workerContext.close();
  }
  console.log("BROWSER_PCG_CHAT_PAGES_WORKER_DURABLE_OBJECT_WEBSOCKET_PASSED");
  // A selected Chat thread uses the focused full-screen conversation layout,
  // which intentionally hides workspace navigation. Return to the list that
  // launched this thread (Chats), then explicitly return to Staff before
  // leaving. This tests both navigation states instead of assuming one.
  const backToChatInbox = page.getByRole("button", { name: "Back to conversations", exact: true });
  if (await backToChatInbox.count()) await backToChatInbox.click();
  await page.locator(".cmi-chat-conversation-list").waitFor({ state: "visible", timeout: 10_000 });
  const chatsTabAfterReturn = page.locator('.cmi-chat-sidebar-tabs [role="tab"]').filter({ hasText: "Chats" });
  assert(await chatsTabAfterReturn.getAttribute("aria-selected") === "true",
    "Returning from a conversation did not restore the Chats list that opened it.");
  const staffTabAfterReturn = page.locator('.cmi-chat-sidebar-tabs [role="tab"]').filter({ hasText: "Staff" });
  await staffTabAfterReturn.click();
  await page.locator(".cmi-chat-staff-list").waitFor({ state: "visible", timeout: 10_000 });
  assert(await staffTabAfterReturn.getAttribute("aria-selected") === "true",
    "The Staff directory could not be restored after leaving a conversation.");
  assert(await page.locator(".cmi-chat-conversation.is-active").count() === 0,
    "Returning to the Staff directory left a conversation selected.");
  await page.setViewportSize({ width: 414, height: 896 });
  await assertMobileViewportGeometry(page, "Chat Staff directory after returning from a thread");
  await mobileNav.waitFor({ state: "visible", timeout: 10_000 });
  await homeButton.waitFor({ state: "visible", timeout: 10_000 });
  await homeButton.click();
  await page.getByRole("heading", { name: "Overview", exact: true }).waitFor({ state: "visible", timeout: 15_000 });

  const initialCookies = await context.cookies(baseUrl);
  assert(
    initialCookies.some((cookie) => cookie.name.includes("session_token") && cookie.httpOnly && cookie.value),
    "The browser did not receive an HttpOnly Better Auth session cookie.",
  );

  const sessionRows = await d1(
    "SELECT id,expiresAt FROM session WHERE userId=? ORDER BY createdAt DESC LIMIT 1", [credentials.userId],
  );
  const sessionId = sessionRows[0]?.id;
  assert(sessionId, "The browser-created Better Auth session was not found in temporary D1.");

  const dueExpiry = Date.now() + 5 * 24 * 60 * 60 * 1000;
  await d1("UPDATE session SET expiresAt=? WHERE id=?", [dueExpiry, sessionId]);

  const refreshResponsePromise = page.waitForResponse(
    (response) => response.url().includes("/api/auth/get-session") && response.request().method() === "POST",
    { timeout: 30_000 },
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  const refreshResponse = await refreshResponsePromise;
  assert(refreshResponse.status() === 200, "The browser's deferred Better Auth session refresh failed.");
  await assertMobileOverviewWorkspace(page);

  const refreshedRows = await d1("SELECT expiresAt FROM session WHERE id=?", [sessionId]);
  assert(
    Number(refreshedRows[0]?.expiresAt) > dueExpiry,
    "The browser client did not extend the server-side session expiry after refresh.",
  );
  const refreshedCookies = await context.cookies(baseUrl);
  assert(
    refreshedCookies.some((cookie) => cookie.name.includes("session_token") && cookie.httpOnly && cookie.value),
    "The refreshed browser session cookie is missing.",
  );

  const lightModeToggle = page.getByRole("button", { name: "Switch to light mode" });
  await lightModeToggle.click();
  const lightTheme = await evaluateWithNavigationRetry(page, () => ({
    theme: document.documentElement.dataset.theme,
    themeColor: document.querySelector('meta[name="theme-color"]')?.content,
  }));
  assert(lightTheme.theme === "light" && lightTheme.themeColor === "#F8FAFC", "Switching to light mode did not update document and browser metadata.");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await assertDarkRootPalette(page);

  await page.setViewportSize({ width: 1440, height: 900 });
  const sidebarWordmark = page.locator(".cmi-sidebar-attribution-powered .eltech-wordmark");
  const inspectSidebarWordmark = () => sidebarWordmark.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const path = element.querySelector("path");
    const style = getComputedStyle(element);
    return {
      width: bounds.width,
      height: bounds.height,
      display: style.display,
      visibility: style.visibility,
      opacity: style.opacity,
      fill: path ? getComputedStyle(path).fill : "",
      theme: document.documentElement.dataset.theme,
    };
  });
  await page.getByRole("button", { name: "Switch to light mode" }).click();
  const lightSidebarWordmark = await inspectSidebarWordmark();
  assert(
    lightSidebarWordmark.theme === "light" &&
    lightSidebarWordmark.width > 0 && lightSidebarWordmark.width <= 74 &&
    lightSidebarWordmark.height > 0 && lightSidebarWordmark.height <= 17 &&
    lightSidebarWordmark.display !== "none" && lightSidebarWordmark.visibility === "visible" &&
    lightSidebarWordmark.opacity === "1" && lightSidebarWordmark.fill === "rgb(17, 24, 39)",
    "Light workspace sidebar wordmark is missing, washed out or oversized: " + JSON.stringify(lightSidebarWordmark),
  );
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  const darkSidebarWordmark = await inspectSidebarWordmark();
  assert(
    darkSidebarWordmark.theme === "dark" &&
    darkSidebarWordmark.width > 0 && darkSidebarWordmark.width <= 74 &&
    darkSidebarWordmark.height > 0 && darkSidebarWordmark.height <= 17 &&
    darkSidebarWordmark.opacity === "1" && darkSidebarWordmark.fill === "rgb(248, 250, 252)",
    "Dark workspace sidebar wordmark is not visibly rendered: " + JSON.stringify(darkSidebarWordmark),
  );
  console.log("BROWSER_ELTECH_SIDEBAR_WORDMARK_DIAGNOSTICS " + JSON.stringify({ lightSidebarWordmark, darkSidebarWordmark }));
  const desktopOverflow = await evaluateWithNavigationRetry(page, () => document.documentElement.scrollWidth > window.innerWidth);
  assert(!desktopOverflow, "The authenticated desktop workspace has horizontal overflow.");

  // The browser's installation event must hide the icon and persist that
  // state across a reload; this synthetic event keeps CI hardware-independent.
  await page.evaluate(() => window.dispatchEvent(new Event("appinstalled")));
  await page.locator(".pcg-pwa-install-trigger").waitFor({ state: "detached", timeout: 5_000 });
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(".cmi-topbar-heading h1").filter({ hasText: "Overview" }).waitFor({ state: "visible", timeout: 20_000 });
  assert(
    await page.getByRole("button", { name: "Install PCG Missions", exact: true }).count() === 0,
    "The install action returned after the browser confirmed that the app was installed.",
  );

  const signOutResponsePromise = page.waitForResponse(
    (response) => response.url().includes("/api/auth/sign-out") && response.request().method() === "POST",
    { timeout: 30_000 },
  );
  await page.getByRole("button", { name: "Sign out" }).first().click();
  const signOutResponse = await signOutResponsePromise;
  const signOutPayload = await signOutResponse.json().catch(() => null);
  const signOutDiagnostic = signOutPayload?.error?.code ??
    signOutPayload?.error?.diagnostic_code ??
    signOutPayload?.code ??
    "NO_STRUCTURED_ERROR";
  assert(
    signOutResponse.status() === 200,
    `The browser sign-out request returned HTTP ${signOutResponse.status()} (${signOutDiagnostic}).`,
  );
  await page.getByLabel("Email address", { exact: true }).waitFor({ state: "visible", timeout: 20_000 });

  const cookiesAfterSignOut = await context.cookies(baseUrl);
  assert(
    !cookiesAfterSignOut.some((cookie) => cookie.name.includes("session_token") && cookie.value),
    "The server did not clear the browser's authenticated session cookie on sign-out.",
  );
  await evaluateWithNavigationRetry(page, () => localStorage.setItem("pcg-missions-theme", "light"));

  // Exercise the public visitor's published-flyer rendering independently of
  // production records. The Worker D1/KV authorization is tested separately.
  const publicFlyerFixtureId = "40000000-0000-4000-8000-000000000004";
  const publicFlyerFixturePath = "/api/v1/public-events/" + publicFlyerFixtureId + "/flyer";
  const publicFlyerPng = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aLx4AAAAASUVORK5CYII=",
    "base64",
  );
  const publicEventStart = new Date(Date.now() + 24 * 60 * 60_000).toISOString();
  const publicEventEnd = new Date(Date.now() + 25 * 60 * 60_000).toISOString();
  await page.route(/\/api\/v1\/public-content\?resource=events(?:&|$)/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        data: [{
          id: publicFlyerFixtureId,
          title: "Public event flyer browser acceptance",
          description: "A published event fixture used for the visitor display test.",
          starts_at: publicEventStart,
          ends_at: publicEventEnd,
          timezone: "Africa/Accra",
          location: "Acceptance venue",
          flyer_url: publicFlyerFixturePath,
        }],
      }),
    });
  });
  await page.route("**" + publicFlyerFixturePath, async (route) => {
    await route.fulfill({ status: 200, contentType: "image/png", body: publicFlyerPng });
  });
  await page.goto(new URL("/visit", baseUrl).toString(), { waitUntil: "domcontentloaded" });
  await page.locator(".visitor-site").waitFor({ state: "visible", timeout: 20_000 });
  const publicFlyerCard = page.locator(
    '[data-public-event-id="' + publicFlyerFixtureId + '"] .visitor-event-flyer',
  );
  await publicFlyerCard.waitFor({ state: "visible", timeout: 15_000 });
  await publicFlyerCard.scrollIntoViewIfNeeded();
  await page.waitForFunction((eventId) => {
    const img = document.querySelector('[data-public-event-id="' + eventId + '"] .visitor-event-flyer');
    return img instanceof HTMLImageElement && img.complete && img.naturalWidth === 1;
  }, publicFlyerFixtureId, { timeout: 15_000 });
  const flyerPath = await publicFlyerCard.evaluate((img) => new URL(img.currentSrc).pathname);
  assert(flyerPath === publicFlyerFixturePath, "Public event flyer did not render from the same-origin route: " + flyerPath);
  console.log("BROWSER_PUBLIC_EVENT_FLYER_RENDERING_PASSED");

  const publicLight = await evaluateWithNavigationRetry(page, () => ({
    theme: document.documentElement.dataset.theme,
    themeColor: document.querySelector('meta[name="theme-color"]')?.content,
    surface: getComputedStyle(document.querySelector(".visitor-site")).backgroundColor,
  }));
  console.log("BROWSER_PUBLIC_THEME_DIAGNOSTICS " + JSON.stringify(publicLight));
  assert(publicLight.theme === "light" && publicLight.themeColor === "#F8FAFC", "Public visitor light mode did not retain the light theme.");
  assert(publicLight.surface === "rgb(248, 250, 252)", "Public visitor light surface changed unexpectedly.");
  const publicLightCta = await page.locator(".visitor-header-cta").first().evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, foreground: style.color };
  });
  assert(publicLightCta.background === "rgb(185, 28, 28)" && publicLightCta.foreground === "rgb(255, 255, 255)", "Public visitor light CTA appearance changed unexpectedly.");

  await evaluateWithNavigationRetry(page, () => localStorage.setItem("pcg-missions-theme", "dark"));
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.locator(".visitor-site").waitFor({ state: "visible", timeout: 20_000 });
  await assertDarkRootPalette(page);
  await assertBluePrimaryAction(page, ".visitor-header-cta");
  const publicSurface = await page.locator(".visitor-site").evaluate((element) => getComputedStyle(element).backgroundColor);
  assert(publicSurface === "rgb(0, 0, 0)", "Public visitor page is not using the shared black canvas.");
  for (const width of [320, 360, 375, 390, 414]) {
    await page.setViewportSize({ width, height: 780 });
    await assertMobileViewportGeometry(page, "Public visitor site");
    const openMenuButton = page.getByRole("button", { name: "Open menu", exact: true });
    await openMenuButton.click();
    await page.locator("#visitor-mobile-nav.is-open").waitFor({ state: "visible", timeout: 5_000 });
    await assertMobileViewportGeometry(page, "Public visitor mobile menu");
    await page.getByRole("button", { name: "Close menu", exact: true }).click();
  }
  await page.setViewportSize({ width: 414, height: 896 });
  await page.setViewportSize({ width: 1440, height: 900 });
  const publicDesktopOverflow = await evaluateWithNavigationRetry(page, () => document.documentElement.scrollWidth > window.innerWidth);
  assert(!publicDesktopOverflow, "The public visitor page has horizontal overflow on desktop.");

  assert(diagnostics.pageErrors.length === 0, "The authenticated/public browser flow raised page errors: " + diagnostics.pageErrors.join(" | "));

  console.log("BROWSER_UNIFIED_DARK_LIGHT_THEME_PUBLIC_STAFF_RESPONSIVE_SESSION_AND_LOGOUT_PASSED");
  await context.close();
} finally {
  await browser.close();
}
