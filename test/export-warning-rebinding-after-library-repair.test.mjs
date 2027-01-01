import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import { verifyExportPreflightRevision } from "../packages/picker/src/export-portability-preflight.ts";
import { locateExportWarningsInSelectedBelt } from "../packages/picker/src/export-warning-item-locations.ts";
import { buildExportWarningManifestOrder } from "../packages/picker/src/export-warning-manifest-order.ts";
import {
  returnReviewedExportSelection,
  startExportWarningRevisionReview,
} from "../packages/picker/src/export-warning-revision-return.ts";

const sources = {
  saved: {
    repo: "github.com/example-org/team-skills",
    path: "team/site-check",
  },
  imported: {
    repo: "github.com/example-org/site-skills",
    path: "skills/site-check",
  },
};
const server = "site-tools";
const toolNames = ["check_links", "preview_page"];

const changedFingerprints = toolNames.map((tool) => ({ server, tool }));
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

function skill(source, pin) {
  return {
    kind: "skill",
    name: "site-check",
    ...source,
    commit: pin.repeat(40),
  };
}

function tools(first, second, address = {}) {
  return {
    kind: "tool",
    server,
    ...address,
    tools: [
      { name: toolNames[0], fingerprint: `sha256:${first.repeat(64)}` },
      { name: toolNames[1], fingerprint: `sha256:${second.repeat(64)}` },
    ],
  };
}

function belt(...items) {
  return { format_version: 1, name: "site-review", version: "1.0.0", items };
}

const original = {
  saved: belt(skill(sources.saved, "a"), tools("1", "2")),
  imported: belt(
    skill(sources.imported, "b"),
    tools("3", "4", { package: "npm:@example-org/site-tools@1.0.0" }),
  ),
};
// Move both items so a warning cached by position points at the wrong kind.
const repaired = {
  saved: belt(tools("5", "6"), skill(sources.saved, "c")),
  imported: belt(
    tools("7", "8", { url: "https://example.org/site-tools" }),
    skill(sources.imported, "d"),
  ),
};

