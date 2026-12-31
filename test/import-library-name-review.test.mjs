import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  previewImport,
  projectImportRows,
} from "../packages/core/src/import-preview.ts";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import {
  createImportLibraryNameReview,
  IMPORT_LIBRARY_NAME_DETAILS_ACTION as details,
  IMPORT_LIBRARY_NAME_BACK_ACTION as back,
  IMPORT_LIBRARY_NAME_RETRY_ACTION as retry,
} from "../packages/picker/src/import-library-name-review.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION as cancel,
  IMPORT_REVIEW_CONTINUE_ACTION as proceed,
  importReviewView,
} from "../packages/picker/src/import-review-screen.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function belt() {
  return {
    format_version: 1,
    name: "website",
    version: "1.0.0",
    description: "Check a site <once>",
    tasks: ["check links"],
    items: [
      {
        kind: "skill",
        name: "inspect",
        repo: "github.com/example-org/checks",
        path: "skills/inspect",
        commit: "a".repeat(40),
      },
      {
        kind: "tool",
        server: "web",
        url: "https://example.org/tools",
        tools: [
          { name: "links", fingerprint: "sha256:" + "1".repeat(64) },
          { name: "images", fingerprint: "sha256:" + "2".repeat(64) },
        ],
      },
    ],
  };
}

function preview(value = belt()) {
  return {
    status: "preview",
    belt: value,
    text: JSON.stringify(value),
    rows: projectImportRows(value),
    description: value.description,
  };
}

function entry(origin, value = belt()) {
  const { name, version } = value;
  return {
    id: createHash("sha256").update(`${origin}\0${name}`).digest("hex"),
    origin,
    name,
    version,
    text: JSON.stringify(value),
    storedAt: "2026-12-30T12:00:00.000Z",
  };
}

function library(...records) {
  return {
    records,
    reads: [],
    async get(id) {
      this.reads.push(id);
      return this.records.find((copy) => copy.id === id);
    },
  };
}

// Submit the fields from the displayed form, including its current binding.
function form(review, action, origin) {
  return formFrom(renderUpdate(review.currentView()).main, action, origin);
}

function formFrom(main, action, origin) {
  for (const [html] of main.matchAll(/<form\b.*?<\/form>/gs)) {
    const fields = Object.fromEntries(
      Array.from(
        html.matchAll(/name="([^"]+)" value="([^"]*)"/g),
        ([, key, value]) => [key, [value]],
      ),
    );
    if (fields.action?.[0] === action && fields.origin?.[0] === origin)
      return fields;
  }
  assert.fail(`Missing form for ${action} ${origin ?? ""}`);
}

function submit(review, action, origin) {
  return review.actions[action](form(review, action, origin));
}

test("both origins appear before the ordinary complete review, with no permission transfer", async (t) => {
  const supplied = preview();
  const saved = entry("saved");
  const imported = entry("imported");
  const source = library(saved, { ...imported, trusted: true });
  const before = structuredClone(source.records);
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("unexpected fetch");
  });
  const review = await createImportLibraryNameReview(
    {
      ...supplied,
      approvals: ["ignored"],
      trusted: true,
      overrides: ["ignored"],
      permissions: ["ignored"],
    },
    source,
  );
  const html = await review.page();
  const { previewId } = form(review, proceed);
  const ordinary = renderUpdate(
    importReviewView(supplied, { previewId: previewId[0] }),
  );
  assert.ok(html.includes(ordinary.main));
  assert.match(html, /Imported copy.*1\.0\.0.*identical/i);
  assert.match(html, /Saved copy.*1\.0\.0.*separate origin/i);
  assert.ok(html.indexOf("Imported copy") < html.indexOf("Continue to review"));
  assert.match(html, /no .*permissions/i);
  assert.doesNotMatch(html, /ignored|<a\b|<once>/);
  assert.deepEqual(source.reads.sort(), [saved.id, imported.id].sort());
  const selection = form(review, proceed);
  supplied.rows.length = 0;
  await review.actions[proceed](selection);
  assert.deepEqual(review.getOutcome(), {
    status: "selected",
    previewId: previewId[0],
    preview: preview(),
  });
  await review.actions[cancel]({ action: [cancel] });
  assert.equal(review.getOutcome().status, "selected");
  assert.deepEqual(source.records, before);
  assert.equal(fetch.mock.callCount(), 0);
});

