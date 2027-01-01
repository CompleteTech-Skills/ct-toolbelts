import assert from "node:assert/strict";
import test from "node:test";
import {
  openBrokenBeltIssues,
  planBrokenBeltReports,
} from "../packages/core/src/broken-belts.ts";

const sha1 = "1".repeat(40);
const sha2 = "2".repeat(40);
const sha3 = "3".repeat(40);
const repository = "completetech-skills/ct-toolbelts";

function jsonResponse(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function countOccurrences(text, needle) {
  let count = 0;
  let offset = 0;
  while (true) {
    const index = text.indexOf(needle, offset);
    if (index === -1) return count;
    count += 1;
    offset = index + needle.length;
  }
}

test("split batches for the same belt preserve distinct folders and revisions and separate unchecked counts", () => {
  const input = [
    {
      belt: "docs-belt",
      broken: [
        {
          name: "alpha",
          repo: "owner/skills",
          path: "skills/alpha",
          commit: sha1,
          reason: "not-found",
        },
      ],
      unchecked: 1,
    },
    {
      belt: "docs-belt",
      broken: [
        {
          name: "beta",
          repo: "owner/skills",
          path: "skills/beta",
          commit: sha1,
          reason: "moved",
        },
        {
          name: "alpha",
          repo: "owner/skills",
          path: "skills/alpha",
          commit: sha2,
          reason: "not-member",
        },
      ],
      unchecked: 2,
    },
    {
      belt: "docs-belt",
      broken: [],
      unchecked: 3,
    },
  ];

  const snapshot = JSON.stringify(input);
  const plan = planBrokenBeltReports(input);

  assert.equal(JSON.stringify(input), snapshot);
  assert.deepEqual(plan.unchecked, []);
  assert.equal(plan.reports.length, 1);

  const report = plan.reports[0];
  assert.equal(report.belt, "docs-belt");
  assert.equal(report.title, "Broken belt: docs-belt");
  assert.equal(report.unchecked, 6);
  assert.equal(report.broken.length, 3);
  assert.deepEqual(report.broken, [
    {
      name: "alpha",
      repo: "owner/skills",
      path: "skills/alpha",
      commit: sha1,
      reason: "not-found",
    },
    {
      name: "beta",
      repo: "owner/skills",
      path: "skills/beta",
      commit: sha1,
      reason: "moved",
    },
    {
      name: "alpha",
      repo: "owner/skills",
      path: "skills/alpha",
      commit: sha2,
      reason: "not-member",
    },
  ]);

  assert.ok(report.body.includes("<!-- broken-belt:docs-belt -->"));
  assert.ok(report.body.includes("found 3 broken skill item(s)"));
  assert.ok(report.body.includes("6 skill item(s) were unchecked"));
  assert.equal(countOccurrences(report.body, "path `skills/alpha`"), 2);
  assert.equal(countOccurrences(report.body, "path `skills/beta`"), 1);
  assert.equal(countOccurrences(report.body, `commit \`${sha1}\``), 2);
  assert.equal(countOccurrences(report.body, `commit \`${sha2}\``), 1);
});

test("exact repeated entries are removed while distinct reasons stay", () => {
  const repeated = {
    name: "alpha",
    repo: "owner/skills",
    path: "skills/alpha",
    commit: sha1,
    reason: "not-found",
  };
  const plan = planBrokenBeltReports([
    {
      belt: "docs-belt",
      broken: [repeated, { ...repeated }],
      unchecked: 0,
    },
    {
      belt: "docs-belt",
      broken: [
        { ...repeated },
        {
          ...repeated,
          reason: "not-member",
        },
      ],
      unchecked: 0,
    },
  ]);

  assert.equal(plan.reports.length, 1);
  const report = plan.reports[0];
  assert.equal(report.broken.length, 2);
  assert.ok(report.body.includes("found 2 broken skill item(s)"));
  assert.ok(!report.body.includes("unchecked"));
  assert.equal(countOccurrences(report.body, "path `skills/alpha`"), 2);
  assert.equal(countOccurrences(report.body, "`not-found`"), 1);
  assert.equal(countOccurrences(report.body, "`not-member`"), 1);
});

test("two belts sharing one commit each keep their own finding", () => {
  const shared = {
    name: "shared-skill",
    repo: "owner/shared",
    path: "skills/shared",
    commit: sha3,
    reason: "not-member",
  };

  const plan = planBrokenBeltReports([
    { belt: "belt-one", broken: [shared], unchecked: 0 },
    { belt: "belt-two", broken: [{ ...shared }], unchecked: 1 },
  ]);

  assert.equal(plan.reports.length, 2);
  assert.deepEqual(
    plan.reports.map((entry) => entry.belt),
    ["belt-one", "belt-two"],
  );
  for (const report of plan.reports) {
    assert.equal(report.broken.length, 1);
    assert.equal(countOccurrences(report.body, "path `skills/shared`"), 1);
    assert.equal(countOccurrences(report.body, `commit \`${sha3}\``), 1);
  }
  assert.ok(!plan.reports[0].body.includes("unchecked"));
  assert.ok(plan.reports[1].body.includes("1 skill item(s) were unchecked"));
});

test("only unchecked results are separated and never call transport", async () => {
  const health = [
    { belt: "unchecked-a", broken: [], unchecked: 2 },
    { belt: "unchecked-a", broken: [], unchecked: 1 },
    { belt: "clean", broken: [], unchecked: 0 },
  ];

  const plan = planBrokenBeltReports(health);
  assert.deepEqual(plan.reports, []);
  assert.deepEqual(plan.unchecked, [{ belt: "unchecked-a", unchecked: 3 }]);

  let fetchCalls = 0;
  const result = await openBrokenBeltIssues({
    repository,
    health,
    token: "tok",
    fetch: async () => {
      fetchCalls += 1;
      throw new Error("should not call fetch");
    },
  });
  assert.deepEqual(result, { opened: [], existing: [] });
  assert.equal(fetchCalls, 0);
});

test("already reported belt across multiple rows produces no POST and is listed once", async () => {
  const health = [
    {
      belt: "known-belt",
      broken: [
        {
          name: "alpha",
          repo: "owner/skills",
          path: "skills/alpha",
          commit: sha1,
          reason: "not-found",
        },
      ],
      unchecked: 0,
    },
    {
      belt: "known-belt",
      broken: [
        {
          name: "beta",
          repo: "owner/skills",
          path: "skills/beta",
          commit: sha2,
          reason: "moved",
        },
      ],
      unchecked: 1,
    },
  ];

  const methods = [];
  const result = await openBrokenBeltIssues({
    repository,
    health,
    token: "tok",
    fetch: async (_url, init = {}) => {
      const method = init.method ?? "GET";
      methods.push(method);
      if (method === "GET") {
        return jsonResponse(200, [
          {
            number: 42,
            user: { login: "github-actions[bot]" },
            body: "<!-- broken-belt:known-belt -->\nexisting report",
          },
        ]);
      }
      throw new Error(`unexpected ${method}`);
    },
  });

  assert.deepEqual(result, { opened: [], existing: ["known-belt"] });
  assert.deepEqual(methods, ["GET"]);
});

test("openBrokenBeltIssues posts one consolidated issue for split batches without changing transport", async () => {
  const health = [
    {
      belt: "docs-belt",
      broken: [
        {
          name: "alpha",
          repo: "owner/skills",
          path: "skills/alpha",
          commit: sha1,
          reason: "not-found",
        },
      ],
      unchecked: 1,
    },
    {
      belt: "docs-belt",
      broken: [
        {
          name: "alpha",
          repo: "owner/skills",
          path: "skills/alpha",
          commit: sha1,
          reason: "not-found",
        },
        {
          name: "beta",
          repo: "owner/skills",
          path: "skills/beta",
          commit: sha2,
          reason: "moved",
        },
      ],
      unchecked: 2,
    },
    {
      belt: "only-unchecked",
      broken: [],
      unchecked: 4,
    },
  ];

  const requests = [];
  const result = await openBrokenBeltIssues({
    repository,
    health,
    token: "tok-123",
    fetch: async (url, init = {}) => {
      const method = init.method ?? "GET";
      requests.push({
        url: String(url),
        method,
        redirect: init.redirect,
        body: init.body ? JSON.parse(init.body) : undefined,
      });
      if (method === "GET") return jsonResponse(200, []);
      return jsonResponse(201, { number: 7 });
    },
  });

  assert.deepEqual(result, { opened: ["docs-belt"], existing: [] });
  assert.equal(requests.length, 2);
  assert.equal(requests[0].method, "GET");
  assert.equal(requests[0].redirect, "manual");
  assert.equal(requests[1].method, "POST");
  assert.equal(requests[1].redirect, "manual");
  assert.equal(
    requests[1].url,
    `https://api.github.com/repos/${repository}/issues`,
  );
  assert.equal(requests[1].body.title, "Broken belt: docs-belt");
  const body = requests[1].body.body;
  assert.ok(body.includes("<!-- broken-belt:docs-belt -->"));
  assert.ok(body.includes("found 2 broken skill item(s)"));
  assert.ok(body.includes("3 skill item(s) were unchecked"));
  assert.equal(countOccurrences(body, "path `skills/alpha`"), 1);
  assert.equal(countOccurrences(body, "path `skills/beta`"), 1);
});
