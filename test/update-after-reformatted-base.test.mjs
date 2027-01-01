import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";

const members = `items:
  - kind: skill
    name: site-review
    repo: github.com/example-org/skills
    path: skills/site-review
    commit: ${"a".repeat(40)}
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.4.2
    tools:
      - name: check_links
        fingerprint: sha256:${"b".repeat(64)}
      - name: check_images
        fingerprint: sha256:${"e".repeat(64)}
`;

const original = `format_version: 1
name: site-checks
version: 2.4.3
${members}`;

const reformatted = `# Website release checks
name: site-checks
version: 2.4.3
format_version: 1
# Pinned skills and tools
${members}`;

function parse(text) {
  const result = readBelt(text, "local");
  assert.equal(result.ok, true, JSON.stringify(result.problems));
  return result.belt;
}

async function refreshAfterEdit(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "belt-reformat-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = {
    root,
    read: (text) => readBelt(text, "local"),
    // Keep the timestamp identical so only the source text distinguishes the edits.
    now: () => new Date("2026-12-30T12:00:00Z"),
  };
  const library = openBeltLibrary(options);
  const editor = openBeltLibrary(options);
  const saved = await library.put(original, "saved");
  assert.equal(saved.status, "stored");
  const { id } = saved.entry;
  const belt = parse(saved.entry.text);
  const [skill, server] = belt.items;
  const newTool = {
    name: "check_headers",
    fingerprint: `sha256:${"c".repeat(64)}`,
  };
  const newSkill = {
    kind: "skill",
    name: "accessibility",
    repo: "github.com/example-org/skills",
    path: "skills/accessibility",
    commit: "d".repeat(40),
  };
  const expectedItems = structuredClone([
    skill,
    { ...server, tools: [...server.tools, newTool] },
    newSkill,
  ]);
  // The session repeats check_links but omits check_images and site-review.
  const additions = [
    { ...server, tools: [server.tools[0], newTool] },
    newSkill,
  ];
  const offer = offerBeltUpdate(saved.entry, belt, additions);
  assert.ok(offer);
  assert.equal(offer.entry.text, original);
  assert.deepEqual(offer.gained, ["site-tools/check_headers", "accessibility"]);

  const edited = await editor.put(reformatted, "saved", { replace: true });
  assert.equal(edited.status, "stored");
  assert.deepEqual(edited.entry, { ...saved.entry, text: reformatted });
  assert.deepEqual(parse(edited.entry.text), belt);
  const path = join(root, `${id}.json`);
  const bytes = await readFile(path);

  const stale = await answerBeltUpdate({
    library,
    belt,
    offer,
    answer: { choice: "update" },
  });
  assert.equal(stale.status, "changed");
  assert.deepEqual(await readFile(path), bytes);
  assert.deepEqual(await library.list(), {
    entries: [edited.entry],
    unreadable: [],
  });

  const current = await library.get(id);
  assert.ok(current);
  const refreshedBelt = parse(current.text);
  const fresh = offerBeltUpdate(current, refreshedBelt, additions);
  assert.ok(fresh);
  assert.equal(fresh.entry.text, reformatted);
  assert.equal(fresh.nextVersion, "2.5.0");
  assert.deepEqual(fresh.gained, offer.gained);
  assert.deepEqual(fresh.gainedItems, [
    { kind: "tool", server: "site-tools", tools: [newTool] },
    newSkill,
  ]);
  assert.deepEqual(fresh.conflicts, []);
  return {
    review: { library, belt: refreshedBelt, offer: fresh },
    expectedItems,
    id,
    path,
    bytes,
  };
}

test("a refreshed update after a YAML edit keeps the pins and bumps the version once", async (t) => {
  const { review, expectedItems, id } = await refreshAfterEdit(t);
  const result = await answerBeltUpdate({
    ...review,
    answer: { choice: "update" },
  });
  assert.equal(result.status, "updated");
  assert.equal(result.entry.id, id);
  const updated = await review.library.get(id);
  assert.deepEqual(updated, result.entry);
  assert.deepEqual(parse(updated.text), {
    ...review.belt,
    name: "site-checks",
    version: "2.5.0",
    items: expectedItems,
  });
  assert.deepEqual(await review.library.list(), {
    entries: [updated],
    unreadable: [],
  });
});

test("Save as new after a YAML edit leaves the reformatted original byte-for-byte intact", async (t) => {
  const { review, expectedItems, id, path, bytes } = await refreshAfterEdit(t);
  const result = await answerBeltUpdate({
    ...review,
    answer: { choice: "save-as-new", name: "site-checks-plus" },
  });
  assert.equal(result.status, "saved");
  assert.notEqual(result.entry.id, id);
  assert.equal(result.entry.origin, "saved");
  const copy = await review.library.get(result.entry.id);
  assert.deepEqual(copy, result.entry);
  assert.deepEqual(parse(copy.text), {
    ...review.belt,
    name: "site-checks-plus",
    version: "1.0.0",
    items: expectedItems,
  });
  assert.deepEqual(await readFile(path), bytes);
  assert.equal((await review.library.get(id)).text, reformatted);
});
