import assert from "node:assert/strict";
import test from "node:test";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { offerDistinctBeltUpdate } from "../packages/core/src/distinct-belt-update-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { updateBeltView } from "../packages/picker/src/update-belt-screen.ts";
import {
  offerDistinctBeltUpdateWithLocations,
  updateConflictOriginalLocations,
  updateConflictOriginalLocationsView,
} from "../packages/picker/src/update-conflict-original-locations.ts";

function skill(name, repo = "alpha", pin = "a") {
  return {
    kind: "skill",
    name,
    repo: `github.com/example-org/${repo}`,
    path: `skills/${name}`,
    commit: pin.repeat(40),
  };
}

function tool(name, pin = "a") {
  return { name, fingerprint: `sha256:${pin.repeat(64)}` };
}

function server(name, tools, version = "1.0.0") {
  return {
    kind: "tool",
    server: name,
    package: `npm:${name}@${version}`,
    tools,
  };
}

function proposal(items, additions, makeOffer = offerBeltUpdate) {
  const belt = { format_version: 1, name: "review", version: "1.2.3", items };
  const entry = {
    id: "sample",
    origin: "saved",
    storedAt: "2026-12-31T00:00:00.000Z",
    name: belt.name,
    version: belt.version,
    text: JSON.stringify(belt),
  };
  const offer = makeOffer(entry, belt, additions);
  assert.ok(offer);
  return offer;
}

function position(itemPosition, toolPosition = null) {
  return { itemPosition, toolPosition };
}

function locatedProposal(items, additions) {
  return proposal(items, additions, offerDistinctBeltUpdateWithLocations);
}

function resolvedItemPositions(row) {
  assert.equal(row.ambiguous, undefined);
  assert.equal(row.matches.length, 1);
  const [{ original, incoming }] = row.matches;
  return [original.itemPosition, ...incoming.map((p) => p.itemPosition)];
}

test("finds the last tool of item 50 and every conflicting occurrence in additions", () => {
  const items = [
    server("other", [tool("check")]),
    ...Array.from({ length: 48 }, (_, i) => skill(`skill-${i}`)),
    server("site", [
      ...Array.from({ length: 49 }, (_, i) => tool(`read-${i}`)),
      tool("check"),
    ]),
  ];
  const additions = [
    server("other", [tool("check"), tool("new")]),
    server("site", [tool("read-0"), tool("check", "b")]),
    server("site", [tool("check")]),
    server("site", [tool("check", "c"), tool("check", "b")]),
  ];
  const offer = proposal(items, additions);
  const snapshot = structuredClone({ offer, additions });
  const form = updateBeltView(offer);
  assert.deepEqual(updateConflictOriginalLocations(offer, additions), [
    {
      label: "site/check",
      matches: [
        {
          identity: "site/check",
          kind: "tool",
          original: position(50, 50),
          incoming: [position(2, 2), position(4, 1), position(4, 2)],
        },
      ],
    },
  ]);
  const html = renderPage(
    updateConflictOriginalLocationsView(offer, additions),
  );
  assert.match(html, /Original item 50, tool 50/);
  assert.match(
    html,
    /Addition 2, tool 2.*Addition 4, tool 1.*Addition 4, tool 2/s,
  );
  assert.doesNotMatch(html, /other\/check|<form|<button|<input/);
  assert.deepEqual({ offer, additions }, snapshot);
  assert.deepEqual(updateBeltView(offer), form);
});

test("uses repository and path even for a renamed incoming skill and a plain label", () => {
  const alpha = skill("guide");
  const beta = skill("guide", "beta");
  const additions = [
    beta,
    { ...alpha, path: "skills/other" },
    { ...skill("guide", "alpha", "b"), name: "renamed" },
    alpha,
  ];
  const offer = proposal([beta, alpha], additions);
  assert.deepEqual(updateConflictOriginalLocations(offer, additions), [
    {
      label: "guide",
      matches: [
        {
          identity: "guide (github.com/example-org/alpha/skills/guide)",
          kind: "skill",
          original: position(2),
          incoming: [position(3)],
        },
      ],
    },
  ]);
});

test("retains both conflicting namesakes under a plain label and separates qualified labels", () => {
  const items = [skill("guide"), skill("guide", "beta")];
  const additions = [
    skill("guide", "beta", "c"),
    skill("extra"),
    skill("guide", "alpha", "b"),
    skill("guide", "beta", "c"),
  ];
  const plain = proposal(items, additions);
  const [row] = updateConflictOriginalLocations(plain, additions, "plain");
  assert.equal(row.ambiguous, undefined);
  assert.deepEqual(
    row.matches.map(({ original, incoming }) => [original, incoming]),
    [
      [position(1), [position(3)]],
      [position(2), [position(1), position(4)]],
    ],
  );
  const distinct = proposal(items, additions, offerDistinctBeltUpdate);
  assert.deepEqual(updateConflictOriginalLocations(distinct, additions), [
    {
      label: "guide (github.com/example-org/beta/skills/guide)",
      matches: [row.matches[1]],
    },
    {
      label: "guide (github.com/example-org/alpha/skills/guide)",
      matches: [row.matches[0]],
    },
  ]);
  const html = renderPage(
    updateConflictOriginalLocationsView(plain, additions, "plain"),
  );
  assert.match(html, /alpha\/skills\/guide.*Original item 1.*Addition 3/s);
  assert.match(
    html,
    /beta\/skills\/guide.*Original item 2.*Addition 1.*Addition 4/s,
  );
});

