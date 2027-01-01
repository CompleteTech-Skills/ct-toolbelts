import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import {
  cancelExportPortabilityReview,
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";
import { compareExportWarningVersions } from "../packages/picker/src/export-warning-version-comparison.ts";

const FP_OLD = `sha256:${"1".repeat(64)}`;
const FP_RETAINED = `sha256:${"2".repeat(64)}`;
const FP_SPLIT = `sha256:${"3".repeat(64)}`;
const FP_NEW = `sha256:${"4".repeat(64)}`;
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function generatedCopy(belt, id, storedAt) {
  const output = JSON.stringify(belt, null, 2);
  const parsed = readBelt(output, "local");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) throw new Error("synthetic generated belt did not parse");
  return {
    output,
    entry: {
      id,
      origin: "saved",
      name: parsed.belt.name,
      version: parsed.belt.version,
      storedAt,
      belt: parsed.belt,
    },
  };
}

function tool(server, tools, origin = {}) {
  return { kind: "tool", server, ...origin, tools };
}

test("successive generated copies review a local to split portable server migration", () => {
  const previous = generatedCopy(
    {
      format_version: 1,
      name: "split-migration",
      version: "1.0.0",
      items: [
        tool("local-tools", [
          { name: "inspect", fingerprint: FP_OLD },
          { name: "shared_name", fingerprint: FP_SPLIT },
        ]),
      ],
    },
    "previous-copy",
    "2026-12-30T10:00:00.000Z",
  );
  const currentBelt = {
    format_version: 1,
    name: "split-migration",
    version: "1.1.0",
    items: [
      tool(
        "local-tools",
        [
          { name: "inspect", fingerprint: FP_RETAINED },
          { name: "shared_name", fingerprint: FP_SPLIT },
        ],
        { package: "npm:@example-org/local-tools@2.0.0" },
      ),
      tool("portable-tools", [{ name: "shared_name", fingerprint: FP_NEW }], {
        url: "https://mcp.example.org/portable-tools",
      }),
    ],
  };
  const current = generatedCopy(
    currentBelt,
    "current-copy",
    "2026-12-30T11:00:00.000Z",
  );

  const previousReview = reviewExportPortability({ entry: previous.entry });
  const currentReview = reviewExportPortability({ entry: current.entry });
  assert.equal(previousReview.status, "warnings");
  assert.deepEqual(
    previousReview.warnings.map((warning) => [warning.code, warning.server]),
    [["non_portable_server_origin", "local-tools"]],
  );
  assert.equal(currentReview.status, "clear");
  assert.deepEqual(currentReview.warnings, []);
  assert.deepEqual(
    currentReview.servers.map((server) => [
      server.server,
      server.originKind,
      server.affectedTools,
    ]),
    [
      ["local-tools", "package", ["inspect", "shared_name"]],
      ["portable-tools", "url", ["shared_name"]],
    ],
  );

  const comparison = compareExportWarningVersions(
    previousReview,
    currentReview,
  );
  assert.equal(comparison.status, "comparable");
  assert.equal(comparison.counts.lost, 1);
  assert.equal(comparison.counts.lostByResolution, 1);
  assert.equal(comparison.counts.serversGainedPortableOrigin, 1);
  assert.equal(comparison.counts.introduced, 0);
  assert.deepEqual(
    comparison.lostWarnings.map((warning) => [warning.server, warning.reason]),
    [["local-tools", "origin_became_portable"]],
  );
  assert.deepEqual(
    comparison.servers.map((server) => [
      server.server,
      server.presence,
      server.warningOutcome,
      server.retainedTools,
      server.addedTools,
    ]),
    [
      ["local-tools", "retained", "lost", ["inspect", "shared_name"], []],
      ["portable-tools", "added", "none", [], ["shared_name"]],
    ],
  );

  // Generate a second serialized deliverable with item order reversed. Pins
  // are keyed by server and tool, so the same name on two servers stays distinct.
  const reversedOutput = generatedCopy(
    { ...currentBelt, items: [...currentBelt.items].reverse() },
    "current-copy-reordered",
    "2026-12-30T11:00:00.000Z",
  );
  const pinCheck = crosscheckExportPins(
    current.entry.belt,
    reversedOutput.entry.belt,
  );
  assert.equal(pinCheck.matches, true);
  assert.deepEqual(pinCheck.changedFingerprints, []);
  assert.deepEqual(pinCheck.missingTools, []);
  assert.deepEqual(pinCheck.addedTools, []);
  assert.equal(reversedOutput.output.length > 0, true);
  const splitServerPins = reversedOutput.entry.belt.items
    .filter((item) => item.kind === "tool")
    .flatMap((item) =>
      item.tools
        .filter((candidate) => candidate.name === "shared_name")
        .map((candidate) => [item.server, candidate.fingerprint]),
    )
    .sort(([left], [right]) => left.localeCompare(right));
  assert.deepEqual(splitServerPins, [
    ["local-tools", FP_SPLIT],
    ["portable-tools", FP_NEW],
  ]);
});

test("partial migration keeps addressless and private skill warnings; cancel has no deliverable", () => {
  const partial = generatedCopy(
    {
      format_version: 1,
      name: "partial-migration",
      version: "1.2.0",
      items: [
        {
          kind: "skill",
          name: "private-audit",
          repo: "github.com/example-org/private-skills",
          path: "skills/audit",
          commit: COMMIT,
        },
        tool("portable-tools", [{ name: "shared_name", fingerprint: FP_NEW }], {
          package: "npm:@example-org/portable-tools@1.0.0",
        }),
        tool("still-local", [{ name: "read_local", fingerprint: FP_OLD }]),
      ],
    },
    "partial-copy",
    "2026-12-30T12:00:00.000Z",
  );
  const review = reviewExportPortability({
    entry: partial.entry,
    repositoryVisibility: {
      "github.com/example-org/private-skills": "private",
    },
  });
  assert.equal(review.status, "warnings");
  assert.deepEqual(
    review.warnings.map((warning) => warning.code),
    ["private_repository_skill", "non_portable_server_origin"],
  );
  assert.equal(review.warnings[0].skillName, "private-audit");
  assert.equal(review.warnings[1].server, "still-local");
  assert.deepEqual(review.nonPortableServers[0].affectedTools, ["read_local"]);

  const cancelled = cancelExportPortabilityReview(review);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.exported, false);
  assert.equal(
    verifyExportPreflightRevision(cancelled, partial.entry).ok,
    false,
  );
  assert.equal("belt" in cancelled, false);
  assert.equal("serialized" in cancelled, false);
  assert.equal("content" in cancelled, false);
  assert.equal("yaml" in cancelled, false);
});
