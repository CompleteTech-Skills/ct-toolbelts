import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const OLD_NAME = "shared-workflow";
const COPY_NAME = "shared-workflow-archive";
const REUSED_VERSION = "1.0.0";

const COMMIT_KEPT = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const COMMIT_SPLIT_OLD = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const COMMIT_REUSED = "cccccccccccccccccccccccccccccccccccccccc";

function beltId(origin, name) {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeBelt({
  name,
  version,
  description,
  category,
  tasks,
  skillName,
  repo,
  path,
  commit,
}) {
  return `${[
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    `category: ${category}`,
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    `    repo: ${repo}`,
    `    path: ${path}`,
    `    commit: ${commit}`,
  ].join("\n")}\n`;
}

function makeClock() {
  let seconds = 0;
  return () => new Date(Date.UTC(2027, 0, 1, 12, 0, seconds++));
}

function openLibrary(root, now) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now,
  });
}

function readSkillPins(text, origin) {
  const parsed = readForLibrary(text, origin);
  assert.equal(parsed.ok, true);
  assert.equal("origin" in parsed.belt, false);
  return parsed.belt.items
    .filter((item) => item.kind === "skill")
    .map((item) => ({
      name: item.name,
      repo: item.repo,
      path: item.path,
      commit: item.commit,
    }));
}

function sortByNameAndId(items) {
  return [...items].sort((a, b) =>
    a.name < b.name
      ? -1
      : a.name > b.name
        ? 1
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0,
  );
}

function summarizeSnapshot(snapshot) {
  assert.deepEqual(snapshot.unreadable, []);
  return sortByNameAndId(
    snapshot.candidates.map(({ source, entry }) => ({
      source,
      id: entry.id,
      name: entry.name,
      version: entry.version,
      description: entry.description,
      category: entry.category,
      tasks: entry.tasks,
    })),
  );
}

function expectedDiscovery(entry, spec) {
  return {
    source: entry.origin,
    id: entry.id,
    name: spec.name,
    version: spec.version,
    description: spec.description,
    category: { value: spec.category, origin: "stated" },
    tasks: {
      value: spec.tasks.map((task) => {
        const space = task.indexOf(" ");
        return {
          verb: task.slice(0, space),
          object: task.slice(space + 1),
        };
      }),
      origin: "stated",
    },
  };
}

function expectedSkillPin(spec) {
  return [
    {
      name: spec.skillName,
      repo: spec.repo,
      path: spec.path,
      commit: spec.commit,
    },
  ];
}

async function assertReadersAgree({
  root,
  heldReader,
  now,
  expectedItems,
  searchChecks,
}) {
  const freshReader = openLibrary(root, now);
  const expectedEntries = sortByNameAndId(
    expectedItems.map((item) => item.entry),
  );
  const expectedDetailed = expectedEntries.map(
    ({ id, origin, storedAt, name, version }) => ({
      id,
      origin,
      storedAt,
      name,
      version,
    }),
  );
  const expectedDiscoverySummary = sortByNameAndId(
    expectedItems.map((item) => expectedDiscovery(item.entry, item.spec)),
  );

  for (const reader of [heldReader, freshReader]) {
    const listing = await reader.list();
    assert.deepEqual(listing.unreadable, []);
    assert.deepEqual(listing.entries, expectedEntries);

    const detailed = await reader.listDetailed();
    assert.deepEqual(detailed.unreadable, []);
    assert.deepEqual(detailed.rejected, []);
    assert.deepEqual(detailed.entries, expectedDetailed);

    for (const { entry, spec } of expectedItems) {
      const readByGet = await reader.get(entry.id);
      const readByThrow = await reader.readOrThrow(entry.id);
      assert.deepEqual(readByGet, entry);
      assert.deepEqual(readByThrow, entry);
      assert.equal(readByGet.origin, entry.origin);
      assert.equal(readByGet.name, spec.name);
      assert.equal(readByGet.version, spec.version);
      assert.equal(readByGet.text, spec.text);
      assert.deepEqual(
        readSkillPins(readByGet.text, entry.origin),
        expectedSkillPin(spec),
      );
    }

    const snapshot = await readLibrarySearchSnapshot(reader);
    assert.deepEqual(summarizeSnapshot(snapshot), expectedDiscoverySummary);

    for (const check of searchChecks) {
      const result = await searchBelts({
        needs: [check.need],
        local: async () => snapshot.candidates,
        publicBelts: async () => [],
      });
      assert.deepEqual(
        result.matches.map(({ candidate }) => ({
          source: candidate.source,
          id: candidate.entry.id,
          name: candidate.entry.name,
          version: candidate.entry.version,
        })),
        check.expected,
      );
    }
  }

  const heldListing = await heldReader.list();
  const freshListing = await freshReader.list();
  assert.deepEqual(heldListing, freshListing);

  const heldDetailed = await heldReader.listDetailed();
  const freshDetailed = await freshReader.listDetailed();
  assert.deepEqual(heldDetailed, freshDetailed);

  const files = (await readdir(root)).sort();
  assert.equal(
    files.some((name) => name.startsWith(".belt-")),
    false,
  );
  assert.deepEqual(
    files,
    expectedEntries.map((entry) => `${entry.id}.json`).sort(),
  );
}