test("warns when two identities compete for a single distinct conflict at review", () => {
  const alpha = skill("guide", "alpha", "b");
  const gain = skill("docs", "beta");
  for (const [namesake, change] of [
    [skill("guide", "beta"), skill("guide", "beta", "c")],
    [server("guide", [tool("read")]), server("guide", [], "2.0.0")],
  ]) {
    const items = [skill("guide"), namesake, skill("docs")];
    const offer = proposal(items, [alpha, gain], offerDistinctBeltUpdate);
    assert.deepEqual(offer.gained, [
      "docs (github.com/example-org/beta/skills/docs)",
    ]);
    assert.deepEqual(offer.conflicts, ["guide"]);
    assert.deepEqual(
      proposal(items, [change, gain], offerDistinctBeltUpdate),
      offer,
    );

    const supplied = [change, gain, alpha];
    assert.equal(
      proposal(items, supplied, offerDistinctBeltUpdate).conflicts.length,
      2,
    );
    const [row] = updateConflictOriginalLocations(offer, supplied);
    assert.equal(row.ambiguous, true);
    assert.deepEqual(
      row.matches.map(({ original, incoming }) => [original, incoming]),
      [
        [position(1), [position(3)]],
        [position(2), [position(1)]],
      ],
    );
    const html = renderPage(
      updateConflictOriginalLocationsView(offer, supplied),
    );
    assert.match(
      html,
      /Possible originals.*Original item 1.*Addition 3.*Original item 2.*Addition 1/s,
    );

    const [missing] = updateConflictOriginalLocations(offer, [gain]);
    assert.equal(missing.ambiguous, true);
    assert.deepEqual(
      missing.matches.map((match) => match.incoming),
      [[], []],
    );
    const [repeated] = updateConflictOriginalLocations(offer, [
      alpha,
      gain,
      alpha,
    ]);
    assert.deepEqual(resolvedItemPositions(repeated), [1, 1, 3]);

    const recorded = locatedProposal(items, [alpha, gain]);
    assert.deepEqual(updateConflictOriginalLocations(recorded, supplied), [
      { label: "guide", matches: [row.matches[0]] },
    ]);
    const plain = proposal(items, supplied);
    assert.deepEqual(
      updateConflictOriginalLocations(plain, supplied, "plain"),
      [{ label: "guide", matches: row.matches }],
    );
    assert.doesNotMatch(
      renderPage(updateConflictOriginalLocationsView(plain, supplied, "plain")),
      /Possible originals/,
    );
  }
});

test("a plain group and one distinct conflict can produce identical unqualified offers", () => {
  const alpha = skill("guide", "alpha", "b");
  const extra = skill("extra");
  for (const [namesake, change] of [
    [skill("guide", "beta"), skill("guide", "beta", "c")],
    [server("guide", [tool("read")]), server("guide", [], "2.0.0")],
  ]) {
    const items = [skill("guide"), namesake];
    const supplied = [change, extra, alpha];
    const offer = proposal(items, [alpha, extra], offerDistinctBeltUpdate);
    const plain = proposal(items, supplied);
    assert.deepEqual(
      offer,
      proposal(items, [change, extra], offerDistinctBeltUpdate),
    );
    assert.deepEqual(offer, plain);
    assert.equal(
      proposal(items, supplied, offerDistinctBeltUpdate).conflicts.length,
      2,
    );

    const [group] = updateConflictOriginalLocations(plain, supplied, "plain");
    assert.equal(group.ambiguous, undefined);
    assert.deepEqual(
      group.matches.map(({ original, incoming }) => [original, incoming]),
      [
        [position(1), [position(3)]],
        [position(2), [position(1)]],
      ],
    );
    assert.doesNotMatch(
      renderPage(updateConflictOriginalLocationsView(plain, supplied, "plain")),
      /Possible originals/,
    );
    for (const mode of [undefined, "distinct"]) {
      assert.deepEqual(updateConflictOriginalLocations(offer, supplied, mode), [
        { ...group, ambiguous: true },
      ]);
      assert.match(
        renderPage(updateConflictOriginalLocationsView(offer, supplied, mode)),
        /Possible originals.*Original item 1.*Addition 3.*Original item 2.*Addition 1/s,
      );
    }
  }
});

test("separates a namesake server and skill in distinct offers and groups them in plain offers", () => {
  const items = [skill("guide"), server("guide", [tool("read")])];
  const additions = [
    server("guide", [], "2.0.0"),
    skill("guide", "alpha", "b"),
    skill("extra"),
  ];
  const serverMatch = {
    kind: "tool-server",
    identity: "guide",
    original: position(2),
    incoming: [position(1)],
  };
  const skillMatch = {
    kind: "skill",
    identity: "guide (github.com/example-org/alpha/skills/guide)",
    original: position(1),
    incoming: [position(2)],
  };
  const distinct = locatedProposal(items, additions);
  assert.deepEqual(updateConflictOriginalLocations(distinct, additions), [
    { label: "guide", matches: [serverMatch] },
    { label: "guide", matches: [skillMatch] },
  ]);
  const plain = proposal(items, additions);
  assert.deepEqual(updateConflictOriginalLocations(plain, additions, "plain"), [
    { label: "guide", matches: [skillMatch, serverMatch] },
  ]);
});

