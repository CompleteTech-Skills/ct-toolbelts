import assert from "node:assert/strict";
import test from "node:test";
import { compareCopyExportWarnings } from "../packages/picker/src/export-warning-copy-provenance.ts";
import {
  locateExportWarningsInSelectedBelt,
  renderExportWarningItemLocations,
} from "../packages/picker/src/export-warning-item-locations.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP = `sha256:${"a".repeat(64)}`;
const VISIBILITY = {
  "github.com/acme/shared": "private",
  "github.com/acme/saved-only": "private",
  "github.com/acme/imported-only": "private",
};

function skill(name, path, repo, commit = COMMIT_A) {
  return { kind: "skill", name, path, repo, commit };
}

function tool(server, names) {
  return {
    kind: "tool",
    server,
    tools: names.map((name) => ({ name, fingerprint: FP })),
  };
}

function present(origin, items) {
  const belt = {
    format_version: 1,
    name: "same-name",
    version: "1.0.0",
    items,
  };
  return {
    status: "present",
    id: `${origin}-id`,
    origin,
    name: belt.name,
    version: belt.version,
    storedAt: "2026-12-31T00:00:00.000Z",
    text: "synthetic fixture",
    belt,
  };
}

function comparison(saved, imported) {
  return { name: "same-name", saved, imported };
}

function warningKey(warning) {
  if (warning.code === "non_portable_server_origin") {
    return JSON.stringify([warning.code, warning.server]);
  }
  return JSON.stringify([
    warning.code,
    warning.skillName,
    warning.repo,
    warning.path,
    warning.commit,
  ]);
}

function locationsFor(result, selected) {
  const located = locateExportWarningsInSelectedBelt(result, selected);
  assert.equal(located.status, "matched");
  const rendered = renderPage(renderExportWarningItemLocations(located));
  return { located, rendered };
}

function renderedLine(rendered, location) {
  const line = rendered
    .match(/<p(?:\s[^>]*)?>.*?<\/p>/gs)
    ?.find((candidate) =>
      candidate.includes(`Belt item ${location.itemPosition}:`),
    );
  assert.ok(
    line,
    `rendered warning line for belt item ${location.itemPosition}`,
  );
  return line;
}