test("Continue uses the parsed description with the same cleaning as previewImport", async () => {
  for (const description of [
    "Check a site",
    "Check\r\nlinks and\nimages",
    undefined,
    "\n",
  ]) {
    const value = belt();
    if (description === undefined) delete value.description;
    else value.description = description;
    const supplied = preview(value);
    const expected = await previewImport(
      { kind: "file", path: "website.json" },
      {
        async openFile() {
          return {
            isFile: true,
            chunks: Readable.from([Buffer.from(supplied.text)]),
          };
        },
      },
    );
    assert.equal(expected.status, "preview");
    supplied.description = "Check spelling only";
    const review = await createImportLibraryNameReview(supplied, library());
    assert.doesNotMatch(await review.page(), /Check spelling only/);
    await submit(review, proceed);
    assert.deepEqual(review.getOutcome().preview, expected);
  }
});

test("a skill rename changes one entry while the pins still match", async () => {
  const renamed = belt();
  renamed.items[0].name = "other-label";
  const review = await createImportLibraryNameReview(
    preview(),
    library(entry("imported", renamed)),
  );
  assert.match(await review.page(), /The pins match\./);
  const { main } = await submit(review, details, "imported");
  assert.match(main, /<h4>Changed entries \(1\)<\/h4>/);
  assert.match(main, /<h4>Unchanged entries \(2\)<\/h4>/);
  assert.doesNotMatch(main, /Changed pins/);
  assert.match(main, /Skill label changed \(commit unchanged\)/);
  assert.match(main, /inspect.*other-label/);
});

test("a rename and a changed tool pin count as two changed entries", async () => {
  const changed = belt();
  changed.items[0].name = "other-label";
  changed.items[1].tools[0].fingerprint = "sha256:" + "3".repeat(64);
  const review = await createImportLibraryNameReview(
    preview(),
    library(entry("saved", changed)),
  );
  assert.match(await review.page(), /The same version has different pins\./);
  const { main } = await submit(review, details, "saved");
  assert.match(main, /<h4>Changed entries \(2\)<\/h4>/);
  assert.match(main, /Skill label changed \(commit unchanged\)/);
  assert.match(main, /Tool definition changed/);
});

for (const origin of ["saved", "imported"]) {
  test(`Back offers Retry when the listing finds the ${origin} copy after a failed read`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "import-review-"));
    t.after(() => rm(root, { recursive: true, force: true }));
    const other = origin === "saved" ? "imported" : "saved";
    const target = entry(origin);
    const file = join(root, `${target.id}.json`);
    for (const { id, origin, storedAt, text } of [target, entry(other)]) {
      await writeFile(
        join(root, `${id}.json`),
        JSON.stringify({ format: 1, origin, storedAt, text }),
      );
    }
    let failOnce = false;
    const source = openBeltLibrary({
      root,
      read: (text, origin) =>
        readBelt(text, origin === "saved" ? "local" : "portable"),
      now: () => new Date(target.storedAt),
      fs: {
        async readFile(path, encoding) {
          // Only get sees invalid JSON. The following listDetailed sees both records.
          if (failOnce && path === file) {
            failOnce = false;
            return "{";
          }
          return readFile(path, encoding);
        },
      },
    });
    const review = await createImportLibraryNameReview(preview(), source);
    await submit(review, details, origin);
    failOnce = true;
    const result = await submit(review, back);
    assert.match(
      result.announcement,
      new RegExp(`${origin} copy information is unavailable`, "i"),
    );
    assert.doesNotMatch(result.main, new RegExp(`(No|Compare) ${origin} copy`));
    assert.match(result.main, new RegExp(`Compare ${other} copy`));
    assert.match(result.main, /Check library again/);

    const restored = await submit(review, retry);
    assert.match(restored.main, /Compare saved copy/);
    assert.match(restored.main, /Compare imported copy/);
    assert.doesNotMatch(restored.main, /unavailable|Check library again/);

    await submit(review, details, origin);
    await rm(file);
    const removed = await submit(review, back);
    assert.match(removed.main, new RegExp(`No ${origin} copy has this name`));
    assert.doesNotMatch(removed.main, /unavailable|Check library again/);
  });

  test(`the overview and Compare use the same cached ${origin} entry until Back`, async () => {
    const supplied = preview();
    const changed = belt();
    changed.items[0].commit = "b".repeat(40);
    const cached = entry(origin, changed);
    const { promise, resolve } = Promise.withResolvers();
    const pending = createImportLibraryNameReview(supplied, {
      get: (id) => (id === cached.id ? promise : Promise.resolve(undefined)),
    });

    resolve(cached);
    // Let the picker read the entry, then update the cache before the origin reader resumes.
    await Promise.resolve();
    cached.text = supplied.text;

    const review = await pending;
    assert.match(await review.page(), /The same version has different pins\./);
    const comparison = await submit(review, details, origin);
    assert.match(comparison.main, /Changed entries \(1\)/);
    assert.ok(comparison.main.includes(supplied.belt.items[0].commit));
    assert.ok(comparison.main.includes(changed.items[0].commit));

    const refreshed = await submit(review, back);
    assert.match(refreshed.main, /The files are identical\./);
  });

  test(`the ${origin} details heading identifies the copy without skipping a level`, async () => {
    const review = await createImportLibraryNameReview(
      preview(),
      library(entry("saved"), entry("imported")),
    );
    assert.deepEqual(accessibilityProblems(review.currentView()), []);
    const { main } = await submit(review, details, origin);
    assert.deepEqual(accessibilityProblems(review.currentView()), []);
    assert.match(main, new RegExp(`<h2>${origin} copy of website</h2>`, "i"));
    await submit(review, back);
    assert.deepEqual(accessibilityProblems(review.currentView()), []);
  });
}