test("keeps qualified skills off the namesake server row while plain offers group all three", () => {
  const items = [
    skill("guide"),
    skill("guide", "beta"),
    server("guide", [tool("read")]),
  ];
  const additions = [
    skill("guide", "alpha", "b"),
    server("guide", [], "2.0.0"),
    skill("guide", "beta", "c"),
    skill("extra"),
  ];
  const alpha = {
    kind: "skill",
    identity: "guide (github.com/example-org/alpha/skills/guide)",
    original: position(1),
    incoming: [position(1)],
  };
  const beta = {
    kind: "skill",
    identity: "guide (github.com/example-org/beta/skills/guide)",
    original: position(2),
    incoming: [position(3)],
  };
  const serverMatch = {
    kind: "tool-server",
    identity: "guide",
    original: position(3),
    incoming: [position(2)],
  };
  const plain = proposal(items, additions);
  assert.deepEqual(updateConflictOriginalLocations(plain, additions, "plain"), [
    { label: "guide", matches: [alpha, beta, serverMatch] },
  ]);
  const distinct = proposal(items, additions, offerDistinctBeltUpdate);
  assert.deepEqual(updateConflictOriginalLocations(distinct, additions), [
    { label: alpha.identity, matches: [alpha] },
    { label: "guide", matches: [serverMatch] },
    { label: beta.identity, matches: [beta] },
  ]);
});

test("excludes newly gained namesakes when the server addition is missing", () => {
  const items = [skill("guide"), server("guide", [tool("read")])];
  const additions = [
    skill("guide", "beta"),
    skill("guide", "gamma"),
    skill("guide", "alpha", "b"),
    server("guide", [], "2.0.0"),
  ];
  const offer = proposal(items, additions, offerDistinctBeltUpdate);
  const rows = updateConflictOriginalLocations(offer, additions.slice(0, 3));
  assert.deepEqual(rows[1], {
    label: "guide",
    matches: [
      {
        kind: "tool-server",
        identity: "guide",
        original: position(2),
        incoming: [],
      },
    ],
  });
});

test("a qualified gain rules out skills on a bare server row even without its addition", () => {
  const items = [skill("guide"), server("guide", [tool("read")])];
  const gain = skill("guide", "beta");
  const additions = [gain, server("guide", [], "2.0.0")];
  const distinct = proposal(items, additions, offerDistinctBeltUpdate);
  assert.deepEqual(distinct.gained, [
    "guide (github.com/example-org/beta/skills/guide)",
  ]);
  assert.deepEqual(updateConflictOriginalLocations(distinct, [gain]), [
    {
      label: "guide",
      matches: [
        {
          kind: "tool-server",
          identity: "guide",
          original: position(2),
          incoming: [],
        },
      ],
    },
  ]);

  const plain = proposal(items, additions);
  assert.deepEqual(plain.gained, ["guide"]);
  const [row] = updateConflictOriginalLocations(plain, [gain], "plain");
  assert.deepEqual(
    row.matches.map((match) => match.original),
    [position(1), position(2), position(null)],
  );
});

test("a bare gain and single conflict in a distinct offer rule out the server among namesake skills", () => {
  const items = [
    skill("guide"),
    server("guide", [tool("read")]),
    skill("docs"),
  ];
  const gains = [skill("guide", "beta"), skill("docs", "beta")];
  const additions = [skill("guide", "alpha", "b"), ...gains];
  const offer = proposal(items, additions, offerDistinctBeltUpdate);
  assert.deepEqual(offer.gained, [
    "guide",
    "docs (github.com/example-org/beta/skills/docs)",
  ]);
  assert.deepEqual(offer.conflicts, ["guide"]);
  // A conflict with the newly gained skill gives exactly the same labels.
  const changedGain = [...gains, skill("guide", "beta", "c")];
  assert.deepEqual(
    proposal(items, changedGain, offerDistinctBeltUpdate),
    offer,
  );
  const serverOnly = proposal(
    items,
    [server("guide", [], "2.0.0"), ...gains],
    offerDistinctBeltUpdate,
  );
  assert.equal(
    serverOnly.gained[0],
    "guide (github.com/example-org/beta/skills/guide)",
  );

  const possible = (candidate) =>
    updateConflictOriginalLocations(candidate, gains)[0].matches.map(
      ({ kind, original, incoming }) => [kind, original, incoming],
    );
  assert.equal(
    updateConflictOriginalLocations(offer, gains)[0].ambiguous,
    true,
  );
  assert.deepEqual(possible(offer), [
    ["skill", position(1), []],
    ["skill", position(null), []],
  ]);
  assert.deepEqual(possible(locatedProposal(items, additions)), [
    ["skill", position(1), []],
  ]);
  assert.deepEqual(possible(locatedProposal(items, changedGain)), [
    ["skill", position(null), []],
  ]);
  const html = renderPage(updateConflictOriginalLocationsView(offer, gains));
  assert.match(html, /Possible originals.*alpha.*beta/s);
  assert.doesNotMatch(html, /Original item 2/);
  assert.deepEqual(possible(serverOnly), [["tool-server", position(2), []]]);
  assert.deepEqual(possible(proposal(items, additions)), [
    ["skill", position(1), []],
    ["tool-server", position(2), []],
    ["skill", position(null), []],
  ]);
});

