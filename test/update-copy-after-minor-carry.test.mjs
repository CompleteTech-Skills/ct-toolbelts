import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  beltUpdateDestination,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  UPDATE_BELT_ACTION,
  submitUpdateBelt,
  updateBeltView,
} from "../packages/picker/src/update-belt-screen.ts";
import { readUpdateResultLibraryReceipt } from "../packages/picker/src/update-result-library-receipt.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const FP_4 = `sha256:${"4".repeat(64)}`;
const FP_5 = `sha256:${"5".repeat(64)}`;
const FP_6 = `sha256:${"6".repeat(64)}`;

const CASES = [
  ["2.1999.7-rc.1+build.42", "2.2000.0"],
  ["1.999.4-alpha.2+meta.9", "1.1000.0"],
];

function skill(name, path, commit) {
  return {
    kind: "skill",
    name,
    repo: "github.com/example-org/sample-skills",
    path,
    commit,
  };
}

function toolServer(server, pkg, tools) {
  return { kind: "tool", server, package: pkg, tools };
}

function siteTools(tools) {
  return toolServer("site-tools", "npm:@example-org/site-tools@1.2.3", tools);
}

function docsTools(tools) {
  return toolServer("docs-tools", "npm:@example-org/docs-tools@2.0.0", tools);
}

function reviewedAdditions() {
  return [
    siteTools([
      { name: "check_links", fingerprint: FP_1 },
      { name: "check_headers", fingerprint: FP_3 },
    ]),
    docsTools([{ name: "check_pages", fingerprint: FP_4 }]),
    siteTools([
      { name: "check_headers", fingerprint: FP_3 },
      { name: "check_sitemap", fingerprint: FP_5 },
    ]),
    skill("link-audit", "skills/link-audit", COMMIT_B),
  ];
}

function parse(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function libraryOptions(root) {
  return {
    root,
    read: (text, origin) => {
      const parsed = parse(text, origin);
      return parsed.ok
        ? {
            ok: true,
            belt: { name: parsed.belt.name, version: parsed.belt.version },
          }
        : parsed;
    },
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  };
}

function answer(choice, name = "") {
  return {
    action: [UPDATE_BELT_ACTION],
    choice: [choice],
    name: [name],
  };
}

function readEntry(entry) {
  assert.ok(entry);
  const parsed = parse(entry.text, entry.origin);
  assert.equal(parsed.ok, true);
  if (!parsed.ok) throw new Error("Expected stored belt to parse");
  return parsed.belt;
}

function description(html, choice, label) {
  const button = html.match(
    new RegExp(`<button[^>]*value="${choice}"[^>]*>${label}</button>`),
  )?.[0];
  assert.ok(button, `Missing ${label} button`);
  const id = button.match(/aria-describedby="([^"]+)"/)?.[1];
  assert.ok(id, `Missing description id for ${label}`);
  const text = html.match(
    new RegExp(`<dt>${label}</dt><dd id="${id}">([^<]+)</dd>`),
  )?.[1];
  assert.ok(text, `Missing description text for ${label}`);
  return text;
}

async function snapshotFiles(root, prefix = "") {
  const dir = prefix ? join(root, prefix) : root;
  const entries = await readdir(dir, { withFileTypes: true });
  const files = new Map();
  for (const entry of entries) {
    const rel = prefix ? join(prefix, entry.name) : entry.name;
    if (entry.isDirectory()) {
      for (const [k, v] of await snapshotFiles(root, rel)) {
        files.set(k, v);
      }
    } else if (entry.isFile()) {
      files.set(rel, await readFile(join(root, rel)));
    }
  }
  return files;
}

async function assertSnapshotUnchanged(root, before, allowNewFiles = false) {
  const after = await snapshotFiles(root);
  if (!allowNewFiles) {
    assert.deepEqual([...after.keys()].sort(), [...before.keys()].sort());
  }
  for (const [rel, bytes] of before) {
    assert.equal(after.has(rel), true, `Missing original file ${rel}`);
    assert.equal(
      Buffer.compare(after.get(rel), bytes),
      0,
      `Original file bytes changed for ${rel}`,
    );
  }
}