function read(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function openLibrary(root) {
  // Neither version nor storage time distinguishes the repair.
  return openBeltLibrary({
    root,
    read,
    now: () => new Date("2026-12-30T12:00:00Z"),
  });
}

function assertStale(preflight, entry) {
  const check = verifyExportPreflightRevision(preflight, entry);
  assert.equal(check.ok, false);
  assert.equal(check.reason, "entry_replaced");
  assert.equal(check.exported, false);
  const stale = locateExportWarningsInSelectedBelt(preflight, entry);
  assert.equal(stale.status, "stale");
  assert.deepEqual(stale.locations, []);
  assert.equal(stale.exported, false);
  assert.throws(
    () => buildExportWarningManifestOrder(entry, preflight),
    /does not match/,
  );
}

function assertReview(entry, preflight, expected, facts) {
  const skillIndex = expected.items.findIndex((item) => item.kind === "skill");
  const serverIndex = expected.items.findIndex((item) => item.kind === "tool");
  const { name, repo, path, commit } = expected.items[skillIndex];
  const visibility = facts[repo];
  const local = entry.origin === "saved";
  const isPrivate = visibility === "private";
  assert.equal(preflight.entryId, entry.id);
  assert.equal(preflight.entryOrigin, entry.origin);
  assert.equal(preflight.exported, false);
  assert.equal(preflight.status, isPrivate || local ? "warnings" : "clear");
  assert.deepEqual(preflight.skills, [
    { name, repo, path, commit, visibility },
  ]);
  assert.deepEqual(preflight.privateSkills, isPrivate ? preflight.skills : []);
  assert.deepEqual(preflight.servers, [
    {
      server,
      originKind: local
        ? "missing"
        : expected.items[serverIndex].package
          ? "package"
          : "url",
      portableOrigin: !local,
      affectedTools: toolNames,
    },
  ]);
  assert.deepEqual(
    preflight.nonPortableServers,
    local ? preflight.servers : [],
  );

  const located = locateExportWarningsInSelectedBelt(preflight, entry);
  assert.equal(located.status, "matched");
  assert.equal(located.entryRevision, preflight.entryRevision);
  assert.equal(located.readOnly, true);
  assert.equal(located.exported, false);
  const privateWarning = preflight.warnings.find(
    (w) => w.code === "private_repository_skill",
  );
  const serverWarning = preflight.warnings.find(
    (w) => w.code === "non_portable_server_origin",
  );
  const locations = [];
  if (isPrivate) {
    assert.ok(privateWarning);
    assert.equal(privateWarning.skillName, name);
    assert.equal(privateWarning.repo, repo);
    assert.equal(privateWarning.path, path);
    assert.equal(privateWarning.commit, commit);
    assert.equal(privateWarning.visibility, "private");
    assert.match(privateWarning.message, /private/i);
    assert.ok(privateWarning.message.includes(name));
    locations.push({
      itemPosition: skillIndex + 1,
      warning: privateWarning,
      skill: { folder: path, pin: commit, visibility },
      affectedToolPositions: [],
    });
  }
  if (local) {
    assert.ok(serverWarning);
    assert.equal(serverWarning.server, server);
    assert.equal(serverWarning.originKind, "missing");
    assert.deepEqual(serverWarning.affectedTools, toolNames);
    assert.equal(serverWarning.toolCount, 2);
    assert.ok(serverWarning.message.includes(server));
    for (const tool of toolNames)
      assert.ok(serverWarning.message.includes(tool));
    locations.push({
      itemPosition: serverIndex + 1,
      warning: serverWarning,
      skill: null,
      affectedToolPositions: [1, 2],
    });
  }
  locations.sort((a, b) => a.itemPosition - b.itemPosition);
  assert.deepEqual(
    preflight.warnings,
    locations.map(({ warning }) => warning),
  );
  assert.deepEqual(located.locations, locations);

  assert.deepEqual(crosscheckExportPins(entry.belt, expected), {
    ...matchingPins,
    localServers: local ? [server] : [],
  });

  // Compare the complete ordered list, including every commit and fingerprint.
  const rows = buildExportWarningManifestOrder(entry, preflight);
  const skillRow = {
    kind: "skill",
    itemIndex: skillIndex,
    name,
    repo,
    path,
    version: commit,
    visibility,
    ...(isPrivate ? { warning: privateWarning } : {}),
  };
  const toolRows = expected.items[serverIndex].tools.map(
    ({ name, fingerprint }) => ({
      kind: "tool",
      itemIndex: serverIndex,
      server,
      name,
      version: fingerprint,
      ...(local ? { warning: serverWarning } : {}),
    }),
  );
  assert.deepEqual(
    rows,
    skillIndex === 0 ? [skillRow, ...toolRows] : [...toolRows, skillRow],
  );
}

async function reviewCopies(library, stored, expected, facts) {
  const copies = {};
  for (const origin of ["saved", "imported"]) {
    const selected = await library.get(stored[origin].id);
    assert.deepEqual(selected, stored[origin]);
    const parsed = read(selected.text, origin);
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.belt, expected[origin]);
    const entry = { ...selected, belt: parsed.belt };
    const started = startExportWarningRevisionReview(selected, facts);
    assert.equal(started.ok, true);
    const { review } = started;
    assertReview(entry, review.preflight, expected[origin], facts);

    const returned = await returnReviewedExportSelection(review, library);
    assert.equal(returned.status, "completed");
    assert.equal(returned.exported, false);
    assert.deepEqual(returned.selection, {
      entry: selected,
      preflight: review.preflight,
      exported: false,
    });
    copies[origin] = { entry, review };
  }

  const { saved, imported } = copies;
  assertStale(saved.review.preflight, imported.entry);
  assertStale(imported.review.preflight, saved.entry);
  const portableOrigin = expected.imported.items.some((item) => item.url)
    ? "url"
    : "package";
  assert.deepEqual(
    crosscheckExportPins(saved.entry.belt, imported.entry.belt),
    {
      ...matchingPins,
      matches: false,
      missingSkills: [sources.saved],
      addedSkills: [sources.imported],
      changedFingerprints,
      changedServerOrigins: [
        { server, from: "local", to: portableOrigin, change: "added" },
      ],
    },
  );
  return copies;
}

