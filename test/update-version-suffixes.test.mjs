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

const skill = (name, commit) => ({
  kind: "skill",
  name,
  repo: "github.com/example-org/sample-skills",
  path: `skills/${name}`,
  commit,
});

const siteTools = (...tools) => ({
  kind: "tool",
  server: "site-tools",
  package: "npm:@example-org/site-tools@1.2.3",
  tools,
});

const review = skill("site-review", "a".repeat(40));
const audit = skill("image-audit", "b".repeat(40));
const links = { name: "check_links", fingerprint: `sha256:${"1".repeat(64)}` };
const images = {
  name: "check_images",
  fingerprint: `sha256:${"2".repeat(64)}`,
};
const mergedItems = [review, siteTools(links, images), audit];

function read(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function parse(entry) {
  const parsed = read(entry.text, entry.origin);
  assert.equal(parsed.ok, true, JSON.stringify(parsed.problems));
  return parsed.belt;
}

async function exercise(t, { version, nextVersion, origin }, answer) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "belt-suffix-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const open = () =>
    openBeltLibrary({
      root,
      read,
      now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, tick++)),
    });
  const library = open();
  const source = {
    format_version: 1,
    name: "site-check",
    version,
    items: [review, siteTools(links)],
  };
  // Distinct formatting makes a rewrite of the same data visible.
  const text =
    JSON.stringify(source, null, 4).replaceAll("\n", "\r\n") + "\r\n";
  const stored = await library.put(text, origin);
  assert.equal(stored.status, "stored");
  const entry = await library.get(stored.entry.id);
  assert.deepEqual(entry, stored.entry);
  const belt = parse(entry);
  assert.deepEqual(belt, source);

  const offer = offerBeltUpdate(entry, belt, [audit, siteTools(images)]);
  assert.ok(offer);
  assert.equal(offer.nextVersion, nextVersion);
  assert.deepEqual(offer.choices, ["update", "save-as-new", "not-now"]);
  assert.deepEqual(offer.gained, ["image-audit", "site-tools/check_images"]);
  assert.deepEqual(offer.conflicts, []);
  assert.deepEqual(offer.items, mergedItems);

  const result = await answerBeltUpdate({ offer, belt, answer, library });
  const reopened = open();
  const original = await reopened.get(stored.entry.id);
  assert.ok(original);
  if (answer.choice !== "update") {
    assert.equal(original.text, text);
    assert.deepEqual(original, stored.entry);
    assert.deepEqual(parse(original), source);
  }
  return { result, reopened, original, source, offer };
}

for (const scenario of [
  { version: "2.9.7-rc.2", nextVersion: "2.10.0", origin: "imported" },
  { version: "0.4.12+build.007", nextVersion: "0.5.0", origin: "saved" },
  {
    version: "3.9007199254740992.8-beta.1+build.42",
    nextVersion: "3.9007199254740993.0",
    origin: "imported",
  },
]) {
  test(`update ${scenario.version} keeps the name and stores the offered minor version`, async (t) => {
    const { result, reopened, original, source, offer } = await exercise(
      t,
      scenario,
      { choice: "update" },
    );
    assert.equal(result.status, "updated");
    assert.equal(result.entry.id, offer.entry.id);
    assert.equal(result.entry.name, source.name);
    assert.equal(result.entry.origin, scenario.origin);
    assert.equal(result.entry.version, offer.nextVersion);
    assert.deepEqual(original, result.entry);
    assert.deepEqual(parse(original), {
      ...source,
      version: scenario.nextVersion,
      items: mergedItems,
    });
    assert.deepEqual(await reopened.list(), {
      entries: [original],
      unreadable: [],
    });
  });

  test(`save as new from ${scenario.version} starts at 1.0.0 and preserves the original bytes`, async (t) => {
    const name = "site-check-copy";
    const { result, reopened, original, source } = await exercise(t, scenario, {
      choice: "save-as-new",
      name,
    });
    assert.equal(result.status, "saved");
    assert.notEqual(result.entry.id, original.id);
    assert.equal(result.entry.origin, "saved");
    assert.equal(result.entry.name, name);
    assert.equal(result.entry.version, "1.0.0");
    const copy = await reopened.get(result.entry.id);
    assert.deepEqual(copy, result.entry);
    assert.deepEqual(parse(copy), {
      ...source,
      name,
      version: "1.0.0",
      items: mergedItems,
    });
    assert.deepEqual(await reopened.list(), {
      entries: [original, copy],
      unreadable: [],
    });
  });

  test(`declining the update to a belt at ${scenario.version} leaves only the original bytes`, async (t) => {
    const { result, reopened, original } = await exercise(t, scenario, {
      choice: "not-now",
    });
    assert.deepEqual(result, { status: "not-saved" });
    assert.deepEqual(await reopened.list(), {
      entries: [original],
      unreadable: [],
    });
  });
}
