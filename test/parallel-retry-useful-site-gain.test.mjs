import assert from "node:assert/strict";
import test from "node:test";
import { explainParallelRetryUsefulSiteGain } from "../packages/core/src/parallel-retry-useful-site-gain.ts";

function listing(source, name, path, url = `https://${source}/${path}`) {
  return {
    source,
    name,
    listingUrl: url,
    repo: "github.com/acme/skills",
    path,
    scores: [],
  };
}

function snapshot(found = [], skipped = []) {
  return { found, skipped };
}

function found(source, results) {
  return { source, results, more: false };
}

test("distinguishes new skills, another site, and same-name distinct paths", () => {
  const deadline = snapshot(
    [found("peer-a", [listing("peer-a", "Shared", "skills/shared")])],
    [
      { source: "slow", reason: "timeout", message: "deadline" },
      { source: "other", reason: "offline", message: "down" },
    ],
  );
  const recovered = snapshot([
    found("slow", [
      listing("slow", "Shared", "skills/shared"),
      listing("slow", "Fresh", "skills/fresh"),
      listing("slow", "Shared", "skills/elsewhere"),
    ]),
  ]);
  const report = explainParallelRetryUsefulSiteGain(deadline, recovered);
  assert.deepEqual(report.sources, [
    {
      source: "other",
      originalReason: "offline",
      status: "still-incomplete",
    },
    {
      source: "slow",
      originalReason: "timeout",
      status: "useful",
      newSkills: 2,
      additionalSites: 1,
    },
  ]);
  assert.deepEqual(report.stillIncomplete, ["other"]);
});

test("peer duplicates add sites but no distinct skills", () => {
  const deadline = snapshot(
    [found("peer", [listing("peer", "Shared", "skills/shared")])],
    [{ source: "slow", reason: "timeout", message: "late" }],
  );
  const report = explainParallelRetryUsefulSiteGain(
    deadline,
    snapshot([found("slow", [listing("slow", "Shared", "skills/shared")])]),
  );
  assert.deepEqual(report.sources[0], {
    source: "slow",
    originalReason: "timeout",
    status: "useful",
    newSkills: 0,
    additionalSites: 1,
  });
});

test("empty recovery is distinct from a source that remains incomplete", () => {
  const deadline = snapshot(
    [],
    [
      { source: "empty", reason: "timeout", message: "late" },
      { source: "pending", reason: "offline", message: "down" },
    ],
  );
  const report = explainParallelRetryUsefulSiteGain(
    deadline,
    snapshot(
      [found("empty", [])],
      [{ source: "pending", reason: "offline", message: "still down" }],
    ),
  );
  assert.deepEqual(report.sources, [
    {
      source: "empty",
      originalReason: "timeout",
      status: "recovered-empty",
      newSkills: 0,
      additionalSites: 0,
    },
    {
      source: "pending",
      originalReason: "offline",
      status: "still-incomplete",
    },
  ]);
});

test("overlapping recoveries produce the same result in either completion order", () => {
  const deadline = snapshot(
    [],
    [{ source: "slow", reason: "timeout", message: "deadline" }],
  );
  const useful = snapshot([
    found("slow", [listing("slow", "Fresh", "skills/fresh")]),
  ]);
  const empty = snapshot([found("slow", [])]);
  const forward = explainParallelRetryUsefulSiteGain(deadline, [useful, empty]);
  const reverse = explainParallelRetryUsefulSiteGain(deadline, [empty, useful]);
  assert.deepEqual(forward, reverse);
  assert.equal(forward.sources[0].newSkills, 1);
});
