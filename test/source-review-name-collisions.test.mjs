import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { sourceReviewView } from "../packages/picker/src/source-review-actions.ts";
import { sourceReviewNameCollisionsView } from "../packages/picker/src/source-review-name-collisions.ts";

const source = (overrides = {}) => ({
  id: "source-a",
  name: "Shared Catalog",
  connector: "skillsmp",
  baseUrl: "https://catalog.example",
  enabled: true,
  saveResults: false,
  ...overrides,
});

const state = (sources, waiting, revision = 1) => ({
  list: { format: 1, revision, sources },
  waiting,
});

function forms(view) {
  return view.body.filter(
    (node) => typeof node !== "string" && node.tag === "form",
  );
}

test("same visible name shows source identities and current/proposed destinations, including disabled entries", () => {
  const input = {
    state: state(
      [
        source({
          id: "site-a",
          enabled: false,
          baseUrl: "https://old.example",
        }),
      ],
      [
        source({ id: "site-a", baseUrl: "https://same.example" }),
        source({
          id: "site-b",
          connector: "skills.sh",
          baseUrl: "https://same.example",
        }),
      ],
    ),
    notices: [],
  };
  const view = sourceReviewNameCollisionsView(input);
  const html = renderNodes(view.body);

  assert.match(html, /Ambiguous source names/);
  assert.match(html, /site-a/);
  assert.match(html, /site-b/);
  assert.match(html, /skillsmp/);
  assert.match(html, /skills\.sh/);
  assert.match(html, /https:\/\/old\.example/);
  assert.match(html, /https:\/\/same\.example/);
  assert.match(html, /Current/);
  assert.match(html, /Proposed/);
  assert.match(html, /Disabled/);
});

test("enabled-only proposal remains visible beside same-name current sources", () => {
  const input = {
    state: state(
      [source({ id: "site-a" }), source({ id: "site-b" })],
      [source({ id: "site-a", enabled: false })],
    ),
    notices: [],
  };
  const html = renderNodes(sourceReviewNameCollisionsView(input).body);

  assert.match(html, /Current source \(<code>site-a<\/code>\)/);
  assert.match(html, /Proposed source \(<code>site-a<\/code>\)/);
  assert.match(
    html,
    /Proposed source \(<code>site-a<\/code>\)[\s\S]*?Disabled/,
  );
  assert.match(html, /Current source \(<code>site-b<\/code>\)[\s\S]*?Enabled/);
});

test("renamed proposal labels remain grouped by their visible name and preserve review controls", () => {
  const input = {
    state: state(
      [source({ id: "current", name: "Renamed Catalog" })],
      [
        source({
          id: "proposal",
          name: "Renamed Catalog",
          connector: "agentskill.sh",
        }),
        source({
          id: "other",
          name: "Renamed Catalog",
          connector: "skills-directory",
        }),
      ],
      7,
    ),
    notices: [],
  };
  const baseView = sourceReviewNameCollisionsView(input);
  const html = renderNodes(baseView.body);

  assert.match(html, /current/);
  assert.match(html, /proposal/);
  assert.match(html, /other/);
  assert.match(html, /agentskill\.sh/);
  assert.match(html, /skills-directory/);
  const actualForms = forms(baseView);
  const referenceForms = forms(sourceReviewView(input));
  assert.deepEqual(actualForms, referenceForms);
});

test("unchanged same-ID fallback copy adds no duplicate collision row", () => {
  const input = {
    state: state(
      [source({ id: "same" }), source({ id: "other", name: "Elsewhere" })],
      [source({ id: "same" })],
    ),
    notices: [],
  };
  const html = renderNodes(sourceReviewNameCollisionsView(input).body);
  assert.doesNotMatch(html, /Ambiguous source names/);
});

test("later revision removes a collision after the second source is gone", () => {
  const original = {
    state: state([source({ id: "one" }), source({ id: "two" })], [], 8),
    notices: [],
  };
  assert.match(
    renderNodes(sourceReviewNameCollisionsView(original).body),
    /Ambiguous source names/,
  );
  const later = {
    state: state(
      [source({ id: "one" }), source({ id: "two", name: "Other Catalog" })],
      [],
      9,
    ),
    notices: [],
  };
  assert.doesNotMatch(
    renderNodes(sourceReviewNameCollisionsView(later).body),
    /Ambiguous source names/,
  );
});
