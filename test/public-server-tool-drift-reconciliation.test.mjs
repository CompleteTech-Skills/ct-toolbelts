import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import {
  comparePublicListServerVersionDrift,
  formatPublicListServerVersionDrift,
} from "../packages/core/src/public-list-server-version-drift.ts";
import { comparePublicListToolDrift } from "../packages/core/src/public-list-tool-drift.ts";

const FP_READ_A = `sha256:${"a".repeat(64)}`;
const FP_SEARCH_A = `sha256:${"b".repeat(64)}`;
const FP_READ_B = `sha256:${"c".repeat(64)}`;
const FP_SEARCH_B = `sha256:${"d".repeat(64)}`;
const FP_EXPORT_B = `sha256:${"e".repeat(64)}`;
const FP_SEARCH_B_NEW = `sha256:${"f".repeat(64)}`;

const ALPHA_FILE = "belts/alpha-belt.yaml";
const BETA_FILE = "belts/beta-belt.yaml";
const PKG_V1 = "npm:@example-org/docs@1.0.0";
const PKG_V2 = "npm:@example-org/docs@1.2.0";

function beltYaml({ name, description, pkg, tools }) {
  return [
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    `description: ${description}`,
    "license: CC-BY-4.0",
    "items:",
    "  - kind: tool",
    "    server: docs",
    `    package: ${pkg}`,
    "    tools:",
    ...tools.flatMap((tool) => [
      `      - name: ${tool.name}`,
      `        fingerprint: ${tool.fingerprint}`,
    ]),
    "",
  ].join("\n");
}

function makeFiles({ alphaPkg, betaTools }) {
  return [
    {
      name: "alpha-belt.yaml",
      text: beltYaml({
        name: "alpha-belt",
        description: "Synthetic belt moving package version only.",
        pkg: alphaPkg,
        tools: [
          { name: "read_doc", fingerprint: FP_READ_A },
          { name: "search_docs", fingerprint: FP_SEARCH_A },
        ],
      }),
    },
    {
      name: "beta-belt.yaml",
      text: beltYaml({
        name: "beta-belt",
        description: "Synthetic belt changing and removing tools only.",
        pkg: PKG_V1,
        tools: betaTools,
      }),
    },
  ];
}

const BASELINE_BETA_TOOLS = [
  { name: "read_doc", fingerprint: FP_READ_B },
  { name: "search_docs", fingerprint: FP_SEARCH_B },
  { name: "export_doc", fingerprint: FP_EXPORT_B },
];

const DRIFTED_BETA_TOOLS = [
  { name: "read_doc", fingerprint: FP_READ_B },
  { name: "search_docs", fingerprint: FP_SEARCH_B_NEW },
];

function buildValid(files) {
  const result = buildBeltList(files);
  assert.equal(
    result.ok,
    true,
    result.ok
      ? ""
      : result.problems
          .map((problem) => `${problem.file}: ${problem.message}`)
          .join("\n"),
  );
  return result;
}

function toToolDriftProjection(serverDrift) {
  const addresses = serverDrift.changes
    .filter(
      (change) =>
        change.previousOrigin !== null &&
        change.currentOrigin !== null &&
        change.previousOrigin.raw !== change.currentOrigin.raw,
    )
    .map((change) => ({
      belt: change.file,
      server: change.server,
      oldAddress: `${change.previousOrigin.kind}:${change.previousOrigin.raw}`,
      newAddress: `${change.currentOrigin.kind}:${change.currentOrigin.raw}`,
    }));

  const tools = serverDrift.changes.flatMap((change) =>
    change.tools
      .filter((tool) => tool.status !== "unchanged")
      .map((tool) => ({
        belt: change.file,
        server: change.server,
        tool: tool.name,
        change: tool.status,
        ...(tool.previousFingerprint !== undefined
          ? { oldFingerprint: tool.previousFingerprint }
          : {}),
        ...(tool.currentFingerprint !== undefined
          ? { newFingerprint: tool.currentFingerprint }
          : {}),
      })),
  );

  return { tools, addresses };
}

