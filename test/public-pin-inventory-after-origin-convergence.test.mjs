import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { inventoryPublicListPinChanges } from "../packages/core/src/public-list-pin-inventory.ts";
import {
  comparePublicListServerVersionDrift,
  formatPublicListServerVersionDrift,
} from "../packages/core/src/public-list-server-version-drift.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const FP_A = "1".repeat(64);
const FP_B = "2".repeat(64);
const FP_C = "3".repeat(64);

const SHARED_SERVER = "site-tools";
const SHARED_TOOL = "check_links";
const PKG_BASE = "npm:@example-org/site-tools";
const SKILL_REPO = "github.com/example-org/sample-skills";
const SKILL_PATH = "skills/site-check";
const SKILL_NAME = "site-check";

function makeBeltFile(
  name,
  {
    pkgVersion,
    fingerprint,
    skillCommit,
    comment = "",
    crlf = false,
    extraSpaces = false,
  },
) {
  const header = comment ? `${comment}\n` : "";
  const sep = extraSpaces ? ":  " : ": ";
  const text = [
    `${header}format_version${sep}1`,
    `name${sep}${name}`,
    `version${sep}1.0.0`,
    `description${sep}Synthetic belt for origin convergence checks.`,
    `license${sep}CC-BY-4.0`,
    "tasks:",
    "  - check a website",
    `category${sep}testing-and-quality`,
    "items:",
    "  - kind: skill",
    `    name${sep}${SKILL_NAME}`,
    `    repo${sep}${SKILL_REPO}`,
    `    path${sep}${SKILL_PATH}`,
    `    commit${sep}"${skillCommit}"`,
    "  - kind: tool",
    `    server${sep}${SHARED_SERVER}`,
    `    package${sep}${PKG_BASE}@${pkgVersion}`,
    "    tools:",
    `      - name${sep}${SHARED_TOOL}`,
    `        fingerprint${sep}sha256:${fingerprint}`,
    "",
  ].join("\n");
  return {
    name: `${name}.yaml`,
    text: crlf ? text.replaceAll("\n", "\r\n") : text,
  };
}

