import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { locatePublicListVersionReusePins } from "../packages/core/src/public-list-version-reuse-pins.ts";

const FINGERPRINT = `sha256:${"a".repeat(64)}`;
const PACKAGE = "npm:@example-org/shared-tools@1.2.3";
const URL = "https://tools.example.org/mcp";

function toolBelt({ name, version = "1.0.0", origin, comment = "" }) {
  return [
    comment,
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: Synthetic ${name} belt.`,
    "license: CC-BY-4.0",
    "tasks:",
    "  - check tools",
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: shared-server",
    ...(origin.package
      ? [`    package: ${origin.package}`]
      : [`    url: ${origin.url}`]),
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${FINGERPRINT}`,
    "",
  ]
    .filter(Boolean)
    .join("\n");
}

function mustBuild(files) {
  const built = buildBeltList(files);
  assert.equal(built.ok, true, JSON.stringify(built));
  return built;
}

function inputs({
  version = "1.0.0",
  origin = { package: PACKAGE },
  formatting = false,
} = {}) {
  return [
    {
      name: "alpha.yaml",
      text: toolBelt({
        name: "alpha",
        version,
        origin,
        comment: formatting ? "# harmless source formatting change" : "",
      }),
    },
    {
      name: "neighbor.yaml",
      text: toolBelt({
        name: "neighbor",
        origin: { package: PACKAGE },
      }),
    },
  ];
}

test("origin moves are reported independently from fingerprints and version reuse", () => {
  const committed = mustBuild(inputs());
  const movedFiles = inputs({ origin: { url: URL } });
  const moved = mustBuild(movedFiles);

  assert.equal(isListCurrent(committed.text, moved.text), false);
  const report = locatePublicListVersionReusePins(committed.text, moved);
  assert.equal(report.status, "ok");
  assert.equal(report.isCurrent, false);
  assert.equal(report.reusedVersions.length, 1);
  assert.deepEqual(report.sourceOnlyChanges, []);

  const [{ finding, pinEvidence }] = report.reusedVersions;
  assert.equal(finding.file, "belts/alpha.yaml");
  assert.equal(finding.previousFile, "belts/alpha.yaml");
  assert.equal(finding.name, "alpha");
  assert.equal(finding.version, "1.0.0");
  assert.deepEqual(finding.changedGroups, ["member_pins"]);
  assert.deepEqual(pinEvidence.tools.originChanged, [
    {
      server: "shared-server",
      name: "inspect",
      previousOrigin: { package: PACKAGE },
      currentOrigin: { url: URL },
    },
  ]);
  assert.deepEqual(pinEvidence.tools.fingerprintChanged, []);

  const neighbor = moved.list.belts.find(
    (entry) => entry.file === "belts/neighbor.yaml",
  );
  assert.ok(neighbor);
  assert.deepEqual(neighbor.belt.items[0], {
    kind: "tool",
    server: "shared-server",
    package: PACKAGE,
    tools: [{ name: "inspect", fingerprint: FINGERPRINT }],
  });

  const bumped = mustBuild(inputs({ version: "1.0.1", origin: { url: URL } }));
  const bumpedReport = locatePublicListVersionReusePins(committed.text, bumped);
  assert.equal(bumpedReport.status, "ok");
  assert.equal(bumpedReport.isCurrent, false);
  assert.deepEqual(bumpedReport.reusedVersions, []);
  assert.deepEqual(bumpedReport.sourceOnlyChanges, []);

  const formatted = mustBuild(inputs({ formatting: true }));
  const formattedReport = locatePublicListVersionReusePins(
    committed.text,
    formatted,
  );
  assert.equal(formattedReport.status, "ok");
  assert.equal(formattedReport.isCurrent, false);
  assert.deepEqual(formattedReport.reusedVersions, []);
  assert.equal(formattedReport.sourceOnlyChanges.length, 1);
  assert.equal(formattedReport.sourceOnlyChanges[0].file, "belts/alpha.yaml");

  const shuffled = mustBuild([...movedFiles].reverse());
  assert.equal(shuffled.text, moved.text);
  assert.deepEqual(
    locatePublicListVersionReusePins(committed.text, shuffled),
    report,
  );
});