test("distinct mode rules out the server even when the only gain and conflict are bare", () => {
  const items = [skill("guide"), server("guide", [tool("read")])];
  const gain = skill("guide", "beta");
  const changed = skill("guide", "alpha", "b");
  const origin = server("guide", [], "2.0.0");
  const offer = proposal(items, [changed, gain], offerDistinctBeltUpdate);
  assert.deepEqual(offer.gained, ["guide"]);
  assert.deepEqual(offer.conflicts, ["guide"]);
  assert.deepEqual(offer, proposal(items, [origin, gain]));
  assert.deepEqual(
    proposal(items, [origin, gain], offerDistinctBeltUpdate).gained,
    ["guide (github.com/example-org/beta/skills/guide)"],
  );

  for (const supplied of [[gain], [origin, gain]]) {
    const [row] = updateConflictOriginalLocations(offer, supplied, "distinct");
    assert.equal(row.ambiguous, true);
    assert.deepEqual(
      row.matches.map(({ kind, original, incoming }) => [
        kind,
        original,
        incoming,
      ]),
      [
        ["skill", position(1), []],
        ["skill", position(null), []],
      ],
    );
    const html = renderPage(
      updateConflictOriginalLocationsView(offer, supplied, "distinct"),
    );
    assert.match(html, /Possible originals.*alpha.*beta/s);
    assert.doesNotMatch(html, /Original item 2/);
  }
});

test("two gained skills with one bare label identify a plain server conflict", () => {
  const items = [skill("guide"), server("guide", [tool("read")])];
  const origin = server("guide", [], "2.0.0");
  const gains = [skill("guide", "beta"), skill("guide", "gamma")];
  const additions = [origin, ...gains];
  const offer = proposal(items, additions);
  assert.deepEqual(offer.gainedItems, gains);
  assert.deepEqual(offer.gained, ["guide"]);
  assert.equal(
    proposal(items, additions, offerDistinctBeltUpdate).gained.length,
    2,
  );

  for (const supplied of [additions, [origin]]) {
    const rows = updateConflictOriginalLocations(offer, supplied);
    assert.deepEqual(rows.map(resolvedItemPositions), [[2, 1]]);
    assert.equal(rows[0].matches[0].kind, "tool-server");
    const html = renderPage(
      updateConflictOriginalLocationsView(offer, supplied),
    );
    assert.match(html, /Original item 2.*Addition 1/s);
    assert.doesNotMatch(html, /Possible originals|unresolved|alpha|beta|gamma/);
  }
});

test("a bare gain sharing a nonconflicting skill name identifies plain groups on other rows", () => {
  const items = [
    skill("guide"),
    server("guide", [tool("read")]),
    skill("docs"),
  ];
  const additions = [
    server("guide", [], "2.0.0"),
    skill("guide", "alpha", "b"),
    skill("guide", "beta"),
    skill("docs", "beta"),
  ];
  const offer = proposal(items, additions);
  assert.deepEqual(offer.gained, ["guide", "docs"]);
  assert.deepEqual(offer.conflicts, ["guide"]);
  const [row] = updateConflictOriginalLocations(offer, additions);
  assert.equal(row.ambiguous, undefined);
  assert.deepEqual(
    row.matches.map(({ original, incoming }) => [original, incoming]),
    [
      [position(1), [position(2)]],
      [position(2), [position(1)]],
    ],
  );
  const html = renderPage(
    updateConflictOriginalLocationsView(offer, additions),
  );
  assert.match(
    html,
    /Original item 1.*Addition 2.*Original item 2.*Addition 1/s,
  );
  assert.doesNotMatch(html, /Possible originals|unresolved|beta/);
});

test("a server match alone cannot settle a bare gain and conflict of unknown mode", () => {
  const items = [skill("guide"), server("guide", [tool("read")])];
  const supplied = [server("guide", [], "2.0.0"), skill("guide", "beta")];
  const offer = proposal(items, supplied);
  const [plain] = updateConflictOriginalLocations(offer, supplied, "plain");
  assert.deepEqual(resolvedItemPositions(plain), [2, 1]);
  const [unknown] = updateConflictOriginalLocations(offer, supplied);
  assert.equal(unknown.ambiguous, true);
  assert.deepEqual(
    unknown.matches.map(({ original, incoming }) => [original, incoming]),
    [
      [position(1), []],
      [position(2), [position(1)]],
      [position(null), []],
    ],
  );
  assert.match(
    renderPage(updateConflictOriginalLocationsView(offer, supplied)),
    /Possible originals.*alpha.*Original item 2.*Addition 1.*beta/s,
  );
});

