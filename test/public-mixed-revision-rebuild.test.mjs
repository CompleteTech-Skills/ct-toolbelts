import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  buildBeltList,
  isListCurrent,
} from "../packages/core/src/belt-list.ts";
import { comparePublicListPinAlignment } from "../packages/core/src/public-list-pin-alignment.ts";
import { parsePublicBeltList } from "../packages/core/src/public-list-search-entries.ts";
import { comparePublicListServerVersionDrift } from "../packages/core/src/public-list-server-version-drift.ts";

const SHARED_REPO = "github.com/example-org/shared-skills";
const SHARED_PATH = "skills/site-check";

const COMMIT_1 = "a111111111111111111111111111111111111111";
const COMMIT_2 = "b222222222222222222222222222222222222222";
const COMMIT_ALPHA_UNRELATED = "c333333333333333333333333333333333333333";
const COMMIT_GAMMA_UNRELATED = "d444444444444444444444444444444444444444";

const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_ALPHA_UNRELATED =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";
const FP_BETA_IMAGES =
  "sha256:4444444444444444444444444444444444444444444444444444444444444444";
const FP_GAMMA_UNRELATED =
  "sha256:5555555555555555555555555555555555555555555555555555555555555555";

function sha256(text) {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function makeSkillItem({ name, repo, path, commit }) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    `    repo: ${repo}`,
    `    path: ${path}`,
    `    commit: ${commit}`,
  ];
}

function makeToolItem({ server, pkg, url, tools }) {
  const originLine =
    pkg !== undefined ? `    package: ${pkg}` : `    url: ${url}`;
  return [
    "  - kind: tool",
    `    server: ${server}`,
    originLine,
    "    tools:",
    ...tools.flatMap((tool) => [
      `      - name: ${tool.name}`,
      `        fingerprint: ${tool.fingerprint}`,
    ]),
  ];
}

function makeBeltFile({ name, version, description, task, category, items }) {
  const text =
    [
      "format_version: 1",
      `name: ${name}`,
      `version: ${version}`,
      `description: ${description}`,
      "license: CC-BY-4.0",
      "tasks:",
      `  - ${task}`,
      `category: ${category}`,
      "items:",
      ...items.flatMap((item) => item),
    ].join("\n") + "\n";
  return { name: `${name}.yaml`, text };
}

function alphaBelt({ version, sharedCommit }) {
  return makeBeltFile({
    name: "alpha",
    version,
    description: "Synthetic alpha belt with shared skill and local tool.",
    task: "check alpha site",
    category: "testing-and-quality",
    items: [
      makeSkillItem({
        name: "site-check",
        repo: SHARED_REPO,
        path: SHARED_PATH,
        commit: sharedCommit,
      }),
      makeSkillItem({
        name: "alpha-notes",
        repo: "github.com/example-org/alpha-skills",
        path: "skills/alpha-notes",
        commit: COMMIT_ALPHA_UNRELATED,
      }),
      makeToolItem({
        server: "alpha-tools",
        pkg: "npm:@example-org/alpha-tools@1.0.0",
        tools: [{ name: "check_alpha", fingerprint: FP_ALPHA_UNRELATED }],
      }),
    ],
  });
}

function betaBelt({ version, sharedCommit, siteToolsVersion, linksFp }) {
  return makeBeltFile({
    name: "beta",
    version,
    description: "Synthetic beta belt with shared skill and versioned server.",
    task: "check beta links",
    category: "testing-and-quality",
    items: [
      makeSkillItem({
        name: "site-check",
        repo: SHARED_REPO,
        path: SHARED_PATH,
        commit: sharedCommit,
      }),
      makeToolItem({
        server: "site-tools",
        pkg: `npm:@example-org/site-tools@${siteToolsVersion}`,
        tools: [
          { name: "check_links", fingerprint: linksFp },
          { name: "check_images", fingerprint: FP_BETA_IMAGES },
        ],
      }),
    ],
  });
}

function gammaBelt() {
  return makeBeltFile({
    name: "gamma",
    version: "1.0.0",
    description: "Synthetic unrelated gamma belt.",
    task: "review gamma notes",
    category: "writing-and-docs",
    items: [
      makeSkillItem({
        name: "gamma-check",
        repo: "github.com/example-org/gamma-skills",
        path: "skills/gamma-check",
        commit: COMMIT_GAMMA_UNRELATED,
      }),
      makeToolItem({
        server: "gamma-tools",
        pkg: "npm:@example-org/gamma-tools@2.0.0",
        tools: [{ name: "scan_gamma", fingerprint: FP_GAMMA_UNRELATED }],
      }),
    ],
  });
}