test("two missing reads share one listing and Retry uses only the current IDs", async () => {
  let listed = entry("saved");
  let listings = 0;
  const review = await createImportLibraryNameReview(preview(), {
    async get() {
      return undefined;
    },
    async listDetailed() {
      listings++;
      return { entries: [listed], rejected: [], unreadable: [] };
    },
  });
  assert.equal(listings, 1);
  assert.match(await review.page(), /Saved copy information is unavailable/);
  assert.match(await review.page(), /No imported copy has this name/);
  listed = entry("imported");
  const updated = await submit(review, retry);
  assert.equal(listings, 2);
  assert.match(updated.main, /Imported copy information is unavailable/);
  assert.match(updated.main, /No saved copy has this name/);
  assert.doesNotMatch(updated.main, /Compare (saved|imported) copy/);
});

test("different pins under one version have side-by-side details and a fresh return", async () => {
  const other = belt();
  other.items[0].commit = "b".repeat(40);
  other.items[1].tools[1].fingerprint = "sha256:" + "3".repeat(64);
  other.items[1].url = "https://example.org/other";
  const saved = entry("saved");
  const imported = entry("imported", other);
  const source = library(saved, imported);
  const review = await createImportLibraryNameReview(preview(), source);
  assert.match(
    review.currentView().announcement,
    /same version.*different pins/i,
  );
  const oldContinue = form(review, proceed);
  const oldDetails = form(review, details, "imported");
  const comparison = await submit(review, details, "imported");
  assert.doesNotMatch(comparison.main, /Continue to review/);
  for (const value of [
    "a".repeat(40),
    "b".repeat(40),
    "2".repeat(64),
    "3".repeat(64),
    "https://example.org/other",
  ]) {
    assert.ok(comparison.main.includes(value));
  }
  await review.actions[proceed](oldContinue);
  assert.equal(review.getOutcome().status, "pending");
  source.records = [saved];
  const updated = await submit(review, back);
  assert.match(updated.main, /No imported copy/);
  assert.match(updated.main, /Saved copy.*separate origin/i);
  assert.doesNotMatch(
    updated.main,
    /different pins|example\.org\/other|value="imported"/i,
  );
  assert.match(updated.main, /Preview items \(3\)/);
  assert.equal(source.reads.length, 4);
  await review.actions[details](oldDetails);
  await review.actions[proceed](oldContinue);
  assert.equal(review.getOutcome().status, "pending");
  await submit(review, details, "saved");
  source.records = [entry("imported", { ...belt(), version: "2.0.0" })];
  const next = await submit(review, back);
  assert.match(next.main, /No saved copy/);
  assert.match(next.main, /Imported copy.*2\.0\.0.*different version/i);
  await submit(review, proceed);
  assert.deepEqual(review.getOutcome().preview, preview());
});

