import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import { verifyExportPreflightRevision } from "../packages/picker/src/export-portability-preflight.ts";
import {
  cancelExportWarningRevisionReturn,
  returnReviewedExportSelection,
  startExportWarningRevisionReview,
} from "../packages/picker/src/export-warning-revision-return.ts";

const server = "site-tools";
const sharedTool = "check_links";
const siteTools = [
  { name: sharedTool, fingerprint: `sha256:${"a".repeat(64)}` },
  { name: "check_images", fingerprint: `sha256:${"b".repeat(64)}` },
];
const siteToolNames = siteTools.map((tool) => tool.name);
const docsServer = {
  kind: "tool",
  server: "docs-tools",
  url: "https://mcp.example.org/docs",
  tools: [{ name: sharedTool, fingerprint: `sha256:${"c".repeat(64)}` }],
};

function belt(origin) {
  return {
    format_version: 1,
    name: "site-review",
    version: "1.0.0",
    items: [docsServer, { kind: "tool", server, ...origin, tools: siteTools }],
  };
}

const matchingPins = {
  matches: true,
  missingSkills: [],
  addedSkills: [],
  changedCommits: [],
  missingTools: [],
  addedTools: [],
  changedFingerprints: [],
  changedServerOrigins: [],
  localServers: [],
};

function startReview(entry) {
  const started = startExportWarningRevisionReview(entry);
  assert.equal(started.ok, true);
  return started.review;
}

function parse(text, mode) {
  const result = readBelt(text, mode);
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  return result.belt;
}

async function confirmAndReadFile(library, review, expected, mode) {
  const result = await returnReviewedExportSelection(review, library);
  assert.equal(result.status, "completed");
  assert.equal(result.completed, true);
  assert.equal(result.exported, false);
  assert.deepEqual(result.affectedItems, []);
  assert.deepEqual(result.warnings, review.preflight.warnings);
  assert.deepEqual(result.selection, {
    entry: review.selected,
    preflight: review.preflight,
    exported: false,
  });

  // The return flow only selects a copy. Produce candidate file text in memory
  // from that selection, independently of the expected origin and pins.
  const { entry, preflight } = result.selection;
  const selected = parse(entry.text, "local");
  assert.deepEqual(selected, expected);
  assert.equal(
    verifyExportPreflightRevision(preflight, { ...entry, belt: selected }).ok,
    true,
  );
  const text = JSON.stringify(selected, null, 2);
  const file = parse(text, mode);
  assert.deepEqual(file, selected);
  if (mode === "local") {
    const portable = readBelt(text, "portable");
    assert.equal(portable.ok, false);
    assert.deepEqual(
      portable.problems.map((problem) => problem.field),
      ["items[1]"],
    );
    assert.match(portable.problems[0].message, /origin/i);
  }
  assert.deepEqual(crosscheckExportPins(selected, file), {
    ...matchingPins,
    localServers: mode === "local" ? [server] : [],
  });
  return file;
}

function assertReviewRequired(result) {
  assert.equal(result.status, "re-review-required");
  assert.equal(result.completed, false);
  assert.equal(result.selection, null);
  assert.equal(result.exported, false);
  assert.deepEqual(result.actions, ["review-again", "cancel"]);
}

function assertOriginChange(stale, review, from, to) {
  assertReviewRequired(stale);
  assert.deepEqual(stale.changes, {
    version: false,
    origin: false,
    text: true,
    visibility: false,
    revision: true,
  });
  assert.deepEqual(stale.affectedItems, [
    {
      kind: "server",
      server,
      previousOriginKind: from === "local" ? "missing" : from,
      currentOriginKind: to,
      affectedTools: siteToolNames,
      reasons: ["origin_changed"],
      warningCodes: [],
    },
  ]);
  assert.deepEqual(stale.previousPreflight, review.preflight);
  const current = stale.currentPreflight;
  assert.notEqual(current.entryRevision, review.preflight.entryRevision);
  assert.equal(current.status, "clear");
  assert.equal(current.hasWarnings, false);
  assert.deepEqual(current.nonPortableServers, []);
  assert.deepEqual(current.warnings, []);
  assert.deepEqual(stale.warnings, []);
  assert.deepEqual(current.servers, [
    {
      server: docsServer.server,
      originKind: "url",
      portableOrigin: true,
      affectedTools: [sharedTool],
    },
    {
      server,
      originKind: to,
      portableOrigin: true,
      affectedTools: siteToolNames,
    },
  ]);
}

