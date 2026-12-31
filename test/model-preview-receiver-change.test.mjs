import test from "node:test";
import assert from "node:assert/strict";
import {
  compareModelPreviewReceivers,
  modelPreviewReceiverChangeView,
} from "../packages/picker/src/model-preview-receiver-change.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

function makeSnapshot(overrides = {}) {
  const base = {
    receiver: { id: "rec-a", name: "Helper Model", host: "alpha.example" },
    on: false,
    allowPrivate: false,
    hosted: true,
    example: {
      job: "Summarize matching test skills",
      options: [
        {
          kind: "skill",
          name: "public-runner",
          description: "Run public unit checks",
        },
        {
          kind: "belt",
          name: "private-audit",
          description: "Internal release checklist",
        },
      ],
    },
    usage: null,
  };
  return {
    ...base,
    ...overrides,
    receiver: { ...base.receiver, ...(overrides.receiver ?? {}) },
    example: { ...base.example, ...(overrides.example ?? {}) },
  };
}

test("same display name with different hosts flags a different destination", () => {
  const previous = makeSnapshot({
    receiver: { id: "rec-a", name: "Helper Model", host: "alpha.example" },
    hosted: true,
    on: false,
  });
  const current = makeSnapshot({
    receiver: { id: "rec-b", name: "Helper Model", host: "beta.example" },
    hosted: true,
    on: false,
  });

  const comparison = compareModelPreviewReceivers(previous, current);
  assert.equal(comparison.receiverChanged, true);
  assert.equal(comparison.nameChanged, false);
  assert.equal(comparison.hostChanged, true);
  assert.equal(comparison.sameNameDifferentDestination, true);

  const view = modelPreviewReceiverChangeView(previous, current, {
    currentOptionVisibility: ["public", "private"],
  });
  const html = renderNodes(view.body);
  assert.match(html, /previous preview described a different destination/i);
  assert.match(html, /display name is unchanged/i);
  assert.match(html, /Helper Model \(alpha\.example\) — hosted/);
  assert.match(html, /Helper Model \(beta\.example\) — hosted/);
  assert.match(html, /public-runner/);
  assert.doesNotMatch(html, /private-audit|Internal release checklist/);
  assert.match(html, /1 private item omitted from this example\./);
  assert.match(view.announcement ?? "", /display name is unchanged/i);
  assert.equal(renderUpdate(view).announcement, view.announcement);
  assert.ok(
    renderPage(view).includes(
      `aria-live="polite" aria-atomic="true">${view.announcement}</div>`,
    ),
  );
});

test("local to hosted switch clearly renders previous local and current hosted status", () => {
  const previous = makeSnapshot({
    receiver: { id: "local-1", name: "Local Helper", host: "localhost" },
    hosted: false,
    on: true,
  });
  const current = makeSnapshot({
    receiver: { id: "cloud-1", name: "Cloud Helper", host: "cloud.example" },
    hosted: true,
    on: true,
    allowPrivate: true,
  });

  const comparison = compareModelPreviewReceivers(previous, current);
  assert.equal(comparison.receiverChanged, true);
  assert.equal(comparison.hostedChanged, true);
  assert.equal(comparison.previousStatus, "local");
  assert.equal(comparison.currentStatus, "hosted");
  assert.equal(comparison.sameNameDifferentDestination, false);

  const view = modelPreviewReceiverChangeView(previous, current, {
    currentOptionVisibility: ["public", "private"],
  });
  const html = renderNodes(view.body);
  assert.match(html, /Local Helper \(localhost\) — local/);
  assert.match(html, /Cloud Helper \(cloud\.example\) — hosted/);
  assert.match(html, /switched from local to hosted/i);
  assert.match(html, /leave this computer/i);
  assert.match(html, /private-audit — Internal release checklist/);
  assert.match(html, /Private skills and belts are included/);
  assert.match(
    html,
    /File contents, keys and the conversation are never added\./,
  );
});

test("unchanged receiver reports no change and keeps example with private explanation", () => {
  const previous = makeSnapshot({
    receiver: { id: "rec-a", name: "Helper Model", host: "alpha.example" },
    hosted: true,
    on: false,
  });
  const current = makeSnapshot({
    receiver: { id: "rec-a", name: "Helper Model", host: "alpha.example" },
    hosted: true,
    on: false,
    allowPrivate: false,
  });

  const comparison = compareModelPreviewReceivers(previous, current);
  assert.equal(comparison.receiverChanged, false);
  assert.equal(comparison.idChanged, false);
  assert.equal(comparison.nameChanged, false);
  assert.equal(comparison.hostChanged, false);
  assert.equal(comparison.hostedChanged, false);
  assert.equal(comparison.onChanged, false);
  assert.equal(comparison.sameNameDifferentDestination, false);

  const view = modelPreviewReceiverChangeView(previous, current, {
    currentOptionVisibility: ["public", "private"],
  });
  const html = renderNodes(view.body);
  assert.match(html, /Recipient is unchanged since the previous preview\./);
  assert.doesNotMatch(html, /private-audit|Internal release checklist/);
  assert.match(html, /Private skills and belts are excluded/);
  const exampleSectionIndex = html.indexOf("Current example and private data");
  assert.ok(exampleSectionIndex >= 0);
  assert.ok(
    html.indexOf("Private skills and belts are excluded") > exampleSectionIndex,
  );
  assert.ok(html.indexOf("public-runner") > exampleSectionIndex);
  assert.match(view.announcement ?? "", /Recipient unchanged/);
});

