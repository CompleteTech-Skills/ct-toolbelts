import assert from "node:assert/strict";
import test from "node:test";
import { accessibilityProblems } from "../packages/picker/src/accessibility.ts";
import { keyboardReadingOrderProblems } from "../packages/picker/src/picker-keyboard-reading-order.ts";
import {
  handleOrganizationWarningNavigation,
  startOrganizationWarningNavigation,
} from "../packages/picker/src/organization-warning-navigation.ts";
import { renderUpdate } from "../packages/picker/src/picker-view.ts";

function mainHtml(state) {
  return renderUpdate(state.view).main;
}

function formsByButtonId(view) {
  const result = new Map();
  function walk(nodes) {
    for (const node of nodes) {
      if (typeof node === "string") continue;
      if (node.tag.toLowerCase() === "form") {
        const values = {};
        let buttonId = null;
        function inspectForm(children) {
          for (const child of children) {
            if (typeof child === "string") continue;
            if (
              child.tag.toLowerCase() === "input" &&
              child.attrs.type === "hidden" &&
              typeof child.attrs.name === "string" &&
              typeof child.attrs.value === "string"
            ) {
              values[child.attrs.name] = [
                ...(values[child.attrs.name] ?? []),
                child.attrs.value,
              ];
            }
            if (
              child.tag.toLowerCase() === "button" &&
              typeof child.attrs.id === "string"
            ) {
              buttonId = child.attrs.id;
            }
            inspectForm(child.children);
          }
        }
        inspectForm(node.children);
        if (buttonId !== null) result.set(buttonId, values);
      } else {
        walk(node.children);
      }
    }
  }
  walk(view.body);
  return result;
}

function submitButton(state, buttonId, organizations) {
  const values = formsByButtonId(state.view).get(buttonId);
  assert.ok(values, `Expected form button #${buttonId} to be rendered`);
  return handleOrganizationWarningNavigation(values, organizations, state);
}

function assertAccessible(state, label) {
  assert.deepEqual(
    accessibilityProblems(state.view),
    [],
    `${label}: accessibility problems`,
  );
  assert.deepEqual(
    keyboardReadingOrderProblems(state.view),
    [],
    `${label}: keyboard reading order problems`,
  );
}

test("last remaining warning explains membership confirmation and points to All", () => {
  const initial = startOrganizationWarningNavigation(
    [{ login: "acme", membership: "unchecked" }],
    { filter: "unchecked" },
  );
  assert.equal(initial.selectedLogin, "acme");

  const confirmed = handleOrganizationWarningNavigation(
    { action: ["refresh"] },
    [{ login: "acme", membership: "confirmed" }],
    initial,
  );
  assert.equal(confirmed.filter, "unchecked");
  assert.equal(confirmed.selectedLogin, null);
  assertAccessible(confirmed, "last warning confirmed");

  const body = mainHtml(confirmed);
  assert.match(
    body,
    /acme is no longer in the unchecked list because GitHub membership is confirmed in the supplied snapshot\./i,
  );
  assert.match(body, /Select All \(1\) to view acme\./i);
  assert.doesNotMatch(body, /was removed from the supplied snapshot/i);
  assert.doesNotMatch(body, /Selection moved to/i);
  assert.match(
    confirmed.view.announcement,
    /acme is no longer in the unchecked list because GitHub membership is confirmed in the supplied snapshot\. Select All \(1\) to view acme\./i,
  );
  assert.match(confirmed.view.announcement, /filtered list is empty/i);

  const all = submitButton(confirmed, "mode-all", [
    { login: "acme", membership: "confirmed" },
  ]);
  assert.equal(all.filter, "all");
  assert.equal(all.selectedLogin, "acme");
  assert.match(mainHtml(all), /GitHub membership confirmed/i);
  assert.doesNotMatch(mainHtml(all), /is no longer in the unchecked list/i);
});

test("last remaining warning distinguishes removal from confirmation", () => {
  const initial = startOrganizationWarningNavigation(
    [{ login: "acme", membership: "unchecked" }],
    { filter: "unchecked" },
  );
  const removed = handleOrganizationWarningNavigation(
    { action: ["refresh"] },
    [],
    initial,
  );
  assert.equal(removed.filter, "unchecked");
  assert.equal(removed.selectedLogin, null);
  assertAccessible(removed, "last warning removed");

  const body = mainHtml(removed);
  assert.match(
    body,
    /acme is no longer in the unchecked list because it was removed from the supplied snapshot\./i,
  );
  assert.doesNotMatch(body, /membership is confirmed/i);
  assert.doesNotMatch(body, /Select All \(\d+\) to view acme/i);
  assert.match(
    body,
    /No organizations are marked as yours\. No provider is automatically considered your own\./i,
  );
  assert.match(
    removed.view.announcement,
    /acme is no longer in the unchecked list because it was removed from the supplied snapshot\./i,
  );
});