test("qualified conflicts and repeated labels also identify a distinct offer with a bare gain", () => {
  const items = [
    skill("guide"),
    server("guide", [tool("read")]),
    skill("docs"),
    skill("docs", "beta"),
    server("docs", [tool("read")]),
  ];
  const gain = skill("guide", "beta");
  for (const other of [
    skill("docs", "beta", "c"),
    server("docs", [], "2.0.0"),
  ]) {
    const offer = proposal(
      items,
      [gain, skill("guide", "alpha", "b"), skill("docs", "alpha", "b"), other],
      offerDistinctBeltUpdate,
    );
    assert.deepEqual(offer.gained, ["guide"]);
    const [guide] = updateConflictOriginalLocations(offer, []);
    assert.deepEqual(
      guide.matches.map((match) => match.kind),
      ["skill", "skill"],
    );
  }
});

test("a lone gained skill can share its bare name with a server conflict", () => {
  const items = [server("guide", [tool("read")]), skill("docs")];
  const gains = [skill("guide", "beta"), skill("docs", "beta")];
  const offer = proposal(
    items,
    [...gains, server("guide", [], "2.0.0")],
    offerDistinctBeltUpdate,
  );
  const [row] = updateConflictOriginalLocations(offer, gains);
  assert.deepEqual(
    row.matches.map((match) => match.kind),
    ["tool-server", "skill"],
  );
});

test("identical adjacent labels without recorded identities stay ambiguous after a first conflict disappears", () => {
  const items = [skill("guide"), server("guide", [tool("read")])];
  const extra = skill("extra");
  const first = skill("guide", "alpha", "b");
  const origin = server("guide", [], "2.0.0");
  const later = skill("guide", "alpha", "c");
  const offer = proposal(
    items,
    [extra, first, origin, later],
    offerDistinctBeltUpdate,
  );
  assert.deepEqual(offer.conflicts, ["guide", "guide"]);
  // Even retaining all gains and replaying the supplied list cannot prove order.
  assert.deepEqual(
    proposal(items, [extra, origin, later], offerDistinctBeltUpdate),
    offer,
  );
  for (const supplied of [
    [origin, later],
    [extra, origin, later],
  ]) {
    const rows = updateConflictOriginalLocations(offer, supplied);
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.ambiguous, true);
      assert.deepEqual(
        row.matches.map(({ original, incoming }) => [original, incoming]),
        [
          [position(1), [position(supplied.length)]],
          [position(2), [position(supplied.length - 1)]],
        ],
      );
    }
    const html = renderPage(
      updateConflictOriginalLocationsView(offer, supplied),
    );
    assert.equal(html.match(/Possible originals/g)?.length, 2);
  }
});

test("recorded adjacent conflicts keep either offer order when the first occurrence drops out", () => {
  const items = [skill("guide"), server("guide", [tool("read")])];
  const extra = skill("extra");
  const first = skill("guide", "alpha", "b");
  const origin = server("guide", [], "2.0.0");
  const later = skill("guide", "alpha", "c");
  const laterOrigin = server("guide", [], "3.0.0");
  function positions(additions, remaining) {
    const snapshot = structuredClone({ items, additions });
    const offer = locatedProposal(items, additions);
    const core = proposal(items, additions, offerDistinctBeltUpdate);
    assert.deepEqual(updateBeltView(offer), updateBeltView(core));
    const rows = updateConflictOriginalLocations(
      structuredClone(offer),
      remaining,
    );
    assert.deepEqual(
      rows.map((row) => row.label),
      core.conflicts,
    );
    const html = renderPage(
      updateConflictOriginalLocationsView(offer, remaining),
    );
    assert.doesNotMatch(html, /Possible originals/);
    assert.deepEqual({ items, additions }, snapshot);
    return rows.map(resolvedItemPositions);
  }
  assert.deepEqual(positions([extra, first, origin, later], [origin, later]), [
    [1, 2],
    [2, 1],
  ]);
  assert.deepEqual(positions([extra, origin, first, later], [origin, later]), [
    [2, 1],
    [1, 2],
  ]);
  assert.deepEqual(
    positions([extra, origin, first, laterOrigin], [first, laterOrigin]),
    [
      [2, 2],
      [1, 1],
    ],
  );
});

test("orders repeated labels by first conflict and keeps later occurrences with their identity", () => {
  const items = [
    server("guide", [tool("read")]),
    skill("guide", "beta"),
    skill("guide"),
  ];
  const additions = [
    server("guide", []),
    skill("guide", "beta"),
    skill("guide", "alpha", "b"),
    server("guide", [tool("read", "c")]),
    skill("guide", "alpha", "d"),
    server("guide", [], "2.0.0"),
    server("guide", [], "3.0.0"),
    skill("extra"),
  ];
  const offer = locatedProposal(items, additions);
  const rows = updateConflictOriginalLocations(offer, additions);
  assert.deepEqual(
    rows.map(({ label, matches }) => [
      label,
      ...matches.map(({ kind, original, incoming }) => [
        kind,
        original,
        incoming,
      ]),
    ]),
    [
      ["guide", ["skill", position(3), [position(3), position(5)]]],
      ["guide/read", ["tool", position(1, 1), [position(4, 1)]]],
      ["guide", ["tool-server", position(1), [position(6), position(7)]]],
    ],
  );
});

