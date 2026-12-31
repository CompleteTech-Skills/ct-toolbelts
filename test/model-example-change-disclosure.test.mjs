import test from "node:test";
import assert from "node:assert/strict";
import { modelExampleChangeDisclosure } from "../packages/picker/src/model-example-change-disclosure.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const receiverA = { id: "model-a", name: "Example Model", host: "a.example" };
const receiverB = { id: "model-b", name: "Example Model", host: "b.example" };

function makeSnapshot(overrides = {}) {
  return {
    receiver: receiverA,
    hosted: true,
    on: false,
    includePrivate: false,
    job: "Find a helper for formatting",
    candidates: [
      {
        id: "pub-a",
        kind: "skill",
        name: "public-format",
        visibility: "public",
      },
      {
        id: "priv-a",
        kind: "belt",
        name: "private-launch",
        description: "Private launch notes",
        visibility: "private",
      },
    ],
    ...overrides,
  };
}

test("review during recipient change names both recipients and current visibility changes", () => {
  const view = modelExampleChangeDisclosure(
    makeSnapshot(),
    makeSnapshot({ receiver: receiverB, includePrivate: true }),
  );
  const html = renderNodes(view.body);

  assert.match(html, /Recipient changed/);
  assert.match(
    html,
    /Previous recipient: Example Model \(a\.example\) \[model-a\]/,
  );
  assert.match(
    html,
    /Proposed recipient: Example Model \(b\.example\) \[model-b\]/,
  );
  assert.match(html, /Newly visible synthetic entries/);
  assert.match(html, /private-launch/);
  assert.match(html, /Entries still excluded: 0/);
  assert.match(html, /Read-only example\. Not sent/);
});

test("shows selection changes when the recipient is unchanged and keeps private entries omitted", () => {
  const previous = makeSnapshot();
  const current = makeSnapshot({
    candidates: [
      previous.candidates[0],
      { id: "pub-b", kind: "tool", name: "public-check", visibility: "public" },
      previous.candidates[1],
    ],
  });
  const view = modelExampleChangeDisclosure(previous, current);
  const html = renderNodes(view.body);

  assert.match(html, /Recipient unchanged/);
  assert.match(html, /public-check/);
  assert.match(
    html,
    /Newly visible synthetic entries[\s\S]*public-check \(pub-b\)/,
  );
  assert.match(html, /Entries still excluded: 1 private entry/);
  assert.doesNotMatch(html, /private-launch|Private launch notes|priv-a/);
});

test("reports a hosted-only change separately from recipient changes", () => {
  const html = renderNodes(
    modelExampleChangeDisclosure(
      makeSnapshot({ hosted: false }),
      makeSnapshot({ hosted: true }),
    ).body,
  );

  assert.match(
    html,
    /Recipient unchanged: Example Model \(a\.example\) \[model-a\]/,
  );
  assert.match(html, /Hosted setting changed from off to on\./);
  assert.doesNotMatch(html, /Recipient changed/);
});

test("turning the private option off reports entries that became hidden", () => {
  const previous = makeSnapshot({ includePrivate: true });
  const current = makeSnapshot();
  const html = renderNodes(
    modelExampleChangeDisclosure(previous, current).body,
  );

  assert.match(html, /Private option changed from on to off/);
  assert.match(html, /No entries became newly visible/);
  assert.match(html, /1 synthetic entry is no longer visible/);
  assert.match(html, /Entries still excluded: 1 private entry/);
  assert.doesNotMatch(html, /private-launch|Private launch notes|priv-a/);
});

test("counts hidden private entries beside the public entries that disappeared", () => {
  const previous = makeSnapshot({ includePrivate: true });
  const current = makeSnapshot({ candidates: [] });
  const html = renderNodes(
    modelExampleChangeDisclosure(previous, current).body,
  );

  assert.match(html, /2 synthetic entries are no longer visible/);
  assert.match(html, /1 private entry is omitted to keep its details hidden/);
  assert.match(html, /public-format \(pub-a\)/);
  assert.doesNotMatch(html, /private-launch|Private launch notes|priv-a/);
});

test("returning to the initial state explicitly shows the empty preview", () => {
  const initial = makeSnapshot({ candidates: [] });
  const changed = makeSnapshot({ includePrivate: true });
  const html = renderNodes(modelExampleChangeDisclosure(changed, initial).body);

  assert.match(html, /Recipient unchanged/);
  assert.match(html, /Private option changed from on to off/);
  assert.match(html, /No entries became newly visible/);
  assert.match(html, /No entries remain visible in this example/);
  assert.match(html, /No candidates supplied/);
});

test("rejects duplicate IDs and mismatched job text without rendering partial disclosure", () => {
  assert.throws(
    () =>
      modelExampleChangeDisclosure(
        makeSnapshot(),
        makeSnapshot({
          candidates: [
            { id: "dup", kind: "skill", name: "one", visibility: "public" },
            { id: "dup", kind: "tool", name: "two", visibility: "public" },
          ],
        }),
      ),
    TypeError,
  );
  assert.throws(
    () =>
      modelExampleChangeDisclosure(
        makeSnapshot(),
        makeSnapshot({ job: "A different synthetic job" }),
      ),
    TypeError,
  );
});
