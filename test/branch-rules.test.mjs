import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import test from "node:test";

const root = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const rulesPath = join(root, ".github", "rulesets", "main.json");
const workflowPath = join(root, ".github", "workflows", "checks.yml");
const pagePath = join(root, "docs", "branch-rules.md");

test("main rules require a review and no actor can bypass them", async () => {
  const ruleset = JSON.parse(await readFile(rulesPath, "utf8"));
  const pullRequest = ruleset.rules.find(
    (rule) => rule.type === "pull_request",
  );

  assert.equal(ruleset.name, "Protect main");
  assert.equal(ruleset.target, "branch");
  assert.equal(ruleset.enforcement, "active");
  assert.deepEqual(ruleset.bypass_actors, []);
  assert.equal(pullRequest.parameters.required_approving_review_count, 1);
  assert.equal(pullRequest.parameters.dismiss_stale_reviews_on_push, true);
  assert.equal(pullRequest.parameters.require_code_owner_review, false);
  assert.equal(pullRequest.parameters.require_last_push_approval, true);
  assert.equal(pullRequest.parameters.required_review_thread_resolution, true);
});

test("required checks match the workflow matrix plus Belt check exactly once", async () => {
  const ruleset = JSON.parse(await readFile(rulesPath, "utf8"));
  const workflow = parse(await readFile(workflowPath, "utf8"));
  const matrix = workflow.jobs.check.strategy.matrix;
  const expected = ["Belt check"];
  for (const os of matrix.os) {
    for (const version of matrix.node) expected.push(`${os} / Node ${version}`);
  }

  const statusRule = ruleset.rules.find(
    (rule) => rule.type === "required_status_checks",
  );
  const checks = statusRule.parameters.required_status_checks;
  const contexts = checks.map((check) => check.context);

  assert.equal(
    statusRule.parameters.strict_required_status_checks_policy,
    true,
  );
  assert.deepEqual([...contexts].sort(), [...expected].sort());
  assert.equal(new Set(contexts).size, contexts.length);
  assert.ok(checks.every((check) => check.integration_id === 15368));
});

test("deletion and forced pushes are refused", async () => {
  const ruleset = JSON.parse(await readFile(rulesPath, "utf8"));
  const types = ruleset.rules.map((rule) => rule.type);

  assert.ok(types.includes("deletion"));
  assert.ok(types.includes("non_fast_forward"));
});

test("the branch rules page says a maintainer must import the file", async () => {
  const page = await readFile(pagePath, "utf8");

  assert.match(
    page,
    /maintainer imports it under\s+\*\*Settings, Rules, Rulesets\*\*/i,
  );
  assert.match(page, /not\s+confirmed as active/i);
});
