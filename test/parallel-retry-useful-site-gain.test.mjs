import assert from "node:assert/strict";
import test from "node:test";
import { explainParallelRetryUsefulSiteGain } from "../packages/core/src/parallel-retry-useful-site-gain.ts";
import { continueSourcePages } from "../packages/core/src/source-page-continuation.ts";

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

test("a failed continuation page does not count its earlier rows as recovery", async () => {
  const continued = await continueSourcePages(
    [
      {
        source: "slow",
        async search() {
          return { ok: false, kind: "offline", message: "offline" };
        },
      },
    ],
    { text: "query" },
    {
      progress: [
        {
          source: "slow",
          page: 1,
          results: [listing("slow", "Fresh", "skills/fresh")],
          more: true,
        },
      ],
      skipped: [],
    },
    { timeLimitMs: 100 },
  );
  const deadline = snapshot(
    [],
    [{ source: "slow", reason: "timeout", message: "deadline" }],
  );
  assert.deepEqual(
    continued.skipped.map(({ source }) => source),
    ["slow"],
  );
  assert.deepEqual(continued.found, [
    {
      source: "slow",
      results: [listing("slow", "Fresh", "skills/fresh")],
      more: false,
    },
  ]);
  assert.deepEqual(explainParallelRetryUsefulSiteGain(deadline, continued), {
    sources: [
      {
        source: "slow",
        originalReason: "timeout",
        status: "still-incomplete",
      },
    ],
    stillIncomplete: ["slow"],
  });
  const successfulOverlap = snapshot([
    found("slow", [listing("slow", "Fresh", "skills/fresh")]),
  ]);
  assert.equal(
    explainParallelRetryUsefulSiteGain(deadline, [continued, successfulOverlap])
      .sources[0].status,
    "useful",
  );
});

test("identical repo-less rows across overlapping retries count once", () => {
  const deadline = snapshot(
    [],
    [{ source: "slow", reason: "timeout", message: "deadline" }],
  );
  const row = {
    source: "slow",
    name: "Fresh",
    listingUrl: "https://slow/fresh",
    scores: [{ label: "quality", value: 3 }],
  };
  const sameEvidenceWithDifferentPropertyOrder = {
    scores: [{ value: 3, label: "quality" }],
    listingUrl: "https://slow/fresh",
    name: "Fresh",
    source: "slow",
  };
  const report = explainParallelRetryUsefulSiteGain(deadline, [
    snapshot([found("slow", [row])]),
    snapshot([found("slow", [sameEvidenceWithDifferentPropertyOrder])]),
  ]);
  assert.deepEqual(report.sources[0], {
    source: "slow",
    originalReason: "timeout",
    status: "useful",
    newSkills: 1,
    additionalSites: 0,
  });
});

test("retry rows already found at the deadline do not count as new skills", () => {
  const repeated = {
    source: "slow",
    name: "Fresh",
    listingUrl: "https://slow/fresh",
    scores: [{ label: "quality", value: 3 }],
  };
  const deadline = snapshot(
    [found("slow", [repeated])],
    [{ source: "slow", reason: "timeout", message: "page two timed out" }],
  );
  const report = explainParallelRetryUsefulSiteGain(
    deadline,
    snapshot([
      found("slow", [
        { ...repeated, scores: [{ value: 3, label: "quality" }] },
        {
          source: "slow",
          name: "Another",
          listingUrl: "https://slow/another",
          scores: [],
        },
      ]),
    ]),
  );
  assert.deepEqual(report.sources[0], {
    source: "slow",
    originalReason: "timeout",
    status: "useful",
    newSkills: 1,
    additionalSites: 0,
  });
});

test("a duplicate-only retry is not reported as an empty recovery", () => {
  const repeated = {
    source: "slow",
    name: "Fresh",
    listingUrl: "https://slow/fresh",
    scores: [{ label: "quality", value: 3 }],
  };
  const deadline = snapshot(
    [found("slow", [repeated])],
    [{ source: "slow", reason: "timeout", message: "page two timed out" }],
  );
  const report = explainParallelRetryUsefulSiteGain(
    deadline,
    snapshot([
      found("slow", [
        { ...repeated, scores: [{ value: 3, label: "quality" }] },
      ]),
    ]),
  );
  assert.deepEqual(report.sources[0], {
    source: "slow",
    originalReason: "timeout",
    status: "no-additional-skills",
    newSkills: 0,
    additionalSites: 0,
  });
});

test("duplicate-only recovery stays non-empty when an empty retry overlaps", () => {
  const repeated = {
    source: "slow",
    name: "Fresh",
    listingUrl: "https://slow/fresh",
    scores: [],
  };
  const deadline = snapshot(
    [found("slow", [repeated])],
    [{ source: "slow", reason: "timeout", message: "page two timed out" }],
  );
  const duplicate = snapshot([found("slow", [{ ...repeated }])]);
  const empty = snapshot([found("slow", [])]);
  const forward = explainParallelRetryUsefulSiteGain(deadline, [
    duplicate,
    empty,
  ]);
  const reverse = explainParallelRetryUsefulSiteGain(deadline, [
    empty,
    duplicate,
  ]);
  assert.deepEqual(forward, reverse);
  assert.equal(forward.sources[0].status, "no-additional-skills");
});
