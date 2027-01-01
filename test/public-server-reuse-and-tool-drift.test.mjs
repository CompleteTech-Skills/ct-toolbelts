import assert from "node:assert/strict";
import test from "node:test";
import { buildBeltList } from "../packages/core/src/belt-list.ts";
import {
  analyzePublicListServerNameReuse,
  comparePublicListServerNameReuse,
} from "../packages/core/src/public-list-server-name-reuse.ts";
import { comparePublicListToolDrift } from "../packages/core/src/public-list-tool-drift.ts";

const fp = (letter) => `sha256:${letter.repeat(64)}`;

const SERVER_LABEL = "shared-server";
const ALPHA_PKG_V1 = "npm:@example-org/alpha-tools@1.0.0";
const ALPHA_PKG_V2 = "npm:@example-org/alpha-tools@1.1.0";
const BETA_PKG_V1 = "npm:@example-org/beta-tools@1.0.0";

function beltFile(name, version, pkg, tools) {
  return {
    name: `${name}.yaml`,
    text: JSON.stringify({
      format_version: 1,
      name,
      version,
      license: "CC-BY-4.0",
      items: [
        {
          kind: "tool",
          server: SERVER_LABEL,
          package: pkg,
          tools,
        },
      ],
    }),
  };
}

function buildValidated(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true);
  return result.list;
}

function buildProgression(order = "forward") {
  const arrange = (files) =>
    order === "reverse" ? [...files].reverse() : files;

  const step0Disjoint = buildValidated(
    arrange([
      beltFile("alpha", "1.0.0", ALPHA_PKG_V1, [
        { name: "read_alpha", fingerprint: fp("a") },
      ]),
      beltFile("beta", "1.0.0", BETA_PKG_V1, [
        { name: "read_beta", fingerprint: fp("b") },
      ]),
    ]),
  );

  const step1SharedTool = buildValidated(
    arrange([
      beltFile("alpha", "1.1.0", ALPHA_PKG_V1, [
        { name: "read_alpha", fingerprint: fp("a") },
        { name: "shared_op", fingerprint: fp("c") },
      ]),
      beltFile("beta", "1.1.0", BETA_PKG_V1, [
        { name: "read_beta", fingerprint: fp("b") },
        { name: "shared_op", fingerprint: fp("c") },
      ]),
    ]),
  );

  const step2PackageBump = buildValidated(
    arrange([
      beltFile("alpha", "1.2.0", ALPHA_PKG_V2, [
        { name: "read_alpha", fingerprint: fp("a") },
        { name: "shared_op", fingerprint: fp("c") },
      ]),
      beltFile("beta", "1.1.0", BETA_PKG_V1, [
        { name: "read_beta", fingerprint: fp("b") },
        { name: "shared_op", fingerprint: fp("c") },
      ]),
    ]),
  );

  const step3FingerprintChange = buildValidated(
    arrange([
      beltFile("alpha", "1.3.0", ALPHA_PKG_V2, [
        { name: "read_alpha", fingerprint: fp("a") },
        { name: "shared_op", fingerprint: fp("d") },
      ]),
      beltFile("beta", "1.1.0", BETA_PKG_V1, [
        { name: "read_beta", fingerprint: fp("b") },
        { name: "shared_op", fingerprint: fp("c") },
      ]),
    ]),
  );

  const step4AlphaLeaves = buildValidated(
    arrange([
      beltFile("beta", "1.1.0", BETA_PKG_V1, [
        { name: "read_beta", fingerprint: fp("b") },
        { name: "shared_op", fingerprint: fp("c") },
      ]),
    ]),
  );

  return {
    step0Disjoint,
    step1SharedTool,
    step2PackageBump,
    step3FingerprintChange,
    step4AlphaLeaves,
  };
}