test("copy warning provenance matches rendered source locations after independent reorder and pin change", () => {
  const saved = present("saved", [
    skill("shared", "skills/shared", "github.com/acme/shared"),
    skill(
      "shared-pinned",
      "skills/shared-pinned",
      "github.com/acme/shared",
      COMMIT_A,
    ),
    tool("saved-local", ["alpha", "beta", "gamma"]),
    tool("common-local", ["first", "second"]),
    skill(
      "saved-private",
      "skills/saved-private",
      "github.com/acme/saved-only",
    ),
    tool("saved-package", ["portable"]),
  ]);
  const imported = present("imported", [
    tool("imported-local", ["one", "two"]),
    skill(
      "imported-private",
      "skills/imported-private",
      "github.com/acme/imported-only",
    ),
    tool("common-local", ["second", "first"]),
    skill(
      "shared-pinned",
      "skills/shared-pinned",
      "github.com/acme/shared",
      COMMIT_A,
    ),
    skill("shared", "skills/shared", "github.com/acme/shared", COMMIT_B),
    tool("imported-package", ["portable"]),
  ]);

  const compared = compareCopyExportWarnings(comparison(saved, imported), {
    repositoryVisibility: VISIBILITY,
  });
  assert.equal(compared.status, "complete");
  const savedLocations = locationsFor(compared.savedReview, saved);
  const importedLocations = locationsFor(compared.importedReview, imported);
  const savedByKey = new Map(
    savedLocations.located.locations.map((location) => [
      warningKey(location.warning),
      location,
    ]),
  );
  const importedByKey = new Map(
    importedLocations.located.locations.map((location) => [
      warningKey(location.warning),
      location,
    ]),
  );

  assert.deepEqual(
    compared.common.map(({ warning }) => warningKey(warning)).sort(),
    [
      warningKey(
        compared.savedReview.warnings.find(
          (w) => w.skillName === "shared-pinned",
        ),
      ),
      warningKey(
        compared.savedReview.warnings.find((w) => w.server === "common-local"),
      ),
    ].sort(),
  );
  assert.ok(
    compared.common.every(
      ({ warning }) =>
        savedByKey.has(warningKey(warning)) &&
        importedByKey.has(warningKey(warning)),
    ),
  );
  assert.deepEqual(
    compared.savedOnly.map(({ warning }) => warningKey(warning)).sort(),
    [
      ...savedLocations.located.locations
        .filter((location) => !importedByKey.has(warningKey(location.warning)))
        .map((location) => warningKey(location.warning)),
    ].sort(),
  );
  assert.deepEqual(
    compared.importedOnly.map(({ warning }) => warningKey(warning)).sort(),
    [
      ...importedLocations.located.locations
        .filter((location) => !savedByKey.has(warningKey(location.warning)))
        .map((location) => warningKey(location.warning)),
    ].sort(),
  );

  assert.deepEqual(
    savedLocations.located.locations.map(({ itemPosition }) => itemPosition),
    [1, 2, 3, 4, 5, 6],
  );
  assert.deepEqual(
    importedLocations.located.locations.map(({ itemPosition }) => itemPosition),
    [1, 2, 3, 4, 5, 6],
  );
  const savedServer = savedLocations.located.locations.find(
    ({ warning }) => warning.code === "non_portable_server_origin",
  );
  const importedServer = importedLocations.located.locations.find(
    ({ warning }) => warning.code === "non_portable_server_origin",
  );
  assert.deepEqual(savedServer.affectedToolPositions, [1, 2, 3]);
  assert.deepEqual(importedServer.affectedToolPositions, [1, 2]);
  const commonServers = [savedByKey, importedByKey].map((locations) =>
    [...locations.values()].find(
      ({ warning }) => warning.server === "common-local",
    ),
  );
  assert.deepEqual(
    commonServers.map(({ affectedToolPositions }) => affectedToolPositions),
    [
      [1, 2],
      [1, 2],
    ],
  );

  for (const { warning } of compared.savedOnly) {
    const location = savedByKey.get(warningKey(warning));
    const line = renderedLine(savedLocations.rendered, location);
    if (location.skill) {
      assert.ok(line.includes(location.skill.folder));
      assert.ok(line.includes(location.skill.pin));
    } else {
      assert.ok(
        line.includes(
          `Affected tool positions: ${location.affectedToolPositions.join(", ")}.`,
        ),
      );
    }
  }
  for (const { warning } of compared.importedOnly) {
    const location = importedByKey.get(warningKey(warning));
    const line = renderedLine(importedLocations.rendered, location);
    if (location.skill) {
      assert.ok(line.includes(location.skill.folder));
      assert.ok(line.includes(location.skill.pin));
    } else {
      assert.ok(
        line.includes(
          `Affected tool positions: ${location.affectedToolPositions.join(", ")}.`,
        ),
      );
    }
  }
  for (const { warning } of compared.common) {
    for (const [locations, rendered] of [
      [savedByKey, savedLocations.rendered],
      [importedByKey, importedLocations.rendered],
    ]) {
      const location = locations.get(warningKey(warning));
      assert.ok(location);
      assert.ok(renderedLine(rendered, location));
    }
  }
});

test("unreadable sibling remains explicitly incomplete while readable locations stay source-bound", () => {
  const saved = present("saved", [
    tool("saved-no-address", ["before", "warning"]),
    skill("saved-private", "skills/private", "github.com/acme/saved-only"),
  ]);
  const imported = {
    status: "unreadable",
    id: "imported-id",
    origin: "imported",
    reason: "invalid-belt",
  };
  const compared = compareCopyExportWarnings(comparison(saved, imported), {
    repositoryVisibility: VISIBILITY,
  });

  assert.equal(compared.status, "incomplete");
  assert.equal(compared.incomplete.imported, "unreadable");
  assert.equal(compared.importedReview, undefined);
  assert.match(compared.summary, /incomplete/i);
  assert.match(compared.summary, /imported is unreadable/i);
  assert.match(compared.summary, /cannot be treated as portable/i);

  const { located, rendered } = locationsFor(compared.savedReview, saved);
  assert.deepEqual(
    located.locations.map(({ itemPosition }) => itemPosition),
    [1, 2],
  );
  assert.deepEqual(located.locations[0].affectedToolPositions, [1, 2]);
  assert.match(rendered, /Belt item 1:.*Affected tool positions: 1, 2/);
  assert.match(rendered, /Belt item 2:.*skills\/private/);
  assert.match(rendered, /visibility: private/);
});