test("warns when a missing first conflict puts both namesakes after the intervening tool", () => {
  const items = [skill("guide"), server("guide", [tool("read")])];
  const additions = [
    skill("guide", "alpha", "b"),
    server("guide", [tool("read", "b")]),
    server("guide", [], "2.0.0"),
    skill("guide", "alpha", "c"),
    skill("extra"),
  ];
  const located = locatedProposal(items, additions);
  assert.deepEqual(
    updateConflictOriginalLocations(located, additions).map(
      (row) => row.matches[0].kind,
    ),
    ["skill", "tool", "tool-server"],
  );

  const partial = additions.slice(1);
  const offer = proposal(items, additions, offerDistinctBeltUpdate);
  const [first, toolRow, last] = updateConflictOriginalLocations(
    offer,
    partial,
  );
  assert.equal(first.ambiguous, true);
  assert.deepEqual(last, first);
  assert.deepEqual(
    first.matches.map(({ kind, incoming }) => [kind, incoming]),
    [
      ["skill", [position(3)]],
      ["tool-server", [position(2)]],
    ],
  );
  assert.deepEqual(toolRow, {
    label: "guide/read",
    matches: [
      {
        kind: "tool",
        identity: "guide/read",
        original: position(2, 1),
        incoming: [position(1, 1)],
      },
    ],
  });
  const html = renderPage(updateConflictOriginalLocationsView(offer, partial));
  assert.equal(html.match(/Possible originals/g)?.length, 2);
  assert.deepEqual(updateConflictOriginalLocations(located, partial), [
    { label: "guide", matches: [first.matches[0]] },
    toolRow,
    { label: "guide", matches: [first.matches[1]] },
  ]);
});

test("a missing first tool occurrence leaves both recorded namesake pairs in order", () => {
  const items = [
    skill("guide"),
    server("guide", [tool("read")]),
    skill("other"),
    server("other", [tool("run")]),
  ];
  const additions = [
    server("guide", [], "2.0.0"),
    server("guide", [tool("read", "b")]),
    skill("guide", "alpha", "b"),
    server("guide", [tool("read", "c")]),
    skill("other", "alpha", "b"),
    server("other", [], "2.0.0"),
    skill("extra"),
  ];
  const offer = locatedProposal(items, additions);
  const partial = additions.filter((_, index) => index !== 1);
  const rows = updateConflictOriginalLocations(offer, partial);
  assert.deepEqual(
    rows.map(({ label, ambiguous, matches }) => [
      label,
      ambiguous ?? false,
      ...matches.map((match) => match.kind),
    ]),
    [
      ["guide", false, "tool-server"],
      ["guide/read", false, "tool"],
      ["guide", false, "skill"],
      ["other", false, "skill"],
      ["other", false, "tool-server"],
    ],
  );
  assert.deepEqual(rows[1].matches[0].incoming, [position(3, 1)]);
  const labelsOnly = proposal(items, additions, offerDistinctBeltUpdate);
  assert.deepEqual(
    updateConflictOriginalLocations(labelsOnly, partial).map(
      (row) => !!row.ambiguous,
    ),
    [true, false, true, true, true],
  );
});

test("a missing inner conflict leaves its recorded row unresolved without shifting the outer pair", () => {
  const items = [
    skill("guide"),
    server("guide", [tool("read")]),
    skill("other"),
    server("other", [tool("run")]),
  ];
  const additions = [
    skill("guide", "alpha", "b"),
    skill("other", "alpha", "b"),
    server("other", [], "2.0.0"),
    server("guide", [], "2.0.0"),
    skill("guide", "alpha", "c"),
    skill("extra"),
  ];
  const offer = locatedProposal(items, additions);
  assert.deepEqual(offer.conflicts, ["guide", "other", "other", "guide"]);
  const positions = (partial) =>
    updateConflictOriginalLocations(offer, partial).map(resolvedItemPositions);
  assert.deepEqual(positions(additions.filter((_, index) => index !== 1)), [
    [1, 1, 4],
    [3],
    [4, 2],
    [2, 3],
  ]);
  assert.deepEqual(positions(additions.slice(2)), [
    [1, 3],
    [3],
    [4, 1],
    [2, 2],
  ]);
  const labelsOnly = proposal(items, additions, offerDistinctBeltUpdate);
  assert.ok(
    updateConflictOriginalLocations(labelsOnly, additions.slice(2)).every(
      (row) => row.ambiguous,
    ),
  );
});

