import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { compareBeltMatchOrigins } from "../packages/core/src/belt-match-origin-comparison.ts";
import { rankBelts } from "../packages/core/src/belt-search.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const skill = {
  kind: "skill",
  name: "review",
  repo: "github.com/example-org/skills",
  path: "skills/review",
  commit: "a".repeat(40),
};
const check = { name: "check", fingerprint: "sha256:" + "b".repeat(64) };
const server = {
  kind: "tool",
  server: "site",
  package: "npm:site@1.2.3",
  tools: [check],
};
const belt = {
  format_version: 1,
  name: "site-review",
  version: "1.2.3-rc.1+build.2",
  license: "CC-BY-4.0",
  category: "testing-and-quality",
  tasks: ["check links", "inspect images"],
  items: [skill, server],
};

function record(data, origin = "saved") {
  const { name, version } = data;
  return {
    id: createHash("sha256")
      .update(origin + "\0" + name)
      .digest("hex"),
    name,
    version,
    origin,
    storedAt: "2026-12-30T00:00:00.000Z",
    text: JSON.stringify(data),
  };
}

async function search(libraryEntries, ...published) {
  const local = await readLibrarySearchSnapshot({
    list: async () => ({ entries: libraryEntries, unreadable: [] }),
  });
  assert.deepEqual(local.unreadable, []);
  if (!published.length) published.push(belt);
  const list = buildBeltList(
    published.map((data) => ({
      name: data.name + ".yaml",
      text: JSON.stringify(data),
    })),
  );
  assert.equal(list.ok, true);
  const matches = rankBelts(belt.tasks, [
    ...local.candidates,
    ...parsePublicBeltList(list.text).map((entry) => ({
      source: "public",
      entry,
    })),
  ]);
  return { matches, libraryEntries, publicList: list.text };
}

const unchanged = { personalOnly: [], publicOnly: [], changed: [] };

test("equal versions still expose changed folder commits and individual tool fingerprints", async () => {
  const newCommit = "c".repeat(64);
  const newCheck = { ...check, fingerprint: "sha256:" + "d".repeat(64) };
  const shared = { ...check, name: "report" };
  const input = await search(
    [
      record({
        ...belt,
        items: [skill, { ...server, tools: [check, shared] }],
      }),
    ],
    {
      ...belt,
      items: [
        { ...server, tools: [shared, newCheck] },
        { ...skill, commit: newCommit },
      ],
    },
  );
  const before = structuredClone(input);
  const [comparison] = compareBeltMatchOrigins(input);
  assert.equal(comparison.name, belt.name);
  assert.deepEqual(
    comparison.options,
    ["saved", "public"].map((source, i) => ({
      rank: i + 1,
      source,
      id: input.matches[i].candidate.entry.id,
      version: belt.version,
      status: "resolved",
      refreshRequired: false,
      covers: true,
      matched: belt.tasks,
      missing: [],
    })),
  );
  const folder = {
    name: skill.name,
    repo: skill.repo,
    path: skill.path,
    commit: skill.commit,
  };
  const tool = {
    server: server.server,
    origin: { package: server.package },
    ...check,
  };
  assert.deepEqual(comparison.differences, {
    skills: {
      ...unchanged,
      changed: [{ personal: folder, public: { ...folder, commit: newCommit } }],
    },
    tools: {
      ...unchanged,
      changed: [{ personal: tool, public: { ...tool, ...newCheck } }],
    },
  });
  comparison.options[0].matched.pop();
  assert.deepEqual(input, before);
});

test("a full public match keeps its rank ahead of a partial import, including gaps", async () => {
  const imported = record(
    { ...belt, version: "2.0.0", tasks: ["inspect images"] },
    "imported",
  );
  const other = record({ ...belt, name: "another", tasks: ["check links"] });
  const input = await search([imported, other]);
  const [comparison] = compareBeltMatchOrigins(input);
  assert.deepEqual(
    comparison.options.map(
      ({ rank, source, version, covers, matched, missing }) => ({
        rank,
        source,
        version,
        covers,
        matched,
        missing,
      }),
    ),
    [
      {
        rank: 1,
        source: "public",
        version: belt.version,
        covers: true,
        matched: belt.tasks,
        missing: [],
      },
      {
        rank: 3,
        source: "imported",
        version: "2.0.0",
        covers: false,
        matched: ["inspect images"],
        missing: ["check links"],
      },
    ],
  );
  assert.deepEqual(comparison.differences, {
    skills: unchanged,
    tools: unchanged,
  });
});