test("reconciles independent package version and tool drift across two belts sharing a server label", () => {
  const baselineFiles = makeFiles({
    alphaPkg: PKG_V1,
    betaTools: BASELINE_BETA_TOOLS,
  });
  const driftedFiles = makeFiles({
    alphaPkg: PKG_V2,
    betaTools: DRIFTED_BETA_TOOLS,
  });

  const baseline = buildValid(baselineFiles);
  const drifted = buildValid(driftedFiles);

  assert.equal(isListCurrent(baseline.text, baseline.text), true);
  assert.equal(isListCurrent(baseline.text, drifted.text), false);
  assert.equal(
    isListCurrent(drifted.text.replace(/\n/g, "\r\n"), drifted.text),
    true,
  );
  assert.equal(
    isListCurrent(baseline.text.replace(/\n/g, "\r\n"), drifted.text),
    false,
  );

  const serverDrift = comparePublicListServerVersionDrift(baseline, drifted);
  const toolDrift = comparePublicListToolDrift(baseline.list, drifted.list);

  assert.equal(serverDrift.status, "changed");
  assert.equal(serverDrift.packageVersionChanges.length, 1);
  assert.equal(serverDrift.toolOnlyChanges.length, 1);
  assert.equal(serverDrift.packageReplacements.length, 0);
  assert.equal(serverDrift.addressChanges.length, 0);
  assert.equal(serverDrift.addedServers.length, 0);
  assert.equal(serverDrift.removedServers.length, 0);

  const alphaChange = serverDrift.packageVersionChanges[0];
  assert.equal(alphaChange.file, ALPHA_FILE);
  assert.equal(alphaChange.server, "docs");
  assert.equal(alphaChange.fingerprintSummary, "unchanged");
  assert.deepEqual(alphaChange.previousOrigin, {
    kind: "package",
    raw: PKG_V1,
    scheme: "npm",
    packageName: "npm:@example-org/docs",
    scope: "@example-org",
    version: "1.0.0",
  });
  assert.deepEqual(alphaChange.currentOrigin, {
    kind: "package",
    raw: PKG_V2,
    scheme: "npm",
    packageName: "npm:@example-org/docs",
    scope: "@example-org",
    version: "1.2.0",
  });
  assert.deepEqual(alphaChange.tools, [
    {
      name: "read_doc",
      status: "unchanged",
      previousFingerprint: FP_READ_A,
      currentFingerprint: FP_READ_A,
    },
    {
      name: "search_docs",
      status: "unchanged",
      previousFingerprint: FP_SEARCH_A,
      currentFingerprint: FP_SEARCH_A,
    },
  ]);

  const betaChange = serverDrift.toolOnlyChanges[0];
  assert.equal(betaChange.file, BETA_FILE);
  assert.equal(betaChange.server, "docs");
  assert.equal(betaChange.fingerprintSummary, "changed");
  assert.deepEqual(betaChange.previousOrigin, alphaChange.previousOrigin);
  assert.deepEqual(betaChange.currentOrigin, alphaChange.previousOrigin);
  assert.deepEqual(betaChange.tools, [
    {
      name: "export_doc",
      status: "removed",
      previousFingerprint: FP_EXPORT_B,
    },
    {
      name: "read_doc",
      status: "unchanged",
      previousFingerprint: FP_READ_B,
      currentFingerprint: FP_READ_B,
    },
    {
      name: "search_docs",
      status: "changed",
      previousFingerprint: FP_SEARCH_B,
      currentFingerprint: FP_SEARCH_B_NEW,
    },
  ]);

  assert.deepEqual(serverDrift.byServer, [
    {
      server: "docs",
      affectedFiles: [ALPHA_FILE, BETA_FILE],
      changeCount: 2,
    },
  ]);

  assert.deepEqual(toolDrift, {
    tools: [
      {
        belt: BETA_FILE,
        server: "docs",
        tool: "export_doc",
        change: "removed",
        oldFingerprint: FP_EXPORT_B,
      },
      {
        belt: BETA_FILE,
        server: "docs",
        tool: "search_docs",
        change: "changed",
        oldFingerprint: FP_SEARCH_B,
        newFingerprint: FP_SEARCH_B_NEW,
      },
    ],
    addresses: [
      {
        belt: ALPHA_FILE,
        server: "docs",
        oldAddress: `package:${PKG_V1}`,
        newAddress: `package:${PKG_V2}`,
      },
    ],
  });
  assert.deepEqual(toToolDriftProjection(serverDrift), toolDrift);

  const formatted = formatPublicListServerVersionDrift(serverDrift);
  assert.match(formatted, /belts\/alpha-belt\.yaml/);
  assert.match(formatted, /belts\/beta-belt\.yaml/);
  assert.match(formatted, /no global identity assumed/);

  // Reversing the input order preserves list bytes, currency checks, and both drift reports.
  const baselineReversed = buildValid([...baselineFiles].reverse());
  const driftedReversed = buildValid([...driftedFiles].reverse());

  assert.equal(baselineReversed.text, baseline.text);
  assert.equal(driftedReversed.text, drifted.text);
  assert.equal(isListCurrent(baselineReversed.text, baseline.text), true);
  assert.equal(isListCurrent(driftedReversed.text, drifted.text), true);
  assert.equal(
    isListCurrent(baselineReversed.text, driftedReversed.text),
    false,
  );

  const reversedServerDrift = comparePublicListServerVersionDrift(
    baselineReversed,
    driftedReversed,
  );
  const reversedToolDrift = comparePublicListToolDrift(
    baselineReversed.list,
    driftedReversed.list,
  );
  assert.deepEqual(reversedServerDrift, serverDrift);
  assert.deepEqual(reversedToolDrift, toolDrift);
  assert.equal(
    formatPublicListServerVersionDrift(reversedServerDrift),
    formatted,
  );
});