test("each origin change requires a fresh export review even with stable tool fingerprints", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", () =>
    assert.fail("Unexpected server access"),
  );
  const root = await realpath(await mkdtemp(join(tmpdir(), "export-origin-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
    // Keep the timestamp fixed to isolate the origin change.
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
  const local = belt({});
  const stored = await library.put(JSON.stringify(local), "saved");
  assert.equal(stored.status, "stored");
  const { id } = stored.entry;
  const path = join(root, `${id}.json`);
  const initialBytes = await readFile(path);
  let review = startReview(await library.get(id));
  const initial = review.preflight;
  assert.equal(initial.status, "warnings");
  assert.equal(initial.hasWarnings, true);
  assert.equal(initial.warnings.length, 1);
  const [warning] = initial.warnings;
  assert.equal(warning.code, "non_portable_server_origin");
  assert.equal(warning.server, server);
  assert.equal(warning.originKind, "missing");
  assert.deepEqual(warning.affectedTools, siteToolNames);
  assert.deepEqual(initial.nonPortableServers, [
    {
      server,
      originKind: "missing",
      portableOrigin: false,
      affectedTools: siteToolNames,
    },
  ]);
  let previousFile = await confirmAndReadFile(library, review, local, "local");
  assert.deepEqual(await readFile(path), initialBytes);

  for (const { from, to, change, origin } of [
    {
      from: "local",
      to: "package",
      change: "added",
      origin: { package: "npm:@example-org/site-tools@1.2.3" },
    },
    {
      from: "package",
      to: "url",
      change: "switched",
      origin: { url: "https://mcp.example.org/site" },
    },
  ]) {
    const expected = belt(origin);
    const text = JSON.stringify(expected);
    const replaced = await library.replaceIfUnchanged(
      id,
      review.selected.text,
      text,
      "saved",
    );
    assert.equal(replaced.status, "stored");
    assert.deepEqual(replaced.entry, { ...stored.entry, text });
    const beforeReview = await readFile(path);
    const stale = await returnReviewedExportSelection(review, library);
    assertOriginChange(stale, review, from, to);
    assert.deepEqual(stale.entry, replaced.entry);
    const selected = { ...stale.entry, belt: parse(stale.entry.text, "local") };
    const check = verifyExportPreflightRevision(review.preflight, selected);
    assert.equal(check.ok, false);
    assert.equal(check.reason, "entry_replaced");

    const pending = startReview(stale.entry);
    const cancelled = cancelExportWarningRevisionReturn(pending);
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.completed, false);
    assert.equal(cancelled.selection, null);
    assert.equal(cancelled.exported, false);
    assert.deepEqual(cancelled.warnings, []);
    assert.equal(
      verifyExportPreflightRevision(cancelled.currentPreflight, selected)
        .reason,
      "cancelled",
    );
    // Even a clear, unchanged copy needs a new selection after cancellation.
    const retry = await returnReviewedExportSelection(
      { ...pending, preflight: cancelled.currentPreflight },
      library,
    );
    assertReviewRequired(retry);
    assert.equal(retry.changes.revision, false);
    assert.deepEqual(await readFile(path), beforeReview);

    review = startReview(await library.get(id));
    assert.deepEqual(review.preflight, stale.currentPreflight);
    const file = await confirmAndReadFile(
      library,
      review,
      expected,
      "portable",
    );
    assert.deepEqual(crosscheckExportPins(previousFile, file), {
      ...matchingPins,
      matches: false,
      changedServerOrigins: [{ server, from, to, change }],
    });
    previousFile = file;
    assert.deepEqual(await readFile(path), beforeReview);
    assert.deepEqual(await readdir(root), [`${id}.json`]);
  }
  assert.equal(fetch.mock.callCount(), 0);
});