test("exact name matching, metadata changes and individual pin changes", async () => {
  const unrelated = entry("saved", { ...belt(), name: "Website" });
  const source = library(unrelated);
  const empty = await createImportLibraryNameReview(preview(), source);
  assert.match(await empty.page(), /No imported copy/);
  assert.match(await empty.page(), /No saved copy/);
  assert.doesNotMatch(
    await empty.page(),
    /Website|import-library-name-details/,
  );
  for (const change of [
    (b) => {
      b.items[0].commit = "c".repeat(40);
    },
    (b) => {
      b.items[1].tools[1].fingerprint = "sha256:" + "4".repeat(64);
    },
    (b) => {
      b.items[1].url = "https://example.org/changed";
    },
  ]) {
    const changed = belt();
    change(changed);
    const review = await createImportLibraryNameReview(
      preview(),
      library(entry("imported", changed)),
    );
    assert.match(
      review.currentView().announcement,
      /same version.*different pins/i,
    );
  }
  const changed = entry("imported", { ...belt(), description: "Different" });
  const review = await createImportLibraryNameReview(
    preview(),
    library(changed),
  );
  assert.match(review.currentView().announcement, /same version.*pins match/i);
  assert.doesNotMatch(review.currentView().announcement, /identical/i);
});

for (const [field, before, after] of [
  ["package", "npm:@example-org/web@1.4.2", "npm:@example-org/web@2.0.0"],
  ["url", "https://example.org/tools", "https://example.org/other"],
]) {
  test(`a changed server ${field} is a pin change even when every tool is replaced`, async () => {
    const value = belt();
    delete value.items[1].url;
    value.items[1][field] = before;
    const changed = structuredClone(value);
    changed.items[1].tools = [
      { name: "another", fingerprint: "sha256:" + "3".repeat(64) },
    ];
    const sameAddress = entry("saved", changed);
    changed.items[1][field] = after;
    const review = await createImportLibraryNameReview(
      preview(value),
      library(entry("imported", changed), sameAddress),
    );
    assert.match(
      review.currentView().announcement,
      /Imported copy of website, version 1\.0\.0\. The same version has different pins\./,
    );
    assert.match(
      review.currentView().announcement,
      /Saved copy of website, version 1\.0\.0\. The same version lists different items\./,
    );
    const comparison = await submit(review, details, "imported");
    assert.ok(comparison.main.includes(before));
    assert.ok(comparison.main.includes(after));
  });
}

test("formatting, item changes and local-only servers stay distinct", async () => {
  const local = belt();
  delete local.items[1].url;
  const formatted = entry("imported");
  formatted.text = JSON.stringify(belt(), null, 2).replaceAll("\n", "\r\n");
  const source = library(entry("saved", local), formatted);
  const review = await createImportLibraryNameReview(preview(), source);
  assert.match(
    review.currentView().announcement,
    /contents are identical.*files differ/i,
  );
  const comparison = await submit(review, details, "saved");
  assert.match(comparison.main, /Address not provided/);
  assert.match(comparison.main, /https:\/\/example\.org\/tools/);
  const fewer = belt();
  fewer.items.pop();
  source.records = [entry("imported", fewer)];
  const refreshed = await submit(review, back);
  assert.match(refreshed.announcement, /same version.*different items/i);
  assert.doesNotMatch(refreshed.main, /identical/i);
});

test("a failed library check still allows cancellation without another read", async () => {
  let reads = 0;
  const review = await createImportLibraryNameReview(preview(), {
    async get() {
      reads++;
      throw new Error("private diagnostic");
    },
  });
  const { main, announcement } = renderUpdate(review.currentView());
  assert.match(
    announcement,
    /Imported copy.*unavailable.*Saved copy.*unavailable/i,
  );
  assert.doesNotMatch(
    main,
    /private diagnostic|No (saved|imported) copy|Compare (saved|imported) copy/i,
  );
  assert.match(main, /Preview items \(3\)/);
  await submit(review, cancel);
  assert.equal(review.getOutcome().status, "cancelled");
  assert.equal(reads, 2);
});