for (const [origin, other] of [
  ["saved", "imported"],
  ["imported", "saved"],
]) {
  test(`export warnings and pins follow the repaired ${origin} copy while the ${other} copy stays available`, async (t) => {
    const root = await realpath(
      await mkdtemp(join(tmpdir(), "export-repair-")),
    );
    t.after(() => rm(root, { recursive: true, force: true }));
    const writer = openLibrary(root);
    const reader = openLibrary(root);
    const facts = {
      [sources[origin].repo]: "private",
      [sources[other].repo]: "public",
    };
    const before = {};
    for (const side of ["saved", "imported"]) {
      const stored = await writer.put(JSON.stringify(original[side]), side);
      assert.equal(stored.status, "stored");
      assert.equal(stored.entry.origin, side);
      before[side] = stored.entry;
    }
    assert.notEqual(before.saved.id, before.imported.id);
    const targetPath = join(root, `${before[origin].id}.json`);
    const otherPath = join(root, `${before[other].id}.json`);
    const otherBytes = await readFile(otherPath);
    const initial = await reviewCopies(reader, before, original, facts);

    // A broken record must not silently redirect the reviewed selection.
    await writeFile(targetPath, "{}");
    const previous = initial[origin].review;
    const blocked = await returnReviewedExportSelection(previous, reader);
    assert.equal(blocked.status, "incomplete");
    assert.equal(blocked.reason, "unreadable-records");
    assert.deepEqual(blocked.unreadable, [`${before[origin].id}.json`]);
    assert.equal(blocked.selection, null);
    assert.equal(blocked.currentPreflight, null);
    assert.equal(blocked.exported, false);
    assert.deepEqual(await reader.get(before[other].id), before[other]);
    assert.equal(await readFile(targetPath, "utf8"), "{}");

    const text = JSON.stringify(repaired[origin]);
    const repair = await writer.put(text, origin, {
      replace: true,
    });
    assert.equal(repair.status, "stored");
    assert.deepEqual(repair.entry, {
      ...before[origin],
      text,
    });
    const repairedBytes = await readFile(targetPath);
    const changed = await returnReviewedExportSelection(previous, reader);
    assert.equal(changed.status, "re-review-required");
    assert.equal(changed.selection, null);
    assert.equal(changed.exported, false);
    assert.deepEqual(changed.entry, repair.entry);
    assert.deepEqual(changed.previousPreflight, previous.preflight);
    assert.notEqual(
      changed.currentPreflight.entryRevision,
      previous.preflight.entryRevision,
    );

    const reopened = openLibrary(root);
    const after = await reviewCopies(
      reopened,
      { ...before, [origin]: repair.entry },
      { ...original, [origin]: repaired[origin] },
      facts,
    );
    const current = after[origin];
    assertStale(previous.preflight, current.entry);
    assert.deepEqual(changed.currentPreflight, current.review.preflight);
    assert.deepEqual(changed.warnings, current.review.preflight.warnings);
    assert.deepEqual(after[other], initial[other]);
    const unchanged = await returnReviewedExportSelection(
      initial[other].review,
      reopened,
    );
    assert.equal(unchanged.status, "completed");
    assert.deepEqual(unchanged.selection.entry, before[other]);
    assert.deepEqual(
      unchanged.selection.preflight,
      initial[other].review.preflight,
    );

    assert.deepEqual(
      crosscheckExportPins(initial[origin].entry.belt, current.entry.belt),
      {
        ...matchingPins,
        matches: false,
        changedCommits: [sources[origin]],
        changedFingerprints,
        localServers: origin === "saved" ? [server] : [],
        changedServerOrigins:
          origin === "saved"
            ? []
            : [{ server, from: "package", to: "url", change: "switched" }],
      },
    );
    assert.deepEqual(await readFile(targetPath), repairedBytes);
    assert.deepEqual(await readFile(otherPath), otherBytes);
  });
}