function permutations(items) {
  if (items.length <= 1) return [items];
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const rest = [...items.slice(0, i), ...items.slice(i + 1)];
    for (const perm of permutations(rest)) {
      out.push([items[i], ...perm]);
    }
  }
  return out;
}

function buildOk(files) {
  const result = buildBeltList(files);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result;
}

function revisions() {
  const rev0Files = [
    alphaBelt({ version: "1.0.0", sharedCommit: COMMIT_1 }),
    betaBelt({
      version: "1.0.0",
      sharedCommit: COMMIT_1,
      siteToolsVersion: "1.2.3",
      linksFp: FP_1,
    }),
    gammaBelt(),
  ];
  const rev1Files = [
    alphaBelt({ version: "1.1.0", sharedCommit: COMMIT_2 }),
    betaBelt({
      version: "1.1.0",
      sharedCommit: COMMIT_1,
      siteToolsVersion: "1.3.0",
      linksFp: FP_1,
    }),
    gammaBelt(),
  ];
  const rev2Files = [
    alphaBelt({ version: "1.1.0", sharedCommit: COMMIT_2 }),
    betaBelt({
      version: "1.2.0",
      sharedCommit: COMMIT_2,
      siteToolsVersion: "1.3.0",
      linksFp: FP_2,
    }),
    gammaBelt(),
  ];
  return [
    { files: rev0Files, built: buildOk(rev0Files) },
    { files: rev1Files, built: buildOk(rev1Files) },
    { files: rev2Files, built: buildOk(rev2Files) },
  ];
}