test("same labels on different folders or servers stay separate, and server origins count", async () => {
  const otherSkill = { ...skill, path: "other/review" };
  const otherServer = { ...server, server: "other" };
  const localServer = { kind: "tool", server: "site", tools: [check] };
  const input = await search([
    record({ ...belt, items: [otherSkill, otherServer, localServer] }),
  ]);
  const [{ differences }] = compareBeltMatchOrigins(input);
  assert.deepEqual(
    differences.skills.personalOnly.map((s) => s.path),
    [otherSkill.path],
  );
  assert.deepEqual(
    differences.skills.publicOnly.map((s) => s.path),
    [skill.path],
  );
  assert.deepEqual(differences.skills.changed, []);
  assert.deepEqual(
    differences.tools.personalOnly.map((t) => t.server),
    ["other"],
  );
  assert.deepEqual(differences.tools.publicOnly, []);
  assert.deepEqual(differences.tools.changed, [
    {
      personal: { server: "site", ...check, origin: {} },
      public: { server: "site", ...check, origin: { package: server.package } },
    },
  ]);
});

test("a stale saved match keeps its own discovery data even with valid imported and public copies", async () => {
  const saved = record(belt);
  const imported = record(belt, "imported");
  const input = await search([saved, imported]);
  input.libraryEntries = [record({ ...belt, version: "3.0.0" }), imported];
  const comparisons = compareBeltMatchOrigins(input);
  assert.equal(comparisons.length, 2);
  const [stale, current] = comparisons;
  const [personal, published] = stale.options;
  assert.equal(personal.status, "refresh-required");
  assert.equal(personal.reason, "changed");
  assert.equal(personal.refreshRequired, true);
  assert.equal(personal.id, saved.id);
  assert.equal(personal.source, "saved");
  assert.equal(personal.version, belt.version);
  assert.deepEqual(personal.matched, belt.tasks);
  assert.equal(published.status, "resolved");
  assert.equal(published.source, "public");
  assert.equal(stale.differences, null);
  assert.deepEqual(
    current.options.map((o) => o.source),
    ["imported", "public"],
  );
  assert.deepEqual(current.differences, {
    skills: unchanged,
    tools: unchanged,
  });
});

test("absent or invalid public text leaves the saved option resolved and differences unknown", async () => {
  const input = await search([record(belt)]);
  for (const [publicList, reason] of [
    [undefined, "unavailable"],
    ["{}", "invalid"],
  ]) {
    const [comparison] = compareBeltMatchOrigins({ ...input, publicList });
    const [personal, published] = comparison.options;
    assert.equal(personal.status, "resolved");
    assert.equal(personal.source, "saved");
    assert.equal(published.status, "refresh-required");
    assert.equal(published.reason, reason);
    assert.equal(published.source, "public");
    assert.equal(published.version, belt.version);
    assert.equal(comparison.differences, null);
  }
});

test("only exact display names across personal and public results form pairs", async () => {
  const input = await search([record(belt), record(belt, "imported")], {
    ...belt,
    name: "Site-review",
  });
  assert.deepEqual(compareBeltMatchOrigins(input), []);
  assert.deepEqual(compareBeltMatchOrigins({ matches: [] }), []);
});

test("interleaved names keep each pair in order of its first search rank", async () => {
  const other = { ...belt, name: "website" };
  const input = await search(
    [record(belt), record(other), record(belt, "imported")],
    belt,
    other,
  );
  assert.deepEqual(
    compareBeltMatchOrigins(input).map((pair) =>
      pair.options.map((o) => o.rank),
    ),
    [
      [1, 4],
      [2, 5],
      [3, 4],
    ],
  );
});

test("a same-name record with the wrong identity cannot satisfy a missing import", async () => {
  const input = await search([record(belt, "imported")]);
  const before = structuredClone(input);
  const [pair] = compareBeltMatchOrigins({
    ...input,
    libraryEntries: [record(belt)],
  });
  const [personal, published] = pair.options;
  assert.equal(personal.source, "imported");
  assert.equal(personal.status, "refresh-required");
  assert.equal(personal.reason, "missing");
  assert.equal(published.status, "resolved");
  assert.equal(pair.differences, null);
  assert.deepEqual(input, before);
});
