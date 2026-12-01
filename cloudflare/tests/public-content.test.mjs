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

test("public event projection excludes flyer keys and filters private or unpublished events", async () => {
  const db = database([{ id: "event-1", title: "Sunday service", visibility: "public" }]);
  await readPublicContent(db, new URL("https://example.test/api/v1/public-content?resource=events&limit=10&offset=0"));
  assert.match(db.calls[0].sql, /visibility = 'public'/);
  assert.match(db.calls[0].sql, /status = 'published'/);
  assert.doesNotMatch(db.calls[0].sql, /flyer_key|flyer_content_type|event_registration/);
  assert.deepEqual(db.calls[0].values, [10, 0]);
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