for (const { keptOrigin, splitOrigin } of [
  { keptOrigin: "saved", splitOrigin: "imported" },
  { keptOrigin: "imported", splitOrigin: "saved" },
]) {
  test(`${keptOrigin} keeps ${OLD_NAME} while ${splitOrigin} copies to ${COPY_NAME} and reuses ${OLD_NAME} at version ${REUSED_VERSION}`, async (t) => {
    const root = await realpath(
      await mkdtemp(join(await realpath(tmpdir()), "library-origin-split-")),
    );
    t.after(() => rm(root, { recursive: true, force: true }));

    const now = makeClock();
    const writer = openLibrary(root, now);
    const heldReader = openLibrary(root, now);

    const keptSpec = {
      name: OLD_NAME,
      version: REUSED_VERSION,
      description: "Kept workflow for checking release archives.",
      category: "testing-and-quality",
      tasks: ["verify release archives"],
      skillName: "archive-verify",
      repo: "github.com/example-org/kept-skills",
      path: "skills/archive-verify",
      commit: COMMIT_KEPT,
    };
    keptSpec.text = makeBelt(keptSpec);

    const splitOldSpec = {
      name: OLD_NAME,
      version: REUSED_VERSION,
      description: "Original split workflow for inspecting draft manifests.",
      category: "data-and-analysis",
      tasks: ["inspect draft manifests"],
      skillName: "manifest-inspect",
      repo: "github.com/example-org/split-skills",
      path: "skills/manifest-inspect",
      commit: COMMIT_SPLIT_OLD,
    };
    splitOldSpec.text = makeBelt(splitOldSpec);

    const keptPut = await writer.put(keptSpec.text, keptOrigin);
    const splitOldPut = await writer.put(splitOldSpec.text, splitOrigin);
    assert.equal(keptPut.status, "stored");
    assert.equal(splitOldPut.status, "stored");
    assert.equal(keptPut.entry.id, beltId(keptOrigin, OLD_NAME));
    assert.equal(splitOldPut.entry.id, beltId(splitOrigin, OLD_NAME));
    assert.notEqual(keptPut.entry.id, splitOldPut.entry.id);
    assert.equal(keptPut.entry.name, OLD_NAME);
    assert.equal(splitOldPut.entry.name, OLD_NAME);
    assert.equal(keptPut.entry.version, REUSED_VERSION);
    assert.equal(splitOldPut.entry.version, REUSED_VERSION);

    await assertReadersAgree({
      root,
      heldReader,
      now,
      expectedItems: [
        { entry: keptPut.entry, spec: keptSpec },
        { entry: splitOldPut.entry, spec: splitOldSpec },
      ],
      searchChecks: [
        {
          need: "release archives",
          expected: [
            {
              source: keptOrigin,
              id: keptPut.entry.id,
              name: OLD_NAME,
              version: REUSED_VERSION,
            },
          ],
        },
        {
          need: "draft manifests",
          expected: [
            {
              source: splitOrigin,
              id: splitOldPut.entry.id,
              name: OLD_NAME,
              version: REUSED_VERSION,
            },
          ],
        },
      ],
    });

    // Copy the split origin entry under a different name using supported library operations.
    const toCopy = await writer.get(splitOldPut.entry.id);
    assert.deepEqual(toCopy, splitOldPut.entry);
    const copiedText = toCopy.text.replace(
      `name: ${OLD_NAME}`,
      `name: ${COPY_NAME}`,
    );
    assert.notEqual(copiedText, toCopy.text);
    const copiedSpec = {
      ...splitOldSpec,
      name: COPY_NAME,
      text: copiedText,
    };

    const copiedPut = await writer.put(copiedText, splitOrigin);
    assert.equal(copiedPut.status, "stored");
    assert.equal(copiedPut.entry.id, beltId(splitOrigin, COPY_NAME));
    assert.notEqual(copiedPut.entry.id, keptPut.entry.id);
    assert.notEqual(copiedPut.entry.id, splitOldPut.entry.id);
    assert.equal(copiedPut.entry.origin, splitOrigin);
    assert.equal(copiedPut.entry.name, COPY_NAME);
    assert.equal(copiedPut.entry.version, REUSED_VERSION);

    await assertReadersAgree({
      root,
      heldReader,
      now,
      expectedItems: [
        { entry: keptPut.entry, spec: keptSpec },
        { entry: splitOldPut.entry, spec: splitOldSpec },
        { entry: copiedPut.entry, spec: copiedSpec },
      ],
      searchChecks: [
        {
          need: "release archives",
          expected: [
            {
              source: keptOrigin,
              id: keptPut.entry.id,
              name: OLD_NAME,
              version: REUSED_VERSION,
            },
          ],
        },
        {
          need: "draft manifests",
          expected: [
            {
              source: splitOrigin,
              id: splitOldPut.entry.id,
              name: OLD_NAME,
              version: REUSED_VERSION,
            },
            {
              source: splitOrigin,
              id: copiedPut.entry.id,
              name: COPY_NAME,
              version: REUSED_VERSION,
            },
          ],
        },
      ],
    });

    // Replace the original name in the split origin with unrelated contents reusing version 1.0.0.
    const reusedSpec = {
      name: OLD_NAME,
      version: REUSED_VERSION,
      description: "Unrelated replacement for formatting meeting summaries.",
      category: "writing-and-content",
      tasks: ["format meeting summaries"],
      skillName: "summary-format",
      repo: "github.com/example-org/reused-skills",
      path: "skills/summary-format",
      commit: COMMIT_REUSED,
    };
    reusedSpec.text = makeBelt(reusedSpec);

    // Cross-origin replacement using the wrong origin must be refused with no side effects.
    const rawBeforeWrongOrigin = await readFile(
      join(root, `${splitOldPut.entry.id}.json`),
      "utf8",
    );
    const wrongOriginReplace = await writer.replaceIfUnchanged(
      splitOldPut.entry.id,
      splitOldPut.entry.text,
      reusedSpec.text,
      keptOrigin,
    );
    assert.deepEqual(wrongOriginReplace, { status: "changed" });
    assert.equal(
      await readFile(join(root, `${splitOldPut.entry.id}.json`), "utf8"),
      rawBeforeWrongOrigin,
    );

    const reusedPut = await writer.replaceIfUnchanged(
      splitOldPut.entry.id,
      splitOldPut.entry.text,
      reusedSpec.text,
      splitOrigin,
    );
    assert.equal(reusedPut.status, "stored");
    assert.equal(reusedPut.entry.id, splitOldPut.entry.id);
    assert.equal(reusedPut.entry.origin, splitOrigin);
    assert.equal(reusedPut.entry.name, OLD_NAME);
    assert.equal(reusedPut.entry.version, REUSED_VERSION);
    assert.equal(reusedPut.entry.text, reusedSpec.text);

    // A stale replacement against the previous split contents must be refused with no side effects.
    const filesBeforeStale = (await readdir(root)).sort();
    const rawReusedBeforeStale = await readFile(
      join(root, `${reusedPut.entry.id}.json`),
      "utf8",
    );
    const staleReplace = await writer.replaceIfUnchanged(
      splitOldPut.entry.id,
      splitOldPut.entry.text,
      copiedText,
      splitOrigin,
    );
    assert.deepEqual(staleReplace, { status: "changed" });
    assert.deepEqual((await readdir(root)).sort(), filesBeforeStale);
    assert.equal(
      await readFile(join(root, `${reusedPut.entry.id}.json`), "utf8"),
      rawReusedBeforeStale,
    );

    await assertReadersAgree({
      root,
      heldReader,
      now,
      expectedItems: [
        { entry: keptPut.entry, spec: keptSpec },
        { entry: reusedPut.entry, spec: reusedSpec },
        { entry: copiedPut.entry, spec: copiedSpec },
      ],
      searchChecks: [
        {
          need: "release archives",
          expected: [
            {
              source: keptOrigin,
              id: keptPut.entry.id,
              name: OLD_NAME,
              version: REUSED_VERSION,
            },
          ],
        },
        {
          need: "draft manifests",
          expected: [
            {
              source: splitOrigin,
              id: copiedPut.entry.id,
              name: COPY_NAME,
              version: REUSED_VERSION,
            },
          ],
        },
        {
          need: "meeting summaries",
          expected: [
            {
              source: splitOrigin,
              id: reusedPut.entry.id,
              name: OLD_NAME,
              version: REUSED_VERSION,
            },
          ],
        },
      ],
    });

    // Origin metadata remains outside the belt document on disk.
    for (const entry of [keptPut.entry, reusedPut.entry, copiedPut.entry]) {
      const diskRecord = JSON.parse(
        await readFile(join(root, `${entry.id}.json`), "utf8"),
      );
      assert.equal(diskRecord.format, 1);
      assert.equal(diskRecord.origin, entry.origin);
      assert.equal(diskRecord.text, entry.text);
      const parsed = readForLibrary(diskRecord.text, diskRecord.origin);
      assert.equal(parsed.ok, true);
      assert.equal("origin" in parsed.belt, false);
    }
  });
}
