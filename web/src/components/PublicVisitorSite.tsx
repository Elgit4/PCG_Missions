import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  CalendarDays,
  CalendarPlus,
  ChevronUp,
  Clock3,
  Globe2,
  Mail,
  MapPin,
  Menu,
  Navigation,
  Phone,
  RefreshCw,
  X,
} from "lucide-react";
import {
  createPublicContentClient,
  getUpcomingEvents,
  loadPublicSiteContent,
  publicPhoneHref,
  safeExternalUrl,
  type PublicContentItem,
  type PublicEvent,
  type PublicSiteContent,
} from "../lib/public-content";
import {
  buildEventIcs,
  directionsUrl,
  eventStatus,
  formatEventWhen,
  readingMinutes,
} from "../lib/public-site-utils";
import "./PublicVisitorSite.css";

const EMPTY_CONTENT: PublicSiteContent = {
  profile: null,
  dailyWords: [],
  tracts: [],
  events: [],
  failedResources: [],
};

const NAV_ITEMS = [
  { id: "events", label: "Events" },
  { id: "daily-word", label: "Daily Word" },
  { id: "resources", label: "Resources" },
  { id: "contact", label: "Visit & contact" },
] as const;

const READ_PATH = "/visit/read/";

interface ReadingItem {
  id: string;
  eyebrow: string;
  title: string;
  body: string;
  date?: string | null;
}

function excerpt(value: string | null | undefined, length = 190): string {
  const text = value?.trim() ?? "";
  if (text.length <= length) return text;
  return text.slice(0, length).trimEnd() + "…";
}

function formatPublished(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value.length === 10 ? value + "T12:00:00Z" : value);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-GH", {
      dateStyle: "long",
      timeZone: "Africa/Accra",
    }).format(date);
  } catch {
    return "";
  }
}

function getSocialLinks(value: unknown): Array<{ label: string; url: string }> {
  if (!value || typeof value !== "object") return [];
  const entries = Array.isArray(value)
    ? value.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const record = item as Record<string, unknown>;
      return [[String(record.label ?? record.name ?? "Social"), record.url] as const];
    })
    : Object.entries(value as Record<string, unknown>);

  return entries.flatMap(([label, raw]) => {
    const candidate = typeof raw === "string"
      ? raw
      : raw && typeof raw === "object" && "url" in raw
        ? String((raw as { url: unknown }).url ?? "")
        : "";
    const url = safeExternalUrl(candidate);
    return url ? [{ label: label.replace(/[-_]/g, " "), url }] : [];
  });
}

function readingItem(item: PublicContentItem, eyebrow: string): ReadingItem {
  return {
    id: item.id,
    eyebrow,
    title: item.title,
    body: item.body,
    date: item.published_at ?? item.publication_date ?? item.created_at,
  };
}

function findReadingItem(content: PublicSiteContent, id: string): ReadingItem | null {
  const dailyWord = content.dailyWords.find((item) => item.id === id);
  if (dailyWord?.body) return readingItem(dailyWord, "DAILY WORD");
  const resource = content.tracts.find((item) => item.id === id);
  if (resource?.body) return readingItem(resource, "RESOURCE");
  return null;
}

function readIdFromLocation(): string | null {
  if (!window.location.pathname.startsWith(READ_PATH)) return null;
  try {
    return decodeURIComponent(window.location.pathname.slice(READ_PATH.length).replace(/\/+$/, "")) || null;
  } catch {
    return null;
  }
}

