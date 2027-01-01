import test from "node:test";
import assert from "node:assert/strict";
import { modelExampleVisibilityDifference } from "../packages/picker/src/model-example-visibility-difference.ts";
import {
  renderNodes,
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";

const receiverA = { id: "recv-a", name: "Example Model", host: "a.example" };
const receiverB = { id: "recv-b", name: "Example Model", host: "b.example" };

function makeSnapshot(candidates, options = {}) {
  return {
    receiver: options.receiver ?? receiverA,
    hosted: options.hosted ?? true,
    job: options.job ?? "Find a local helper for formatting",
    candidates,
  };
}

function assertNoInteractiveControls(html) {
  assert.doesNotMatch(html, /<form\b/i);
  assert.doesNotMatch(html, /<input\b/i);
  assert.doesNotMatch(html, /<button\b/i);
  assert.doesNotMatch(html, /<select\b/i);
}

test("mixed list with private off hides all private names, identifiers, and descriptions and shows counts", () => {
  const snapshot = makeSnapshot([
    {
      id: "pub-1",
      kind: "skill",
      name: "public-format",
      description: "Format public markdown",
      visibility: "public",
    },
    {
      id: "priv-secret-id-99",
      kind: "belt",
      name: "secret-payroll-belt",
      description: "Confidential payroll workflow notes",
      visibility: "private",
    },
    {
      id: "pub-2",
      kind: "tool",
      name: "public-lint",
      visibility: "public",
    },
  ]);

  const view = modelExampleVisibilityDifference(snapshot, false);
  const html = renderNodes(view.body);
  const page = renderPage(view);
  const update = renderUpdate(view);

  assert.match(html, /Receiver: Example Model \(a\.example\) \[recv-a\]/);
  assert.match(html, /Read-only example/);
  assert.match(html, /Not sent/);
  assert.match(html, /No consent collected/);
  assert.match(html, /skill: public-format \(pub-1\) — Format public markdown/);
  assert.match(html, /tool: public-lint \(pub-2\)/);
  assert.match(html, /Newly included private options if allowed: 1/);
  assert.match(html, /Public options displaced by limit if allowed: 0/);
  assert.match(html, /Private candidates excluded: 1/);

  for (const surface of [html, page, view.title, view.announcement ?? ""]) {
    assert.doesNotMatch(surface, /priv-secret-id-99/);
    assert.doesNotMatch(surface, /secret-payroll-belt/);
    assert.doesNotMatch(surface, /Confidential payroll workflow notes/);
  }

  assert.match(view.announcement ?? "", /1 newly included private option/);
  assert.match(view.announcement ?? "", /0 public options displaced/);
  assert.equal(update.announcement, view.announcement);
  assert.ok(
    page.includes(
      `aria-live="polite" aria-atomic="true">${view.announcement}</div>`,
    ),
  );
  assertNoInteractiveControls(html);
});

test("mixed list with private on shows private options and comparison counts", () => {
  const snapshot = makeSnapshot([
    {
      id: "pub-1",
      kind: "skill",
      name: "public-format",
      description: "Format public markdown",
      visibility: "public",
    },
    {
      id: "priv-1",
      kind: "belt",
      name: "private-launch",
      description: "Private launch checklist",
      visibility: "private",
    },
  ]);

  const view = modelExampleVisibilityDifference(snapshot, true);
  const html = renderNodes(view.body);

  assert.match(html, /Private candidates included in this example/);
  assert.match(
    html,
    /belt \(private\): private-launch \(priv-1\) — Private launch checklist/,
  );
  assert.match(html, /Newly included private options: 1/);
  assert.match(html, /Public options displaced by limit: 0/);
  assert.match(html, /Private candidates left out by limit: 0/);
  assert.match(view.announcement ?? "", /private candidates included/);
  assert.match(view.announcement ?? "", /1 newly included private option/);
  assertNoInteractiveControls(html);
});

test("all-private list reveals no private details when off and shows counts", () => {
  const snapshot = makeSnapshot([
    {
      id: "priv-alpha",
      kind: "skill",
      name: "alpha-internal",
      description: "Internal alpha runbook",
      visibility: "private",
    },
    {
      id: "priv-beta",
      kind: "belt",
      name: "beta-internal",
      description: "Internal beta runbook",
      visibility: "private",
    },
  ]);

  const offView = modelExampleVisibilityDifference(snapshot, false);
  const offHtml = renderNodes(offView.body);
  const offPage = renderPage(offView);

  assert.match(offHtml, /No public options in this example/);
  assert.match(offHtml, /Newly included private options if allowed: 2/);
  assert.match(offHtml, /Public options displaced by limit if allowed: 0/);
  assert.match(offHtml, /Private candidates excluded: 2/);

  for (const surface of [offHtml, offPage, offView.announcement ?? ""]) {
    assert.doesNotMatch(surface, /priv-alpha|priv-beta/);
    assert.doesNotMatch(surface, /alpha-internal|beta-internal/);
    assert.doesNotMatch(surface, /Internal alpha|Internal beta/);
  }

  const onView = modelExampleVisibilityDifference(snapshot, true);
  const onHtml = renderNodes(onView.body);
  assert.match(onHtml, /alpha-internal \(priv-alpha\)/);
  assert.match(onHtml, /beta-internal \(priv-beta\)/);
  assert.match(onHtml, /Newly included private options: 2/);
});

test("empty candidate list shows explicit empty state with zero counts", () => {
  const snapshot = makeSnapshot([], { hosted: false });

  const offView = modelExampleVisibilityDifference(snapshot, false);
  const offHtml = renderNodes(offView.body);
  assert.match(offHtml, /No candidates supplied/);
  assert.match(offHtml, /stay on this computer/);
  assert.match(offHtml, /Newly included private options if allowed: 0/);
  assert.match(offHtml, /Public options displaced by limit if allowed: 0/);
  assert.match(offHtml, /Private candidates excluded: 0/);
  assert.match(offView.announcement ?? "", /0 newly included private options/);
  assert.match(offView.announcement ?? "", /0 public options displaced/);
  assertNoInteractiveControls(offHtml);

  const onView = modelExampleVisibilityDifference(snapshot, true);
  const onHtml = renderNodes(onView.body);
  assert.match(onHtml, /No candidates supplied/);
  assert.match(onHtml, /Newly included private options: 0/);
  assert.match(onHtml, /Public options displaced by limit: 0/);
});

test("equal display names are distinguished by identifier when comparing displacement", () => {
  const snapshot = makeSnapshot([
    {
      id: "pub-same-1",
      kind: "skill",
      name: "helper",
      description: "Public helper description",
      visibility: "public",
    },
    {
      id: "priv-same-2",
      kind: "skill",
      name: "helper",
      description: "Private helper description",
      visibility: "private",
    },
  ]);

  const offView = modelExampleVisibilityDifference(snapshot, false);
  const offHtml = renderNodes(offView.body);
  assert.match(offHtml, /helper \(pub-same-1\)/);
  assert.doesNotMatch(offHtml, /priv-same-2/);
  assert.doesNotMatch(offHtml, /Private helper description/);
  assert.match(offHtml, /Newly included private options if allowed: 1/);

  const onView = modelExampleVisibilityDifference(snapshot, true);
  const onHtml = renderNodes(onView.body);
  assert.match(onHtml, /skill \(public\): helper \(pub-same-1\)/);
  assert.match(onHtml, /skill \(private\): helper \(priv-same-2\)/);
  assert.match(onHtml, /Newly included private options: 1/);
  assert.match(onHtml, /Public options displaced by limit: 0/);
});

test("long descriptions at the budget boundary count newly included private and displaced public options", () => {
  // Each option repeats its name and description in JSON and criteria maps.
  // A large private option near the front fits while pushing later public options
  // past the 24,000-token option limit, even though the public-only shortlist fits all public options.
  const largePrivateDescription = "p".repeat(23_000);
  const largePublicDescription = "a".repeat(23_000);
  const smallPublicDescription = "b".repeat(2_000);

  const snapshot = makeSnapshot([
    {
      id: "priv-huge",
      kind: "belt",
      name: "huge-private-belt",
      description: largePrivateDescription,
      visibility: "private",
    },
    {
      id: "pub-huge-1",
      kind: "skill",
      name: "public-large-one",
      description: largePublicDescription,
      visibility: "public",
    },
    {
      id: "pub-small-2",
      kind: "tool",
      name: "public-small-two",
      description: smallPublicDescription,
      visibility: "public",
    },
  ]);

  const offView = modelExampleVisibilityDifference(snapshot, false);
  const offHtml = renderNodes(offView.body);
  assert.match(offHtml, /public-large-one \(pub-huge-1\)/);
  assert.match(offHtml, /public-small-two \(pub-small-2\)/);
  assert.match(offHtml, /Newly included private options if allowed: 1/);
  assert.match(offHtml, /Public options displaced by limit if allowed: 1/);
  assert.doesNotMatch(offHtml, /priv-huge|huge-private-belt/);
  assert.doesNotMatch(
    offHtml,
    new RegExp(largePrivateDescription.slice(0, 40)),
  );
  assert.match(offView.announcement ?? "", /1 newly included private option/);
  assert.match(offView.announcement ?? "", /1 public option displaced/);

  const onView = modelExampleVisibilityDifference(snapshot, true);
  const onHtml = renderNodes(onView.body);
  assert.match(onHtml, /belt \(private\): huge-private-belt \(priv-huge\)/);
  assert.match(onHtml, /public-large-one \(pub-huge-1\)/);
  assert.doesNotMatch(onHtml, /<li>[^<]*public-small-two \(pub-small-2\)/);
  assert.match(onHtml, /Newly included private options: 1/);
  assert.match(onHtml, /Public options displaced by limit: 1/);
  assert.match(onHtml, /Displaced public options:.*pub-small-2/s);
});

test("option count limit displaces the trailing public option when private fits earlier", () => {
  const candidates = [
    {
      id: "priv-first",
      kind: "skill",
      name: "private-front",
      visibility: "private",
    },
    ...Array.from({ length: 255 }, (_, index) => ({
      id: `pub-${index + 1}`,
      kind: "tool",
      name: `public-tool-${index + 1}`,
      visibility: "public",
    })),
  ];

  const snapshot = makeSnapshot(candidates);
  const offView = modelExampleVisibilityDifference(snapshot, false);
  const offHtml = renderNodes(offView.body);
  assert.match(offHtml, /Newly included private options if allowed: 1/);
  assert.match(offHtml, /Public options displaced by limit if allowed: 1/);
  assert.doesNotMatch(offHtml, /priv-first|private-front/);

  const onView = modelExampleVisibilityDifference(snapshot, true);
  const onHtml = renderNodes(onView.body);
  assert.match(onHtml, /private-front \(priv-first\)/);
  assert.match(onHtml, /public-tool-254 \(pub-254\)/);
  assert.doesNotMatch(onHtml, /<li>[^<]*public-tool-255 \(pub-255\)/);
  assert.match(onHtml, /Displaced public options: public-tool-255 \(pub-255\)/);
  assert.match(onHtml, /Newly included private options: 1/);
  assert.match(onHtml, /Public options displaced by limit: 1/);
});

test("over-budget private option at the front is not counted as newly included and still reports displaced public options", () => {
  const oversizedPrivateDescription = "x".repeat(60_000);
  const snapshot = makeSnapshot([
    {
      id: "priv-over",
      kind: "belt",
      name: "oversized-private",
      description: oversizedPrivateDescription,
      visibility: "private",
    },
    {
      id: "pub-blocked",
      kind: "skill",
      name: "blocked-public",
      description: "Would fit on its own",
      visibility: "public",
    },
  ]);

  const offView = modelExampleVisibilityDifference(snapshot, false);
  const offHtml = renderNodes(offView.body);
  assert.match(offHtml, /blocked-public \(pub-blocked\)/);
  assert.match(offHtml, /Newly included private options if allowed: 0/);
  assert.match(offHtml, /Public options displaced by limit if allowed: 1/);
  assert.match(offHtml, /Private candidates excluded: 1/);
  assert.doesNotMatch(offHtml, /priv-over|oversized-private|xxxx/);

  const onView = modelExampleVisibilityDifference(snapshot, true);
  const onHtml = renderNodes(onView.body);
  assert.match(onHtml, /Newly included private options: 0/);
  assert.match(onHtml, /Public options displaced by limit: 1/);
  assert.match(onHtml, /Private candidates left out by limit: 1/);
  assert.doesNotMatch(onHtml, /oversized-private/);
});

test("returning to the public example removes all private details and keeps receiver explicit", () => {
  const snapshot = makeSnapshot(
    [
      {
        id: "pub-1",
        kind: "skill",
        name: "shared-name",
        description: "Public item",
        visibility: "public",
      },
      {
        id: "priv-1",
        kind: "belt",
        name: "shared-name",
        description: "Secret private item",
        visibility: "private",
      },
    ],
    { receiver: receiverB },
  );

  const included = modelExampleVisibilityDifference(snapshot, true);
  const returned = modelExampleVisibilityDifference(snapshot, false);

  assert.match(renderNodes(included.body), /priv-1/);
  assert.match(renderNodes(included.body), /Secret private item/);

  const html = renderNodes(returned.body);
  const page = renderPage(returned);
  assert.match(html, /Receiver: Example Model \(b\.example\) \[recv-b\]/);
  assert.match(html, /Private candidates excluded from this example/);
  assert.doesNotMatch(html, /priv-1|Secret private item/);
  assert.doesNotMatch(page, /priv-1|Secret private item/);
  assert.doesNotMatch(
    returned.announcement ?? "",
    /priv-1|Secret private item/,
  );
});

test("rejects duplicate candidate identifiers and invalid receiver metadata without side effects", () => {
  assert.throws(
    () =>
      modelExampleVisibilityDifference(
        makeSnapshot([
          { id: "dup", kind: "skill", name: "one", visibility: "public" },
          { id: "dup", kind: "tool", name: "two", visibility: "private" },
        ]),
        false,
      ),
    TypeError,
  );

  assert.throws(
    () =>
      modelExampleVisibilityDifference(
        makeSnapshot([], {
          receiver: { id: " ", name: "A", host: "a.example" },
        }),
        false,
      ),
    TypeError,
  );

  assert.throws(
    () =>
      modelExampleVisibilityDifference(
        makeSnapshot([
          { id: "bad", kind: "skill", name: "one", visibility: "internal" },
        ]),
        false,
      ),
    TypeError,
  );
});