test("read failure on return clears stale facts, preserves the other origin and permits retry", async () => {
  const saved = entry("saved", { ...belt(), version: "0.9.0" });
  const imported = entry("imported");
  let fail = false;
  const source = {
    async get(id) {
      if (id === saved.id) return saved;
      if (fail) throw new Error("private diagnostic");
      return imported;
    },
  };
  const review = await createImportLibraryNameReview(preview(), source);
  await submit(review, details, "saved");
  fail = true;
  const result = await submit(review, back);
  assert.match(result.announcement, /Imported copy.*unavailable/i);
  assert.match(
    result.main,
    /Saved copy.*0\.9\.0.*different version.*separate origin/i,
  );
  assert.match(result.main, /Preview items \(3\)/);
  assert.doesNotMatch(
    result.main,
    /private diagnostic|identical|No imported copy|value="imported"/i,
  );
  fail = false;
  const restored = await submit(review, retry);
  assert.match(restored.main, /Imported copy.*identical/i);
  assert.equal(review.getOutcome().status, "pending");
});

test("invalid or mismatched library records cannot count as an identical copy", async () => {
  const imported = entry("imported");
  for (const record of [
    { ...imported, text: "invalid" },
    { ...imported, origin: "saved" },
    { ...imported, text: JSON.stringify({ ...belt(), name: "other" }) },
  ]) {
    const review = await createImportLibraryNameReview(
      preview(),
      library(record),
    );
    assert.match(
      review.currentView().announcement,
      /Imported copy.*unavailable/i,
    );
    assert.doesNotMatch(await review.page(), /identical|No imported copy/i);
  }
});

for (const [origin, field, wrong] of [
  ["imported", "version", "2.0.0"],
  ["saved", "name", "other"],
]) {
  test(`mismatched ${field} makes only the ${origin} copy unavailable until corrected`, async () => {
    const other = origin === "imported" ? "saved" : "imported";
    const original = entry(origin);
    const source = library({ ...original, [field]: wrong }, entry(other));
    const review = await createImportLibraryNameReview(preview(), source);
    const page = await review.page();
    assert.match(
      page,
      new RegExp(`${origin} copy information is unavailable`, "i"),
    );
    assert.doesNotMatch(page, new RegExp(`Compare ${origin} copy`));
    assert.match(page, new RegExp(`Compare ${other} copy`));
    source.records[0] = original;
    const refreshed = await submit(review, retry);
    assert.match(refreshed.main, new RegExp(`Compare ${origin} copy`));
    assert.doesNotMatch(refreshed.main, /unavailable/);
  });
}

test("invalid inputs never consult the library or offer continuation", async () => {
  const source = library();
  for (const input of [
    { status: "invalid", problems: [] },
    { status: "failed", reason: "not-found", message: "Missing" },
    { ...preview(), rows: [] },
    { ...preview(), text: JSON.stringify({ ...belt(), trusted: true }) },
  ]) {
    const review = await createImportLibraryNameReview(input, source);
    assert.doesNotMatch(
      await review.page(),
      /Continue to review|import-library-name-details/,
    );
    await review.actions[proceed]({ action: [proceed], previewId: ["fake"] });
    assert.equal(review.getOutcome().status, "pending");
    await submit(review, cancel);
    assert.equal(review.getOutcome().status, "cancelled");
  }
  assert.deepEqual(source.reads, []);
});

test("refused actions have no effects and cancellation in details is terminal", async () => {
  const source = library(entry("saved"));
  const review = await createImportLibraryNameReview(preview(), source);
  const before = await review.page();
  const fields = form(review, details, "saved");
  const next = form(review, proceed);
  for (const bad of [
    { ...fields, origin: ["imported"] },
    { ...fields, origin: ["saved", "saved"] },
    { ...fields, action: [cancel] },
    { ...fields, previewId: ["other"] },
  ])
    await review.actions[details](bad);
  await review.actions[back]({ action: [back] });
  await review.actions[proceed]({
    ...next,
    previewId: [...next.previewId, ...next.previewId],
  });
  assert.equal(await review.page(), before);
  await submit(review, details, "saved");
  const returnForm = form(review, back);
  await submit(review, cancel);
  await review.actions[back](returnForm);
  await review.actions[proceed](next);
  assert.equal(review.getOutcome().status, "cancelled");
  assert.doesNotMatch(await review.page(), /<form|Preview items/);
  assert.equal(source.reads.length, 2);
});