test("restoring only the package version leaves tool drift isolated and keeps stale-list check aligned", () => {
  const baselineFiles = makeFiles({
    alphaPkg: PKG_V1,
    betaTools: BASELINE_BETA_TOOLS,
  });
  const driftedFiles = makeFiles({
    alphaPkg: PKG_V2,
    betaTools: DRIFTED_BETA_TOOLS,
  });
  const restoredPackageFiles = makeFiles({
    alphaPkg: PKG_V1,
    betaTools: DRIFTED_BETA_TOOLS,
  });

  const baseline = buildValid(baselineFiles);
  const drifted = buildValid(driftedFiles);
  const restored = buildValid(restoredPackageFiles);
  const restoredReversed = buildValid([...restoredPackageFiles].reverse());

  assert.equal(restoredReversed.text, restored.text);
  assert.equal(isListCurrent(restored.text, restoredReversed.text), true);
  assert.equal(isListCurrent(drifted.text, restored.text), false);
  assert.equal(isListCurrent(baseline.text, restored.text), false);

  // Baseline vs restored: only beta-belt tool drift remains.
  const remainingServerDrift = comparePublicListServerVersionDrift(
    baseline,
    restored,
  );
  const remainingToolDrift = comparePublicListToolDrift(
    baseline.list,
    restored.list,
  );

  assert.equal(remainingServerDrift.status, "changed");
  assert.equal(remainingServerDrift.packageVersionChanges.length, 0);
  assert.equal(remainingServerDrift.toolOnlyChanges.length, 1);
  assert.equal(remainingServerDrift.toolOnlyChanges[0].file, BETA_FILE);
  assert.deepEqual(remainingServerDrift.byServer, [
    {
      server: "docs",
      affectedFiles: [BETA_FILE],
      changeCount: 1,
    },
  ]);
  assert.deepEqual(remainingToolDrift, {
    tools: [
      {
        belt: BETA_FILE,
        server: "docs",
        tool: "export_doc",
        change: "removed",
        oldFingerprint: FP_EXPORT_B,
      },
      {
        belt: BETA_FILE,
        server: "docs",
        tool: "search_docs",
        change: "changed",
        oldFingerprint: FP_SEARCH_B,
        newFingerprint: FP_SEARCH_B_NEW,
      },
    ],
    addresses: [],
  });
  assert.deepEqual(
    toToolDriftProjection(remainingServerDrift),
    remainingToolDrift,
  );

  // Drifted vs restored: only alpha-belt package version rollback is reported.
  const rollbackServerDrift = comparePublicListServerVersionDrift(
    drifted,
    restored,
  );
  const rollbackToolDrift = comparePublicListToolDrift(
    drifted.list,
    restored.list,
  );

  assert.equal(rollbackServerDrift.status, "changed");
  assert.equal(rollbackServerDrift.packageVersionChanges.length, 1);
  assert.equal(rollbackServerDrift.toolOnlyChanges.length, 0);
  assert.equal(rollbackServerDrift.packageVersionChanges[0].file, ALPHA_FILE);
  assert.equal(
    rollbackServerDrift.packageVersionChanges[0].fingerprintSummary,
    "unchanged",
  );
  assert.equal(
    rollbackServerDrift.packageVersionChanges[0].previousOrigin?.raw,
    PKG_V2,
  );
  assert.equal(
    rollbackServerDrift.packageVersionChanges[0].currentOrigin?.raw,
    PKG_V1,
  );
  assert.deepEqual(rollbackServerDrift.byServer, [
    {
      server: "docs",
      affectedFiles: [ALPHA_FILE],
      changeCount: 1,
    },
  ]);
  assert.deepEqual(rollbackToolDrift, {
    tools: [],
    addresses: [
      {
        belt: ALPHA_FILE,
        server: "docs",
        oldAddress: `package:${PKG_V2}`,
        newAddress: `package:${PKG_V1}`,
      },
    ],
  });
  assert.deepEqual(
    toToolDriftProjection(rollbackServerDrift),
    rollbackToolDrift,
  );

  // Restored vs reversed restored: both comparators report no drift.
  const identicalServerDrift = comparePublicListServerVersionDrift(
    restored,
    restoredReversed,
  );
  const identicalToolDrift = comparePublicListToolDrift(
    restored.list,
    restoredReversed.list,
  );
  assert.equal(identicalServerDrift.status, "unchanged");
  assert.deepEqual(identicalServerDrift.changes, []);
  assert.deepEqual(identicalToolDrift, { tools: [], addresses: [] });
  assert.deepEqual(
    toToolDriftProjection(identicalServerDrift),
    identicalToolDrift,
  );
});

test("server-version drift refuses invalid buildBeltList results", () => {
  const valid = buildValid(
    makeFiles({
      alphaPkg: PKG_V1,
      betaTools: BASELINE_BETA_TOOLS,
    }),
  );
  const invalid = buildBeltList([
    { name: "broken.yaml", text: "format_version: [unclosed" },
  ]);
  assert.equal(invalid.ok, false);
  assert.throws(
    () => comparePublicListServerVersionDrift(valid, invalid),
    TypeError,
  );
  assert.throws(
    () => comparePublicListServerVersionDrift(invalid, valid),
    TypeError,
  );
});
