import test from "node:test";
import assert from "node:assert/strict";
import { modelSettingsExampleRefresh } from "../packages/picker/src/model-settings-example-refresh.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const receiverA = { id: "receiver-a", name: "Jev", host: "a.example" };
const receiverB = { id: "receiver-b", name: "Jev", host: "b.example" };

function snapshot(receiver, candidates) {
  return {
    receiver,
    hosted: true,
    job: "Find a local test helper",
    candidates,
  };
}

const mixed = snapshot(receiverA, [
  {
    kind: "skill",
    name: "public-search",
    description: "Search public listings",
    visibility: "public",
  },
  {
    kind: "belt",
    name: "private-launch",
    description: "Private launch notes",
    visibility: "private",
  },
  {
    kind: "tool",
    name: "public-check",
    visibility: "public",
  },
]);

test("default mixed preview leaves private details out and explains omissions by count", () => {
  const view = modelSettingsExampleRefresh(mixed, false);
  const html = renderNodes(view.body);
  assert.match(html, /Receiver: Jev \(a\.example\)/);
  assert.match(html, /skill: public-search — Search public listings/);
  assert.match(html, /tool: public-check/);
  assert.match(html, /1 private candidate omitted/);
  assert.doesNotMatch(html, /private-launch|Private launch notes/);
  assert.match(view.announcement, /1 private candidate omitted/);
  assert.equal(renderUpdate(view).announcement, view.announcement);
  assert.ok(
    renderPage(view).includes(
      `aria-live="polite" aria-atomic="true">${view.announcement}</div>`,
    ),
  );
});

test("including private candidates adds them to the example", () => {
  const view = modelSettingsExampleRefresh(mixed, true);
  const html = renderNodes(view.body);
  assert.match(html, /belt: private-launch — Private launch notes/);
  assert.match(html, /No private candidates omitted/);
  assert.match(view.announcement, /private candidates included/);
});

test("an entirely private list shows only the omission count when inclusion is off", () => {
  const onlyPrivate = snapshot(receiverA, [
    {
      kind: "skill",
      name: "secret-helper",
      description: "Confidential helper description",
      visibility: "private",
    },
    {
      kind: "belt",
      name: "secret-belt",
      description: "Another private description",
      visibility: "private",
    },
  ]);
  const view = modelSettingsExampleRefresh(onlyPrivate, false);
  const html = renderNodes(view.body);
  assert.match(html, /2 private candidates omitted/);
  assert.doesNotMatch(
    html,
    /secret-helper|secret-belt|Confidential|Another private/,
  );
  assert.match(view.announcement, /2 private candidates omitted/);
  assert.ok(
    renderPage(view).includes(
      `aria-live="polite" aria-atomic="true">${view.announcement}</div>`,
    ),
  );
});

test("refreshing with a new snapshot updates receiver and example together, including same-name receivers", () => {
  const first = modelSettingsExampleRefresh(mixed, true);
  const nextSnapshot = snapshot(receiverB, [
    {
      kind: "skill",
      name: "second-public",
      description: "Second receiver example",
      visibility: "public",
    },
    {
      kind: "tool",
      name: "second-private",
      description: "Private second receiver detail",
      visibility: "private",
    },
  ]);
  const refreshed = modelSettingsExampleRefresh(nextSnapshot, false);
  const html = renderNodes(refreshed.body);
  assert.match(renderNodes(first.body), /private-launch/);
  assert.match(html, /Receiver: Jev \(b\.example\)/);
  assert.match(html, /second-public — Second receiver example/);
  assert.match(html, /1 private candidate omitted/);
  assert.doesNotMatch(
    html,
    /public-search|private-launch|second-private|Private second receiver detail/,
  );
  assert.match(refreshed.announcement, /Jev at b\.example/);
  assert.ok(
    renderPage(refreshed).includes(
      `aria-live="polite" aria-atomic="true">${refreshed.announcement}</div>`,
    ),
  );
});

test("switching back off removes private details and announces the refreshed choice", () => {
  const included = modelSettingsExampleRefresh(mixed, true);
  const excluded = modelSettingsExampleRefresh(mixed, false);
  assert.match(renderNodes(included.body), /private-launch/);
  const html = renderNodes(excluded.body);
  assert.doesNotMatch(html, /private-launch|Private launch notes/);
  assert.match(html, /1 private candidate omitted/);
  assert.match(excluded.announcement, /private candidates excluded/);
});