test("never silently moves selection to a similarly named organization on confirmation or removal", () => {
  const base = [
    { login: "acme", membership: "unchecked" },
    { login: "acme-team", membership: "unchecked" },
  ];
  const initial = startOrganizationWarningNavigation(base, {
    filter: "unchecked",
  });
  assert.equal(initial.selectedLogin, "acme");

  const confirmedSnapshot = [
    { login: "acme", membership: "confirmed" },
    { login: "acme-team", membership: "unchecked" },
  ];
  const afterConfirm = handleOrganizationWarningNavigation(
    { action: ["refresh"] },
    confirmedSnapshot,
    initial,
  );
  assert.equal(afterConfirm.selectedLogin, "acme-team");
  assert.match(
    mainHtml(afterConfirm),
    /acme is no longer in the unchecked list because GitHub membership is confirmed in the supplied snapshot\. Select All \(2\) to view acme\. Selection moved to acme-team\./i,
  );
  assert.match(
    afterConfirm.view.announcement,
    /acme is no longer in the unchecked list because GitHub membership is confirmed in the supplied snapshot\. Select All \(2\) to view acme\. Selection moved to acme-team\./i,
  );

  const removedSnapshot = [{ login: "acme-team", membership: "unchecked" }];
  const afterRemove = handleOrganizationWarningNavigation(
    { action: ["refresh"] },
    removedSnapshot,
    initial,
  );
  assert.equal(afterRemove.selectedLogin, "acme-team");
  assert.match(
    mainHtml(afterRemove),
    /acme is no longer in the unchecked list because it was removed from the supplied snapshot\. Selection moved to acme-team\./i,
  );
  assert.match(
    afterRemove.view.announcement,
    /acme is no longer in the unchecked list because it was removed from the supplied snapshot\. Selection moved to acme-team\./i,
  );
});

test("handles several simultaneous snapshot changes and preserves a still-visible selection", () => {
  const start = [
    { login: "alpha", membership: "unchecked" },
    { login: "beta", membership: "unchecked" },
    { login: "gamma", membership: "unchecked" },
    { login: "delta", membership: "confirmed" },
  ];
  const initial = startOrganizationWarningNavigation(start, {
    filter: "unchecked",
  });
  const selectedBeta = submitButton(initial, "select-beta", start);
  assert.equal(selectedBeta.selectedLogin, "beta");

  // alpha removed, beta stays unchecked, gamma confirmed, epsilon added unchecked.
  const nextSnapshot = [
    { login: "epsilon", membership: "unchecked" },
    { login: "gamma", membership: "confirmed" },
    { login: "beta", membership: "unchecked" },
    { login: "delta", membership: "confirmed" },
  ];
  const preserved = handleOrganizationWarningNavigation(
    { action: ["refresh"] },
    nextSnapshot,
    selectedBeta,
  );
  assert.equal(preserved.selectedLogin, "beta");
  assert.match(mainHtml(preserved), /Current: beta/);
  assert.doesNotMatch(
    mainHtml(preserved),
    /is no longer in the unchecked list/i,
  );
  assert.match(
    preserved.view.announcement,
    /4 organizations total; 2 unchecked organizations/i,
  );

  // Now confirm beta while removing epsilon and adding zeta unchecked.
  const thirdSnapshot = [
    { login: "beta", membership: "confirmed" },
    { login: "gamma", membership: "confirmed" },
    { login: "delta", membership: "confirmed" },
    { login: "zeta", membership: "unchecked" },
  ];
  const moved = handleOrganizationWarningNavigation(
    { action: ["refresh"] },
    thirdSnapshot,
    preserved,
  );
  assert.equal(moved.selectedLogin, "zeta");
  assert.match(
    mainHtml(moved),
    /beta is no longer in the unchecked list because GitHub membership is confirmed in the supplied snapshot\. Select All \(4\) to view beta\. Selection moved to zeta\./i,
  );
  assert.match(
    moved.view.announcement,
    /4 organizations total; 1 unchecked organization/i,
  );
});

