import assert from "node:assert/strict";
import test from "node:test";
import { reviewExportPortability } from "../packages/picker/src/export-portability-preflight.ts";
import { compareExportWarningVersions } from "../packages/picker/src/export-warning-version-comparison.ts";
import {
  locateExportWarningsInSelectedBelt,
  renderExportWarningItemLocations,
} from "../packages/picker/src/export-warning-item-locations.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP = `sha256:${"a".repeat(64)}`;
const REPO = "github.com/example-org/shared-skills";

function skill(name, path) {
  return { kind: "skill", name, repo: REPO, path, commit: COMMIT };
}

function server(name, tools, origin = {}) {
  return {
    kind: "tool",
    server: name,
    ...origin,
    tools: tools.map((toolName) => ({ name: toolName, fingerprint: FP })),
  };
}

function selected(id, version, items) {
  const name = "warning-turnover";
  return {
    id,
    origin: "saved",
    name,
    version,
    storedAt: `2026-12-31T0${version === "1.0.0" ? "0" : "1"}:00:00.000Z`,
    belt: { format_version: 1, name, version, items },
  };
}

test("compares warning turnover and locates every current warning after item movement", () => {
  const previous = selected("previous", "1.0.0", [
    skill("retained-private", "skills/retained"),
    server("local-only", ["read_local"]),
    skill("visibility-changes", "skills/visibility"),
    server("newly-portable", ["search"]),
  ]);
  const current = selected("current", "1.1.0", [
    server("inserted-portable", ["lookup"], {
      package: "npm:@example-org/lookup@2.0.0",
    }),
    skill("retained-private", "skills/retained"),
    server("local-only", ["read_local"]),
    skill("visibility-changes", "skills/visibility"),
    server("newly-portable", ["search"], {
      package: "npm:@example-org/search@1.4.0",
    }),
    server("new-local", ["read_cache"]),
  ]);

  const previousReview = reviewExportPortability({
    entry: previous,
    repositoryVisibility: { [REPO]: "private" },
  });
  assert.equal(previousReview.status, "warnings");
  assert.equal(previousReview.exported, false);
  assert.deepEqual(
    previousReview.warnings.map((warning) => warning.code),
    [
      "private_repository_skill",
      "non_portable_server_origin",
      "private_repository_skill",
      "non_portable_server_origin",
    ],
  );

  const currentVisibilityReview = reviewExportPortability({
    entry: current,
    repositoryVisibility: { [REPO]: "public" },
  });
  assert.equal(currentVisibilityReview.status, "warnings");
  assert.equal(currentVisibilityReview.exported, false);
  assert.match(
    currentVisibilityReview.summary,
    /review each warning before exporting/,
  );

  const comparison = compareExportWarningVersions(
    previousReview,
    currentVisibilityReview,
  );
  assert.equal(comparison.status, "comparable");
  assert.equal(comparison.counts.shared, 1);
  assert.equal(comparison.counts.introduced, 1);
  assert.equal(comparison.counts.lost, 3);
  assert.equal(comparison.counts.serversGainedPortableOrigin, 1);
  assert.deepEqual(
    comparison.introducedWarnings.map((warning) => [
      warning.kind,
      warning.server,
    ]),
    [["server", "new-local"]],
  );
  assert.deepEqual(
    comparison.lostWarnings.map((warning) => [warning.kind, warning.reason]),
    [
      ["skill", "visibility_became_public"],
      ["skill", "visibility_became_public"],
      ["server", "origin_became_portable"],
    ],
  );

  const located = locateExportWarningsInSelectedBelt(
    currentVisibilityReview,
    current,
  );
  assert.equal(located.status, "matched");
  assert.deepEqual(
    located.locations.map((location) => [
      location.itemPosition,
      location.warning.code,
      location.warning.skillName ?? location.warning.server,
    ]),
    [
      [3, "non_portable_server_origin", "local-only"],
      [6, "non_portable_server_origin", "new-local"],
    ],
  );
  assert.deepEqual(
    located.locations.map((location) => location.affectedToolPositions),
    [[1], [1]],
  );

  const rendered = renderPage(renderExportWarningItemLocations(located));
  assert.match(rendered, /Belt item 3/);
  assert.match(rendered, /Belt item 6/);
  assert.match(rendered, /Nothing was exported/);
  assert.equal(located.exported, false);
  assert.equal(currentVisibilityReview.exported, false);
});
