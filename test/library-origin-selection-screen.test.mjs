import assert from "node:assert/strict";
import test from "node:test";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  createLibraryOriginSelectionScreen,
  LIBRARY_ORIGIN_CANCEL_ACTION,
  LIBRARY_ORIGIN_SELECT_ACTION,
} from "../packages/picker/src/library-origin-selection-screen.ts";

function entry(overrides = {}) {
  return {
    id: "saved-id",
    origin: "saved",
    storedAt: "2026-12-30T10:00:00.000Z",
    name: "sample-belt",
    version: "1.2.3",
    text: "belt text saved",
    ...overrides,
  };
}

function formValues(html, action = LIBRARY_ORIGIN_SELECT_ACTION) {
  const form = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)]
    .map((match) => match[0])
    .find((markup) => markup.includes(`name="action" value="${action}"`));
  assert.ok(form, `form for ${action} exists`);
  const values = {};
  for (const match of form.matchAll(
    /<input\b[^>]*name="([^"]+)"[^>]*value="([^"]*)"[^>]*>/g,
  )) {
    (values[match[1]] ??= []).push(match[2]);
  }
  return values;
}

function fakeReader(entries, unreadable = []) {
  let current = [...entries];
  let fail = false;
  return {
    set(entriesNow, unreadableNow = []) {
      current = [...entriesNow];
      unreadable = [...unreadableNow];
    },
    setFailure(value) {
      fail = value;
    },
    async list() {
      if (fail) throw new Error("read failed");
      return { entries: [...current], unreadable: [...unreadable] };
    },
  };
}

async function renderedChoice(screen) {
  const html = await screen.page();
  assert.match(html, /Original selection/);
  assert.match(html, /Saved copy:.*sample-belt/);
  assert.match(html, /Imported copy:.*sample-belt/);
  assert.match(html, /1\.2\.3/);
  return formValues(html);
}

test("disappearing original presents both origins and explicit choice returns the alternative", async () => {
  const original = entry();
  const other = entry({
    id: "import-id",
    origin: "imported",
    text: "belt text imported",
  });
  const reader = fakeReader([other]);
  const screen = createLibraryOriginSelectionScreen(original, reader);
  const values = await renderedChoice(screen);
  const result = await screen.submit(values);
  assert.equal(result.status, "selected");
  assert.deepEqual(result.entry, other);
});

test("large alternative choices fit under the picker request body limit", async () => {
  const original = entry();
  const other = entry({
    id: "import-id",
    origin: "imported",
    text: "x".repeat(80_000),
  });
  const screen = createLibraryOriginSelectionScreen(
    original,
    fakeReader([other]),
  );
  const values = await renderedChoice(screen);
  const body = new URLSearchParams(
    Object.entries(values).flatMap(([key, entries]) =>
      entries.map((value) => [key, value]),
    ),
  ).toString();

  assert.ok(Buffer.byteLength(body) < 65_536);
  assert.equal(values.candidateText, undefined);
  assert.match(values.candidateTextSha256[0], /^[0-9a-f]{64}$/);
  assert.equal((await screen.submit(values)).status, "selected");
});

test("a returning original replaces the alternative choice and never returns the alternative", async () => {
  const original = entry();
  const other = entry({ id: "import-id", origin: "imported" });
  const reader = fakeReader([other]);
  const screen = createLibraryOriginSelectionScreen(original, reader);
  const values = await renderedChoice(screen);
  reader.set([original, other]);
  const result = await screen.submit(values);
  assert.equal(result.status, "review");
  assert.match(renderPage(result.view), /original copy is available again/i);
  const refreshed = formValues(renderPage(result.view));
  assert.equal(refreshed.originalMissing[0], "no");
  assert.equal((await screen.submit(refreshed)).status, "selected");
});

