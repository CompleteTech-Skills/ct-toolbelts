import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  UPDATE_BELT_ACTION,
  submitUpdateBelt,
  updateBeltView,
} from "../packages/picker/src/update-belt-screen.ts";

const KEPT_COMMIT = "1".repeat(40);
const REVIEWED_COMMIT = "2".repeat(40);
const NEW_COMMIT = "3".repeat(40);
const KEPT_FINGERPRINT = `sha256:${"a".repeat(64)}`;
const REVIEWED_FINGERPRINT = `sha256:${"b".repeat(64)}`;
const NEW_FINGERPRINT = `sha256:${"c".repeat(64)}`;
const FIXED_NOW = new Date("2026-12-30T12:00:00.000Z");

const originalBelt = {
  format_version: 1,
  name: "mixed-review",
  version: "2.4.1",
  description: "Review mixed item changes.",
  license: "CC-BY-4.0",
  tasks: ["review mixed item changes"],
  category: "testing-and-quality",
  items: [
    {
      kind: "skill",
      name: "site-check",
      repo: "github.com/example-org/sample-skills",
      path: "skills/site-check",
      commit: KEPT_COMMIT,
    },
    {
      kind: "tool",
      server: "site-tools",
      package: "npm:@example-org/site-tools@1.2.3",
      tools: [{ name: "check_links", fingerprint: KEPT_FINGERPRINT }],
    },
  ],
};

const reviewedItems = [
  {
    kind: "skill",
    name: "site-check",
    repo: "github.com/example-org/sample-skills",
    path: "skills/site-check",
    commit: REVIEWED_COMMIT,
  },
  {
    kind: "tool",
    server: "site-tools",
    package: "npm:@example-org/site-tools@1.2.3",
    tools: [
      { name: "check_links", fingerprint: REVIEWED_FINGERPRINT },
      { name: "check_headers", fingerprint: NEW_FINGERPRINT },
    ],
  },
  {
    kind: "skill",
    name: "link-audit",
    repo: "github.com/example-org/sample-skills",
    path: "skills/link-audit",
    commit: NEW_COMMIT,
  },
];

async function createLibrary(t) {
  const dir = await mkdtemp(join(tmpdir(), "ct-update-mixed-review-"));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const library = openBeltLibrary({
    root: dir,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => FIXED_NOW,
  });
  const stored = await library.put(
    JSON.stringify(originalBelt, null, 2),
    "imported",
  );
  assert.equal(stored.status, "stored");
  return { library, entry: stored.entry };
}

function assertStoredReview(text, origin, expectedName, expectedVersion) {
  const parsed = readBelt(text, origin);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.name, expectedName);
  assert.equal(parsed.belt.version, expectedVersion);

  const retainedSkill = parsed.belt.items.find(
    (item) => item.kind === "skill" && item.name === "site-check",
  );
  assert.ok(retainedSkill);
  assert.equal(retainedSkill.commit, KEPT_COMMIT);
  assert.notEqual(retainedSkill.commit, REVIEWED_COMMIT);

  const retainedServer = parsed.belt.items.find(
    (item) => item.kind === "tool" && item.server === "site-tools",
  );
  assert.ok(retainedServer);
  assert.deepEqual(retainedServer.tools, [
    { name: "check_links", fingerprint: KEPT_FINGERPRINT },
    { name: "check_headers", fingerprint: NEW_FINGERPRINT },
  ]);
  assert.notEqual(
    retainedServer.tools.find((tool) => tool.name === "check_links")
      ?.fingerprint,
    REVIEWED_FINGERPRINT,
  );

  const newSkill = parsed.belt.items.find(
    (item) => item.kind === "skill" && item.name === "link-audit",
  );
  assert.ok(newSkill);
  assert.equal(newSkill.commit, NEW_COMMIT);
}

function assertAddedItemDetails(html, gained) {
  if (html.includes(`<strong>site-tools</strong>`)) {
    assert.ok(html.includes(`<code>npm:@example-org/site-tools@1.2.3</code>`));
    assert.ok(html.includes(`<code>check_headers</code>`));
    assert.ok(html.includes(`<code>${NEW_FINGERPRINT}</code>`));
    assert.ok(html.includes(`<strong>link-audit</strong>`));
    assert.ok(
      html.includes(`<code>github.com/example-org/sample-skills</code>`),
    );
    assert.ok(html.includes(`<code>skills/link-audit</code>`));
    assert.ok(html.includes(`<code>${NEW_COMMIT}</code>`));
    return;
  }

  for (const item of gained) assert.ok(html.includes(item));
}

test("mixed update review preserves conflicts and gains for update and save-as-new", async (t) => {
  await t.test(
    "update keeps the original name and advances its version",
    async (t) => {
      const { library, entry } = await createLibrary(t);
      const offer = offerBeltUpdate(entry, originalBelt, reviewedItems);
      assert.ok(offer);
      assert.deepEqual(offer.gained, [
        "site-tools/check_headers",
        "link-audit",
      ]);
      assert.deepEqual(offer.conflicts, [
        "site-check",
        "site-tools/check_links",
      ]);

      const html = renderPage(updateBeltView(offer));
      assertAddedItemDetails(html, offer.gained);
      for (const conflict of offer.conflicts)
        assert.ok(html.includes(conflict));
      assert.ok(html.includes(KEPT_COMMIT));
      assert.ok(html.includes(KEPT_FINGERPRINT));
      assert.ok(!html.includes(REVIEWED_COMMIT));
      assert.ok(!html.includes(REVIEWED_FINGERPRINT));

      const submitted = await submitUpdateBelt(
        offer,
        originalBelt,
        { action: [UPDATE_BELT_ACTION], choice: ["update"] },
        library,
      );
      assert.equal(submitted.result.status, "updated");
      assertStoredReview(
        submitted.result.entry.text,
        "portable",
        "mixed-review",
        "2.5.0",
      );
    },
  );

  await t.test(
    "save-as-new keeps the original and stores a renamed version 1 belt",
    async (t) => {
      const { library, entry } = await createLibrary(t);
      const originalText = entry.text;
      const offer = offerBeltUpdate(entry, originalBelt, reviewedItems);
      assert.ok(offer);
      assert.deepEqual(offer.gained, [
        "site-tools/check_headers",
        "link-audit",
      ]);
      assert.deepEqual(offer.conflicts, [
        "site-check",
        "site-tools/check_links",
      ]);

      const html = renderPage(updateBeltView(offer));
      assertAddedItemDetails(html, offer.gained);
      for (const conflict of offer.conflicts)
        assert.ok(html.includes(conflict));
      assert.ok(html.includes(KEPT_COMMIT));
      assert.ok(html.includes(KEPT_FINGERPRINT));
      assert.ok(!html.includes(REVIEWED_COMMIT));
      assert.ok(!html.includes(REVIEWED_FINGERPRINT));

      const submitted = await submitUpdateBelt(
        offer,
        originalBelt,
        {
          action: [UPDATE_BELT_ACTION],
          choice: ["save-as-new"],
          name: ["mixed-review-copy"],
        },
        library,
      );
      assert.equal(submitted.result.status, "saved");

      const original = await library.get(entry.id);
      assert.ok(original);
      assert.equal(original.text, originalText);
      assert.equal(original.name, "mixed-review");
      assert.equal(original.version, "2.4.1");

      const saved = await library.get(submitted.result.entry.id);
      assert.ok(saved);
      assert.equal(saved.origin, "saved");
      assertStoredReview(saved.text, "local", "mixed-review-copy", "1.0.0");
    },
  );
});
