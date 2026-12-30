import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { resolveBeltMatch } from "../packages/core/src/belt-result-resolution.ts";
import { discoverBelts } from "../packages/core/src/offline-belt-discovery.ts";
import { createPublicBeltIndex } from "../packages/core/src/public-belt-index.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";

const INDEX_URL = "https://example.test/belts/index.json";
const COMMIT_SAVED = "111111111111111111111111111111111111111a";
const COMMIT_IMPORTED = "222222222222222222222222222222222222222b";
const COMMIT_PUBLIC = "333333333333333333333333333333333333333c";
const COMMIT_REPLACE = "444444444444444444444444444444444444444d";
const FINGERPRINT = "sha256:" + "a".repeat(64);
const NOW = new Date("2026-12-30T12:00:00.000Z");

function localId(origin, name) {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function beltYaml({
  name,
  version = "1.0.0",
  description = "Check a website before release.",
  license = "CC-BY-4.0",
  tasks = ["check website"],
  category = "testing-and-quality",
  commit = COMMIT_PUBLIC,
  repo = "github.com/example-org/sample-skills",
  skillName = name,
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${description}`,
    ...(license === undefined ? [] : [`license: ${license}`]),
    "tasks:",
    ...tasks.map((task) => `  - ${task}`),
    `category: ${category}`,
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    `    repo: ${repo}`,
    `    path: skills/${skillName}`,
    `    commit: ${commit}`,
    "  - kind: tool",
    `    server: ${name}-tools`,
    `    package: npm:@example-org/${name}-tools@1.2.3`,
    "    tools:",
    "      - name: run_check",
    `        fingerprint: ${FINGERPRINT}`,
    "",
  ];
  return lines.join("\n");
}

function makeMemoryCache(initial) {
  let text = initial;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
  };
}

function buildPublic(files) {
  const built = buildBeltList(files);
  assert.equal(built.ok, true);
  return built;
}

function createLibraryForTest(root) {
  return openBeltLibrary({
    root,
    now: () => NOW,
    read: (text, origin) =>
      readBelt(text, origin === "saved" ? "local" : "portable"),
  });
}

function assertBeltDataOnly(result) {
  for (const forbidden of [
    "trust",
    "trusted",
    "approved",
    "rank",
    "score",
    "loaded",
    "starter",
  ]) {
    assert.equal(Object.hasOwn(result, forbidden), false);
  }
}

test("resolves equal names in saved, imported, and public origins to each exact belt", async (t) => {
  const rawTemp = await mkdtemp(path.join(tmpdir(), "ct-belt-res-"));
  const tempRoot = await realpath(rawTemp);
  t.after(() => rm(tempRoot, { recursive: true, force: true }));

  const library = createLibraryForTest(tempRoot);
  const sharedName = "site-check";

  const savedPut = await library.put(
    beltYaml({
      name: sharedName,
      version: "1.0.0",
      description: "Saved origin belt.",
      tasks: ["check website"],
      commit: COMMIT_SAVED,
      skillName: "saved-site-skill",
    }),
    "saved",
  );
  assert.equal(savedPut.status, "stored");

  const importedPut = await library.put(
    beltYaml({
      name: sharedName,
      version: "1.0.0",
      description: "Imported origin belt.",
      tasks: ["check website"],
      commit: COMMIT_IMPORTED,
      skillName: "imported-site-skill",
    }),
    "imported",
  );
  assert.equal(importedPut.status, "stored");

  const publicBuilt = buildPublic([
    {
      name: `${sharedName}.yaml`,
      text: beltYaml({
        name: sharedName,
        version: "1.0.0",
        description: "Public origin belt.",
        tasks: ["check website"],
        commit: COMMIT_PUBLIC,
        skillName: "public-site-skill",
      }),
    },
  ]);

  let fetchCalls = 0;
  const publicIndex = createPublicBeltIndex({
    url: INDEX_URL,
    file: makeMemoryCache(),
    now: () => NOW,
    keepMs: 60_000,
    parse: parsePublicBeltList,
    fetch: async () => {
      fetchCalls += 1;
      return new Response(publicBuilt.text, { status: 200 });
    },
  });

  const discovery = await discoverBelts({
    needs: ["check website"],
    library,
    publicIndex,
  });
  assert.equal(fetchCalls, 1);
  assert.deepEqual(
    discovery.matches.map((m) => m.candidate.source),
    ["saved", "imported", "public"],
  );
  assert.ok(
    discovery.matches.every((m) => m.candidate.entry.name === sharedName),
  );

  const listing = await library.list();
  const [savedMatch, importedMatch, publicMatch] = discovery.matches;

  const savedResolved = resolveBeltMatch({
    match: savedMatch,
    libraryEntries: listing.entries,
    publicList: publicBuilt.text,
  });
  assert.equal(savedResolved.status, "resolved");
  assert.equal(savedResolved.refreshRequired, false);
  assert.equal(savedResolved.source, "saved");
  assert.equal(savedResolved.id, localId("saved", sharedName));
  assert.equal(savedResolved.belt.description, "Saved origin belt.");
  assert.equal(savedResolved.belt.items[0].commit, COMMIT_SAVED);
  assert.equal(savedResolved.storedAt, NOW.toISOString());
  assertBeltDataOnly(savedResolved);

  const importedResolved = resolveBeltMatch({
    match: importedMatch,
    libraryEntries: listing.entries,
    publicList: publicBuilt.text,
  });
  assert.equal(importedResolved.status, "resolved");
  assert.equal(importedResolved.refreshRequired, false);
  assert.equal(importedResolved.source, "imported");
  assert.equal(importedResolved.id, localId("imported", sharedName));
  assert.equal(importedResolved.belt.description, "Imported origin belt.");
  assert.equal(importedResolved.belt.items[0].commit, COMMIT_IMPORTED);
  assertBeltDataOnly(importedResolved);

  const publicResolved = resolveBeltMatch({
    match: publicMatch,
    libraryEntries: listing.entries,
    publicList: publicBuilt.list,
  });
  assert.equal(publicResolved.status, "resolved");
  assert.equal(publicResolved.refreshRequired, false);
  assert.equal(publicResolved.source, "public");
  assert.equal(
    publicResolved.id,
    `belt:${JSON.stringify(["public-list", `belts/${sharedName}.yaml`])}`,
  );
  assert.equal(publicResolved.file, `belts/${sharedName}.yaml`);
  assert.equal(publicResolved.sha256, publicBuilt.list.belts[0].sha256);
  assert.equal(publicResolved.belt.description, "Public origin belt.");
  assert.equal(publicResolved.belt.items[0].commit, COMMIT_PUBLIC);
  assertBeltDataOnly(publicResolved);

  // Resolution must never trigger a second download.
  assert.equal(fetchCalls, 1);
});

test("resolves a public starter belt as an ordinary public belt without special fields", async () => {
  const starterName = "starter-web-check";
  const publicBuilt = buildPublic([
    {
      name: `${starterName}.yaml`,
      text: beltYaml({
        name: starterName,
        version: "1.2.0",
        description: "Starter public belt for website checks.",
        tasks: ["check website"],
        commit: COMMIT_PUBLIC,
      }),
    },
  ]);

  let fetchCalls = 0;
  const publicIndex = createPublicBeltIndex({
    url: INDEX_URL,
    file: makeMemoryCache(),
    now: () => NOW,
    keepMs: 60_000,
    parse: parsePublicBeltList,
    fetch: async () => {
      fetchCalls += 1;
      return new Response(publicBuilt.text, { status: 200 });
    },
  });

  const emptyLibrary = {
    async list() {
      return { entries: [], unreadable: [] };
    },
  };

  const discovery = await discoverBelts({
    needs: ["check website"],
    library: emptyLibrary,
    publicIndex,
  });
  assert.equal(fetchCalls, 1);
  assert.equal(discovery.matches.length, 1);
  const starterMatch = discovery.matches[0];
  assert.equal(starterMatch.candidate.source, "public");

  const resolved = resolveBeltMatch({
    match: starterMatch,
    libraryEntries: [],
    publicList: publicBuilt.text,
  });
  assert.equal(resolved.status, "resolved");
  assert.equal(resolved.refreshRequired, false);
  assert.equal(resolved.source, "public");
  assert.equal(resolved.name, starterName);
  assert.equal(resolved.version, "1.2.0");
  assert.equal(resolved.belt.name, starterName);
  assert.equal(resolved.belt.items[0].commit, COMMIT_PUBLIC);
  assertBeltDataOnly(resolved);
  assert.equal(fetchCalls, 1);
});

test("signals refresh when a saved local entry is replaced or removed", async (t) => {
  const rawTemp = await mkdtemp(path.join(tmpdir(), "ct-belt-res-"));
  const tempRoot = await realpath(rawTemp);
  t.after(() => rm(tempRoot, { recursive: true, force: true }));

  const library = createLibraryForTest(tempRoot);
  await library.put(
    beltYaml({
      name: "release-check",
      version: "1.0.0",
      description: "Original saved belt.",
      tasks: ["check release"],
      commit: COMMIT_SAVED,
    }),
    "saved",
  );

  const discovery = await discoverBelts({
    needs: ["check release"],
    library,
  });
  assert.equal(discovery.matches.length, 1);
  const match = discovery.matches[0];

  // Replace the local entry with a newer version.
  const replaced = await library.put(
    beltYaml({
      name: "release-check",
      version: "2.0.0",
      description: "Replaced saved belt.",
      tasks: ["check release"],
      commit: COMMIT_REPLACE,
    }),
    "saved",
    { replace: true },
  );
  assert.equal(replaced.status, "stored");

  const afterReplace = await library.list();
  const changedResult = resolveBeltMatch({
    match,
    libraryEntries: afterReplace.entries,
  });
  assert.equal(changedResult.status, "refresh-required");
  assert.equal(changedResult.refreshRequired, true);
  assert.equal(changedResult.reason, "changed");
  assert.equal(changedResult.source, "saved");
  assert.equal(changedResult.id, match.candidate.entry.id);
  assertBeltDataOnly(changedResult);

  // Removing the saved entry while an imported belt shares the exact same name
  // must NOT fall back to display-name matching.
  const importedSameName = await library.put(
    beltYaml({
      name: "release-check",
      version: "1.0.0",
      description: "Imported belt with same display name.",
      tasks: ["check release"],
      commit: COMMIT_IMPORTED,
    }),
    "imported",
  );
  assert.equal(importedSameName.status, "stored");

  const missingResult = resolveBeltMatch({
    match,
    libraryEntries: [importedSameName.entry],
  });
  assert.equal(missingResult.status, "refresh-required");
  assert.equal(missingResult.refreshRequired, true);
  assert.equal(missingResult.reason, "missing");
  assert.equal(missingResult.source, "saved");
});

test("preserves offline local selection when public copy is unavailable", async (t) => {
  const rawTemp = await mkdtemp(path.join(tmpdir(), "ct-belt-res-"));
  const tempRoot = await realpath(rawTemp);
  t.after(() => rm(tempRoot, { recursive: true, force: true }));

  const library = createLibraryForTest(tempRoot);
  await library.put(
    beltYaml({
      name: "offline-local",
      version: "1.0.0",
      description: "Works fully offline.",
      tasks: ["check website"],
      commit: COMMIT_SAVED,
    }),
    "saved",
  );

  const publicBuilt = buildPublic([
    {
      name: "public-web.yaml",
      text: beltYaml({
        name: "public-web",
        version: "1.0.0",
        description: "Public belt that later becomes unavailable.",
        tasks: ["check website"],
        commit: COMMIT_PUBLIC,
      }),
    },
  ]);

  let fetchCalls = 0;
  const publicIndex = createPublicBeltIndex({
    url: INDEX_URL,
    file: makeMemoryCache(),
    now: () => NOW,
    keepMs: 60_000,
    parse: parsePublicBeltList,
    fetch: async () => {
      fetchCalls += 1;
      return new Response(publicBuilt.text, { status: 200 });
    },
  });

  const discovery = await discoverBelts({
    needs: ["check website"],
    library,
    publicIndex,
  });
  assert.equal(fetchCalls, 1);
  const [localMatch, publicMatch] = discovery.matches;
  const listing = await library.list();

  // Public copy unavailable: public match asks for refresh, zero downloads.
  const unavailablePublic = resolveBeltMatch({
    match: publicMatch,
    libraryEntries: listing.entries,
    publicList: undefined,
  });
  assert.equal(unavailablePublic.status, "refresh-required");
  assert.equal(unavailablePublic.refreshRequired, true);
  assert.equal(unavailablePublic.reason, "unavailable");
  assert.equal(unavailablePublic.source, "public");
  assert.equal(fetchCalls, 1);

  // Local saved match still resolves completely offline without publicList.
  const localResolved = resolveBeltMatch({
    match: localMatch,
    libraryEntries: listing.entries,
  });
  assert.equal(localResolved.status, "resolved");
  assert.equal(localResolved.refreshRequired, false);
  assert.equal(localResolved.source, "saved");
  assert.equal(localResolved.belt.name, "offline-local");
  assert.equal(fetchCalls, 1);
});

test("rejects mismatched origin, identity, version, and invalid entries", async () => {
  const validSavedYaml = beltYaml({
    name: "alpha",
    version: "1.0.0",
    tasks: ["check website"],
    commit: COMMIT_SAVED,
  });
  const savedId = localId("saved", "alpha");
  const importedId = localId("imported", "alpha");

  const savedEntry = {
    id: savedId,
    origin: "saved",
    storedAt: NOW.toISOString(),
    name: "alpha",
    version: "1.0.0",
    text: validSavedYaml,
  };

  const makeLocalMatch = (overrides = {}) => ({
    covers: true,
    matched: ["check website"],
    missing: [],
    candidate: {
      source: "saved",
      entry: {
        id: savedId,
        name: "alpha",
        version: "1.0.0",
        kind: { value: "belt", origin: "stated" },
        sources: { value: ["saved"], origin: "stated" },
        private: true,
        mayBeSaved: false,
        ...overrides.entry,
      },
      ...overrides.candidate,
    },
  });

  // Missing libraryEntries for local match
  assert.equal(
    resolveBeltMatch({ match: makeLocalMatch() }).reason,
    "unavailable",
  );

  // Entry origin disagrees with selected match source
  assert.equal(
    resolveBeltMatch({
      match: makeLocalMatch(),
      libraryEntries: [{ ...savedEntry, origin: "imported" }],
    }).reason,
    "changed",
  );

  // Entry sources disagree with selected match source
  assert.equal(
    resolveBeltMatch({
      match: makeLocalMatch({
        entry: { sources: { value: ["imported"], origin: "stated" } },
      }),
      libraryEntries: [savedEntry],
    }).reason,
    "changed",
  );

  // Duplicate library entries sharing the same id
  assert.equal(
    resolveBeltMatch({
      match: makeLocalMatch(),
      libraryEntries: [savedEntry, savedEntry],
    }).reason,
    "changed",
  );

  // Missing version on candidate entry cannot be verified
  assert.equal(
    resolveBeltMatch({
      match: makeLocalMatch({ entry: { version: undefined } }),
      libraryEntries: [savedEntry],
    }).reason,
    "changed",
  );

  // Invalid local id format
  assert.equal(
    resolveBeltMatch({
      match: makeLocalMatch({ entry: { id: "not-a-sha256" } }),
      libraryEntries: [savedEntry],
    }).reason,
    "invalid",
  );

  // Corrupted belt text in library entry
  const corrupt = resolveBeltMatch({
    match: makeLocalMatch(),
    libraryEntries: [{ ...savedEntry, text: "not: [valid: yaml" }],
  });
  assert.equal(corrupt.status, "refresh-required");
  assert.equal(corrupt.reason, "invalid");
  assert.ok(Array.isArray(corrupt.problems) && corrupt.problems.length > 0);

  // Library entry id does not match hash(origin\0name)
  assert.equal(
    resolveBeltMatch({
      match: makeLocalMatch({ entry: { id: importedId } }),
      libraryEntries: [{ ...savedEntry, id: importedId }],
    }).reason,
    "invalid",
  );

  // Public checks
  const publicBuilt = buildPublic([
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        version: "1.0.0",
        tasks: ["check website"],
        commit: COMMIT_PUBLIC,
      }),
    },
  ]);
  const publicId = `belt:${JSON.stringify(["public-list", "belts/alpha.yaml"])}`;
  const makePublicMatch = (overrides = {}) => ({
    covers: true,
    matched: ["check website"],
    missing: [],
    candidate: {
      source: "public",
      entry: {
        id: publicId,
        name: "alpha",
        version: "1.0.0",
        kind: { value: "belt", origin: "stated" },
        sources: { value: ["public-belt-list"], origin: "stated" },
        private: false,
        mayBeSaved: true,
        ...overrides.entry,
      },
      ...overrides.candidate,
    },
  });

  // Public version changed in downloaded list
  const publicV2 = buildPublic([
    {
      name: "alpha.yaml",
      text: beltYaml({
        name: "alpha",
        version: "2.0.0",
        tasks: ["check website"],
        commit: COMMIT_REPLACE,
      }),
    },
  ]);
  assert.equal(
    resolveBeltMatch({
      match: makePublicMatch(),
      publicList: publicV2.text,
    }).reason,
    "changed",
  );

  // Public entry disappeared from downloaded list (even if another belt exists)
  const otherPublic = buildPublic([
    {
      name: "beta.yaml",
      text: beltYaml({
        name: "beta",
        version: "1.0.0",
        tasks: ["check website"],
        commit: COMMIT_PUBLIC,
      }),
    },
  ]);
  assert.equal(
    resolveBeltMatch({
      match: makePublicMatch(),
      publicList: otherPublic.text,
    }).reason,
    "missing",
  );

  // Private entry cannot be spoofed as public
  assert.equal(
    resolveBeltMatch({
      match: makePublicMatch({ entry: { private: true } }),
      publicList: publicBuilt.text,
    }).reason,
    "changed",
  );

  // Invalid public list ID format / path traversal
  assert.equal(
    resolveBeltMatch({
      match: makePublicMatch({
        entry: { id: 'belt:["public-list","belts/../alpha.yaml"]' },
      }),
      publicList: publicBuilt.text,
    }).reason,
    "invalid",
  );

  // Public entry with non-CC-BY-4.0 license fails checkPublicBelt
  const badLicenseList = {
    list_version: 1,
    belts: [
      {
        ...publicBuilt.list.belts[0],
        belt: {
          ...publicBuilt.list.belts[0].belt,
          license: "MIT",
        },
      },
    ],
  };
  const badLicenseResult = resolveBeltMatch({
    match: makePublicMatch(),
    publicList: badLicenseList,
  });
  assert.equal(badLicenseResult.status, "refresh-required");
  assert.equal(badLicenseResult.reason, "invalid");
  assert.ok(Array.isArray(badLicenseResult.problems));

  // Duplicate case-insensitive files in public list object
  const dupPublicList = {
    list_version: 1,
    belts: [
      publicBuilt.list.belts[0],
      { ...publicBuilt.list.belts[0], file: "belts/ALPHA.yaml" },
    ],
  };
  assert.equal(
    resolveBeltMatch({
      match: makePublicMatch(),
      publicList: dupPublicList,
    }).reason,
    "changed",
  );

  // Malformed JSON string for publicList
  assert.equal(
    resolveBeltMatch({
      match: makePublicMatch(),
      publicList: "{not-json",
    }).reason,
    "invalid",
  );
});

test("rejects malformed input objects with TypeError", () => {
  assert.throws(() => resolveBeltMatch(null), TypeError);
  assert.throws(() => resolveBeltMatch({ match: null }), TypeError);
  assert.throws(
    () =>
      resolveBeltMatch({
        match: {
          covers: true,
          matched: [],
          missing: [],
          candidate: {
            source: "unknown",
            entry: {
              id: "x",
              name: "x",
              kind: { value: "belt", origin: "stated" },
            },
          },
        },
      }),
    TypeError,
  );
  assert.throws(
    () =>
      resolveBeltMatch({
        match: {
          covers: true,
          matched: [],
          missing: [],
          candidate: {
            source: "saved",
            entry: {
              id: "x",
              name: "x",
              kind: { value: "skill", origin: "stated" },
            },
          },
        },
      }),
    TypeError,
  );
});