test("a partial outer pair cannot occupy a row between the two inner conflicts", () => {
  const items = [
    skill("guide"),
    server("guide", [tool("read")]),
    skill("other"),
    server("other", [tool("run")]),
  ];
  const additions = [
    skill("guide", "alpha", "b"),
    skill("other", "alpha", "b"),
    server("other", [], "2.0.0"),
    server("guide", [], "2.0.0"),
    skill("other", "alpha", "c"),
    skill("extra"),
  ];
  const located = locatedProposal(items, additions);
  const offer = proposal(items, additions, offerDistinctBeltUpdate);
  assert.deepEqual(offer.conflicts, ["guide", "other", "other", "guide"]);
  const originals = (row) =>
    row.matches.map((match) => match.original.itemPosition);
  assert.deepEqual(
    updateConflictOriginalLocations(located, additions).map(originals),
    [[1], [3], [4], [2]],
  );
  for (const omitted of [0, 3]) {
    const partial = additions.filter((_, index) => index !== omitted);
    const rows = updateConflictOriginalLocations(located, partial);
    assert.deepEqual(rows.map(originals), [[1], [3], [4], [2]]);
    assert.deepEqual(rows[omitted].matches[0].incoming, []);
  }

  const partial = additions.slice(2);
  const rows = updateConflictOriginalLocations(offer, partial);
  assert.deepEqual(rows.map(originals), [
    [1, 2],
    [3, 4],
    [3, 4],
    [1, 2],
  ]);
  assert.ok(rows.every((row) => row.ambiguous));
  const html = renderPage(updateConflictOriginalLocationsView(offer, partial));
  assert.equal(html.match(/Possible originals/g)?.length, 4);
});

test("partial pairs must fit together in offer order without affecting a later pair", () => {
  const items = ["outer", "middle", "inner", "later"].flatMap((name) => [
    skill(name),
    server(name, [tool("read")]),
  ]);
  const additions = [
    skill("outer", "alpha", "b"),
    skill("middle", "alpha", "b"),
    skill("inner", "alpha", "b"),
    server("inner", [], "2.0.0"),
    skill("inner", "alpha", "c"),
    server("middle", [], "2.0.0"),
    server("outer", [], "2.0.0"),
    skill("middle", "alpha", "c"),
    skill("later", "alpha", "b"),
    server("later", [], "2.0.0"),
    skill("extra"),
  ];
  const offer = locatedProposal(items, additions);
  // After both inner rows, middle must precede outer. Omitting its server
  // leaves the second middle skill conflict after outer instead.
  const partial = additions.filter((_, index) => index >= 3 && index !== 5);
  const rows = updateConflictOriginalLocations(offer, partial);
  assert.deepEqual(
    rows.map(({ label, matches }) => [
      label,
      ...matches.map((match) => match.original.itemPosition),
    ]),
    [
      ["outer", 1],
      ["middle", 3],
      ["inner", 5],
      ["inner", 6],
      ["middle", 4],
      ["outer", 2],
      ["later", 7],
      ["later", 8],
    ],
  );
  const labelsOnly = proposal(items, additions, offerDistinctBeltUpdate);
  assert.ok(
    updateConflictOriginalLocations(labelsOnly, partial).every(
      (row) => row.ambiguous,
    ),
  );
});

test("a confirmed skill rules out its namesakes when the server addition is missing", () => {
  const items = [
    skill("guide"),
    skill("guide", "beta"),
    server("guide", [tool("read")]),
  ];
  const changed = skill("guide", "alpha", "b");
  const origin = server("guide", [], "2.0.0");
  const extra = skill("extra");
  const offer = proposal(
    items,
    [changed, origin, extra],
    offerDistinctBeltUpdate,
  );
  assert.deepEqual(offer.conflicts, ["guide", "guide"]);
  const partial = [changed, extra];
  const rows = updateConflictOriginalLocations(offer, partial);
  for (const row of rows) {
    assert.equal(row.ambiguous, true);
    assert.deepEqual(
      row.matches.map(({ original, incoming }) => [original, incoming]),
      [
        [position(1), [position(1)]],
        [position(3), []],
      ],
    );
  }
  const html = renderPage(updateConflictOriginalLocationsView(offer, partial));
  assert.equal(html.match(/Possible originals/g)?.length, 2);
  assert.doesNotMatch(html, /Original item 2|beta/);
  assert.match(html, /Original item 3.*Addition position unresolved/s);

  // Without the skill addition either repository remains possible.
  for (const row of updateConflictOriginalLocations(offer, [origin, extra])) {
    assert.deepEqual(
      row.matches.map((match) => match.original),
      [position(1), position(2), position(3)],
    );
  }
});

test("warns when supplied additions cannot distinguish repeated conflict rows", () => {
  const items = [skill("guide"), server("guide", [tool("read")])];
  const additions = [
    server("guide", [], "2.0.0"),
    skill("guide", "alpha", "b"),
    skill("extra"),
  ];
  const offer = proposal(items, additions, offerDistinctBeltUpdate);
  for (const partial of [[], additions.slice(0, 1), additions.slice(1)]) {
    const rows = updateConflictOriginalLocations(offer, partial);
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.ambiguous, true);
      assert.deepEqual(
        row.matches.map((match) => match.original),
        [position(1), position(2)],
      );
    }
    const html = renderPage(
      updateConflictOriginalLocationsView(offer, partial),
    );
    assert.equal(html.match(/Possible originals/g)?.length, 2);
    assert.match(html, /Addition position unresolved/);
  }
});

