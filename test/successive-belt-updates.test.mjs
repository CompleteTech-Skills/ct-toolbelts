import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";

const COMMIT_BASE = "1".repeat(40);
const COMMIT_NEW = "2".repeat(40);
const FP_BASE = `sha256:${"a".repeat(64)}`;
const FP_ADDED = `sha256:${"b".repeat(64)}`;

function initialBelt() {
  return {
    format_version: 1,
    name: "release-belt",
    version: "1.2.3",
    description: "Check a site before release.",
    license: "CC-BY-4.0",
    tasks: ["check a website", "review release readiness"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "site-check",
        repo: "github.com/example-org/release-skills",
        path: "skills/site-check",
        commit: COMMIT_BASE,
      },
      {
        kind: "tool",
        server: "site-tools",
        package: "npm:@example-org/site-tools@1.2.3",
        tools: [{ name: "check_links", fingerprint: FP_BASE }],
      },
    ],
  };
}

function toolGain() {
  return {
    kind: "tool",
    server: "site-tools",
    package: "npm:@example-org/site-tools@1.2.3",
    tools: [{ name: "check_headers", fingerprint: FP_ADDED }],
  };
}

function skillGain() {
  return {
    kind: "skill",
    name: "release-audit",
    repo: "github.com/example-org/release-skills",
    path: "skills/release-audit",
    commit: COMMIT_NEW,
  };
}

function openLibrary(root) {
  return openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  });
}

async function setup(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "belt-updates-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openLibrary(root);
  const belt = initialBelt();
  const stored = await library.put(JSON.stringify(belt, null, 2), "saved");
  assert.equal(stored.status, "stored");
  return { root, belt, entry: stored.entry, library };
}

async function firstUpdate(fixture) {
  const firstOffer = offerBeltUpdate(fixture.entry, fixture.belt, [toolGain()]);
  assert.ok(firstOffer);
  assert.deepEqual(firstOffer.gained, ["site-tools/check_headers"]);
  assert.equal(firstOffer.nextVersion, "1.3.0");
  const firstResult = await answerBeltUpdate({
    offer: firstOffer,
    belt: fixture.belt,
    answer: { choice: "update" },
    library: fixture.library,
  });
  assert.equal(firstResult.status, "updated");

  const reopened = openLibrary(fixture.root);
  const entry = await reopened.get(fixture.entry.id);
  assert.ok(entry);
  const parsed = readBelt(entry.text, "local");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.belt.version, "1.3.0");
  return { root: fixture.root, library: reopened, entry, belt: parsed.belt };
}

function assertPreservedDetails(belt, expectedVersion) {
  assert.equal(belt.version, expectedVersion);
  assert.equal(belt.description, "Check a site before release.");
  assert.deepEqual(belt.tasks, ["check a website", "review release readiness"]);
}

test("successive updates merge new gains from the reopened saved revision", async (t) => {
  const first = await firstUpdate(await setup(t));
  const repeatedTool = toolGain();
  const newSkill = skillGain();
  const secondOffer = offerBeltUpdate(first.entry, first.belt, [
    repeatedTool,
    newSkill,
  ]);

  assert.ok(secondOffer);
  assert.deepEqual(secondOffer.gained, ["release-audit"]);
  assert.equal(secondOffer.nextVersion, "1.4.0");
  const secondResult = await answerBeltUpdate({
    offer: secondOffer,
    belt: first.belt,
    answer: { choice: "update" },
    library: first.library,
  });
  assert.equal(secondResult.status, "updated");

  const library = openLibrary(first.root);
  const entry = await library.get(first.entry.id);
  assert.ok(entry);
  const parsed = readBelt(entry.text, "local");
  assert.equal(parsed.ok, true);
  assertPreservedDetails(parsed.belt, "1.4.0");
  assert.deepEqual(
    parsed.belt.items
      .find((item) => item.kind === "tool")
      .tools.map((tool) => tool.name),
    ["check_links", "check_headers"],
  );
  assert.ok(
    parsed.belt.items.some(
      (item) => item.kind === "skill" && item.name === "release-audit",
    ),
  );
  assert.equal(
    offerBeltUpdate(entry, parsed.belt, [repeatedTool, newSkill]),
    null,
  );
});

test("save-as-new from the second offer keeps the first update intact", async (t) => {
  const first = await firstUpdate(await setup(t));
  const repeatedTool = toolGain();
  const newSkill = skillGain();
  const secondOffer = offerBeltUpdate(first.entry, first.belt, [
    repeatedTool,
    newSkill,
  ]);
  assert.ok(secondOffer);
  assert.deepEqual(secondOffer.gained, ["release-audit"]);

  const saved = await answerBeltUpdate({
    offer: secondOffer,
    belt: first.belt,
    answer: { choice: "save-as-new", name: "release-belt-plus" },
    library: first.library,
  });
  assert.equal(saved.status, "saved");

  const library = openLibrary(first.root);
  const original = await library.get(first.entry.id);
  assert.ok(original);
  const originalBelt = readBelt(original.text, "local");
  assert.equal(originalBelt.ok, true);
  assertPreservedDetails(originalBelt.belt, "1.3.0");
  assert.equal(
    originalBelt.belt.items.some(
      (item) => item.kind === "skill" && item.name === "release-audit",
    ),
    false,
  );
  assert.ok(
    originalBelt.belt.items
      .find((item) => item.kind === "tool")
      .tools.some((tool) => tool.name === "check_headers"),
  );

  const copy = await library.get(saved.entry.id);
  assert.ok(copy);
  const copyBelt = readBelt(copy.text, "local");
  assert.equal(copyBelt.ok, true);
  assertPreservedDetails(copyBelt.belt, "1.0.0");
  assert.ok(
    copyBelt.belt.items.some(
      (item) => item.kind === "skill" && item.name === "release-audit",
    ),
  );
  assert.ok(
    copyBelt.belt.items
      .find((item) => item.kind === "tool")
      .tools.some((tool) => tool.name === "check_headers"),
  );
});