test("return to off state clearly reports off status and no data leaving", () => {
  const previous = makeSnapshot({
    receiver: { id: "rec-a", name: "Helper Model", host: "alpha.example" },
    hosted: true,
    on: true,
    allowPrivate: true,
  });
  const current = makeSnapshot({
    receiver: { id: "rec-a", name: "Helper Model", host: "alpha.example" },
    hosted: true,
    on: false,
    allowPrivate: false,
  });

  const comparison = compareModelPreviewReceivers(previous, current);
  assert.equal(comparison.receiverChanged, false);
  assert.equal(comparison.onChanged, true);
  assert.equal(comparison.previousState, "on");
  assert.equal(comparison.currentState, "off");

  const view = modelPreviewReceiverChangeView(previous, current, {
    currentOptionVisibility: ["public", "private"],
  });
  const html = renderNodes(view.body);
  assert.match(html, /Decision model returned to Off\./);
  assert.match(html, /No data leaves this computer while off\./);
  assert.doesNotMatch(html, /private-audit|Internal release checklist/);
  assert.match(view.announcement ?? "", /Decision model returned to off/i);
});

test("view is strictly read-only with no forms, inputs, buttons or external links", () => {
  const previous = makeSnapshot({ hosted: false, on: false });
  const current = makeSnapshot({
    receiver: { id: "rec-b", name: "Helper Model", host: "beta.example" },
    hosted: true,
    on: true,
  });
  const view = modelPreviewReceiverChangeView(previous, current);
  const html = renderNodes(view.body);
  assert.doesNotMatch(html, /<(form|input|button|select|a)\b/i);
});

test("unknown option visibility hides options and says privacy is unknown", () => {
  const previous = makeSnapshot();
  const current = makeSnapshot({ allowPrivate: false });
  const view = modelPreviewReceiverChangeView(previous, current);
  const html = renderNodes(view.body);

  assert.match(html, /No options shown in this example\./);
  assert.match(
    html,
    /Option privacy is unknown; example options are not shown\./,
  );
  assert.doesNotMatch(
    html,
    /public-runner|private-audit|Internal release checklist/,
  );
  assert.match(
    view.announcement ?? "",
    /Option privacy is unknown; example options are not shown/,
  );
  assert.doesNotMatch(
    view.announcement ?? "",
    /Private skills and belts excluded/,
  );
});

test("display-name-only edit does not claim the destination changed", () => {
  const previous = makeSnapshot({
    receiver: { id: "rec-a", name: "Helper", host: "alpha.example" },
  });
  const current = makeSnapshot({
    receiver: { id: "rec-a", name: "Assistant", host: "alpha.example" },
  });
  const comparison = compareModelPreviewReceivers(previous, current);
  assert.equal(comparison.receiverChanged, true);
  assert.equal(comparison.nameChanged, true);
  assert.equal(comparison.sameNameDifferentDestination, false);

  const view = modelPreviewReceiverChangeView(previous, current, {
    currentOptionVisibility: ["public", "private"],
  });
  const html = renderNodes(view.body);
  assert.match(
    html,
    /Recipient display name changed; the destination is unchanged\./,
  );
  assert.doesNotMatch(
    html,
    /previous preview described a different destination/i,
  );
  assert.match(
    view.announcement ?? "",
    /display name changed to Assistant; destination is unchanged/,
  );
  assert.doesNotMatch(view.announcement ?? "", /different destination/i);
});

test("mismatched visibility metadata length throws RangeError", () => {
  const previous = makeSnapshot();
  const current = makeSnapshot();
  assert.throws(
    () =>
      modelPreviewReceiverChangeView(previous, current, {
        currentOptionVisibility: ["public"],
      }),
    RangeError,
  );
});

test("all-private example omitted cleanly when excluded", () => {
  const previous = makeSnapshot();
  const current = makeSnapshot({
    example: {
      job: "Review private tools",
      options: [
        { kind: "tool", name: "secret-a", description: "Secret description A" },
        { kind: "belt", name: "secret-b", description: "Secret description B" },
      ],
    },
    allowPrivate: false,
  });
  const view = modelPreviewReceiverChangeView(previous, current, {
    currentOptionVisibility: ["private", "private"],
  });
  const html = renderNodes(view.body);
  assert.match(html, /No options shown in this example\./);
  assert.match(html, /2 private items omitted from this example\./);
  assert.doesNotMatch(
    html,
    /secret-a|secret-b|Secret description A|Secret description B/,
  );
});

test("same host and name with local to hosted switch flags sameNameDifferentDestination", () => {
  const previous = makeSnapshot({
    receiver: { id: "rec-a", name: "Helper Model", host: "model.example" },
    hosted: false,
    on: false,
  });
  const current = makeSnapshot({
    receiver: { id: "rec-a", name: "Helper Model", host: "model.example" },
    hosted: true,
    on: false,
  });
  const comparison = compareModelPreviewReceivers(previous, current);
  assert.equal(comparison.receiverChanged, true);
  assert.equal(comparison.hostedChanged, true);
  assert.equal(comparison.nameChanged, false);
  assert.equal(comparison.hostChanged, false);
  assert.equal(comparison.sameNameDifferentDestination, true);

  const view = modelPreviewReceiverChangeView(previous, current);
  const html = renderNodes(view.body);
  assert.match(html, /display name is unchanged/i);
  assert.match(html, /switched from local to hosted/i);
});