function assertToolsJoinedOnce(belt) {
  const siteServers = belt.items.filter(
    (item) => item.kind === "tool" && item.server === "site-tools",
  );
  const docsServers = belt.items.filter(
    (item) => item.kind === "tool" && item.server === "docs-tools",
  );
  assert.equal(siteServers.length, 1);
  assert.equal(docsServers.length, 1);

  assert.deepEqual(siteServers[0].tools, [
    { name: "check_links", fingerprint: FP_1 },
    { name: "check_headers", fingerprint: FP_3 },
    { name: "check_sitemap", fingerprint: FP_5 },
  ]);
  assert.deepEqual(docsServers[0].tools, [
    { name: "check_links", fingerprint: FP_2 },
    { name: "check_pages", fingerprint: FP_4 },
  ]);

  assert.equal(belt.items.filter((item) => item.kind === "skill").length, 2);
}

async function setup(t, label, version) {
  const root = await mkdtemp(
    join(await realpath(tmpdir()), `update-copy-minor-carry-${label}-`),
  );
  t.after(() => rm(root, { recursive: true, force: true }));

  const library = openBeltLibrary(libraryOptions(root));
  const originalDoc = {
    format_version: 1,
    name: "release-belt",
    version,
    description: "Verify a release before publishing.",
    license: "CC-BY-4.0",
    tasks: ["verify a release"],
    category: "testing-and-quality",
    items: [
      skill("site-check", "skills/site-check", COMMIT_A),
      siteTools([{ name: "check_links", fingerprint: FP_1 }]),
      docsTools([{ name: "check_links", fingerprint: FP_2 }]),
    ],
  };

  const originalPut = await library.put(
    JSON.stringify(originalDoc, null, 2),
    "imported",
  );
  assert.equal(originalPut.status, "stored");
  if (originalPut.status !== "stored") {
    throw new Error("Expected original belt to be stored");
  }

  const originalBelt = readEntry(originalPut.entry);
  const offer = offerBeltUpdate(
    originalPut.entry,
    originalBelt,
    reviewedAdditions(),
  );
  assert.ok(offer);
  if (!offer) throw new Error("Expected update offer");

  assert.deepEqual(offer.gained, [
    "site-tools/check_headers",
    "docs-tools/check_pages",
    "site-tools/check_sitemap",
    "link-audit",
  ]);
  assert.deepEqual(offer.conflicts, []);
  assert.deepEqual(offer.choices, ["update", "save-as-new", "not-now"]);

  return {
    root,
    library,
    original: originalPut.entry,
    originalBelt,
    offer,
  };
}