test("mixed revision rebuild tracks split, package update, convergence, and fingerprint-only drift", () => {
  const [rev0, rev1, rev2] = revisions();

  // Revision 0 -> 1: split shared skill pin in alpha, bump site-tools package in beta.
  assert.deepEqual(
    comparePublicListPinAlignment(rev0.built.text, rev1.built.text),
    [
      {
        repo: SHARED_REPO,
        path: SHARED_PATH,
        transition: "split",
        beforeCommits: [COMMIT_1],
        afterCommits: [COMMIT_1, COMMIT_2],
        changed: [
          {
            file: "belts/alpha.yaml",
            previousCommit: COMMIT_1,
            currentCommit: COMMIT_2,
          },
        ],
        added: [],
        removed: [],
      },
    ],
  );

  const drift01 = comparePublicListServerVersionDrift(rev0.built, rev1.built);
  assert.deepEqual(drift01, {
    status: "changed",
    changes: [
      {
        file: "belts/beta.yaml",
        server: "site-tools",
        kind: "package-version-changed",
        previousOrigin: {
          kind: "package",
          raw: "npm:@example-org/site-tools@1.2.3",
          scheme: "npm",
          packageName: "npm:@example-org/site-tools",
          scope: "@example-org",
          version: "1.2.3",
        },
        currentOrigin: {
          kind: "package",
          raw: "npm:@example-org/site-tools@1.3.0",
          scheme: "npm",
          packageName: "npm:@example-org/site-tools",
          scope: "@example-org",
          version: "1.3.0",
        },
        fingerprintSummary: "unchanged",
        tools: [
          {
            name: "check_images",
            status: "unchanged",
            previousFingerprint: FP_BETA_IMAGES,
            currentFingerprint: FP_BETA_IMAGES,
          },
          {
            name: "check_links",
            status: "unchanged",
            previousFingerprint: FP_1,
            currentFingerprint: FP_1,
          },
        ],
        affectedTools: ["check_images", "check_links"],
      },
    ],
    packageVersionChanges: [
      {
        file: "belts/beta.yaml",
        server: "site-tools",
        kind: "package-version-changed",
        previousOrigin: {
          kind: "package",
          raw: "npm:@example-org/site-tools@1.2.3",
          scheme: "npm",
          packageName: "npm:@example-org/site-tools",
          scope: "@example-org",
          version: "1.2.3",
        },
        currentOrigin: {
          kind: "package",
          raw: "npm:@example-org/site-tools@1.3.0",
          scheme: "npm",
          packageName: "npm:@example-org/site-tools",
          scope: "@example-org",
          version: "1.3.0",
        },
        fingerprintSummary: "unchanged",
        tools: [
          {
            name: "check_images",
            status: "unchanged",
            previousFingerprint: FP_BETA_IMAGES,
            currentFingerprint: FP_BETA_IMAGES,
          },
          {
            name: "check_links",
            status: "unchanged",
            previousFingerprint: FP_1,
            currentFingerprint: FP_1,
          },
        ],
        affectedTools: ["check_images", "check_links"],
      },
    ],
    packageReplacements: [],
    addressChanges: [],
    addedServers: [],
    removedServers: [],
    toolOnlyChanges: [],
    byServer: [
      {
        server: "site-tools",
        affectedFiles: ["belts/beta.yaml"],
        changeCount: 1,
      },
    ],
  });

  // Revision 1 -> 2: converge shared skill pin in beta while changing only check_links fingerprint.
  assert.deepEqual(
    comparePublicListPinAlignment(rev1.built.text, rev2.built.text),
    [
      {
        repo: SHARED_REPO,
        path: SHARED_PATH,
        transition: "converged",
        beforeCommits: [COMMIT_1, COMMIT_2],
        afterCommits: [COMMIT_2],
        changed: [
          {
            file: "belts/beta.yaml",
            previousCommit: COMMIT_1,
            currentCommit: COMMIT_2,
          },
        ],
        added: [],
        removed: [],
      },
    ],
  );

  const drift12 = comparePublicListServerVersionDrift(rev1.built, rev2.built);
  assert.deepEqual(drift12, {
    status: "changed",
    changes: [
      {
        file: "belts/beta.yaml",
        server: "site-tools",
        kind: "tools-changed",
        previousOrigin: {
          kind: "package",
          raw: "npm:@example-org/site-tools@1.3.0",
          scheme: "npm",
          packageName: "npm:@example-org/site-tools",
          scope: "@example-org",
          version: "1.3.0",
        },
        currentOrigin: {
          kind: "package",
          raw: "npm:@example-org/site-tools@1.3.0",
          scheme: "npm",
          packageName: "npm:@example-org/site-tools",
          scope: "@example-org",
          version: "1.3.0",
        },
        fingerprintSummary: "changed",
        tools: [
          {
            name: "check_images",
            status: "unchanged",
            previousFingerprint: FP_BETA_IMAGES,
            currentFingerprint: FP_BETA_IMAGES,
          },
          {
            name: "check_links",
            status: "changed",
            previousFingerprint: FP_1,
            currentFingerprint: FP_2,
          },
        ],
        affectedTools: ["check_images", "check_links"],
      },
    ],
    packageVersionChanges: [],
    packageReplacements: [],
    addressChanges: [],
    addedServers: [],
    removedServers: [],
    toolOnlyChanges: [
      {
        file: "belts/beta.yaml",
        server: "site-tools",
        kind: "tools-changed",
        previousOrigin: {
          kind: "package",
          raw: "npm:@example-org/site-tools@1.3.0",
          scheme: "npm",
          packageName: "npm:@example-org/site-tools",
          scope: "@example-org",
          version: "1.3.0",
        },
        currentOrigin: {
          kind: "package",
          raw: "npm:@example-org/site-tools@1.3.0",
          scheme: "npm",
          packageName: "npm:@example-org/site-tools",
          scope: "@example-org",
          version: "1.3.0",
        },
        fingerprintSummary: "changed",
        tools: [
          {
            name: "check_images",
            status: "unchanged",
            previousFingerprint: FP_BETA_IMAGES,
            currentFingerprint: FP_BETA_IMAGES,
          },
          {
            name: "check_links",
            status: "changed",
            previousFingerprint: FP_1,
            currentFingerprint: FP_2,
          },
        ],
        affectedTools: ["check_images", "check_links"],
      },
    ],
    byServer: [
      {
        server: "site-tools",
        affectedFiles: ["belts/beta.yaml"],
        changeCount: 1,
      },
    ],
  });

  // Overall revision 0 -> 2: pins started and ended aligned, while site-tools moved both version and fingerprint.
  assert.deepEqual(
    comparePublicListPinAlignment(rev0.built.text, rev2.built.text),
    [],
  );
  const drift02 = comparePublicListServerVersionDrift(rev0.built, rev2.built);
  assert.equal(drift02.status, "changed");
  assert.equal(drift02.changes.length, 1);
  assert.equal(drift02.changes[0].file, "belts/beta.yaml");
  assert.equal(drift02.changes[0].kind, "package-version-changed");
  assert.equal(drift02.changes[0].fingerprintSummary, "changed");
  assert.deepEqual(
    drift02.changes[0].tools.filter((tool) => tool.status !== "unchanged"),
    [
      {
        name: "check_links",
        status: "changed",
        previousFingerprint: FP_1,
        currentFingerprint: FP_2,
      },
    ],
  );
});

