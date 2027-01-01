import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { reviewRecipientRemainderProvenance } from "../packages/core/src/recipient-remainder-provenance.ts";

const schema = JSON.parse(
  await readFile(
    new URL("../packages/core/src/belt.schema.json", import.meta.url),
    "utf8",
  ),
);
const docs = await readFile(
  new URL("../docs/belt-format.md", import.meta.url),
  "utf8",
);
const validationExample = docs.match(
  /```js belt-validation\r?\n([\s\S]*?)\r?\n```/,
)?.[1];
assert.ok(
  validationExample,
  "reference page contains the mandatory validation step",
);
const { validateBelt } = await import(
  `data:text/javascript,${encodeURIComponent(validationExample)}`
);

const ajv = new Ajv2020({ strict: true, allErrors: true });
addFormats(ajv);
const validateLocalSchema = ajv.compile(schema);
const validatePortableSchema = ajv.compile({
  $ref: `${schema.$id}#/$defs/portableBelt`,
});

const validateLocal = (belt) => validateBelt(belt, validateLocalSchema);
const validatePortable = (belt) => validateBelt(belt, validatePortableSchema);

const COMMIT_SHA1_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_SHA1_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_SHA256 =
  "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789";

const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const FP_4 = `sha256:${"4".repeat(64)}`;
const FP_5 = `sha256:${"5".repeat(64)}`;

function extractHeader(belt) {
  const { items: _items, ...header } = belt;
  return structuredClone(header);
}

function combineHeaderWithRemainder(header, proposedItems) {
  return {
    ...structuredClone(header),
    items: structuredClone(proposedItems),
  };
}

function makeMixedBelt(items, overrides = {}) {
  return {
    format_version: 1,
    name: "recipient-repair-belt",
    version: "1.2.3",
    description: "Synthetic mixed belt for import repair roundtrip checks.",
    license: "CC-BY-4.0",
    tasks: ["review code", "check links"],
    category: "testing-and-quality",
    items,
    ...overrides,
  };
}

test("partial remainder keeps header, pins, discovered sites, and nested tools while staying non-portable when one local server remains", () => {
  const readableWithSites = {
    kind: "skill",
    name: "site-review",
    repo: "github.com/example-org/public-skills",
    path: "skills/site-review",
    commit: COMMIT_SHA1_A,
    found_on: ["skills.sh", "skillsmp"],
  };
  const unavailableFolder = {
    kind: "skill",
    name: "private-audit",
    repo: "github.com/example-org/private-skills",
    path: "skills/private-audit",
    commit: COMMIT_SHA1_B,
    found_on: ["lobehub"],
  };
  const uncheckedFolder = {
    kind: "skill",
    name: "unchecked-guide",
    repo: "github.com/example-org/flaky-skills",
    path: "skills/unchecked-guide",
    commit: COMMIT_SHA256,
  };
  const pkgServer = {
    kind: "tool",
    server: "pkg-tools",
    package: "npm:@example-org/pkg-tools@1.4.2",
    tools: [
      { name: "lint_site", fingerprint: FP_1 },
      { name: "check_links", fingerprint: FP_2 },
    ],
  };
  const urlServer = {
    kind: "tool",
    server: "remote-tools",
    url: "https://mcp.example.org/remote-tools?mode=readonly",
    tools: [{ name: "preview_page", fingerprint: FP_3 }],
  };
  const missingLocalServer = {
    kind: "tool",
    server: "local-missing",
    tools: [{ name: "read_missing", fingerprint: FP_4 }],
  };
  const presentLocalServer = {
    kind: "tool",
    server: "local-present",
    tools: [
      { name: "read_local", fingerprint: FP_5 },
      { name: "_private_helper", fingerprint: FP_1 },
    ],
  };

  const originalBelt = makeMixedBelt([
    readableWithSites,
    unavailableFolder,
    uncheckedFolder,
    pkgServer,
    urlServer,
    missingLocalServer,
    presentLocalServer,
  ]);
  const snapshot = structuredClone(originalBelt);

  assert.equal(validateLocal(originalBelt), true);
  assert.equal(validatePortable(originalBelt), false);

  const review = reviewRecipientRemainderProvenance({
    items: originalBelt.items,
    facts: {
      repoAccess(repo) {
        if (repo === unavailableFolder.repo) return "no-access";
        if (repo === uncheckedFolder.repo) return "unknown";
        return "readable";
      },
      serverPresent(server) {
        return server === presentLocalServer.server;
      },
    },
    choice: "load-rest",
  });

  assert.equal(review.status, "proposed");
  assert.equal(review.proposedOnly, true);
  assert.equal(review.setupPerformed, false);
  assert.equal(review.downloadPerformed, false);
  assert.deepEqual(review.choices, ["load-rest", "cancel"]);
  assert.equal(review.choice, "load-rest");
  assert.equal(review.excluded.length, 3);
  assert.ok(review.proposedItems.length > 0);

  const header = extractHeader(originalBelt);
  const rebuilt = combineHeaderWithRemainder(header, review.proposedItems);

  // Header is unchanged and original input was not mutated.
  assert.deepEqual(extractHeader(rebuilt), header);
  assert.deepEqual(originalBelt, snapshot);

  // Still valid locally, still non-portable because presentLocalServer has no origin.
  assert.equal(validateLocal(rebuilt), true);
  assert.equal(validatePortable(rebuilt), false);

  // Pins, discovered sites, and nested tool arrays survive verbatim in order.
  assert.deepEqual(rebuilt.items, [
    readableWithSites,
    pkgServer,
    urlServer,
    presentLocalServer,
  ]);
  assert.deepEqual(review.remaining[0], {
    kind: "skill",
    itemIndex: 0,
    name: readableWithSites.name,
    repo: readableWithSites.repo,
    path: readableWithSites.path,
    commit: readableWithSites.commit,
    foundOn: [...readableWithSites.found_on],
  });
  assert.deepEqual(review.remaining[3], {
    kind: "tool",
    itemIndex: 6,
    server: presentLocalServer.server,
    source: "local-present",
    reviewNote: "Local server reported as present; no setup performed.",
    tools: presentLocalServer.tools,
  });
});