for (const [version, expectedNext] of CASES) {
  test(`update carries minor from ${version} to ${expectedNext} and keeps tools on the right server once`, async (t) => {
    const slug = version.replace(/[^a-z0-9]+/gi, "-");
    const ctx = await setup(t, `update-${slug}`, version);
    assert.equal(ctx.offer.nextVersion, expectedNext);

    const destination = beltUpdateDestination(ctx.offer, ctx.originalBelt);
    assert.equal(destination.origin, "imported");
    const expectedDoc = JSON.parse(destination.text);
    assert.equal(expectedDoc.name, "release-belt");
    assert.equal(expectedDoc.version, expectedNext);
    assertToolsJoinedOnce(expectedDoc);

    const offeredHtml = renderPage(updateBeltView(ctx.offer));
    assert.ok(offeredHtml.includes(`<dd>${version}</dd>`));
    assert.equal(
      description(offeredHtml, "update", "Update belt"),
      `Updates release-belt in place to version ${expectedNext} and keeps its name.`,
    );
    assert.match(
      description(offeredHtml, "save-as-new", "Save as new"),
      /copy at version 1\.0\.0 with the name you enter/i,
    );

    const submission = await submitUpdateBelt(
      ctx.offer,
      ctx.originalBelt,
      answer("update"),
      ctx.library,
    );
    assert.equal(submission.result.status, "updated");
    assert.equal(submission.requiresFreshOffer, false);
    assert.equal(
      submission.view.announcement,
      `Belt "release-belt" updated to version ${expectedNext}.`,
    );
    assert.ok(
      renderUpdate(submission.view).main.includes(
        `Belt &quot;release-belt&quot; updated to version ${expectedNext}.`,
      ),
    );

    const receipt = await readUpdateResultLibraryReceipt(
      ctx.offer,
      submission.result,
      ctx.library,
    );
    assert.equal(receipt.status, "confirmed");
    assert.equal(receipt.current.id, ctx.original.id);
    assert.equal(receipt.current.name, "release-belt");
    assert.equal(receipt.current.version, expectedNext);
    assert.equal(receipt.originalMatchesReviewedCopy, false);

    const reopened = openBeltLibrary(libraryOptions(ctx.root));
    const listed = await reopened.list();
    assert.deepEqual(listed.unreadable, []);
    assert.equal(listed.entries.length, 1);

    const stored = await reopened.get(ctx.original.id);
    assert.ok(stored);
    assert.equal(stored.origin, destination.origin);
    assert.equal(stored.text, destination.text);
    const storedBelt = readEntry(stored);
    assert.equal(storedBelt.name, "release-belt");
    assert.equal(storedBelt.version, expectedNext);
    assert.deepEqual(storedBelt, expectedDoc);
    assertToolsJoinedOnce(storedBelt);
  });

  test(`save-as-new from ${version} starts at 1.0.0 and leaves original bytes untouched`, async (t) => {
    const slug = version.replace(/[^a-z0-9]+/gi, "-");
    const copyName = "release-belt-copy";
    const ctx = await setup(t, `copy-${slug}`, version);
    assert.equal(ctx.offer.nextVersion, expectedNext);

    const beforeFiles = await snapshotFiles(ctx.root);
    const destination = beltUpdateDestination(
      ctx.offer,
      ctx.originalBelt,
      copyName,
    );
    assert.equal(destination.origin, "saved");
    const expectedDoc = JSON.parse(destination.text);
    assert.equal(expectedDoc.name, copyName);
    assert.equal(expectedDoc.version, "1.0.0");
    assertToolsJoinedOnce(expectedDoc);

    const offeredHtml = renderPage(
      updateBeltView(ctx.offer, { name: copyName }),
    );
    assert.ok(offeredHtml.includes(`<dd>${version}</dd>`));
    assert.equal(
      description(offeredHtml, "update", "Update belt"),
      `Updates release-belt in place to version ${expectedNext} and keeps its name.`,
    );
    assert.match(
      description(offeredHtml, "save-as-new", "Save as new"),
      /copy at version 1\.0\.0 with the name you enter/i,
    );

    const submission = await submitUpdateBelt(
      ctx.offer,
      ctx.originalBelt,
      answer("save-as-new", copyName),
      ctx.library,
    );
    assert.equal(submission.result.status, "saved");
    assert.equal(submission.requiresFreshOffer, false);
    assert.notEqual(submission.result.entry.id, ctx.original.id);
    assert.equal(
      submission.view.announcement,
      `Belt saved as "${copyName}" at version 1.0.0.`,
    );

    const receipt = await readUpdateResultLibraryReceipt(
      ctx.offer,
      submission.result,
      ctx.library,
    );
    assert.equal(receipt.status, "confirmed");
    assert.equal(receipt.current.name, copyName);
    assert.equal(receipt.current.version, "1.0.0");
    assert.equal(receipt.originalMatchesReviewedCopy, true);

    await assertSnapshotUnchanged(ctx.root, beforeFiles, true);

    const reopened = openBeltLibrary(libraryOptions(ctx.root));
    const listed = await reopened.list();
    assert.deepEqual(listed.unreadable, []);
    assert.equal(listed.entries.length, 2);

    const originalAfter = await reopened.get(ctx.original.id);
    assert.ok(originalAfter);
    assert.equal(
      Buffer.compare(
        Buffer.from(originalAfter.text, "utf8"),
        Buffer.from(ctx.original.text, "utf8"),
      ),
      0,
    );
    assert.equal(originalAfter.version, version);

    const storedCopy = await reopened.get(submission.result.entry.id);
    assert.ok(storedCopy);
    assert.equal(storedCopy.origin, destination.origin);
    assert.equal(storedCopy.text, destination.text);
    const copyBelt = readEntry(storedCopy);
    assert.equal(copyBelt.name, copyName);
    assert.equal(copyBelt.version, "1.0.0");
    assert.deepEqual(copyBelt, expectedDoc);
    assertToolsJoinedOnce(copyBelt);
  });
}