test("treats case-only login variation as the same organization", () => {
  const initial = startOrganizationWarningNavigation(
    [
      { login: "Acme-Team", membership: "unchecked" },
      { login: "other-lab", membership: "unchecked" },
    ],
    { filter: "unchecked" },
  );
  assert.equal(initial.selectedLogin, "acme-team");

  // Case-only change while still unchecked preserves selection without notice.
  const caseOnlyUnchecked = handleOrganizationWarningNavigation(
    { action: ["refresh"] },
    [
      { login: "ACME-TEAM", membership: "unchecked" },
      { login: "other-lab", membership: "unchecked" },
    ],
    initial,
  );
  assert.equal(caseOnlyUnchecked.selectedLogin, "acme-team");
  assert.doesNotMatch(
    mainHtml(caseOnlyUnchecked),
    /is no longer in the unchecked list/i,
  );
  assert.match(mainHtml(caseOnlyUnchecked), /Current: ACME-TEAM/);

  // Case-only change when confirmed reports confirmation (not removal).
  const caseOnlyConfirmed = handleOrganizationWarningNavigation(
    { action: ["refresh"] },
    [
      { login: "acme-team", membership: "confirmed" },
      { login: "other-lab", membership: "unchecked" },
    ],
    caseOnlyUnchecked,
  );
  assert.equal(caseOnlyConfirmed.selectedLogin, "other-lab");
  assert.match(
    mainHtml(caseOnlyConfirmed),
    /acme-team is no longer in the unchecked list because GitHub membership is confirmed in the supplied snapshot\. Select All \(2\) to view acme-team\. Selection moved to other-lab\./i,
  );
  assert.doesNotMatch(
    mainHtml(caseOnlyConfirmed),
    /was removed from the supplied snapshot/i,
  );
});

test("empty initial list and repeated filter changes with keyboard form values stay clean", () => {
  const initial = startOrganizationWarningNavigation([]);
  assert.equal(initial.filter, "all");
  assert.equal(initial.selectedLogin, null);
  assert.doesNotMatch(mainHtml(initial), /is no longer in the unchecked list/i);
  assertAccessible(initial, "empty initial list");

  const emptyUnchecked = submitButton(initial, "mode-unchecked", []);
  assert.equal(emptyUnchecked.filter, "unchecked");
  assert.equal(emptyUnchecked.selectedLogin, null);
  assert.doesNotMatch(
    mainHtml(emptyUnchecked),
    /is no longer in the unchecked list/i,
  );

  const populated = [
    { login: "acme", membership: "unchecked" },
    { login: "other-lab", membership: "confirmed" },
  ];
  const afterAdd = handleOrganizationWarningNavigation(
    { action: ["refresh"] },
    populated,
    emptyUnchecked,
  );
  assert.equal(afterAdd.filter, "unchecked");
  assert.equal(afterAdd.selectedLogin, "acme");
  assert.doesNotMatch(
    mainHtml(afterAdd),
    /is no longer in the unchecked list/i,
  );

  const confirmedPopulated = [
    { login: "acme", membership: "confirmed" },
    { login: "other-lab", membership: "confirmed" },
  ];
  const noticeShown = handleOrganizationWarningNavigation(
    { action: ["refresh"] },
    confirmedPopulated,
    afterAdd,
  );
  assert.equal(noticeShown.selectedLogin, null);
  assert.match(
    mainHtml(noticeShown),
    /acme is no longer in the unchecked list because GitHub membership is confirmed in the supplied snapshot\. Select All \(2\) to view acme\./i,
  );

  // Repeated filter toggling via rendered form values clears the stale notice.
  const backToAll = submitButton(noticeShown, "mode-all", confirmedPopulated);
  assert.equal(backToAll.filter, "all");
  assert.doesNotMatch(
    mainHtml(backToAll),
    /is no longer in the unchecked list/i,
  );

  const backToUnchecked = submitButton(
    backToAll,
    "mode-unchecked",
    confirmedPopulated,
  );
  assert.equal(backToUnchecked.filter, "unchecked");
  assert.equal(backToUnchecked.selectedLogin, null);
  assert.doesNotMatch(
    mainHtml(backToUnchecked),
    /is no longer in the unchecked list/i,
  );

  // View stays read-only: no sign-in, external check, mark, save, or trust controls.
  const rendered = mainHtml(noticeShown);
  assert.doesNotMatch(
    rendered,
    /name="confirm"|name="trust"|sign in|check membership|save mark|grant trust/i,
  );
});

