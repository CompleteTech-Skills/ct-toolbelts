import test from "node:test";
import assert from "node:assert/strict";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { decisionModelView } from "../packages/picker/src/decision-model-view.ts";
import { renderPage, renderNodes } from "../packages/picker/src/picker-view.ts";

const screen = {
  receiver: {
    id: "synthetic-jev",
    name: "Jev test receiver",
    host: "jev.invalid",
  },
  on: false,
  allowPrivate: false,
  hosted: true,
  example: {
    job: "Find a sample documentation skill",
    options: [
      {
        kind: "skill",
        name: "sample-docs",
        description: "Made-up local documentation helper",
      },
      { kind: "tool", name: "sample-search", description: "Fabricated tool" },
    ],
  },
  usage: null,
};

function elements(nodes, ancestors = [], result = []) {
  for (const node of nodes) {
    if (typeof node === "string") continue;
    result.push({ node, ancestors });
    elements(node.children, [...ancestors, node], result);
  }
  return result;
}

function textOf(nodes) {
  return nodes
    .map((node) => (typeof node === "string" ? node : textOf(node.children)))
    .join("")
    .trim();
}

function controls(view) {
  return elements(view.body)
    .filter(({ node }) => {
      const tag = node.tag.toLowerCase();
      if (tag === "button" || tag === "select" || tag === "textarea") {
        return node.attrs.disabled !== true;
      }
      return (
        tag === "input" &&
        node.attrs.type !== "hidden" &&
        node.attrs.disabled !== true
      );
    })
    .map(({ node, ancestors }) => {
      const tag = node.tag.toLowerCase();
      const label = ancestors.find((ancestor) => ancestor.tag === "label");
      const name =
        tag === "button"
          ? textOf(node.children)
          : label
            ? textOf(label.children)
            : node.attrs["aria-label"];
      return { tag, type: node.attrs.type, name };
    });
}

test("off screen renders an accessible keyboard path from disclosure to opt-in", () => {
  const view = decisionModelView(screen);
  const page = renderPage(view);
  const consentForm = view.body.find(
    (node) => typeof node !== "string" && node.tag === "form",
  );

  assert.ok(consentForm);
  assert.deepEqual(accessibilityProblems(view), []);
  assert.match(
    page,
    /aria-live="polite" aria-atomic="true">Decision model is off</,
  );
  assert.match(page, /<main id="main">/);
  assert.match(page, /<h2>Example of what is sent<\/h2>/);
  assert.ok(
    page.indexOf("Receiver: Jev test receiver (jev.invalid)") <
      page.indexOf("<form"),
  );
  assert.ok(
    page.indexOf("Find a sample documentation skill") < page.indexOf("<form"),
  );
  assert.match(
    renderNodes([consentForm]),
    /name="receiver" value="synthetic-jev"/,
  );
  assert.match(renderNodes([consentForm]), /name="host" value="jev.invalid"/);
  assert.deepEqual(controls(view), [
    {
      tag: "input",
      type: "checkbox",
      name: "I agree to send the job description and short list to this receiver",
    },
    {
      tag: "input",
      type: "checkbox",
      name: "Also send private skills and belts",
    },
    { tag: "button", type: "submit", name: "Turn on" },
  ]);
  assert.match(renderNodes([consentForm]), /required/);
  assert.ok(
    renderNodes([consentForm]).indexOf('name="agree"') <
      renderNodes([consentForm]).indexOf('name="private"'),
  );
});

test("validation problem is announced with the off state", () => {
  const view = decisionModelView(screen, "Agreement is required to continue.");
  const page = renderPage(view);

  assert.equal(
    view.announcement,
    "Decision model is off. Agreement is required to continue.",
  );
  assert.match(
    page,
    /aria-live="polite" aria-atomic="true">Decision model is off\. Agreement is required to continue\.<\/div>/,
  );
  assert.deepEqual(accessibilityProblems(view), []);
});

test("on re-render updates usage and keeps turn off as the reachable action", () => {
  const first = decisionModelView({
    ...screen,
    on: true,
    allowPrivate: true,
    usage: { requests: 2, inputTokens: 145, estimatedCostUsd: 0.002 },
  });
  const updated = decisionModelView({
    ...screen,
    on: true,
    allowPrivate: true,
    usage: { requests: 5, inputTokens: 812, estimatedCostUsd: 0.04 },
  });
  const firstPage = renderPage(first);
  const updatedPage = renderPage(updated);

  assert.deepEqual(accessibilityProblems(first), []);
  assert.deepEqual(accessibilityProblems(updated), []);
  assert.match(firstPage, /Also sending private skills and belts/);
  assert.match(firstPage, /Requests: 2/);
  assert.match(firstPage, /Input tokens: 145/);
  assert.match(updatedPage, /Requests: 5/);
  assert.match(updatedPage, /Input tokens: 812/);
  assert.match(updatedPage, /Estimated cost: \$0\.04 USD/);
  assert.deepEqual(controls(updated), [
    { tag: "button", type: "submit", name: "Turn off" },
  ]);
  assert.doesNotMatch(updatedPage, /<input type="checkbox"/);
  assert.doesNotMatch(updatedPage, /disabled/);
  assert.match(updatedPage, /name="action" value="model-off"/);
});