test("unreadable records prevent selection, including when an alternative is present", async () => {
  const original = entry();
  const other = entry({ id: "import-id", origin: "imported" });
  const reader = fakeReader([other], ["damaged record"]);
  const screen = createLibraryOriginSelectionScreen(original, reader);
  const html = await screen.page();
  assert.match(html, /Some library records could not be read/);
  assert.doesNotMatch(html, /name="action" value="library-origin-select"/);
  const result = await screen.submit({
    action: [LIBRARY_ORIGIN_SELECT_ACTION],
    candidateId: [other.id],
    candidateOrigin: [other.origin],
    candidateStoredAt: [other.storedAt],
    candidateName: [other.name],
    candidateVersion: [other.version],
    candidateText: [other.text],
  });
  assert.equal(result.status, "review");
  assert.match(renderPage(result.view), /could not be fully checked/);
});

test("unchanged exact choice succeeds; same-version replacement redisplays a new candidate", async () => {
  const original = entry();
  const other = entry({
    id: "import-id",
    origin: "imported",
    text: "first copy",
  });
  const reader = fakeReader([other]);
  const screen = createLibraryOriginSelectionScreen(original, reader);
  const values = await renderedChoice(screen);
  assert.equal((await screen.submit(values)).status, "selected");

  const replaced = {
    ...other,
    text: "replacement copy",
    storedAt: "2026-12-30T11:00:00.000Z",
  };
  reader.set([replaced]);
  const changed = await screen.submit(values);
  assert.equal(changed.status, "review");
  const changedHtml = renderPage(changed.view);
  assert.match(changedHtml, /changed during review/);
  assert.doesNotMatch(changedHtml, /name="candidateText"/);
  assert.notEqual(
    formValues(changedHtml).candidateTextSha256[0],
    values.candidateTextSha256[0],
  );
  assert.equal(
    (await screen.submit(formValues(changedHtml))).status,
    "selected",
  );
});

test("cancellation returns no reference and does not depend on library availability", async () => {
  const reader = fakeReader([]);
  reader.setFailure(true);
  const screen = createLibraryOriginSelectionScreen(entry(), reader);
  const html = await screen.page();
  const result = await screen.submit(
    formValues(html, LIBRARY_ORIGIN_CANCEL_ACTION),
  );
  assert.equal(result.status, "cancelled");
  assert.match(renderPage(result.view), /No copy selected/);
});

test("stale same-name choice refreshes selectable copies", async () => {
  const original = entry();
  const other = entry({ id: "import-id", origin: "imported" });
  const reader = fakeReader([original, other]);
  const screen = createLibraryOriginSelectionScreen(original, reader);
  const html = await screen.page();
  const forms = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g)].map(
    (m) => m[0],
  );
  const otherForm = forms.find(
    (form) =>
      form.includes('value="import-id"') &&
      form.includes(`value="${LIBRARY_ORIGIN_SELECT_ACTION}"`),
  );
  assert.ok(otherForm);
  const stale = formValues(otherForm);
  const changed = { ...other, text: "changed" };
  reader.set([original, changed]);
  const result = await screen.submit(stale);
  assert.equal(result.status, "review");
  const refreshedHtml = renderPage(result.view);
  const refreshedForms = [
    ...refreshedHtml.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/g),
  ].map((m) => m[0]);
  const refreshed = refreshedForms.find(
    (form) =>
      form.includes('value="import-id"') &&
      form.includes(`value="${LIBRARY_ORIGIN_SELECT_ACTION}"`),
  );
  assert.ok(refreshed);
  const chosen = await screen.submit(formValues(refreshed));
  assert.equal(chosen.status, "selected");
  assert.deepEqual(chosen.entry, changed);
});

test("selection checks the candidate and readability in one snapshot", async () => {
  const original = entry();
  const other = entry({ id: "import-id", origin: "imported" });
  let reads = 0;
  let mode = "clean";
  const library = {
    async list() {
      reads++;
      if (mode === "throw") throw new Error("read failed");
      return {
        entries: [other],
        unreadable: mode === "unreadable" ? ["broken"] : [],
      };
    },
  };
  const screen = createLibraryOriginSelectionScreen(original, library);
  const values = formValues(await screen.page());
  reads = 0;
  assert.equal((await screen.submit(values)).status, "selected");
  assert.equal(reads, 1);
  for (const failure of ["unreadable", "throw"]) {
    mode = failure;
    reads = 0;
    const result = await screen.submit(values);
    assert.equal(result.status, "review");
    assert.match(renderPage(result.view), /could not be fully checked/);
    assert.equal(reads, 1);
  }
});
