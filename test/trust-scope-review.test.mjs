import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  readTrustScopeSelection,
  trustScopeReviewView,
} from "../packages/picker/src/trust-scope-review.ts";

function findNode(nodes, predicate) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (predicate(node)) return node;
    const nested = findNode(node.children, predicate);
    if (nested) return nested;
  }
  return null;
}

function formControls(form) {
  const controls = [];
  function visit(nodes) {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      if (node.tag === "input") controls.push(node);
      visit(node.children);
    }
  }
  visit(form.children);
  return controls;
}

const target = {
  reviewId: "review-1",
  skillId: "github.com/acme/tools:skills/lint/SKILL.md",
  skillName: "Lint helper",
  repo: "github.com/acme/tools",
  path: "skills/lint",
  provider: { status: "verified", id: "acme", name: "Acme" },
  sources: ["skills.sh"],
};

test("renders the exact skill, verified provider, source warning, and accessible controls", () => {
  const view = trustScopeReviewView(target);
  const html = renderNodes(view.body);
  assert.match(html, /Lint helper/);
  assert.match(html, /github\.com\/acme\/tools/);
  assert.match(html, /skills\/lint/);
  assert.match(html, /github\.com\/acme\/tools:skills\/lint\/SKILL\.md/);
  assert.match(html, /Trust this one skill/);
  assert.match(html, /Trust verified provider Acme/);
  assert.match(html, /Trust this listing source: skills\.sh/);
  assert.match(html, /Anyone can be listed on skills\.sh\./);
  assert.match(html, /type="radio"/);
  assert.match(html, /name="scope"/);
  assert.deepEqual(accessibilityProblems(view), []);
});

test("unknown provider remains unavailable and the form proposes only a skill selection", () => {
  const unknown = {
    ...target,
    provider: { status: "unknown" },
    sources: ["skills.sh"],
  };
  const view = trustScopeReviewView(unknown);
  const html = renderNodes(view.body);
  assert.match(html, /Provider attribution is missing/);
  assert.match(html, /name="scope" value="provider" disabled/);
  assert.deepEqual(accessibilityProblems(view), []);

  assert.deepEqual(
    readTrustScopeSelection(
      { reviewId: ["review-1"], scope: ["skill"], source: ["skills.sh"] },
      unknown,
    ),
    {
      status: "proposed",
      proposal: {
        reviewId: "review-1",
        scope: "skill",
        subjectId: target.skillId,
        subjectName: target.skillName,
      },
    },
  );
  assert.equal(
    readTrustScopeSelection(
      { reviewId: ["review-1"], scope: ["provider"] },
      unknown,
    ).status,
    "invalid",
  );
});

test("requires one source for a skill listed on multiple sites and proposes only that source", () => {
  const multi = { ...target, sources: ["skills.sh", "skillsmp"] };
  const view = trustScopeReviewView(multi);
  const html = renderNodes(view.body);
  const form = findNode(view.body, (node) => node.tag === "form");
  assert.ok(form);
  const controls = formControls(form);
  assert.deepEqual(
    controls
      .filter((control) => control.attrs.name === "scope")
      .map((control) => control.attrs.value),
    ["skill", "provider", "source"],
  );
  assert.deepEqual(
    controls
      .filter((control) => control.attrs.name === "source")
      .map((control) => control.attrs.value),
    ["skills.sh", "skillsmp"],
  );
  assert.match(html, /Choose the particular listing source/);
  assert.match(html, /name="source" value="skills\.sh"/);
  assert.match(html, /name="source" value="skillsmp"/);
  assert.match(html, /Anyone can be listed on skills\.sh\./);
  assert.match(html, /Anyone can be listed on skillsmp\./);
  assert.deepEqual(accessibilityProblems(view), []);

  assert.equal(
    readTrustScopeSelection(
      { reviewId: ["review-1"], scope: ["source"] },
      multi,
    ).status,
    "invalid",
  );
  const submitted = Object.fromEntries(
    controls
      .filter(
        (control) =>
          control.attrs.type === "hidden" ||
          (control.attrs.type === "radio" &&
            ((control.attrs.name === "scope" &&
              control.attrs.value === "source") ||
              (control.attrs.name === "source" &&
                control.attrs.value === "skillsmp"))),
      )
      .map((control) => [control.attrs.name, [control.attrs.value]]),
  );
  assert.deepEqual(readTrustScopeSelection(submitted, multi), {
    status: "proposed",
    proposal: {
      reviewId: "review-1",
      scope: "source",
      subjectId: "skillsmp",
      subjectName: "skillsmp",
    },
  });
});