test("portability changes only when the last missing origin goes away", () => {
  const skillItem = {
    kind: "skill",
    name: "deploy-check",
    repo: "github.com/example-org/deploy-skills",
    path: "skills/deploy-check",
    commit: COMMIT_SHA256,
    found_on: ["agentskill.sh", "skillsdirectory"],
  };
  const missingSkill = {
    kind: "skill",
    name: "old-check",
    repo: "github.com/example-org/missing-skills",
    path: "skills/old-check",
    commit: COMMIT_SHA1_A,
  };
  const ociServer = {
    kind: "tool",
    server: "oci-runner",
    package: "oci:ghcr.io/example-org/runner@2.0.1",
    tools: [{ name: "run_checks", fingerprint: FP_2 }],
  };
  const localA = {
    kind: "tool",
    server: "local-a",
    tools: [{ name: "tool_a", fingerprint: FP_3 }],
  };
  const localB = {
    kind: "tool",
    server: "local-b",
    tools: [{ name: "tool_b", fingerprint: FP_4 }],
  };

  const initialBelt = makeMixedBelt([
    skillItem,
    missingSkill,
    ociServer,
    localA,
    localB,
  ]);
  const header = extractHeader(initialBelt);

  assert.equal(validateLocal(initialBelt), true);
  assert.equal(validatePortable(initialBelt), false);

  // Step 1: drop missingSkill and localA, leaving localB present.
  const firstReview = reviewRecipientRemainderProvenance({
    items: initialBelt.items,
    facts: {
      repoAccess: (repo) =>
        repo === missingSkill.repo ? "no-access" : "readable",
      serverPresent: (server) => server === localB.server,
    },
    choice: "load-rest",
  });
  assert.equal(firstReview.status, "proposed");
  assert.ok(firstReview.proposedItems.length > 0);

  const afterFirst = combineHeaderWithRemainder(
    header,
    firstReview.proposedItems,
  );
  assert.equal(validateLocal(afterFirst), true);
  assert.equal(
    validatePortable(afterFirst),
    false,
    "must remain non-portable while local-b still lacks an origin",
  );
  assert.deepEqual(afterFirst.items, [skillItem, ociServer, localB]);

  // Step 2: drop localB as well; now the last missing origin is gone.
  const secondReview = reviewRecipientRemainderProvenance({
    items: afterFirst.items,
    facts: {
      repoAccess: () => "readable",
      serverPresent: () => false,
    },
    choice: "load-rest",
  });
  assert.equal(secondReview.status, "proposed");
  assert.ok(secondReview.proposedItems.length > 0);

  const afterSecond = combineHeaderWithRemainder(
    header,
    secondReview.proposedItems,
  );
  assert.deepEqual(extractHeader(afterSecond), header);
  assert.equal(validateLocal(afterSecond), true);
  assert.equal(
    validatePortable(afterSecond),
    true,
    "must become portable once the last missing origin is removed",
  );
  assert.deepEqual(afterSecond.items, [skillItem, ociServer]);
  assert.deepEqual(afterSecond.items[0].found_on, [
    "agentskill.sh",
    "skillsdirectory",
  ]);
  assert.equal(afterSecond.items[0].commit, COMMIT_SHA256);
  assert.deepEqual(afterSecond.items[1].tools, ociServer.tools);
});

