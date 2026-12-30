import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  findingKey,
  identifyFinding,
  sameFinding,
} from "../packages/core/src/finding-identity.ts";

const skill = {
  repository: "Example-Org/skills",
  path: "skills/review",
  skillSha256: "a1".repeat(32),
};
const finding = {
  scanner: "scanner-a",
  rule: "rule-a",
  file: "src/check.ts",
  matched: "dangerous call()",
};
const digest = (value) =>
  createHash("sha256").update(value, "utf8").digest("hex");
const identify = (skillOverride = {}, findingOverride = {}) =>
  identifyFinding(
    { ...skill, ...skillOverride },
    { ...finding, ...findingOverride },
  );

test("same matched content stays the same when it moves within a file", () => {
  assert.equal(sameFinding(identify(), identify({}, { line: 10 })), true);
});

test("a changed character changes the identity", () => {
  assert.equal(
    sameFinding(identify(), identify({}, { matched: "dangerous call!" })),
    false,
  );
});

test("scanner, rule, file, skill path and repository each distinguish findings", () => {
  for (const pair of [
    [identify(), identify({}, { rule: "rule-b" })],
    [identify(), identify({}, { scanner: "scanner-b" })],
    [identify(), identify({}, { file: "src/other.ts" })],
    [identify(), identify({ path: "skills/other" })],
    [identify(), identify({ repository: "other/skills" })],
  ]) {
    assert.equal(sameFinding(...pair), false);
  }
});

test("repository spelling is folded and github.com is removed", () => {
  const canonical = identify();
  const spelled = identify({ repository: "GITHUB.COM/example-org/SKILLS" });
  assert.equal(canonical.repository, "example-org/skills");
  assert.equal(sameFinding(canonical, spelled), true);
});

test("missing file or empty matched content uses the whole skill hash", () => {
  const noFile = identify({}, { file: null });
  assert.equal(noFile.contentSha256, skill.skillSha256);
  assert.equal(noFile.file, null);
  assert.equal(
    sameFinding(
      noFile,
      identify({ skillSha256: "b2".repeat(32) }, { file: null }),
    ),
    false,
  );
  const empty = identify({}, { matched: "" });
  assert.equal(empty.contentSha256, skill.skillSha256);
  assert.equal(empty.file, finding.file);
  assert.equal(
    sameFinding(
      empty,
      identify({ skillSha256: "b2".repeat(32) }, { matched: "" }),
    ),
    false,
  );
});

test("fallback and matched hashes remain distinct across transitions", () => {
  for (const matched of [null, ""]) {
    const fallback = identify({ skillSha256: digest("x") }, { matched });
    const located = identify(
      { skillSha256: "b2".repeat(32) },
      { matched: "x" },
    );
    assert.equal(fallback.contentSha256, located.contentSha256);
    assert.equal(fallback.contentSource, "skill");
    assert.equal(located.contentSource, "match");
    assert.equal(sameFinding(fallback, located), false);
    assert.equal(sameFinding(located, fallback), false);
    assert.equal(
      sameFinding(
        fallback,
        identify({ skillSha256: digest("x") }, { matched }),
      ),
      true,
    );
  }
  assert.equal(identify({}, { file: null }).contentSource, "skill");
});

test("matched text is hashed exactly as UTF-8, including whitespace", () => {
  assert.equal(identify().contentSha256, digest(finding.matched));
  assert.notEqual(
    identify({}, { matched: "dangerous call() " }).contentSha256,
    identify().contentSha256,
  );
  assert.notEqual(
    identify({}, { matched: "dangerous\ncall()" }).contentSha256,
    identify({}, { matched: "dangerous\rcall()" }).contentSha256,
  );
});

test("finding keys are JSON arrays in a fixed seven-part order", () => {
  const identity = identify();
  assert.equal(
    findingKey(identity),
    JSON.stringify([
      "example-org/skills",
      "skills/review",
      "scanner-a",
      "rule-a",
      "src/check.ts",
      "match",
      digest(finding.matched),
    ]),
  );
  const left = identify({}, { scanner: "a|b", rule: "c" });
  const right = identify({}, { scanner: "a", rule: "b|c" });
  assert.notEqual(findingKey(left), findingKey(right));
});

test("invalid identities are refused", () => {
  for (const scanner of ["", " \t\n"]) {
    assert.throws(() => identify({}, { scanner }));
  }
  for (const rule of ["", " \t\n"]) {
    assert.throws(() => identify({}, { rule }));
  }
  for (const repository of [
    "",
    "owner",
    "owner/name/extra",
    "https://github.com/owner/name",
  ]) {
    assert.throws(() => identify({ repository }));
  }
  for (const skillSha256 of ["A".repeat(64), "f".repeat(63), "g".repeat(64)]) {
    assert.throws(() => identify({ skillSha256 }));
  }
  for (const path of [
    "",
    "/absolute",
    "../escape",
    "a/../b",
    "a\\b",
    "C:/absolute",
  ]) {
    assert.throws(() => identify({ path }));
  }
  assert.doesNotThrow(() => identify({ path: "." }));
  for (const file of [
    "/absolute",
    "../escape",
    "a/../b",
    "a\\b",
    "C:/absolute",
  ]) {
    assert.throws(() => identify({}, { file }));
  }
  assert.throws(() => identify({}, { matched: "lone\ud800surrogate" }));
});