test("positions follow both source lists and nested tool order, rows follow the offer", () => {
  const items = [skill("guide"), server("site", [tool("a"), tool("b")])];
  const additions = [
    server("site", [tool("b", "c"), tool("new")]),
    skill("guide", "alpha", "d"),
  ];
  const offer = proposal(items, additions);
  function positions() {
    return updateConflictOriginalLocations(offer, additions).map(
      ({ label, matches }) => [
        label,
        matches[0].original,
        ...matches[0].incoming,
      ],
    );
  }
  assert.deepEqual(positions(), [
    ["site/b", position(2, 2), position(1, 1)],
    ["guide", position(1), position(2)],
  ]);
  items[1].tools.reverse();
  items.reverse();
  offer.entry.text = JSON.stringify({ ...JSON.parse(offer.entry.text), items });
  additions[0].tools.reverse();
  additions.reverse();
  assert.deepEqual(positions(), [
    ["site/b", position(1, 1), position(2, 2)],
    ["guide", position(2), position(1)],
  ]);
});

test("changed origins can identify a server without an original tool position", () => {
  const additions = [
    server("site", [tool("new"), tool("read")], "2.0.0"),
    server("site", [], "2.0.0"),
    skill("extra"),
  ];
  const offer = proposal([server("site", [tool("read")])], additions);
  const rows = updateConflictOriginalLocations(offer, additions);
  assert.deepEqual(
    rows.map(({ label, matches: [match] }) => [
      label,
      match.kind,
      match.original,
      ...match.incoming,
    ]),
    [
      ["site/new", "tool", position(1), position(1, 1)],
      ["site/read", "tool", position(1, 1), position(1, 2)],
      ["site", "tool-server", position(1), position(2)],
    ],
  );
  assert.match(
    renderPage(updateConflictOriginalLocationsView(offer, additions)),
    /Original item 1, tool position unresolved/,
  );
});

test("marks missing positions without borrowing merged item numbers or inventing candidates", () => {
  const additions = [
    skill("new"),
    skill("new", "alpha", "c"),
    skill("guide", "alpha", "d"),
  ];
  const offer = proposal([skill("guide")], additions);
  const [newRow, oldRow] = updateConflictOriginalLocations(
    offer,
    additions.slice(0, 2),
  );
  assert.deepEqual(newRow.matches[0].original, position(null));
  assert.deepEqual(newRow.matches[0].incoming, [position(2)]);
  assert.deepEqual(oldRow.matches[0].original, position(1));
  assert.deepEqual(oldRow.matches[0].incoming, []);
  const html = renderPage(
    updateConflictOriginalLocationsView(offer, additions.slice(0, 2)),
  );
  assert.match(html, /Original item position unresolved.*Addition 2/s);
  assert.match(html, /Original item 1.*Addition position unresolved/s);

  offer.entry.text = "unreadable";
  offer.conflicts.push("unknown & missing");
  const missing = renderPage(
    updateConflictOriginalLocationsView(offer, additions),
  );
  assert.doesNotMatch(missing, /Original item \d/);
  assert.match(
    missing,
    /guide.*Original item position unresolved.*Addition 3/s,
  );
  assert.match(
    missing,
    /unknown &amp; missing.*Original item position unresolved.*Addition position unresolved/s,
  );
});

test("clean gains produce no conflict section, even if supplied other candidates", () => {
  const additions = [skill("extra")];
  const offer = proposal([skill("guide")], additions);
  assert.deepEqual(updateConflictOriginalLocations(offer, additions), []);
  const view = updateConflictOriginalLocationsView(offer, [
    ...additions,
    skill("guide", "alpha", "c"),
  ]);
  assert.deepEqual(view.body, []);
  assert.equal(view.announcement, null);
});

test("identifies possible originals when a plain label lacks candidate evidence", () => {
  const offer = proposal(
    [skill("guide"), skill("guide", "beta")],
    [skill("guide", "beta", "b"), skill("extra")],
  );
  const [row] = updateConflictOriginalLocations(offer, [], "plain");
  assert.equal(row.ambiguous, true);
  assert.deepEqual(updateConflictOriginalLocations(offer, []), [row]);
  assert.deepEqual(
    row.matches.map((match) => match.original),
    [position(1), position(2)],
  );
  const html = renderPage(
    updateConflictOriginalLocationsView(offer, [], "plain"),
  );
  assert.match(html, /Possible originals.*Original item 1.*Original item 2/s);
  assert.equal(html.match(/Addition position unresolved/g)?.length, 2);
});

test("only a saved belt allows positions from an addressless server", () => {
  const local = { kind: "tool", server: "local", tools: [tool("read")] };
  const additions = [{ ...local, tools: [tool("read", "c"), tool("new")] }];
  const offer = proposal([local], additions);
  assert.deepEqual(
    updateConflictOriginalLocations(offer, additions)[0].matches[0].original,
    position(1, 1),
  );
  offer.entry.origin = "imported";
  const html = renderPage(
    updateConflictOriginalLocationsView(offer, additions),
  );
  assert.match(
    html,
    /Original item position unresolved, tool position unresolved.*Addition 1, tool 1/s,
  );
});
