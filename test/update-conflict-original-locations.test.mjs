import assert from "node:assert/strict";
import test from "node:test";
import { offerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { offerDistinctBeltUpdate } from "../packages/core/src/distinct-belt-update-offer.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { updateBeltView } from "../packages/picker/src/update-belt-screen.ts";
import {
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
  const [row] = updateConflictOriginalLocations(plain, additions);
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
    updateConflictOriginalLocationsView(plain, additions),
  );
  assert.match(html, /alpha\/skills\/guide.*Original item 1.*Addition 3/s);
  assert.match(
    html,
    /beta\/skills\/guide.*Original item 2.*Addition 1.*Addition 4/s,
  );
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
  const distinct = proposal(items, additions, offerDistinctBeltUpdate);
  assert.deepEqual(updateConflictOriginalLocations(distinct, additions), [
    { label: "guide", matches: [serverMatch] },
    { label: "guide", matches: [skillMatch] },
  ]);
  const plain = proposal(items, additions);
  assert.deepEqual(updateConflictOriginalLocations(plain, additions), [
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
  assert.deepEqual(updateConflictOriginalLocations(plain, additions), [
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
  const [row] = updateConflictOriginalLocations(plain, [gain]);
  assert.deepEqual(
    row.matches.map((match) => match.original),
    [position(1), position(2), position(null)],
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
  const offer = proposal(items, additions, offerDistinctBeltUpdate);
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
  const offer = proposal(items, additions, offerDistinctBeltUpdate);
  assert.deepEqual(
    updateConflictOriginalLocations(offer, additions).map(
      (row) => row.matches[0].kind,
    ),
    ["skill", "tool", "tool-server"],
  );

  const partial = additions.slice(1);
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
});

test("only warns for namesakes whose order contradicts an earlier row", () => {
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
  const offer = proposal(items, additions, offerDistinctBeltUpdate);
  const partial = additions.filter((_, index) => index !== 1);
  const rows = updateConflictOriginalLocations(offer, partial);
  assert.deepEqual(
    rows.map(({ label, ambiguous, matches }) => [
      label,
      ambiguous ?? false,
      ...matches.map((match) => match.kind),
    ]),
    [
      ["guide", true, "skill", "tool-server"],
      ["guide/read", false, "tool"],
      ["guide", true, "skill", "tool-server"],
      ["other", false, "skill"],
      ["other", false, "tool-server"],
    ],
  );
});

test("a partially matched pair still constrains the surrounding conflicts", () => {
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
  const offer = proposal(items, additions, offerDistinctBeltUpdate);
  assert.deepEqual(offer.conflicts, ["guide", "other", "other", "guide"]);
  // Either "other" row fits between the guide conflicts with only one omission.
  const consistent = additions.filter((_, index) => index !== 1);
  const warnings = (partial) =>
    updateConflictOriginalLocations(offer, partial).map(
      (row) => row.ambiguous ?? false,
    );
  assert.deepEqual(warnings(consistent), [false, true, true, false]);
  assert.deepEqual(warnings(additions.slice(2)), [true, true, true, true]);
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
  const offer = proposal(items, additions, offerDistinctBeltUpdate);
  assert.deepEqual(offer.conflicts, ["guide", "other", "other", "guide"]);
  const originals = (row) =>
    row.matches.map((match) => match.original.itemPosition);
  assert.deepEqual(
    updateConflictOriginalLocations(offer, additions).map(originals),
    [[1], [3], [4], [2]],
  );
  // The one remaining guide can fit before or after the two other rows.
  for (const omitted of [0, 3]) {
    const partial = additions.filter((_, index) => index !== omitted);
    const rows = updateConflictOriginalLocations(offer, partial);
    assert.deepEqual(rows.map(originals), [[1, 2], [3], [4], [1, 2]]);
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
  const offer = proposal(items, additions, offerDistinctBeltUpdate);
  // After both inner rows, middle must precede outer. Omitting its server
  // leaves the second middle skill conflict after outer instead.
  const partial = additions.filter((_, index) => index >= 3 && index !== 5);
  const rows = updateConflictOriginalLocations(offer, partial);
  assert.deepEqual(
    rows.map((row) => [row.label, row.ambiguous ?? false]),
    [
      ["outer", true],
      ["middle", true],
      ["inner", true],
      ["inner", true],
      ["middle", true],
      ["outer", true],
      ["later", false],
      ["later", false],
    ],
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
  const [row] = updateConflictOriginalLocations(offer, []);
  assert.deepEqual(
    row.matches.map((match) => match.original),
    [position(1), position(2)],
  );
  const html = renderPage(updateConflictOriginalLocationsView(offer, []));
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