for (const action of [back, retry]) {
  test(`double ${action} gives the latest request the refreshed preview after one pair of reads`, async () => {
    const source = library(entry("imported"));
    if (action === retry) source.records[0].text = "invalid";
    const review = await createImportLibraryNameReview(preview(), source);
    if (action === back) await submit(review, details, "imported");
    const fields = form(review, action);
    const { promise, resolve } = Promise.withResolvers();
    const get = source.get.bind(source);
    source.records = [entry("saved")];
    source.get = async (id) => {
      await promise;
      return get(id);
    };
    const first = review.actions[action](fields);
    const second = review.actions[action](fields);
    assert.match(
      review.currentView().announcement,
      /Checking the library again/,
    );
    resolve();
    // PICKER_SCRIPT applies only the last submission, regardless of response order.
    const [, latest] = await Promise.all([first, second]);
    assert.equal(source.reads.length, 4);
    assert.match(latest.main, /No imported copy/);
    assert.match(latest.main, /Compare saved copy/);
    assert.match(latest.main, /Continue to review/);
    assert.deepEqual(latest, renderUpdate(review.currentView()));
    assert.notDeepEqual(form(review, proceed).previewId, fields.previewId);
  });
}

test("a reload and actions still visible during Retry return the new review without acting on stale data", async () => {
  const source = library(entry("saved"), {
    ...entry("imported"),
    text: "invalid",
  });
  const review = await createImportLibraryNameReview(preview(), source);
  const older = form(review, proceed);
  await submit(review, retry);
  const compare = form(review, details, "saved");
  const next = form(review, proceed);
  const { promise, resolve } = Promise.withResolvers();
  source.get = () => promise;
  const refresh = submit(review, retry);
  const reload = review.page();
  const olderContinue = review.actions[proceed](older);
  const staleDetails = review.actions[details](compare);
  const staleContinue = review.actions[proceed](next);
  resolve(undefined);
  const updated = await refresh;
  assert.match(updated.main, /No saved copy/);
  assert.deepEqual(await olderContinue, updated);
  assert.deepEqual(await staleDetails, updated);
  assert.deepEqual(await staleContinue, updated);
  assert.match(await reload, /No saved copy/);
  assert.equal(review.getOutcome().status, "pending");
});

test("Continue in a second tab during Back returns the refreshed preview without selecting it", async () => {
  const source = library(entry("imported"));
  const review = await createImportLibraryNameReview(preview(), source);
  const firstPage = await review.page();
  const secondPage = await review.page();
  const comparison = await review.actions[details](
    formFrom(firstPage, details, "imported"),
  );
  const { promise, resolve } = Promise.withResolvers();
  source.get = (id) => {
    source.reads.push(id);
    return promise;
  };
  const returning = review.actions[back](formFrom(comparison.main, back));
  const previous = formFrom(secondPage, proceed);
  const continuing = review.actions[proceed](previous);
  assert.equal(source.reads.length, 4);
  resolve(undefined);

  const [first, second] = await Promise.all([returning, continuing]);
  assert.match(second.main, /No imported copy/);
  assert.match(second.main, /No saved copy/);
  assert.notDeepEqual(
    formFrom(second.main, proceed).previewId,
    previous.previewId,
  );
  assert.deepEqual(second, first);
  assert.equal(review.getOutcome().status, "pending");
  assert.equal(source.reads.length, 4);
});

test("a late library read cannot undo cancellation or accept a previous continue", async () => {
  const source = library(entry("imported"));
  const review = await createImportLibraryNameReview(preview(), source);
  const next = form(review, proceed);
  await submit(review, details, "imported");
  const { promise, resolve } = Promise.withResolvers();
  source.get = () => promise;
  const fields = form(review, back);
  const pending = review.actions[back](fields);
  const duplicate = review.actions[back](fields);
  const staleContinue = review.actions[proceed](next);
  await setImmediate();
  assert.equal(review.getOutcome().status, "pending");
  const cancelled = await submit(review, cancel);
  assert.match(cancelled.main, /Import cancelled/);
  resolve(undefined);
  for (const late of await Promise.all([pending, duplicate, staleContinue])) {
    assert.match(late.main, /Import cancelled/);
    assert.doesNotMatch(late.main, /<form/);
  }
  assert.equal(review.getOutcome().status, "cancelled");
});