function downloadEventCalendar(event: PublicEvent, churchName: string): void {
  const ics = buildEventIcs(event, churchName);
  if (!ics) return;
  const url = URL.createObjectURL(new Blob([ics], { type: "text/calendar;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = event.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "church-event";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function SectionHeading({
  kicker,
  title,
  lead,
  icon,
}: {
  kicker: string;
  title: string;
  lead?: string;
  icon?: ReactNode;
}) {
  return (
    <div className="visitor-section-heading" data-reveal>
      <div>
        <span className="visitor-section-kicker">{kicker}</span>
        <h2>{title}</h2>
        {lead && <p>{lead}</p>}
      </div>
      {icon && <span className="visitor-section-icon" aria-hidden="true">{icon}</span>}
    </div>
  );
}

function StatusBadge({ event }: { event: PublicEvent }) {
  const status = eventStatus(event);
  if (!status) return null;
  return <span className={"visitor-status is-" + status.tone}>{status.label}</span>;
}

function EventActions({ event, churchName }: { event: PublicEvent; churchName: string }) {
  const directions = directionsUrl(event.location);
  return (
    <div className="visitor-event-actions">
      <button type="button" className="visitor-chip-button" onClick={() => downloadEventCalendar(event, churchName)}>
        <CalendarPlus size={15} aria-hidden="true" /> Add to calendar
      </button>
      {directions && (
        <a className="visitor-chip-button" href={directions} target="_blank" rel="noopener noreferrer">
          <Navigation size={15} aria-hidden="true" /> Directions
        </a>
      )}
    </div>
  );
}

function FeaturedEvent({ event, churchName }: { event: PublicEvent; churchName: string }) {
  const when = formatEventWhen(event);
  return (
    <article className="visitor-featured-event" data-reveal data-public-event-id={event.id}>
      <div className="visitor-featured-event-top">
        <span className="visitor-card-eyebrow">NEXT GATHERING</span>
        <StatusBadge event={event} />
      </div>
      <h3>{event.title}</h3>
      <p>{excerpt(event.description, 250) || "Join us for this upcoming church gathering."}</p>
      {event.flyer_url && (
        <img
          className="visitor-event-flyer"
          src={event.flyer_url}
          alt={"Flyer for " + event.title}
          loading="lazy"
          decoding="async"
          onError={(event) => { event.currentTarget.hidden = true; }}
        />
      )}
      <ul className="visitor-event-meta">
        <li><CalendarDays size={16} aria-hidden="true" />{when.date}</li>
        {when.time && <li><Clock3 size={16} aria-hidden="true" />{when.time}</li>}
        {event.location && <li><MapPin size={16} aria-hidden="true" />{event.location}</li>}
      </ul>
      <EventActions event={event} churchName={churchName} />
    </article>
  );
}

function EventRow({ event, churchName }: { event: PublicEvent; churchName: string }) {
  const when = formatEventWhen(event);
  const date = new Date(event.starts_at);
  const parts = Number.isNaN(date.getTime())
    ? []
    : new Intl.DateTimeFormat("en-GH", {
      day: "2-digit",
      month: "short",
      timeZone: event.timezone || "Africa/Accra",
    }).formatToParts(date);
  const day = parts.find((part) => part.type === "day")?.value ?? "—";
  const month = parts.find((part) => part.type === "month")?.value ?? "TBA";

  return (
    <article className="visitor-event-row" data-reveal data-public-event-id={event.id}>
      <div className="visitor-event-date" aria-hidden="true">
        <strong>{day}</strong>
        <span>{month}</span>
      </div>
      <div className="visitor-event-copy">
        <div className="visitor-event-title-line">
          <h3>{event.title}</h3>
          <StatusBadge event={event} />
        </div>
        <p className="visitor-event-when">
          <span><Clock3 size={14} aria-hidden="true" />{when.date}{when.time ? " · " + when.time : ""}</span>
          {event.location && <span><MapPin size={14} aria-hidden="true" />{event.location}</span>}
        </p>
        {event.flyer_url && (
          <img
            className="visitor-event-flyer"
            src={event.flyer_url}
            alt={"Flyer for " + event.title}
            loading="lazy"
            decoding="async"
            onError={(event) => { event.currentTarget.hidden = true; }}
          />
        )}
        {event.description && <p className="visitor-event-description">{excerpt(event.description, 150)}</p>}
        <EventActions event={event} churchName={churchName} />
      </div>
    </article>
  );
}

function ContentCard({
  item,
  eyebrow,
  onRead,
}: {
  item: PublicContentItem;
  eyebrow: string;
  onRead: (item: ReadingItem) => void;
}) {
  const published = formatPublished(item.published_at ?? item.publication_date ?? item.created_at);
  return (
    <article className="visitor-content-card" data-reveal>
      <span className="visitor-card-eyebrow">{eyebrow}</span>
      <h3>{item.title}</h3>
      {item.body && <p className="visitor-card-excerpt">{excerpt(item.body, 190)}</p>}
      <div className="visitor-card-foot">
        {published && <time dateTime={item.published_at ?? item.publication_date ?? item.created_at ?? undefined}>{published}</time>}
        {item.body && (
          <button type="button" className="visitor-text-button" onClick={() => onRead(readingItem(item, eyebrow))}>
            Read more <ArrowRight size={14} aria-hidden="true" />
          </button>
        )}
      </div>
    </article>
  );
}

function ReadingDialog({ item, onClose }: { item: ReadingItem | null; onClose: () => void }) {
  const paragraphs = (item?.body ?? "").split(/\n{2,}/).map((part) => part.trim()).filter(Boolean);
  const published = formatPublished(item?.date);
  return (
    <Dialog.Root open={item !== null} onOpenChange={(open) => { if (!open) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="visitor-dialog-overlay" />
        <Dialog.Content className="visitor-dialog" aria-describedby={undefined}>
          {item && (
            <>
              <div className="visitor-dialog-head">
                <span className="visitor-card-eyebrow">{item.eyebrow}</span>
                <Dialog.Close className="visitor-icon-button" aria-label="Close article">
                  <X size={18} aria-hidden="true" />
                </Dialog.Close>
              </div>
              <Dialog.Title className="visitor-dialog-title">{item.title}</Dialog.Title>
              <Dialog.Description className="visitor-dialog-meta">
                {published && <span>{published}</span>}
                <span>{readingMinutes(item.body)} min read</span>
              </Dialog.Description>
              <div className="visitor-dialog-body">
                {paragraphs.length
                  ? paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)
                  : <p>This item has no further details.</p>}
              </div>
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function PublicVisitorSite() {
  const [content, setContent] = useState<PublicSiteContent>(EMPTY_CONTENT);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [reloadCount, setReloadCount] = useState(0);
  const [menuOpen, setMenuOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [activeSection, setActiveSection] = useState("");
  const [reading, setReading] = useState<ReadingItem | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    const client = createPublicContentClient();
    setLoading(true);
    setLoadError("");

    void loadPublicSiteContent(client, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return;
        setContent(result);
        if (result.failedResources.length === 4) {
          setLoadError("Public information is temporarily unavailable. Please try again.");
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setLoadError("Public information is temporarily unavailable. Please try again.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [reloadCount]);

  const churchName = content.profile?.public_name?.trim() || "PCG Missions";
  const welcomeText = content.profile?.welcome_content?.trim() ||
    "Discover upcoming gatherings and practical ways to connect with our church community.";
  const upcomingEvents = useMemo(
    () => getUpcomingEvents(content.events).slice(0, 9),
    [content.events],
  );
  const nextEvent = upcomingEvents[0];
  const laterEvents = upcomingEvents.slice(1);
  const socialLinks = useMemo(
    () => getSocialLinks(content.profile?.social_links),
    [content.profile?.social_links],
  );
  const phoneHref = publicPhoneHref(content.profile?.public_phone);
  const websiteUrl = safeExternalUrl(content.profile?.website_url);
  const addressDirections = directionsUrl(content.profile?.address_text);
  const hasContactDetails = Boolean(
    content.profile?.public_phone || content.profile?.public_email ||
    content.profile?.address_text || websiteUrl || socialLinks.length > 0,
  );
  const todaysWord = content.dailyWords[0];

  const openReading = useCallback((item: ReadingItem) => {
    setReading(item);
    try {
      window.history.pushState({ read: item.id }, "", READ_PATH + encodeURIComponent(item.id));
    } catch {
      // The dialog remains usable in restricted browser contexts.
    }
  }, []);

  const closeReading = useCallback(() => {
    setReading(null);
    try {
      if (window.location.pathname.startsWith(READ_PATH)) {
        if (window.history.state?.read) window.history.back();
        else window.history.replaceState(null, "", "/visit");
      }
    } catch {
      // Ignore history API restrictions.
    }
  }, []);

  useEffect(() => {
    if (loading) return;
    const syncReading = () => {
      const id = readIdFromLocation();
      setReading(id ? findReadingItem(content, id) : null);
    };
    syncReading();
    window.addEventListener("popstate", syncReading);
    return () => window.removeEventListener("popstate", syncReading);
  }, [content, loading]);

  useEffect(() => {
    document.title = churchName + " | Welcome";
    const description = document.querySelector<HTMLMetaElement>('meta[name="description"]');
    description?.setAttribute(
      "content",
      "Welcome to " + churchName + ". Explore public events, daily encouragement and ways to connect.",
    );
  }, [churchName]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 12);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    const visible = new Map<string, number>();
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) visible.set(entry.target.id, entry.intersectionRatio);
        else visible.delete(entry.target.id);
      }
      const best = [...visible.entries()].sort((left, right) => right[1] - left[1])[0]?.[0] ?? "";
      setActiveSection(best);
    }, { rootMargin: "-32% 0px -58% 0px", threshold: [0, 0.25, 0.5, 1] });

    NAV_ITEMS.forEach((item) => {
      const section = document.getElementById(item.id);
      if (section) observer.observe(section);
    });
    return () => observer.disconnect();
  }, [loading]);

  useEffect(() => {
    const elements = Array.from(document.querySelectorAll<HTMLElement>(".visitor-site [data-reveal]:not(.is-visible)"));
    if (!elements.length) return;
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduceMotion || typeof IntersectionObserver === "undefined") {
      elements.forEach((element) => element.classList.add("is-visible"));
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-visible");
        observer.unobserve(entry.target);
      });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.08 });
    elements.forEach((element) => observer.observe(element));
    return () => observer.disconnect();
  }, [content, loading, loadError]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuButtonRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  useEffect(() => {
    const profile = content.profile;
    const id = "pcg-visit-jsonld";
    const existing = document.getElementById(id);
    if (!profile) {
      existing?.remove();
      return;
    }
    const structuredData: Record<string, unknown> = {
      "@context": "https://schema.org",
      "@type": "Church",
      name: churchName,
    };
    if (profile.public_phone) structuredData.telephone = profile.public_phone;
    if (profile.public_email) structuredData.email = profile.public_email;
    if (profile.address_text) structuredData.address = profile.address_text;
    if (websiteUrl) structuredData.url = websiteUrl;
    if (socialLinks.length) structuredData.sameAs = socialLinks.map((link) => link.url);

    const script: HTMLScriptElement = existing instanceof HTMLScriptElement
      ? existing
      : document.createElement("script");
    script.id = id;
    script.type = "application/ld+json";
    script.textContent = JSON.stringify(structuredData).replace(/</g, "\\u003c");
    if (!existing) document.head.appendChild(script);
    else if (!(existing instanceof HTMLScriptElement)) existing.replaceWith(script);
    return () => { document.getElementById(id)?.remove(); };
  }, [content.profile, churchName, websiteUrl, socialLinks]);

  const closeMenu = useCallback(() => setMenuOpen(false), []);

  return (
    <div className={scrolled ? "visitor-site is-scrolled" : "visitor-site"}>
      <a className="visitor-skip-link" href="#visitor-main">Skip to content</a>

      <header className={scrolled ? "visitor-header is-scrolled" : "visitor-header"}>
        <div className="visitor-container visitor-header-inner">
          <a className="visitor-brand" href="/visit" aria-label={churchName + " home"}>
            <img src="/logo.svg" alt="" width="44" height="44" />
            <span><strong>{churchName}</strong><small>WELCOME · CONNECT · GROW</small></span>
          </a>
          <nav className="visitor-nav" aria-label="Main navigation">
            {NAV_ITEMS.map((item) => (
              <a
                key={item.id}
                href={"#" + item.id}
                aria-current={activeSection === item.id ? "location" : undefined}
              >
                {item.label}
              </a>
            ))}
          </nav>
          <div className="visitor-header-actions">
            <a className="visitor-header-cta" href="#contact">Plan a visit</a>
            <button
              ref={menuButtonRef}
              type="button"
              className="visitor-icon-button visitor-menu-button"
              aria-expanded={menuOpen}
              aria-controls="visitor-mobile-nav"
              aria-label={menuOpen ? "Close menu" : "Open menu"}
              onClick={() => setMenuOpen((value) => !value)}
            >
              {menuOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          </div>
        </div>
        <nav
          id="visitor-mobile-nav"
          className={menuOpen ? "visitor-mobile-nav is-open" : "visitor-mobile-nav"}
          aria-label="Mobile navigation"
          aria-hidden={!menuOpen}
        >
          <div className="visitor-container">
            {NAV_ITEMS.map((item) => (
              <a key={item.id} href={"#" + item.id} onClick={closeMenu} tabIndex={menuOpen ? 0 : -1}>
                {item.label}<ArrowRight size={16} aria-hidden="true" />
              </a>
            ))}
            <a className="visitor-mobile-staff" href="/" onClick={closeMenu} tabIndex={menuOpen ? 0 : -1}>
              Staff sign in <ArrowUpRight size={15} aria-hidden="true" />
            </a>
          </div>
        </nav>
      </header>

      <main id="visitor-main">
        <section className="visitor-hero" aria-labelledby="visitor-hero-title">
          <div className="visitor-hero-pattern" aria-hidden="true">
            <span className="visitor-orb visitor-orb-one" />
            <span className="visitor-orb visitor-orb-two" />
          </div>
          <div className="visitor-container visitor-hero-inner">
            <div className="visitor-hero-copy">
              <p className="visitor-eyebrow"><span /> YOU ARE WELCOME HERE</p>
              <h1 id="visitor-hero-title">Welcome to <em>{churchName}.</em></h1>
              <p className="visitor-hero-intro">{excerpt(welcomeText, 320)}</p>
              <div className="visitor-hero-actions">
                <a className="visitor-primary-action" href="#events">Explore what’s on <ArrowUpRight size={17} /></a>
                <a className="visitor-secondary-action" href="#contact">Plan your visit</a>
              </div>
              {(content.profile?.address_text || content.profile?.public_phone) && (
                <ul className="visitor-hero-facts">
                  {content.profile?.address_text && (
                    <li><MapPin size={15} aria-hidden="true" />{content.profile.address_text}</li>
                  )}
                  {content.profile?.public_phone && phoneHref && (
                    <li><Phone size={15} aria-hidden="true" /><a href={phoneHref}>{content.profile.public_phone}</a></li>
                  )}
                </ul>
              )}
            </div>

            <aside className="visitor-next-card" aria-label="Next public gathering">
              <span className="visitor-card-eyebrow">NEXT GATHERING</span>
              {loading ? (
                <div className="visitor-loading-lines" role="status" aria-label="Loading next gathering"><i /><i /><i /></div>
              ) : nextEvent ? (
                <>
                  <StatusBadge event={nextEvent} />
                  <h2>{nextEvent.title}</h2>
                  <ul className="visitor-event-meta">
                    <li><CalendarDays size={16} aria-hidden="true" />{formatEventWhen(nextEvent).date}</li>
                    {formatEventWhen(nextEvent).time && <li><Clock3 size={16} aria-hidden="true" />{formatEventWhen(nextEvent).time}</li>}
                    {nextEvent.location && <li><MapPin size={16} aria-hidden="true" />{nextEvent.location}</li>}
                  </ul>
                  <a className="visitor-next-link" href="#events">See all events <ArrowRight size={15} aria-hidden="true" /></a>
                </>
              ) : (
                <>
                  <h2>Gatherings will be listed here</h2>
                  <p className="visitor-next-empty">No public events are scheduled right now. Please check back soon.</p>
                </>
              )}
            </aside>
          </div>
        </section>

        {(content.profile?.address_text || content.profile?.public_phone || content.profile?.public_email) && (
          <section className="visitor-quick-strip" aria-label="Church information">
            <div className="visitor-container visitor-quick-strip-inner">
              {content.profile?.address_text && (
                <a className="visitor-quick-item" href={addressDirections ?? "#contact"} target={addressDirections ? "_blank" : undefined} rel={addressDirections ? "noopener noreferrer" : undefined}>
                  <span className="visitor-quick-icon"><MapPin size={19} aria-hidden="true" /></span>
                  <span><small>FIND US</small><strong>{content.profile.address_text}</strong></span>
                  <ArrowUpRight size={15} aria-hidden="true" />
                </a>
              )}
              {(content.profile?.public_phone && phoneHref) && (
                <a className="visitor-quick-item" href={phoneHref}>
                  <span className="visitor-quick-icon"><Phone size={19} aria-hidden="true" /></span>
                  <span><small>CALL THE CHURCH</small><strong>{content.profile.public_phone}</strong></span>
                  <ArrowUpRight size={15} aria-hidden="true" />
                </a>
              )}
              {content.profile?.public_email && (
                <a className="visitor-quick-item" href={"mailto:" + encodeURIComponent(content.profile.public_email)}>
                  <span className="visitor-quick-icon"><Mail size={19} aria-hidden="true" /></span>
                  <span><small>EMAIL US</small><strong>{content.profile.public_email}</strong></span>
                  <ArrowUpRight size={15} aria-hidden="true" />
                </a>
              )}
            </div>
          </section>
        )}

        <div className="visitor-container visitor-main-content">
          {loadError && (
            <div className="visitor-alert" role="alert">
              <span>{loadError}</span>
              <button type="button" onClick={() => setReloadCount((value) => value + 1)}>
                Try again <RefreshCw size={14} aria-hidden="true" />
              </button>
            </div>
          )}
          {!loadError && content.failedResources.length > 0 && (
            <p className="visitor-partial-notice" role="status">
              Some public information could not be loaded. Other sections remain available.
            </p>
          )}

          <section className="visitor-section" id="events" aria-labelledby="visitor-events-title">
            <SectionHeading
              kicker="COME AND BE PART OF IT"
              title="Upcoming gatherings"
              lead="Find a time to meet, worship and grow together."
              icon={<CalendarDays size={26} />}
            />
            {loading ? (
              <div className="visitor-loading-list" role="status" aria-label="Loading upcoming events"><i /><i /><i /></div>
            ) : upcomingEvents.length > 0 ? (
              <>
                {nextEvent && <FeaturedEvent event={nextEvent} churchName={churchName} />}
                {laterEvents.length > 0 && (
                  <div className="visitor-events-list">
                    {laterEvents.map((event) => <EventRow key={event.id} event={event} churchName={churchName} />)}
                  </div>
                )}
              </>
            ) : (
              <div className="visitor-empty-state" data-reveal>
                <CalendarDays size={22} aria-hidden="true" />
                <p>No public events are listed right now. Please check back soon.</p>
              </div>
            )}
          </section>

          <section className="visitor-section" id="daily-word" aria-labelledby="visitor-daily-title">
            <div className="visitor-daily-word" data-reveal>
              <BookOpen className="visitor-daily-icon" size={58} strokeWidth={1.2} aria-hidden="true" />
              <div className="visitor-daily-word-copy">
                <span className="visitor-section-kicker">A MOMENT IN THE WORD</span>
                <h2 id="visitor-daily-title">Daily Word</h2>
                {loading ? (
                  <div className="visitor-loading-lines" role="status" aria-label="Loading daily word"><i /><i /><i /></div>
                ) : todaysWord ? (
                  <>
                    <h3>{todaysWord.title}</h3>
                    <p>{excerpt(todaysWord.body, 340)}</p>
                    <div className="visitor-card-foot">
                      <time dateTime={todaysWord.published_at ?? todaysWord.publication_date ?? undefined}>
                        {formatPublished(todaysWord.published_at ?? todaysWord.publication_date)}
                      </time>
                      {todaysWord.body && (
                        <button type="button" className="visitor-text-button" onClick={() => openReading(readingItem(todaysWord, "DAILY WORD"))}>
                          Read the full word <ArrowRight size={14} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <p>Daily encouragement will appear here when it is published.</p>
                )}
              </div>
            </div>
          </section>

          <section className="visitor-section" id="resources" aria-labelledby="visitor-resources-title">
            <SectionHeading
              kicker="EXPLORE & SHARE"
              title="Resources"
              lead="Helpful reading for your personal journey and conversations."
              icon={<Globe2 size={26} />}
            />
            {loading ? (
              <div className="visitor-loading-grid" role="status" aria-label="Loading resources"><i /><i /><i /></div>
            ) : content.tracts.length > 0 ? (
              <div className="visitor-content-grid">
                {content.tracts.slice(0, 6).map((item) => (
                  <ContentCard key={item.id} item={item} eyebrow="DIGITAL RESOURCE" onRead={openReading} />
                ))}
              </div>
            ) : (
              <div className="visitor-empty-state" data-reveal>
                <Globe2 size={22} aria-hidden="true" />
                <p>Digital resources will appear here when they are published.</p>
              </div>
            )}
          </section>

          <section className="visitor-contact-section" id="contact" aria-labelledby="visitor-contact-title" data-reveal>
            <div className="visitor-contact-copy">
              <span className="visitor-section-kicker">PLAN YOUR VISIT</span>
              <h2 id="visitor-contact-title">We’d be glad to hear from you.</h2>
              <p>Reach out using the public contact details, or find your way to us.</p>
              {addressDirections && (
                <a className="visitor-primary-action" href={addressDirections} target="_blank" rel="noopener noreferrer">
                  Get directions <Navigation size={16} aria-hidden="true" />
                </a>
              )}
            </div>
            <div className="visitor-contact-details">
              {content.profile?.address_text && (
                <p><MapPin size={18} aria-hidden="true" /><span><small>Address</small>{content.profile.address_text}</span></p>
              )}
              {content.profile?.public_phone && phoneHref && (
                <a href={phoneHref}><Phone size={18} aria-hidden="true" /><span><small>Call us</small>{content.profile.public_phone}</span></a>
              )}
              {content.profile?.public_email && (
                <a href={"mailto:" + encodeURIComponent(content.profile.public_email)}>
                  <Mail size={18} aria-hidden="true" /><span><small>Email</small>{content.profile.public_email}</span>
                </a>
              )}
              {websiteUrl && (
                <a href={websiteUrl} target="_blank" rel="noopener noreferrer">
                  <Globe2 size={18} aria-hidden="true" /><span><small>Website</small>Visit our website</span><ArrowUpRight size={14} aria-hidden="true" />
                </a>
              )}
              {socialLinks.map((link) => (
                <a key={link.label} href={link.url} target="_blank" rel="noopener noreferrer">
                  <Globe2 size={18} aria-hidden="true" /><span><small>Follow us</small>{link.label}</span><ArrowUpRight size={14} aria-hidden="true" />
                </a>
              ))}
              {!hasContactDetails && (
                <p className="visitor-contact-empty">Public contact details will be added here once configured.</p>
              )}
            </div>
          </section>
        </div>
      </main>

      <footer className="visitor-footer">
        <div className="visitor-container visitor-footer-inner">
          <a className="visitor-footer-brand" href="/visit">
            <img src="/logo.svg" alt="" width="32" height="32" /><strong>{churchName}</strong>
          </a>
          <nav className="visitor-footer-nav" aria-label="Footer navigation">
            {NAV_ITEMS.map((item) => <a key={item.id} href={"#" + item.id}>{item.label}</a>)}
          </nav>
          <a className="visitor-footer-staff" href="/">Staff sign in <ArrowUpRight size={14} aria-hidden="true" /></a>
          <span className="visitor-footer-copy">© {new Date().getFullYear()} {churchName}</span>
        </div>
      </footer>

      <a
        className={scrolled ? "visitor-to-top is-visible" : "visitor-to-top"}
        href="#visitor-main"
        aria-label="Back to top"
        tabIndex={scrolled ? 0 : -1}
      >
        <ChevronUp size={20} aria-hidden="true" />
      </a>

      <ReadingDialog item={reading} onClose={closeReading} />
    </div>
  );
}