function mustBuild(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function entryByFile(built, file) {
  const entry = built.list.belts.find((candidate) => candidate.file === file);
  assert.ok(entry, `Expected entry for ${file}`);
  return entry;
}

function toolPinOf(entry) {
  const server = entry.belt.items.find(
    (item) => item.kind === "tool" && item.server === SHARED_SERVER,
  );
  assert.ok(server, `Expected tool server ${SHARED_SERVER} in ${entry.file}`);
  const tool = server.tools.find((item) => item.name === SHARED_TOOL);
  assert.ok(tool, `Expected tool ${SHARED_TOOL} in ${entry.file}`);
  return {
    package: server.package,
    name: tool.name,
    fingerprint: tool.fingerprint,
  };
}

function skillPinOf(entry) {
  const skill = entry.belt.items.find(
    (item) =>
      item.kind === "skill" &&
      item.repo === SKILL_REPO &&
      item.path === SKILL_PATH,
  );
  assert.ok(skill, `Expected skill ${SKILL_PATH} in ${entry.file}`);
  return {
    name: skill.name,
    repo: skill.repo,
    path: skill.path,
    commit: skill.commit,
  };
}

function stageFiles({
  alphaVersion,
  betaVersion,
  alphaFp,
  betaFp,
  alphaCommit,
  betaCommit,
  alphaOpts = {},
  betaOpts = {},
}) {
  return [
    makeBeltFile("alpha", {
      pkgVersion: alphaVersion,
      fingerprint: alphaFp,
      skillCommit: alphaCommit,
      ...alphaOpts,
    }),
    makeBeltFile("beta", {
      pkgVersion: betaVersion,
      fingerprint: betaFp,
      skillCommit: betaCommit,
      ...betaOpts,
    }),
  ];
}

function buildStages() {
  return {
    // Initial divergence: different package versions, fingerprints, and skill commits.
    stage0: mustBuild(
      stageFiles({
        alphaVersion: "1.0.0",
        betaVersion: "2.0.0",
        alphaFp: FP_A,
        betaFp: FP_B,
        alphaCommit: COMMIT_A,
        betaCommit: COMMIT_B,
      }),
    ),
    // Gradual step: alpha moves toward beta's package version without converging yet.
    stage1: mustBuild(
      stageFiles({
        alphaVersion: "1.5.0",
        betaVersion: "2.0.0",
        alphaFp: FP_A,
        betaFp: FP_B,
        alphaCommit: COMMIT_A,
        betaCommit: COMMIT_B,
      }),
    ),
    // Origins converged on 2.0.0; fingerprints and unrelated skill commits still differ.
    stage2: mustBuild(
      stageFiles({
        alphaVersion: "2.0.0",
        betaVersion: "2.0.0",
        alphaFp: FP_A,
        betaFp: FP_B,
        alphaCommit: COMMIT_A,
        betaCommit: COMMIT_B,
      }),
    ),
    // Only alpha's tool fingerprint changes after origin convergence.
    stage3: mustBuild(
      stageFiles({
        alphaVersion: "2.0.0",
        betaVersion: "2.0.0",
        alphaFp: FP_C,
        betaFp: FP_B,
        alphaCommit: COMMIT_A,
        betaCommit: COMMIT_B,
      }),
    ),
    // Unrelated skill commit changes in beta while tool servers stay unchanged.
    stage4: mustBuild(
      stageFiles({
        alphaVersion: "2.0.0",
        betaVersion: "2.0.0",
        alphaFp: FP_C,
        betaFp: FP_B,
        alphaCommit: COMMIT_A,
        betaCommit: COMMIT_C,
      }),
    ),
  };
}

test("gradual origin convergence preserves fingerprint and skill differences across inventory, drift report, and rebuilt entries", () => {
  const { stage0, stage1, stage2, stage3, stage4 } = buildStages();
  const all = [stage0, stage1, stage2, stage3, stage4];

  for (let i = 0; i < all.length; i += 1) {
    assert.equal(isListCurrent(all[i].text, all[i].text), true);
    for (let j = i + 1; j < all.length; j += 1) {
      assert.equal(isListCurrent(all[i].text, all[j].text), false);
    }
  }

  // Stage 0 -> Stage 1: alpha moves 1.0.0 -> 1.5.0; beta stays at 2.0.0.
  const inv01 = inventoryPublicListPinChanges(stage0.text, stage1);
  const drift01 = comparePublicListServerVersionDrift(stage0, stage1);
  assert.equal(inv01.status, "changed");
  assert.equal(inv01.isCurrent, false);
  assert.equal(inv01.formattingDrift, false);
  assert.deepEqual(inv01.fileOnlyDrift, []);
  assert.deepEqual(inv01.files, [
    {
      file: "belts/alpha.yaml",
      fileStatus: "modified",
      skills: { added: [], removed: [], commitChanged: [] },
      tools: {
        added: [],
        removed: [],
        fingerprintChanged: [],
        originChanged: [
          {
            server: SHARED_SERVER,
            name: SHARED_TOOL,
            previousOrigin: { package: `${PKG_BASE}@1.0.0` },
            currentOrigin: { package: `${PKG_BASE}@1.5.0` },
          },
        ],
      },
    },
  ]);
  assert.equal(drift01.status, "changed");
  assert.equal(drift01.packageVersionChanges.length, 1);
  assert.equal(drift01.changes.length, 1);
  assert.equal(drift01.changes[0].file, "belts/alpha.yaml");
  assert.equal(drift01.changes[0].server, SHARED_SERVER);
  assert.equal(drift01.changes[0].kind, "package-version-changed");
  assert.equal(drift01.changes[0].fingerprintSummary, "unchanged");
  assert.deepEqual(drift01.byServer, [
    {
      server: SHARED_SERVER,
      affectedFiles: ["belts/alpha.yaml"],
      changeCount: 1,
    },
  ]);

  // Stage 1 -> Stage 2: alpha converges to 2.0.0; remaining fingerprint & skill differences persist.
  const inv12 = inventoryPublicListPinChanges(stage1.text, stage2);
  const drift12 = comparePublicListServerVersionDrift(stage1, stage2);
  assert.equal(inv12.status, "changed");
  assert.equal(inv12.isCurrent, false);
  assert.equal(inv12.files.length, 1);
  assert.equal(inv12.files[0].file, "belts/alpha.yaml");
  assert.deepEqual(inv12.files[0].tools.fingerprintChanged, []);
  assert.deepEqual(inv12.files[0].tools.originChanged, [
    {
      server: SHARED_SERVER,
      name: SHARED_TOOL,
      previousOrigin: { package: `${PKG_BASE}@1.5.0` },
      currentOrigin: { package: `${PKG_BASE}@2.0.0` },
    },
  ]);
  assert.equal(drift12.packageVersionChanges.length, 1);
  assert.equal(drift12.changes[0].fingerprintSummary, "unchanged");
  assert.match(
    formatPublicListServerVersionDrift(drift12),
    /belts\/alpha\.yaml \/ site-tools: package version changed from npm:@example-org\/site-tools@1\.5\.0 to npm:@example-org\/site-tools@2\.0\.0/,
  );

  // Inspect actual rebuilt entries at stage2: origins converged, fingerprints and skills still differ.
  const alpha2 = entryByFile(stage2, "belts/alpha.yaml");
  const beta2 = entryByFile(stage2, "belts/beta.yaml");
  assert.deepEqual(toolPinOf(alpha2), {
    package: `${PKG_BASE}@2.0.0`,
    name: SHARED_TOOL,
    fingerprint: `sha256:${FP_A}`,
  });
  assert.deepEqual(toolPinOf(beta2), {
    package: `${PKG_BASE}@2.0.0`,
    name: SHARED_TOOL,
    fingerprint: `sha256:${FP_B}`,
  });
  assert.equal(skillPinOf(alpha2).commit, COMMIT_A);
  assert.equal(skillPinOf(beta2).commit, COMMIT_B);

  // Stage 2 -> Stage 3: only one fingerprint changes after origin convergence.
  const inv23 = inventoryPublicListPinChanges(stage2.text, stage3);
  const drift23 = comparePublicListServerVersionDrift(stage2, stage3);
  assert.equal(inv23.status, "changed");
  assert.equal(inv23.isCurrent, false);
  assert.deepEqual(inv23.files, [
    {
      file: "belts/alpha.yaml",
      fileStatus: "modified",
      skills: { added: [], removed: [], commitChanged: [] },
      tools: {
        added: [],
        removed: [],
        fingerprintChanged: [
          {
            server: SHARED_SERVER,
            name: SHARED_TOOL,
            previousFingerprint: `sha256:${FP_A}`,
            currentFingerprint: `sha256:${FP_C}`,
          },
        ],
        originChanged: [],
      },
    },
  ]);
  assert.equal(drift23.status, "changed");
  assert.equal(drift23.packageVersionChanges.length, 0);
  assert.equal(drift23.toolOnlyChanges.length, 1);
  assert.equal(drift23.toolOnlyChanges[0].file, "belts/alpha.yaml");
  assert.equal(drift23.toolOnlyChanges[0].fingerprintSummary, "changed");
  assert.deepEqual(drift23.toolOnlyChanges[0].tools, [
    {
      name: SHARED_TOOL,
      status: "changed",
      previousFingerprint: `sha256:${FP_A}`,
      currentFingerprint: `sha256:${FP_C}`,
    },
  ]);
  assert.equal(
    toolPinOf(entryByFile(stage3, "belts/alpha.yaml")).fingerprint,
    `sha256:${FP_C}`,
  );
  assert.equal(
    toolPinOf(entryByFile(stage3, "belts/beta.yaml")).fingerprint,
    `sha256:${FP_B}`,
  );

  // Stage 3 -> Stage 4: unrelated skill commit change is invisible to server drift
  // but still reported by pin inventory and isListCurrent.
  const inv34 = inventoryPublicListPinChanges(stage3.text, stage4);
  const drift34 = comparePublicListServerVersionDrift(stage3, stage4);
  assert.equal(drift34.status, "unchanged");
  assert.deepEqual(drift34.changes, []);
  assert.equal(inv34.status, "changed");
  assert.equal(inv34.isCurrent, false);
  assert.deepEqual(inv34.files, [
    {
      file: "belts/beta.yaml",
      fileStatus: "modified",
      skills: {
        added: [],
        removed: [],
        commitChanged: [
          {
            repo: SKILL_REPO,
            path: SKILL_PATH,
            previousCommit: COMMIT_B,
            currentCommit: COMMIT_C,
            previousName: SKILL_NAME,
            currentName: SKILL_NAME,
          },
        ],
      },
      tools: {
        added: [],
        removed: [],
        fingerprintChanged: [],
        originChanged: [],
      },
    },
  ]);
  assert.equal(
    skillPinOf(entryByFile(stage4, "belts/alpha.yaml")).commit,
    COMMIT_A,
  );
  assert.equal(
    skillPinOf(entryByFile(stage4, "belts/beta.yaml")).commit,
    COMMIT_C,
  );

  // Full span Stage 0 -> Stage 3: convergence does not hide the changed fingerprint.
  const inv03 = inventoryPublicListPinChanges(stage0.text, stage3);
  const drift03 = comparePublicListServerVersionDrift(stage0, stage3);
  assert.equal(inv03.status, "changed");
  assert.equal(inv03.files.length, 1);
  assert.equal(inv03.files[0].tools.originChanged.length, 1);
  assert.equal(inv03.files[0].tools.fingerprintChanged.length, 1);
  assert.equal(
    inv03.files[0].tools.fingerprintChanged[0].currentFingerprint,
    `sha256:${FP_C}`,
  );
  assert.equal(drift03.packageVersionChanges.length, 1);
  assert.equal(drift03.packageVersionChanges[0].fingerprintSummary, "changed");
  assert.equal(
    drift03.packageVersionChanges[0].previousOrigin?.raw,
    `${PKG_BASE}@1.0.0`,
  );
  assert.equal(
    drift03.packageVersionChanges[0].currentOrigin?.raw,
    `${PKG_BASE}@2.0.0`,
  );
});

test("reversed file input and formatting-only rewrites distinguish committed bytes from pin changes", () => {
  const { stage2, stage3 } = buildStages();

  const reversedStage2 = mustBuild(
    stageFiles({
      alphaVersion: "2.0.0",
      betaVersion: "2.0.0",
      alphaFp: FP_A,
      betaFp: FP_B,
      alphaCommit: COMMIT_A,
      betaCommit: COMMIT_B,
    }).reverse(),
  );
  const reversedStage3 = mustBuild(
    stageFiles({
      alphaVersion: "2.0.0",
      betaVersion: "2.0.0",
      alphaFp: FP_C,
      betaFp: FP_B,
      alphaCommit: COMMIT_A,
      betaCommit: COMMIT_B,
    }).reverse(),
  );

  // Reversed input order produces byte-identical canonical list output.
  assert.equal(reversedStage2.text, stage2.text);
  assert.equal(reversedStage3.text, stage3.text);
  assert.equal(isListCurrent(stage2.text, reversedStage2.text), true);
  assert.equal(isListCurrent(stage2.text, reversedStage3.text), false);
  assert.deepEqual(inventoryPublicListPinChanges(stage2.text, reversedStage2), {
    status: "current",
    isCurrent: true,
    files: [],
    fileOnlyDrift: [],
    formattingDrift: false,
  });
  assert.deepEqual(
    inventoryPublicListPinChanges(reversedStage2.text, reversedStage3),
    inventoryPublicListPinChanges(stage2.text, stage3),
  );
  assert.deepEqual(
    comparePublicListServerVersionDrift(reversedStage2, reversedStage3),
    comparePublicListServerVersionDrift(stage2, stage3),
  );

  // Formatting-only rewrite of belt YAML (comment, extra spaces, CRLF):
  // committed sha256 bytes change, yet zero pin or server version drift occurs.
  const reformattedStage3 = mustBuild(
    stageFiles({
      alphaVersion: "2.0.0",
      betaVersion: "2.0.0",
      alphaFp: FP_C,
      betaFp: FP_B,
      alphaCommit: COMMIT_A,
      betaCommit: COMMIT_B,
      alphaOpts: {
        comment: "# formatting-only comment",
        extraSpaces: true,
        crlf: true,
      },
      betaOpts: { crlf: true },
    }).reverse(),
  );

  assert.equal(isListCurrent(stage3.text, reformattedStage3.text), false);
  assert.equal(
    isListCurrent(reformattedStage3.text, reformattedStage3.text),
    true,
  );
  assert.notEqual(
    entryByFile(stage3, "belts/alpha.yaml").sha256,
    entryByFile(reformattedStage3, "belts/alpha.yaml").sha256,
  );
  assert.equal(
    entryByFile(stage3, "belts/beta.yaml").sha256,
    entryByFile(reformattedStage3, "belts/beta.yaml").sha256,
  );

  const invYamlFormat = inventoryPublicListPinChanges(
    stage3.text,
    reformattedStage3,
  );
  assert.deepEqual(invYamlFormat, {
    status: "changed",
    isCurrent: false,
    files: [],
    fileOnlyDrift: [{ file: "belts/alpha.yaml", reasons: ["sha256"] }],
    formattingDrift: false,
  });
  const driftYamlFormat = comparePublicListServerVersionDrift(
    stage3,
    reformattedStage3,
  );
  assert.equal(driftYamlFormat.status, "unchanged");
  assert.deepEqual(driftYamlFormat.changes, []);

  // Formatting-only rewrite of the committed list JSON itself (minified vs pretty).
  const minifiedCommitted = `${JSON.stringify(stage3.list)}\n`;
  assert.equal(isListCurrent(minifiedCommitted, stage3.text), false);
  assert.deepEqual(inventoryPublicListPinChanges(minifiedCommitted, stage3), {
    status: "changed",
    isCurrent: false,
    files: [],
    fileOnlyDrift: [],
    formattingDrift: true,
  });

  // CRLF-only line endings on the committed list JSON are accepted as current.
  const crlfCommitted = stage3.text.replaceAll("\n", "\r\n");
  assert.equal(isListCurrent(crlfCommitted, stage3.text), true);
  assert.deepEqual(inventoryPublicListPinChanges(crlfCommitted, stage3), {
    status: "current",
    isCurrent: true,
    files: [],
    fileOnlyDrift: [],
    formattingDrift: false,
  });
});
