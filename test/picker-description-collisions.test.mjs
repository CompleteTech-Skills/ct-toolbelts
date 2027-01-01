import test from "node:test";
import assert from "node:assert/strict";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import { pickerDescriptionCollisions } from "../packages/picker/src/picker-description-collisions.ts";

function row(id, overrides = {}) {
  return {
    id,
    kind: "skill",
    name: "Shared name",
    description: "A shared description.",
    provider: "same-provider",
    sources: [],
    trust: "Trust not known",
    scores: [],
    ...overrides,
  };
}

function rendered(rows) {
  return renderNodes([pickerDescriptionCollisions(rows)]);
}

test("marks the first difference after a long shared introduction with context", () => {
  const intro =
    "This guide helps people work safely with their tools every day.";
  const html = rendered([
    row("alpha", { description: `${intro} It creates files carefully.` }),
    row("beta", { description: `${intro} It removes files carefully.` }),
  ]);

  assert.match(html, /Original result row 1 \(alpha\)/);
  assert.match(html, /Original result row 2 \(beta\)/);
  assert.match(html, /tools every day\. It/);
  assert.match(html, /<strong>creates<\/strong>/);
  assert.match(html, /<strong>removes<\/strong>/);
});

test("marks when one description ends at the shared passage", () => {
  const html = rendered([
    row("short", { description: "Build a small local index." }),
    row("long", {
      description: "Build a small local index for later searches.",
    }),
  ]);

  assert.match(html, /<strong>Description ends here<\/strong>/);
  assert.match(html, /<strong>for<\/strong> later searches\./);
});

test("identifies identical and missing descriptions explicitly", () => {
  const html = rendered([
    row("same-a", {
      description: "Résumé: préparez les outils — déjà prêts !",
    }),
    row("same-b", {
      description: "Résumé: préparez les outils — déjà prêts !",
    }),
    row("missing", { description: undefined }),
  ]);

  assert.match(html, /Descriptions are indistinguishable/);
  assert.match(html, /Description is missing/);
  assert.match(html, /Résumé: préparez les outils — déjà prêts !/);
});

test("treats descriptions with repeated spaces as indistinguishable", () => {
  const html = rendered([
    row("single-space", { description: "Build files" }),
    row("repeated-space", { description: "Build  files" }),
  ]);

  assert.match(html, /Descriptions are indistinguishable/);
  assert.doesNotMatch(html, /Description ends here/);
});

test("groups only identical displayed names and provider labels", () => {
  const rows = [
    row("first", {
      provider: "provider-a",
      description: "Tiene acentos: canción.",
    }),
    row("other-provider", {
      provider: "provider-b",
      description: "另一个提供者。",
    }),
    row("same-group", {
      provider: "provider-a",
      description: "Tiene acentos: canción distinta.",
    }),
    row("other-name", { name: "Other", provider: "provider-a" }),
  ];
  const html = rendered(rows);

  assert.match(html, /provider-a/);
  assert.match(html, /Tiene acentos/);
  assert.match(html, /<strong>distinta\.<\/strong>/);
  assert.doesNotMatch(html, /provider-b|另一个提供者|Other/);
  assert.match(html, /Original result row 1 \(first\)/);
  assert.match(html, /Original result row 3 \(same-group\)/);
});

test("uses only rows in the current partial search and preserves their order and IDs", () => {
  const html = rendered([
    row("later-id", { description: "One ending helps users." }),
    row("earlier-id", { description: "One ending helps teams." }),
  ]);

  assert.ok(
    html.indexOf("Original result row 1 (later-id)") <
      html.indexOf("Original result row 2 (earlier-id)"),
  );
  assert.doesNotMatch(html, /missing-old-row/);
});

test("returns null when no current rows collide", () => {
  assert.equal(pickerDescriptionCollisions([row("only")]), null);
  assert.equal(
    pickerDescriptionCollisions([
      row("one"),
      row("two", { provider: "different-provider" }),
    ]),
    null,
  );
});