test("stale select form submission on unchecked view explains why requested login disappeared", () => {
  const initial = startOrganizationWarningNavigation(
    [
      { login: "acme", membership: "unchecked" },
      { login: "acme-team", membership: "unchecked" },
    ],
    { filter: "unchecked" },
  );
  const refreshedWithoutAcme = [
    { login: "acme-team", membership: "unchecked" },
  ];
  const staleSubmit = submitButton(
    initial,
    "select-acme",
    refreshedWithoutAcme,
  );
  assert.equal(staleSubmit.selectedLogin, "acme-team");
  assert.match(
    mainHtml(staleSubmit),
    /acme is no longer in the unchecked list because it was removed from the supplied snapshot\. Selection moved to acme-team\./i,
  );
  assert.match(
    staleSubmit.view.announcement,
    /acme is no longer in the unchecked list because it was removed from the supplied snapshot\. Selection moved to acme-team\./i,
  );
});

const uncheckedRows = [
  { login: "Alpha", membership: "unchecked" },
  { login: "Beta", membership: "unchecked" },
  { login: "Gamma", membership: "unchecked" },
];

test("a stale button for another row explains both departures and only one move", () => {
  const previous = startOrganizationWarningNavigation(uncheckedRows, {
    filter: "unchecked",
  });
  const next = submitButton(previous, "select-beta", [
    { login: "ALPHA", membership: "confirmed" },
    uncheckedRows[2],
  ]);

  assert.equal(next.selectedLogin, "gamma");
  for (const output of [mainHtml(next), next.view.announcement]) {
    assert.match(
      output,
      /alpha is no longer in the unchecked list because GitHub membership is confirmed in the supplied snapshot\. Select All \(2\) to view alpha\. Selection moved to gamma\./i,
    );
    assert.match(
      output,
      /beta is no longer in the unchecked list because it was removed from the supplied snapshot\./i,
    );
    assert.equal(output.match(/Selection moved to/gi)?.length, 1);
  }
});

test("a successful button selection still explains the loss of the previous row", () => {
  const previous = startOrganizationWarningNavigation(uncheckedRows, {
    filter: "unchecked",
  });
  const next = submitButton(previous, "select-gamma", uncheckedRows.slice(1));

  assert.equal(next.selectedLogin, "gamma");
  for (const output of [mainHtml(next), next.view.announcement]) {
    assert.match(
      output,
      /alpha is no longer in the unchecked list because it was removed from the supplied snapshot\. Selection moved to gamma\./i,
    );
    assert.doesNotMatch(output, /gamma is no longer/i);
  }
});

for (const reordered of [false, true]) {
  test(`a stale button keeps the current row without announcing a move (reordered: ${reordered})`, () => {
    const previous = startOrganizationWarningNavigation(uncheckedRows, {
      filter: "unchecked",
    });
    const next = submitButton(
      previous,
      "select-beta",
      reordered
        ? [
            uncheckedRows[2],
            { login: "ALPHA", membership: "unchecked" },
            { login: "BETA", membership: "confirmed" },
          ]
        : [uncheckedRows[0], uncheckedRows[2]],
    );

    assert.equal(next.selectedLogin, "alpha");
    assert.match(mainHtml(next), /Current: alpha/i);
    for (const output of [mainHtml(next), next.view.announcement]) {
      assert.match(
        output,
        reordered
          ? /beta is no longer in the unchecked list because GitHub membership is confirmed in the supplied snapshot\. Select All \(3\) to view beta\./i
          : /beta is no longer in the unchecked list because it was removed from the supplied snapshot\./i,
      );
      assert.doesNotMatch(output, /Selection moved to|alpha is no longer/i);
    }
  });
}

test("only a previously unchecked row can be reported as leaving Unchecked", () => {
  const alpha = [uncheckedRows[0]];
  const confirmed = [...alpha, { login: "Delta", membership: "confirmed" }];
  for (const [before, after] of [
    [alpha, alpha],
    [confirmed, alpha],
    [confirmed, confirmed],
  ]) {
    const previous = startOrganizationWarningNavigation(before, {
      filter: "unchecked",
    });
    const next = startOrganizationWarningNavigation(after, {
      previous,
      selectedLogin: "delta",
    });

    assert.equal(next.selectedLogin, "alpha");
    for (const output of [mainHtml(next), next.view.announcement]) {
      assert.doesNotMatch(
        output,
        /is no longer|was removed|Select All .* to view|Selection moved to/i,
      );
    }
  }
});