test("all-available mixed belt keeps its initial portability under load-all", () => {
  const skillItem = {
    kind: "skill",
    name: "docs-lint",
    repo: "github.com/example-org/docs-skills",
    path: ".",
    commit: COMMIT_SHA1_A,
    found_on: ["skills.sh"],
  };
  const remoteServer = {
    kind: "tool",
    server: "docs-mcp",
    url: "https://mcp.example.org/docs",
    tools: [{ name: "lint_md", fingerprint: FP_1 }],
  };
  const localServer = {
    kind: "tool",
    server: "local-docs",
    tools: [{ name: "check_local", fingerprint: FP_2 }],
  };

  for (const [items, expectedPortable] of [
    [[skillItem, remoteServer, localServer], false],
    [[skillItem, remoteServer], true],
  ]) {
    const belt = makeMixedBelt(items);
    const header = extractHeader(belt);

    assert.equal(validateLocal(belt), true);
    assert.equal(validatePortable(belt), expectedPortable);

    const review = reviewRecipientRemainderProvenance({
      items: belt.items,
      facts: {
        repoAccess: () => "readable",
        serverPresent: () => true,
      },
      choice: "load-all",
    });
    assert.equal(review.status, "proposed");
    assert.deepEqual(review.choices, ["load-all", "cancel"]);
    assert.equal(review.excluded.length, 0);

    const rebuilt = combineHeaderWithRemainder(header, review.proposedItems);
    assert.equal(validateLocal(rebuilt), true);
    assert.equal(validatePortable(rebuilt), expectedPortable);
    assert.deepEqual(rebuilt, belt);
  }
});

test("empty remainder follows the workflow's no-result behavior and fails schema validation if forced into a belt", () => {
  const blockedSkill = {
    kind: "skill",
    name: "blocked-skill",
    repo: "github.com/example-org/no-access-repo",
    path: "skills/blocked",
    commit: COMMIT_SHA1_A,
    found_on: ["skills.sh"],
  };
  const absentLocal = {
    kind: "tool",
    server: "absent-local",
    tools: [{ name: "missing_tool", fingerprint: FP_1 }],
  };
  const throwingLocal = {
    kind: "tool",
    server: "error-local",
    tools: [{ name: "error_tool", fingerprint: FP_2 }],
  };

  const belt = makeMixedBelt([blockedSkill, absentLocal, throwingLocal]);
  const header = extractHeader(belt);
  assert.equal(validateLocal(belt), true);
  assert.equal(validatePortable(belt), false);

  const facts = {
    repoAccess: () => "no-access",
    serverPresent(server) {
      if (server === throwingLocal.server) {
        throw new Error("local inventory unavailable");
      }
      return false;
    },
  };

  // load-rest is not offered when nothing survives; workflow returns needs-choice.
  const needsChoice = reviewRecipientRemainderProvenance({
    items: belt.items,
    facts,
    choice: "load-rest",
  });
  assert.equal(needsChoice.status, "needs-choice");
  assert.deepEqual(needsChoice.choices, ["cancel"]);
  assert.equal(needsChoice.choice, null);
  assert.deepEqual(needsChoice.proposedItems, []);
  assert.deepEqual(needsChoice.remaining, []);
  assert.equal(needsChoice.excluded.length, 3);

  // cancel is the only accepted choice when nothing survives.
  const cancelled = reviewRecipientRemainderProvenance({
    items: belt.items,
    facts,
    choice: "cancel",
  });
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.choices, ["cancel"]);
  assert.equal(cancelled.choice, "cancel");
  assert.deepEqual(cancelled.proposedItems, []);
  assert.deepEqual(cancelled.remaining, []);
  assert.equal(cancelled.excluded.length, 3);

  // Forcing the empty proposedItems back into the header is rejected by both modes.
  const forcedEmpty = combineHeaderWithRemainder(
    header,
    cancelled.proposedItems,
  );
  assert.equal(validateLocal(forcedEmpty), false);
  assert.ok(
    validateLocalSchema.errors?.some(
      (error) =>
        error.instancePath === "/items" && error.keyword === "minItems",
    ),
  );
  assert.equal(validatePortable(forcedEmpty), false);
  assert.ok(
    validatePortableSchema.errors?.some(
      (error) =>
        error.instancePath === "/items" && error.keyword === "minItems",
    ),
  );

  // Workflow's explicit empty status on an empty input also yields no valid belt.
  const explicitEmpty = reviewRecipientRemainderProvenance({
    items: [],
    facts,
    choice: "load-all",
  });
  assert.equal(explicitEmpty.status, "empty");
  assert.deepEqual(explicitEmpty.proposedItems, []);
  const rebuiltExplicitEmpty = combineHeaderWithRemainder(
    header,
    explicitEmpty.proposedItems,
  );
  assert.equal(validateLocal(rebuiltExplicitEmpty), false);
  assert.equal(validatePortable(rebuiltExplicitEmpty), false);
});