test("save-as-new collision leaves both belts untouched and retry with another name succeeds", async (t) => {
  const version = "2.1999.7-rc.1+build.42";
  const expectedNext = "2.2000.0";
  const takenName = "release-belt-copy";
  const retryName = "release-belt-copy-2";
  const ctx = await setup(t, "collision-retry", version);

  const competingDoc = {
    format_version: 1,
    name: takenName,
    version: "3.4.5",
    description: "Existing unrelated belt.",
    license: "CC-BY-4.0",
    tasks: ["maintain docs"],
    category: "testing-and-quality",
    items: [
      skill("existing-skill", "skills/existing-skill", COMMIT_C),
      toolServer("other-tools", "npm:@example-org/other-tools@3.0.0", [
        { name: "check_other", fingerprint: FP_6 },
      ]),
    ],
  };
  const competingPut = await ctx.library.put(
    JSON.stringify(competingDoc, null, 2),
    "saved",
  );
  assert.equal(competingPut.status, "stored");
  if (competingPut.status !== "stored") {
    throw new Error("Expected competing belt to be stored");
  }

  const beforeFiles = await snapshotFiles(ctx.root);

  const collision = await submitUpdateBelt(
    ctx.offer,
    ctx.originalBelt,
    answer("save-as-new", takenName),
    ctx.library,
  );
  assert.equal(collision.result.status, "name-taken");
  assert.equal(collision.requiresFreshOffer, false);
  const collisionReceipt = await readUpdateResultLibraryReceipt(
    ctx.offer,
    collision.result,
    ctx.library,
  );
  assert.deepEqual(collisionReceipt, {
    status: "not-written",
    result: { status: "name-taken" },
  });

  const collisionHtml = renderPage(collision.view);
  assert.match(collisionHtml, /already taken/i);
  assert.equal(
    description(collisionHtml, "update", "Update belt"),
    `Updates release-belt in place to version ${expectedNext} and keeps its name.`,
  );
  assert.match(
    description(collisionHtml, "save-as-new", "Save as new"),
    /copy at version 1\.0\.0 with the name you enter/i,
  );
  assert.ok(collisionHtml.includes(`value="${takenName}"`));

  await assertSnapshotUnchanged(ctx.root, beforeFiles, false);

  const retryDestination = beltUpdateDestination(
    ctx.offer,
    ctx.originalBelt,
    retryName,
  );
  assert.equal(retryDestination.origin, "saved");
  const expectedRetryDoc = JSON.parse(retryDestination.text);
  assert.equal(expectedRetryDoc.name, retryName);
  assert.equal(expectedRetryDoc.version, "1.0.0");
  assertToolsJoinedOnce(expectedRetryDoc);

  const retry = await submitUpdateBelt(
    ctx.offer,
    ctx.originalBelt,
    answer("save-as-new", retryName),
    ctx.library,
    { requiresFreshOffer: collision.requiresFreshOffer },
  );
  assert.equal(retry.result.status, "saved");
  assert.equal(retry.requiresFreshOffer, false);
  assert.equal(
    retry.view.announcement,
    `Belt saved as "${retryName}" at version 1.0.0.`,
  );

  const retryReceipt = await readUpdateResultLibraryReceipt(
    ctx.offer,
    retry.result,
    ctx.library,
  );
  assert.equal(retryReceipt.status, "confirmed");
  assert.equal(retryReceipt.current.name, retryName);
  assert.equal(retryReceipt.current.version, "1.0.0");
  assert.equal(retryReceipt.originalMatchesReviewedCopy, true);

  await assertSnapshotUnchanged(ctx.root, beforeFiles, true);

  const reopened = openBeltLibrary(libraryOptions(ctx.root));
  const listed = await reopened.list();
  assert.deepEqual(listed.unreadable, []);
  assert.equal(listed.entries.length, 3);

  const storedOriginal = await reopened.get(ctx.original.id);
  const storedCompeting = await reopened.get(competingPut.entry.id);
  const storedRetry = await reopened.get(retry.result.entry.id);

  assert.equal(storedOriginal.text, ctx.original.text);
  assert.equal(storedOriginal.version, version);
  assert.equal(storedCompeting.text, competingPut.entry.text);
  assert.equal(storedCompeting.version, "3.4.5");

  assert.equal(storedRetry.origin, retryDestination.origin);
  assert.equal(storedRetry.text, retryDestination.text);
  const retryBelt = readEntry(storedRetry);
  assert.equal(retryBelt.name, retryName);
  assert.equal(retryBelt.version, "1.0.0");
  assert.deepEqual(retryBelt, expectedRetryDoc);
  assertToolsJoinedOnce(retryBelt);
});
