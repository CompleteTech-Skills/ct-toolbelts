import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { updateBeltView } from "../packages/picker/src/update-belt-screen.ts";

const COMMIT_OLD = "a".repeat(40);
const COMMIT_NEW = "b".repeat(40);
const FP_OLD = `sha256:${"1".repeat(64)}`;
const FP_CONFLICT = `sha256:${"2".repeat(64)}`;
const FP_ONE = `sha256:${"3".repeat(64)}`;
const FP_TWO = `sha256:${"4".repeat(64)}`;
const REPO = "github.com/example-org/skills";

const skill = (path, commit) => ({
  kind: "skill",
  name: "guide",
  repo: REPO,
  path,
  commit,
});

const toolServer = (tools) => ({
  kind: "tool",
  server: "site-tools",
  package: "npm:@example/site-tools@1.0.0",
  tools,
});

function section(html, title) {
  const match = new RegExp(`<h3>${title}</h3>([\\s\\S]*?)</section>`).exec(
    html,
  );
  assert.ok(match, `expected ${title} section`);
  return match[1];
}

test("reviews exact added item details in update and save-as-new views without mutation", () => {
  const original = {
    format_version: 1,
    name: "sample-belt",
    version: "1.2.3",
    items: [
      skill("skills/one", COMMIT_OLD),
      toolServer([{ name: "check_links", fingerprint: FP_OLD }]),
    ],
  };
  const entry = {
    id: "entry-1",
    origin: "imported",
    storedAt: "2026-12-30T00:00:00.000Z",
    name: original.name,
    version: original.version,
    text: JSON.stringify(original),
  };
  const proposed = [
    skill("skills/one", COMMIT_NEW),
    skill("skills/two", COMMIT_NEW),
    toolServer([
      { name: "check_links", fingerprint: FP_CONFLICT },
      { name: "check_headers", fingerprint: FP_ONE },
      { name: "read_meta", fingerprint: FP_TWO },
    ]),
  ];
  const offer = offerBeltUpdate(entry, original, proposed);
  assert.ok(offer);
  assert.deepEqual(offer.conflicts, ["guide", "site-tools/check_links"]);
  assert.deepEqual(offer.gained, [
    "guide",
    "site-tools/check_headers",
    "site-tools/read_meta",
  ]);
  const before = JSON.stringify(offer);
  const detailsForUpdate = section(
    renderPage(updateBeltView(offer)),
    "Added items",
  );
  const detailsForSaveAsNew = section(
    renderPage(updateBeltView(offer, { name: "sample-belt-copy" })),
    "Added items",
  );
  const conflicts = section(renderPage(updateBeltView(offer)), "Conflicts");

  for (const details of [detailsForUpdate, detailsForSaveAsNew]) {
    assert.match(details, /guide/);
    assert.match(details, /skills\/two/);
    assert.match(details, new RegExp(COMMIT_NEW));
    assert.match(details, /site-tools/);
    assert.match(details, /check_headers/);
    assert.match(details, new RegExp(FP_ONE));
    assert.match(details, /read_meta/);
    assert.match(details, new RegExp(FP_TWO));
    assert.doesNotMatch(details, /skills\/one/);
    assert.doesNotMatch(details, /check_links/);
  }
  assert.match(conflicts, /ambiguous conflict label/);
  assert.doesNotMatch(conflicts, new RegExp(COMMIT_NEW));
  assert.match(conflicts, new RegExp(FP_OLD));
  assert.doesNotMatch(conflicts, new RegExp(FP_CONFLICT));
  assert.equal(JSON.stringify(offer), before);
  const reread = readBelt(entry.text, "portable");
  assert.equal(reread.ok, true);
  assert.deepEqual(reread.belt.items, original.items);
});
