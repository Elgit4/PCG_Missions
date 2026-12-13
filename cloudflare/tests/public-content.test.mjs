import test from "node:test";
import assert from "node:assert/strict";
import { readPublicContent, PublicContentRequestError } from "../src/public-content.ts";

function database(result = []) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        bind(...values) {
          return {
            async first() { calls.push({ sql, values, mode: "first" }); return result[0] ?? null; },
            async all() { calls.push({ sql, values, mode: "all" }); return { results: result }; },
          };
        },
      };
    },
  };
}

test("removed public content resources are unavailable without querying D1", async () => {
  for (const resource of ["sermons", "welcome-messages", "announcements"]) {
    const db = database();
    const url = new URL("https://example.test/api/v1/public-content?resource=" + resource);
    await assert.rejects(
      readPublicContent(db, url),
      (error) => error instanceof PublicContentRequestError && error.status === 404,
    );
    assert.equal(db.calls.length, 0, resource + " must not query D1");
  }
});

test("public daily words and tracts remain available", async () => {
  const wordsDb = database([{ id: "word-1", title: "Hope" }]);
  const words = await readPublicContent(wordsDb, new URL("https://example.test/api/v1/public-content?resource=daily-words"));
  assert.deepEqual(words, [{ id: "word-1", title: "Hope" }]);
  assert.match(wordsDb.calls[0].sql, /FROM daily_word/);

  const tractsDb = database([{ id: "tract-1", title: "Welcome" }]);
  const tracts = await readPublicContent(tractsDb, new URL("https://example.test/api/v1/public-content?resource=tracts"));
  assert.deepEqual(tracts, [{ id: "tract-1", title: "Welcome" }]);
  assert.match(tractsDb.calls[0].sql, /FROM digital_tract/);
});

test("public event projection returns an event-bound flyer URL without exposing private KV metadata", async () => {
  const branch = "20000000-0000-4000-8000-000000000001";
  const eventId = "40000000-0000-4000-8000-000000000001";
  const key = `events/${branch}/${eventId}/60000000-0000-4000-8000-000000000001.png`;
  const db = database([{
    id: eventId, title: "Sunday service", description: "Welcome.", starts_at: "2026-12-20T09:00:00.000Z",
    ends_at: "2026-12-20T11:00:00.000Z", timezone: "Africa/Accra", location: "Main auditorium",
    visibility: "public", status: "published", flyer_key: key, flyer_content_type: "image/png",
  }]);
  const result = await readPublicContent(db, new URL("https://example.test/api/v1/public-content?resource=events&limit=10&offset=0"));

  assert.deepEqual(result, [{
    id: eventId, title: "Sunday service", description: "Welcome.",
    starts_at: "2026-12-20T09:00:00.000Z", ends_at: "2026-12-20T11:00:00.000Z",
    timezone: "Africa/Accra", location: "Main auditorium",
    flyer_url: `/api/v1/public-events/${eventId}/flyer`,
  }]);
  assert.match(db.calls[0].sql, /visibility = 'public'/);
  assert.match(db.calls[0].sql, /status = 'published'/);
  assert.equal(Object.hasOwn(result[0], "flyer_key"), false);
  assert.equal(Object.hasOwn(result[0], "flyer_content_type"), false);
  assert.equal(result[0].flyer_url.startsWith("/api/v1/public-events/"), true);
  assert.doesNotMatch(db.calls[0].sql, /event_registration/);
  assert.deepEqual(db.calls[0].values, [10, 0]);
});

test("public events without a flyer receive a null safe flyer URL", async () => {
  const db = database([{ id: "event-2", title: "Prayer gathering", flyer_key: null, flyer_content_type: null }]);
  const result = await readPublicContent(db, new URL("https://example.test/api/v1/public-content?resource=events"));
  assert.equal(result[0].flyer_url, null);
  assert.equal(JSON.stringify(result).includes("flyer_key"), false);
});

test("church profile parses stored social links JSON", async () => {
  const db = database([{ public_name: "PCG", social_links: "{\"facebook\":\"https://example.test\"}" }]);
  const result = await readPublicContent(db, new URL("https://example.test/api/v1/public-content?resource=church-profile"));
  assert.deepEqual(result, { public_name: "PCG", social_links: { facebook: "https://example.test" } });
  assert.deepEqual(db.calls[0].values, []);
});

test("invalid resource and pagination fail before database access", async () => {
  const db = database();
  await assert.rejects(
    readPublicContent(db, new URL("https://example.test/api/v1/public-content?resource=unknown")),
    (error) => error instanceof PublicContentRequestError && error.status === 404,
  );
  await assert.rejects(
    readPublicContent(db, new URL("https://example.test/api/v1/public-content?resource=events&limit=999")),
    (error) => error instanceof PublicContentRequestError && error.status === 400,
  );
  assert.equal(db.calls.length, 0);
});