test("distinguishes server-name reuse from own-tool drift across successive lists", () => {
  const {
    step0Disjoint,
    step1SharedTool,
    step2PackageBump,
    step3FingerprintChange,
    step4AlphaLeaves,
  } = buildProgression("forward");

  // Step 0: same server label, disjoint tools -> disjointServerReuses only, no differences.
  const reuse0 = analyzePublicListServerNameReuse(step0Disjoint);
  assert.equal(reuse0.listVersion, 1);
  assert.equal(reuse0.beltCount, 2);
  assert.equal(reuse0.serverCount, 1);
  assert.deepEqual(reuse0.differences, []);
  assert.equal(reuse0.servers[0].server, SERVER_LABEL);
  assert.equal(reuse0.servers[0].hasOriginDisagreement, true);
  assert.equal(reuse0.servers[0].hasSharedToolAcrossOrigins, false);
  assert.deepEqual(reuse0.servers[0].sharedToolNames, []);
  assert.deepEqual(reuse0.servers[0].disjointToolNames, [
    "read_alpha",
    "read_beta",
  ]);
  assert.deepEqual(reuse0.disjointServerReuses, [
    {
      server: SERVER_LABEL,
      origins: [
        {
          origin: { kind: "package", value: ALPHA_PKG_V1 },
          originKey: `package:${ALPHA_PKG_V1}`,
          toolNames: ["read_alpha"],
          belts: [
            {
              file: "belts/alpha.yaml",
              beltName: "alpha",
              beltVersion: "1.0.0",
            },
          ],
        },
        {
          origin: { kind: "package", value: BETA_PKG_V1 },
          originKey: `package:${BETA_PKG_V1}`,
          toolNames: ["read_beta"],
          belts: [
            {
              file: "belts/beta.yaml",
              beltName: "beta",
              beltVersion: "1.0.0",
            },
          ],
        },
      ],
    },
  ]);
  assert.deepEqual(comparePublicListToolDrift(step0Disjoint, step0Disjoint), {
    tools: [],
    addresses: [],
  });

  // Step 1: add a shared tool with identical fingerprint -> origin_disagreement with fingerprintsMatch: true.
  const reuse1 = analyzePublicListServerNameReuse(step1SharedTool);
  assert.deepEqual(reuse1.disjointServerReuses, []);
  assert.equal(reuse1.servers[0].hasOriginDisagreement, true);
  assert.equal(reuse1.servers[0].hasSharedToolAcrossOrigins, true);
  assert.deepEqual(reuse1.servers[0].sharedToolNames, ["shared_op"]);
  assert.deepEqual(reuse1.servers[0].disjointToolNames, [
    "read_alpha",
    "read_beta",
  ]);
  assert.equal(reuse1.differences.length, 1);
  assert.deepEqual(reuse1.differences[0], {
    key: JSON.stringify(["origin_disagreement", SERVER_LABEL, "shared_op"]),
    kind: "origin_disagreement",
    server: SERVER_LABEL,
    toolName: "shared_op",
    distinctOrigins: [`package:${ALPHA_PKG_V1}`, `package:${BETA_PKG_V1}`],
    distinctFingerprints: [fp("c")],
    fingerprintsMatch: true,
    participants: [
      {
        file: "belts/alpha.yaml",
        beltName: "alpha",
        beltVersion: "1.1.0",
        origin: { kind: "package", value: ALPHA_PKG_V1 },
        originKey: `package:${ALPHA_PKG_V1}`,
        fingerprint: fp("c"),
      },
      {
        file: "belts/beta.yaml",
        beltName: "beta",
        beltVersion: "1.1.0",
        origin: { kind: "package", value: BETA_PKG_V1 },
        originKey: `package:${BETA_PKG_V1}`,
        fingerprint: fp("c"),
      },
    ],
  });
  assert.deepEqual(comparePublicListToolDrift(step0Disjoint, step1SharedTool), {
    tools: [
      {
        belt: "belts/alpha.yaml",
        server: SERVER_LABEL,
        tool: "shared_op",
        change: "added",
        newFingerprint: fp("c"),
      },
      {
        belt: "belts/beta.yaml",
        server: SERVER_LABEL,
        tool: "shared_op",
        change: "added",
        newFingerprint: fp("c"),
      },
    ],
    addresses: [],
  });
  const diff0to1 = comparePublicListServerNameReuse(
    step0Disjoint,
    step1SharedTool,
  );
  assert.equal(diff0to1.introduced.length, 1);
  assert.equal(diff0to1.introduced[0].kind, "origin_disagreement");
  assert.deepEqual(diff0to1.resolved, []);
  assert.deepEqual(diff0to1.changed, []);
  assert.deepEqual(diff0to1.unchanged, []);

  // Step 2: move alpha's package version while keeping fingerprints fixed -> address drift only.
  const reuse2 = analyzePublicListServerNameReuse(step2PackageBump);
  assert.deepEqual(reuse2.disjointServerReuses, []);
  assert.equal(reuse2.differences.length, 1);
  assert.equal(reuse2.differences[0].kind, "origin_disagreement");
  assert.equal(reuse2.differences[0].fingerprintsMatch, true);
  assert.deepEqual(reuse2.differences[0].distinctOrigins, [
    `package:${ALPHA_PKG_V2}`,
    `package:${BETA_PKG_V1}`,
  ]);
  assert.deepEqual(reuse2.differences[0].distinctFingerprints, [fp("c")]);
  assert.deepEqual(
    reuse2.differences[0].participants.map((p) => ({
      beltName: p.beltName,
      beltVersion: p.beltVersion,
      originKey: p.originKey,
      fingerprint: p.fingerprint,
    })),
    [
      {
        beltName: "alpha",
        beltVersion: "1.2.0",
        originKey: `package:${ALPHA_PKG_V2}`,
        fingerprint: fp("c"),
      },
      {
        beltName: "beta",
        beltVersion: "1.1.0",
        originKey: `package:${BETA_PKG_V1}`,
        fingerprint: fp("c"),
      },
    ],
  );
  assert.deepEqual(
    comparePublicListToolDrift(step1SharedTool, step2PackageBump),
    {
      tools: [],
      addresses: [
        {
          belt: "belts/alpha.yaml",
          server: SERVER_LABEL,
          oldAddress: `package:${ALPHA_PKG_V1}`,
          newAddress: `package:${ALPHA_PKG_V2}`,
        },
      ],
    },
  );
  const diff1to2 = comparePublicListServerNameReuse(
    step1SharedTool,
    step2PackageBump,
  );
  assert.deepEqual(diff1to2.introduced, []);
  assert.deepEqual(diff1to2.resolved, []);
  assert.equal(diff1to2.changed.length, 1);
  assert.equal(diff1to2.changed[0].previous.fingerprintsMatch, true);
  assert.equal(diff1to2.changed[0].next.fingerprintsMatch, true);
  assert.deepEqual(diff1to2.unchanged, []);

  // Step 3: change only alpha's shared_op fingerprint -> tool drift on alpha only, fingerprintsMatch: false.
  const reuse3 = analyzePublicListServerNameReuse(step3FingerprintChange);
  assert.deepEqual(reuse3.disjointServerReuses, []);
  assert.equal(reuse3.differences.length, 1);
  assert.equal(reuse3.differences[0].kind, "origin_disagreement");
  assert.equal(reuse3.differences[0].fingerprintsMatch, false);
  assert.deepEqual(reuse3.differences[0].distinctFingerprints, [
    fp("c"),
    fp("d"),
  ]);
  assert.deepEqual(
    reuse3.differences[0].participants.map((p) => ({
      beltName: p.beltName,
      beltVersion: p.beltVersion,
      originKey: p.originKey,
      fingerprint: p.fingerprint,
    })),
    [
      {
        beltName: "alpha",
        beltVersion: "1.3.0",
        originKey: `package:${ALPHA_PKG_V2}`,
        fingerprint: fp("d"),
      },
      {
        beltName: "beta",
        beltVersion: "1.1.0",
        originKey: `package:${BETA_PKG_V1}`,
        fingerprint: fp("c"),
      },
    ],
  );
  assert.deepEqual(
    comparePublicListToolDrift(step2PackageBump, step3FingerprintChange),
    {
      tools: [
        {
          belt: "belts/alpha.yaml",
          server: SERVER_LABEL,
          tool: "shared_op",
          change: "changed",
          oldFingerprint: fp("c"),
          newFingerprint: fp("d"),
        },
      ],
      addresses: [],
    },
  );
  const diff2to3 = comparePublicListServerNameReuse(
    step2PackageBump,
    step3FingerprintChange,
  );
  assert.deepEqual(diff2to3.introduced, []);
  assert.deepEqual(diff2to3.resolved, []);
  assert.equal(diff2to3.changed.length, 1);
  assert.equal(diff2to3.changed[0].previous.fingerprintsMatch, true);
  assert.equal(diff2to3.changed[0].next.fingerprintsMatch, false);
  assert.deepEqual(diff2to3.unchanged, []);

  // Step 4: alpha leaves the list -> reuse difference resolves; drift reports only alpha's removed tools.
  const reuse4 = analyzePublicListServerNameReuse(step4AlphaLeaves);
  assert.equal(reuse4.beltCount, 1);
  assert.equal(reuse4.serverCount, 1);
  assert.equal(reuse4.servers[0].hasOriginDisagreement, false);
  assert.equal(reuse4.servers[0].hasSharedToolAcrossOrigins, false);
  assert.deepEqual(reuse4.servers[0].sharedToolNames, []);
  assert.deepEqual(reuse4.servers[0].disjointToolNames, []);
  assert.deepEqual(reuse4.differences, []);
  assert.deepEqual(reuse4.disjointServerReuses, []);
  assert.deepEqual(
    comparePublicListToolDrift(step3FingerprintChange, step4AlphaLeaves),
    {
      tools: [
        {
          belt: "belts/alpha.yaml",
          server: SERVER_LABEL,
          tool: "read_alpha",
          change: "removed",
          oldFingerprint: fp("a"),
        },
        {
          belt: "belts/alpha.yaml",
          server: SERVER_LABEL,
          tool: "shared_op",
          change: "removed",
          oldFingerprint: fp("d"),
        },
      ],
      addresses: [],
    },
  );
  const diff3to4 = comparePublicListServerNameReuse(
    step3FingerprintChange,
    step4AlphaLeaves,
  );
  assert.deepEqual(diff3to4.introduced, []);
  assert.equal(diff3to4.resolved.length, 1);
  assert.equal(diff3to4.resolved[0].toolName, "shared_op");
  assert.deepEqual(diff3to4.changed, []);
  assert.deepEqual(diff3to4.unchanged, []);
});

test("equivalent file orders produce identical reuse reports and drift comparisons", () => {
  const forward = buildProgression("forward");
  const reverse = buildProgression("reverse");

  const keys = [
    "step0Disjoint",
    "step1SharedTool",
    "step2PackageBump",
    "step3FingerprintChange",
    "step4AlphaLeaves",
  ];

  for (const key of keys) {
    assert.deepEqual(reverse[key], forward[key]);
    assert.deepEqual(
      analyzePublicListServerNameReuse(reverse[key]),
      analyzePublicListServerNameReuse(forward[key]),
    );
  }

  for (let i = 0; i < keys.length - 1; i++) {
    const prevKey = keys[i];
    const nextKey = keys[i + 1];
    assert.deepEqual(
      comparePublicListToolDrift(reverse[prevKey], reverse[nextKey]),
      comparePublicListToolDrift(forward[prevKey], forward[nextKey]),
    );
    assert.deepEqual(
      comparePublicListServerNameReuse(reverse[prevKey], reverse[nextKey]),
      comparePublicListServerNameReuse(forward[prevKey], forward[nextKey]),
    );
  }
});
