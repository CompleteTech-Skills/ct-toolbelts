import test from "node:test";
import assert from "node:assert/strict";
import { modelDisclosureEmptyPreview } from "../packages/picker/src/model-disclosure-empty-preview.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const receiver = {
  id: "receiver-a",
  name: "Example Model",
  host: "model.example",
};

function snapshot(candidates, overrides = {}) {
  return {
    receiver,
    hosted: true,
    on: true,
    job: "Find a helper for a small formatting job",
    candidates,
    ...overrides,
  };
}

function candidate(id, visibility, name = id, description = `${name} details`) {
  return { id, kind: "skill", name, description, visibility };
}

test("distinguishes no candidates from candidates excluded by visibility", () => {
  const empty = modelDisclosureEmptyPreview(snapshot([]), false);
  const excluded = modelDisclosureEmptyPreview(
    snapshot([
      candidate("secret-id", "private", "secret-name", "secret-description"),
    ]),
    false,
  );
  const emptyHtml = renderNodes(empty.body);
  const excludedHtml = renderNodes(excluded.body);

  assert.match(emptyHtml, /No candidates are available for this example/);
  assert.match(emptyHtml, /Candidates available: 0/);
  assert.match(
    excludedHtml,
    /All 1 candidate is excluded by the current visibility choice/,
  );
  assert.match(excludedHtml, /Candidates excluded by visibility: 1/);
  for (const value of [excludedHtml, excluded.announcement ?? ""]) {
    assert.doesNotMatch(value, /secret-id|secret-name|secret-description/);
  }
  assert.doesNotMatch(emptyHtml, /<li\b/);
});

test("tracks empty to public results and back, showing only prepared visible rows", () => {
  const empty = modelDisclosureEmptyPreview(snapshot([]), false);
  const populated = modelDisclosureEmptyPreview(
    snapshot([
      candidate(
        "pub-a",
        "public",
        "public-helper",
        "Public helper description",
      ),
      candidate("priv-a", "private", "private-secret", "Private description"),
      candidate("pub-b", "public", "public-checker"),
    ]),
    false,
  );
  const returned = modelDisclosureEmptyPreview(snapshot([]), false);

  const populatedHtml = renderNodes(populated.body);
  assert.match(renderNodes(empty.body), /No candidates are available/);
  assert.match(
    populatedHtml,
    /skill: public-helper — Public helper description/,
  );
  assert.match(populatedHtml, /skill: public-checker — public-checker details/);
  assert.doesNotMatch(
    populatedHtml,
    /private-secret|Private description|priv-a/,
  );
  assert.equal((populatedHtml.match(/<li>/g) ?? []).length, 2);
  assert.match(renderNodes(returned.body), /No candidates are available/);
  assert.match(populated.announcement ?? "", /2 candidates shown/);
});

test("explains the off state while preserving a read-only hypothetical preview", () => {
  const view = modelDisclosureEmptyPreview(
    snapshot([candidate("pub-a", "public", "public-helper")], { on: false }),
    false,
  );
  const html = renderNodes(view.body);

  assert.match(html, /Decision model is off; no data is sent/);
  assert.match(html, /If turned on, the receiver would see/);
  assert.match(html, /public-helper/);
  assert.doesNotMatch(html, /<form\b|<input\b|<button\b/);
  assert.match(view.announcement ?? "", /off/);
});

test("private visibility choice includes mixed candidates and reports aggregate counts", () => {
  const view = modelDisclosureEmptyPreview(
    snapshot([
      candidate("pub-a", "public", "public-helper"),
      candidate("priv-a", "private", "private-helper"),
    ]),
    true,
  );
  const html = renderNodes(view.body);

  assert.match(html, /Candidates available: 2/);
  assert.match(html, /Candidates excluded by visibility: 0/);
  assert.match(html, /public-helper/);
  assert.match(html, /private-helper/);
  assert.equal((html.match(/<li>/g) ?? []).length, 2);
});
