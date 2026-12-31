import assert from "node:assert/strict";
import test from "node:test";
import { reviewProviderVersionCollisionDetails } from "../packages/picker/src/review-provider-version-collisions.ts";

const item = (id, overrides = {}) => ({
  id,
  kind: "skill",
  name: "shared-name",
  version: "default-version",
  provider: "Acme",
  trust: "unknown",
  flags: [],
  decision: { outcome: "approval-required", reason: "needs review" },
  ...overrides,
});

test("uses shortest distinguishing prefixes for same-name approval rows and keeps full versions and flags", () => {
  const detail = reviewProviderVersionCollisionDetails([
    item("first", {
      version: "commit-1234567890-alpha",
      flags: ["network", "review"],
    }),
    item("second", {
      version: "commit-1234567890-beta",
      flags: ["writes-files"],
    }),
    item("covered", {
      version: "commit-covered",
      decision: { outcome: "allowed", reason: "already covered" },
    }),
  ]);

  assert.equal(
    detail,
    [
      "Acme / shared-name (2 approval questions)",
      "- version commit-1234567890-a (full: commit-1234567890-alpha) | flags: network, review",
      "- version commit-1234567890-b (full: commit-1234567890-beta) | flags: writes-files",
    ].join("\n"),
  );
});

test("uses item context when different rows have identical full versions", () => {
  const detail = reviewProviderVersionCollisionDetails([
    item("left", {
      version: "same-commit",
      origin: {
        kind: "skill",
        repo: "github.com/acme/one",
        path: "skills/one",
      },
    }),
    item("right", {
      version: "same-commit",
      origin: {
        kind: "skill",
        repo: "github.com/acme/two",
        path: "skills/two",
      },
    }),
  ]);

  assert.match(detail, /context: github\.com\/acme\/one:skills\/one/);
  assert.match(detail, /context: github\.com\/acme\/two:skills\/two/);
  assert.equal((detail.match(/full: same-commit/g) ?? []).length, 2);
});

test("does not combine similarly named providers and regroups from current rows", () => {
  const rows = [
    item("a", { version: "long-a" }),
    item("b", { version: "long-b" }),
    item("c", { provider: "Acme Labs", version: "other-a" }),
  ];
  const first = reviewProviderVersionCollisionDetails(rows);
  assert.match(first, /Acme \/ shared-name \(2 approval questions\)/);
  assert.doesNotMatch(first, /Acme Labs/);

  const regrouped = reviewProviderVersionCollisionDetails(rows.slice(0, 1));
  assert.equal(regrouped, null);
});

test("returns null when there is no same-provider same-name question collision", () => {
  assert.equal(
    reviewProviderVersionCollisionDetails([
      item("a", { name: "one" }),
      item("b", { name: "two" }),
    ]),
    null,
  );
});

test("distinguishes unknown provider from a provider named Provider not known", () => {
  const detail = reviewProviderVersionCollisionDetails([
    item("unknown-a", { provider: null, version: "1.0.0" }),
    item("unknown-b", { provider: null, version: "1.0.0" }),
    item("named-a", { provider: "Provider not known", version: "1.0.0" }),
    item("named-b", { provider: "Provider not known", version: "1.0.0" }),
  ]);

  assert.match(
    detail,
    /Provider not known \(unknown publisher\) \/ shared-name \(2 approval questions\)/,
  );
  assert.match(
    detail,
    /Provider not known \(named provider\) \/ shared-name \(2 approval questions\)/,
  );
});