test("each semantic edit stales the previous committed text and shuffles produce identical bytes", () => {
  const [rev0, rev1, rev2] = revisions();

  assert.equal(isListCurrent(rev0.built.text, rev0.built.text), true);
  assert.equal(isListCurrent(rev1.built.text, rev1.built.text), true);
  assert.equal(isListCurrent(rev2.built.text, rev2.built.text), true);

  assert.equal(isListCurrent(rev0.built.text, rev1.built.text), false);
  assert.equal(isListCurrent(rev1.built.text, rev2.built.text), false);
  assert.equal(isListCurrent(rev0.built.text, rev2.built.text), false);

  for (const rev of [rev0, rev1, rev2]) {
    const expectedBytes = Buffer.from(rev.built.text, "utf8");
    for (const perm of permutations(rev.files)) {
      const rebuilt = buildOk(perm);
      assert.equal(
        Buffer.from(rebuilt.text, "utf8").equals(expectedBytes),
        true,
      );
      assert.deepEqual(rebuilt.list, rev.built.list);
    }
  }
});

test("regenerated lists parse and preserve unrelated items and file hashes", () => {
  const [rev0, rev1, rev2] = revisions();
  const parsed0 = parsePublicBeltList(rev0.built.text);
  const parsed1 = parsePublicBeltList(rev1.built.text);
  const parsed2 = parsePublicBeltList(rev2.built.text);

  assert.deepEqual(
    parsed0.map((entry) => entry.name),
    ["alpha", "beta", "gamma"],
  );
  assert.deepEqual(
    parsed1.map((entry) => entry.name),
    ["alpha", "beta", "gamma"],
  );
  assert.deepEqual(
    parsed2.map((entry) => entry.name),
    ["alpha", "beta", "gamma"],
  );

  // Unrelated gamma entry stays identical across every revision.
  assert.deepEqual(parsed1[2], parsed0[2]);
  assert.deepEqual(parsed2[2], parsed0[2]);

  // Verify raw parsed JSON list contents and SHA-256 values by file.
  const rawLists = [rev0, rev1, rev2].map((rev) => ({
    files: rev.files,
    parsed: JSON.parse(rev.built.text),
  }));
  for (const { files, parsed } of rawLists) {
    assert.equal(parsed.list_version, 1);
    assert.deepEqual(
      parsed.belts.map((entry) => entry.file),
      ["belts/alpha.yaml", "belts/beta.yaml", "belts/gamma.yaml"],
    );
    for (const entry of parsed.belts) {
      const source = files.find((f) => `belts/${f.name}` === entry.file);
      assert.ok(source, `missing source for ${entry.file}`);
      assert.equal(entry.sha256, sha256(source.text));
    }
  }

  // Unrelated items in alpha, beta, and all of gamma remain intact across revisions.
  const [raw0, raw1, raw2] = rawLists.map((item) => item.parsed);
  for (const raw of [raw1, raw2]) {
    const alpha0 = raw0.belts[0].belt.items;
    const alphaN = raw.belts[0].belt.items;
    assert.deepEqual(alphaN[1], alpha0[1]); // alpha-notes skill
    assert.deepEqual(alphaN[2], alpha0[2]); // alpha-tools server

    const betaImages0 = raw0.belts[1].belt.items[1].tools.find(
      (tool) => tool.name === "check_images",
    );
    const betaImagesN = raw.belts[1].belt.items[1].tools.find(
      (tool) => tool.name === "check_images",
    );
    assert.deepEqual(betaImagesN, betaImages0);

    assert.deepEqual(raw.belts[2], raw0.belts[2]); // entire gamma entry
  }
});
