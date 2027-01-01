import assert from "node:assert/strict";
import test from "node:test";
import { approvalChoices } from "../packages/picker/src/approval-choices.ts";
import {
  compareInvalidatedChoiceRecaps,
  invalidatedChoicesRecapSection,
  invalidatedChoicesRecapView,
} from "../packages/picker/src/choice-recap-invalidated-selections.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

function sectionHtml(html, heading) {
  const index = html.indexOf(heading);
  assert.notEqual(index, -1, `Expected heading "${heading}" in rendered HTML`);
  const sectionStart = html.lastIndexOf("<section", index);
  assert.notEqual(
    sectionStart,
    -1,
    `Expected opening section before "${heading}"`,
  );
  let depth = 0;
  let pos = sectionStart;
  while (pos < html.length) {
    const nextOpen = html.indexOf("<section", pos);
    const nextClose = html.indexOf("</section>", pos);
    if (nextClose === -1) break;
    if (nextOpen !== -1 && nextOpen < nextClose) {
      depth += 1;
      pos = nextOpen + "<section".length;
    } else {
      depth -= 1;
      pos = nextClose + "</section>".length;
      if (depth === 0) {
        return html.slice(sectionStart, pos);
      }
    }
  }
  assert.fail(`Expected matching closing section for "${heading}"`);
}

test("separates a provider and source with identical names by explicit ID and scope", () => {
  const previous = [
    {
      scope: "provider",
      subjectId: "provider:acme",
      subjectName: "Acme",
      setting: "one-time",
    },
    {
      scope: "source",
      subjectId: "source:acme",
      subjectName: "Acme",
      setting: "one-time-plus-updates",
    },
  ];
  const current = [
    {
      scope: "source",
      subjectId: "source:acme",
      subjectName: "Acme",
      setting: "one-time-plus-updates",
    },
    {
      scope: "provider",
      subjectId: "provider:acme",
      subjectName: "Acme",
      setting: null,
    },
  ];

  const comparison = compareInvalidatedChoiceRecaps(previous, current);
  assert.equal(comparison.unchanged.length, 1);
  assert.equal(comparison.unchanged[0].scope, "source");
  assert.equal(comparison.unchanged[0].subjectId, "source:acme");
  assert.equal(comparison.newlyUnanswered.length, 1);
  assert.equal(comparison.newlyUnanswered[0].scope, "provider");
  assert.equal(comparison.newlyUnanswered[0].subjectId, "provider:acme");
  assert.equal(comparison.newlyUnanswered[0].displayedSetting, null);
  assert.equal(comparison.removed.length, 0);
  assert.equal(comparison.unavailable.length, 0);

  const html = renderNodes([invalidatedChoicesRecapSection(comparison)]);
  const unchanged = sectionHtml(html, "Unchanged proposals");
  const unanswered = sectionHtml(html, "Newly unanswered choices");
  assert.match(unchanged, /Source: Acme \(source:acme\)/);
  assert.match(unchanged, /One time plus updates\./);
  assert.match(
    unanswered,
    /previous Source entry shares .*review ID, scope, and subject ID/,
  );
  assert.match(unanswered, /Provider: Acme \(provider:acme\)/);
  assert.match(unanswered, /No choice yet\. This entry is unanswered\./);
});

test("removing the only unanswered belt leaves no pending choice", () => {
  const previous = [
    {
      reviewId: "r1",
      scope: "belt",
      subjectId: "launch",
      subjectName: "Launch",
    },
  ];
  const comparison = compareInvalidatedChoiceRecaps(previous, []);
  assert.equal(comparison.needsReconsiderationCount, 0);
  assert.equal(comparison.removed.length, 1);

  const view = invalidatedChoicesRecapView(previous, []);
  assert.equal(
    view.announcement,
    "No approval choices need reconsideration. 1 subject was removed from the review.",
  );
  const html = renderNodes(view.body);
  assert.doesNotMatch(
    html,
    /Choices that need reconsideration|These subjects need an answer/,
  );
  const removed = sectionHtml(html, "Removed choices");
  assert.match(removed, /Belt: Launch \(launch\), review ID r1/);
  assert.match(removed, /No choice yet/);
});

test("removed answers and notes identify the scope even with a shared custom label", () => {
  const acme = {
    subjectId: "acme",
    subjectName: "Acme",
    scopeLabel: "Publisher",
  };
  const previous = [
    { ...acme, scope: "source", setting: "one-time-plus-updates" },
    { ...acme, scope: "provider" },
  ];
  const view = invalidatedChoicesRecapView(previous, []);
  assert.equal(
    view.announcement,
    "No approval choices need reconsideration. 2 subjects were removed from the review.",
  );
  const removed = sectionHtml(renderNodes(view.body), "Removed choices");
  for (const [scope, answer] of [
    ["Source", "One time plus updates."],
    ["Provider", "No choice yet. This entry is unanswered."],
  ]) {
    const label = `${scope} (Publisher): Acme (acme), no review ID`;
    assert.ok(removed.includes(`<strong>${label}</strong><p>${answer}`), label);
    assert.ok(
      removed.includes(
        `<li>${label} — This ${scope.toLowerCase()} is no longer`,
      ),
      label,
    );
  }
});

test("never carries a former belt choice onto an individual skill with the same label and ID", () => {
  const previous = [
    {
      scope: "belt",
      subjectId: "launch",
      subjectName: "Launch",
      setting: "never-ask",
    },
  ];
  const current = [
    {
      scope: "skill",
      subjectId: "launch",
      subjectName: "Launch",
    },
  ];

  const comparison = compareInvalidatedChoiceRecaps(previous, current);
  assert.equal(comparison.removed.length, 1);
  assert.equal(comparison.removed[0].scope, "belt");
  assert.equal(comparison.needsReconsiderationCount, 1);
  assert.equal(comparison.newlyUnanswered.length, 1);
  assert.equal(comparison.newlyUnanswered[0].scope, "skill");
  assert.equal(comparison.newlyUnanswered[0].displayedSetting, null);
  assert.equal(comparison.newlyUnanswered[0].neverAskAvailable, false);
  assert.equal(comparison.newlyUnanswered[0].neverAskPreselected, false);
  assert.equal(comparison.unchanged.length, 0);

  const view = invalidatedChoicesRecapView(previous, current);
  assert.match(view.announcement, /^1 approval choice needs reconsideration\./);
  assert.match(view.announcement, /1 subject was removed from the review\./);
  const html = renderNodes(view.body);
  const unanswered = sectionHtml(html, "Newly unanswered choices");
  const removed = sectionHtml(html, "Removed choices");

  assert.match(unanswered, /Skill: Launch \(launch\)/);
  assert.match(unanswered, /No choice yet\. This entry is unanswered\./);
  assert.match(
    unanswered,
    /former belt choice does not carry over to an individual skill/,
  );
  assert.doesNotMatch(unanswered, /downloads and loads new items/);
  assert.match(removed, /Belt: Launch \(launch\)/);
  assert.match(removed, /not applied to an individual skill/);
});

test("removed stale choices stay visible without asking for action on them", () => {
  const previous = [
    {
      scope: "skill",
      subjectId: "old",
      subjectName: "Old",
      setting: "never-ask",
    },
    {
      scope: "belt",
      subjectId: "past",
      subjectName: "Past",
      setting: "legacy",
    },
  ];
  const current = [
    { scope: "skill", subjectId: "new", subjectName: "New" },
    {
      scope: "belt",
      subjectId: "active",
      subjectName: "Active",
      setting: "legacy",
    },
  ];
  const view = invalidatedChoicesRecapView(previous, current);
  const html = renderNodes(view.body);
  const removed = sectionHtml(html, "Removed choices");
  assert.match(removed, /Never ask is unavailable for an individual skill/);
  assert.match(removed, /Unavailable choice: legacy\./);
  assert.doesNotMatch(removed, /Review this entry before continuing/);
  assert.match(
    sectionHtml(html, "Unavailable choices"),
    /Review this entry before continuing/,
  );
  assert.match(view.announcement, /^2 approval choices need reconsideration\./);
  assert.match(view.announcement, /2 subjects were removed from the review\./);
});

test("groups stale values and unavailable skill choices separately from unchanged proposals", () => {
  const previous = [
    {
      scope: "skill",
      subjectId: "skills/check/SKILL.md",
      subjectName: "Check",
      setting: "one-time",
    },
    {
      scope: "belt",
      subjectId: "belt:old",
      subjectName: "Old belt",
      setting: "legacy-allow",
    },
    {
      scope: "organization",
      subjectId: "org:kept",
      subjectName: "Kept org",
      setting: "one-time",
    },
  ];
  const current = [
    {
      scope: "skill",
      subjectId: "skills/check/SKILL.md",
      subjectName: "Check",
      setting: "never-ask",
    },
    {
      scope: "belt",
      subjectId: "belt:old",
      subjectName: "Old belt",
      setting: "legacy-allow",
    },
    {
      scope: "organization",
      subjectId: "org:kept",
      subjectName: "Kept org",
      setting: "one-time",
    },
  ];

  const comparison = compareInvalidatedChoiceRecaps(previous, current);
  assert.equal(comparison.unavailable.length, 2);
  assert.equal(comparison.unchanged.length, 1);
  assert.equal(comparison.unchanged[0].subjectId, "org:kept");
  assert.equal(comparison.needsReconsiderationCount, 2);

  const html = renderNodes([invalidatedChoicesRecapSection(comparison)]);
  const unavailable = sectionHtml(html, "Unavailable choices");
  const unchanged = sectionHtml(html, "Unchanged proposals");

  assert.match(
    unavailable,
    /Never ask is unavailable for an individual skill\. Review this entry before continuing\./,
  );
  assert.match(
    unavailable,
    /Unavailable choice: legacy-allow\. Review this entry before continuing\./,
  );
  assert.match(unchanged, /Organization: Kept org \(org:kept\)/);
  assert.doesNotMatch(unchanged, /legacy-allow/);
  assert.doesNotMatch(unchanged, /skills\/check\/SKILL\.md/);
});

for (const origin of ["new", "matched", "removed"]) {
  test(`${origin} recap entries distinguish stale settings with Unicode and whitespace escapes`, () => {
    for (const [setting, displayed] of [
      ["old\ud83d", "old%uD83D"],
      ["cafe\u0301", "cafe%CC%81"],
      ["never-ask\u034f", "never-ask%CD%8F"],
      ["one-time\ufe0f", "one-time%EF%B8%8F"],
      ["never-ask\n", "never-ask%0A"],
      ["never-ask%0A", "never-ask%250A"],
      [" one-time  ", "%20one-time%20%20"],
      ["one-\t\u0000time", "one-%09%00time"],
      ["never-ask\u00a0\u200b", "never-ask%C2%A0%E2%80%8B"],
    ]) {
      const entry = {
        scope: "belt",
        subjectId: "launch",
        subjectName: "Launch",
        setting,
      };
      const removed = origin === "removed";
      const comparison = compareInvalidatedChoiceRecaps(
        origin === "new" ? [] : [entry],
        removed ? [] : [entry],
      );
      const [item] = removed ? comparison.removed : comparison.unavailable;
      assert.equal(item.previousSetting, origin === "new" ? null : setting);
      assert.equal(item.currentSetting, removed ? null : setting);
      assert.equal(item.displayedSetting, displayed);

      const html = sectionHtml(
        renderNodes([invalidatedChoicesRecapSection(comparison)]),
        removed ? "Removed choices" : "Unavailable choices",
      );
      assert.ok(html.includes(`<p>Unavailable choice: ${displayed}.`));
      if (!removed) {
        assert.ok(item.reason.includes(`"${displayed}"`));
        assert.ok(html.includes(`&quot;${displayed}&quot;`));
      }
    }
  });
}

test("omitted and null settings both leave a previously answered belt unanswered", () => {
  const belt = {
    reviewId: "r1",
    scope: "belt",
    subjectId: "launch",
    subjectName: "Launch",
  };
  const previous = [{ ...belt, setting: "never-ask" }];
  for (const current of [[belt], [{ ...belt, setting: null }]]) {
    const comparison = compareInvalidatedChoiceRecaps(previous, current);
    assert.equal(comparison.needsReconsiderationCount, 1);
    assert.equal(comparison.unchanged.length, 0);
    assert.equal(comparison.newlyUnanswered.length, 1);
    const [choice] = comparison.newlyUnanswered;
    assert.equal(choice.previousSetting, "never-ask");
    assert.equal(choice.currentSetting, null);
    assert.equal(choice.displayedSetting, null);

    const view = invalidatedChoicesRecapView(previous, current);
    assert.match(view.announcement, /1 approval choice needs reconsideration/);
    const html = renderNodes(view.body);
    const unanswered = sectionHtml(html, "Newly unanswered choices");
    assert.match(unanswered, /No choice yet\. This entry is unanswered\./);
    assert.match(unanswered, /Choose again/);
    assert.doesNotMatch(sectionHtml(html, "Unchanged proposals"), /Launch/);
  }
});

test("newly added belt is unanswered with no default Never ask and shows download explanation", () => {
  const beltNeverAsk = approvalChoices("belt").find(
    (choice) => choice.setting === "never-ask",
  );
  assert.ok(beltNeverAsk);

  const view = invalidatedChoicesRecapView(
    [],
    [
      {
        scope: "belt",
        subjectId: "belt:new-release",
        subjectName: "New release",
      },
    ],
  );
  const html = renderNodes(view.body);
  const unanswered = sectionHtml(html, "Newly unanswered choices");

  assert.match(unanswered, /Belt: New release \(belt:new-release\)/);
  assert.match(unanswered, /No choice yet\. This entry is unanswered\./);
  assert.match(unanswered, /Never ask is never selected by default/);
  assert.ok(
    unanswered.includes(beltNeverAsk.sentence),
    "Expected existing belt Never ask download sentence",
  );
  assert.doesNotMatch(html, /checked/);
  assert.doesNotMatch(html, /<input\b/);
  assert.doesNotMatch(html, /<form\b/);
  assert.match(
    view.announcement ?? "",
    /1 approval choice needs reconsideration/,
  );
});

test("enforces read-only contract and matches optional reviewId explicitly", () => {
  const previous = [
    {
      reviewId: "review-1",
      scope: "belt",
      subjectId: "belt:alpha",
      subjectName: "Alpha",
      setting: "one-time",
    },
  ];
  const current = [
    {
      reviewId: "review-2",
      scope: "belt",
      subjectId: "belt:alpha",
      subjectName: "Alpha",
      setting: null,
    },
  ];

  const comparison = compareInvalidatedChoiceRecaps(previous, current);
  assert.equal(comparison.readOnly, true);
  assert.equal(comparison.neverAskPreselected, false);
  assert.equal(comparison.persistsChoices, false);
  assert.equal(comparison.changesPermissions, false);
  assert.equal(comparison.removed.length, 1);
  assert.equal(comparison.newlyUnanswered.length, 1);
  assert.equal(comparison.unchanged.length, 0);

  const html = renderNodes(invalidatedChoicesRecapView(previous, current).body);
  assert.match(html, /review ID, scope, and subject ID/);
  const unanswered = sectionHtml(html, "Newly unanswered choices");
  const removed = sectionHtml(html, "Removed choices");
  for (const [group, reviewId, otherId] of [
    [unanswered, "review-2", "review-1"],
    [removed, "review-1", "review-2"],
  ]) {
    const label = `Belt: Alpha (belt:alpha), review ID ${reviewId}`;
    assert.ok(group.includes(`<strong>${label}</strong>`));
    assert.ok(group.includes(`<li>${label} — `));
    assert.ok(!group.includes(otherId));
  }
});

test("a belt name cannot stand in for a missing review ID in rows or notes", () => {
  const belts = [
    {
      scope: "belt",
      subjectName: "Launch",
      subjectId: "launch",
      reviewId: "(r1)",
      setting: "never-ask",
    },
    {
      scope: "belt",
      subjectName: "Launch (launch), review ID",
      subjectId: "r1",
      setting: "one-time",
    },
  ];
  const unchanged = sectionHtml(
    renderNodes(invalidatedChoicesRecapView(belts, belts).body),
    "Unchanged proposals",
  );
  for (const [label, answer] of [
    ["Belt: Launch (launch), review ID (r1)", "Never ask"],
    ["Belt: Launch (launch), review ID (r1), no review ID", "One time"],
  ]) {
    assert.ok(
      unchanged.includes(`<strong>${label}</strong><p>${answer}.`),
      label,
    );
    assert.ok(unchanged.includes(`<li>${label} — `), label);
  }
});

for (const field of ["reviewId", "subjectId"]) {
  test(`recap rows and notes distinguish exact ${field} values through UTF-8 and NFC`, () => {
    const belt = {
      reviewId: "r1",
      scope: "belt",
      subjectId: "launch",
      subjectName: "Launch",
    };
    const id = belt[field];
    const cases = [
      [id, id, "never-ask", "Never ask"],
      ["r\ud83d", "r%uD83D", "never-ask", "Never ask"],
      ["r\ud83c", "r%uD83C", "one-time", "One time"],
      ["r%uD83D", "r%25uD83D", "one-time", "One time"],
      ["r\ude80", "r%uDE80", "one-time", "One time"],
      ["r🚀", "r🚀", "never-ask", "Never ask"],
      ["café", "café", "never-ask", "Never ask"],
      ["cafe\u0301", "cafe%CC%81", "one-time", "One time"],
      ["cafe%CC%81", "cafe%25CC%2581", "never-ask", "Never ask"],
      ["\u212a", "%E2%84%AA", "one-time", "One time"],
      ["K", "K", "never-ask", "Never ask"],
      [id + "\u034f", id + "%CD%8F", "one-time", "One time"],
      [id + "%CD%8F", id + "%25CD%258F", "never-ask", "Never ask"],
      [id + "\u3164", id + "%E3%85%A4", "one-time", "One time"],
      [id + " ", id + "%20", "one-time", "One time"],
      [id + "%20", id + "%2520", "never-ask", "Never ask"],
      [" " + id + "  x", "%20" + id + "%20%20x", "one-time", "One time"],
      [id + "\t\n\u00a0", id + "%09%0A%C2%A0", "one-time", "One time"],
    ];
    const entries = cases.map(([value, , setting]) => ({
      ...belt,
      [field]: value,
      setting,
    }));
    const comparison = compareInvalidatedChoiceRecaps(entries, entries);
    const page = renderPage(invalidatedChoicesRecapView(entries, entries));
    const html = sectionHtml(
      Buffer.from(page, "utf8").toString("utf8").normalize("NFC"),
      "Unchanged proposals",
    );
    for (const [index, [value, escaped, , choice]] of cases.entries()) {
      const { subjectId, reviewId } = { ...belt, [field]: escaped };
      const label = `Belt: Launch (${subjectId}), review ID ${reviewId}`;
      assert.ok(html.includes(`<strong>${label}</strong><p>${choice}.`), label);
      assert.ok(html.includes(`<li>${label} — `), label);
      assert.equal(comparison.unchanged[index][field], value);
    }
  });
}

test("cross-scope notes compare exact subject IDs when names differ", () => {
  const belt = { scope: "belt", subjectId: "launch", subjectName: "Launch" };
  const skill = { scope: "skill", subjectId: "launch ", subjectName: "Deploy" };
  const comparison = compareInvalidatedChoiceRecaps([belt], [skill]);
  assert.equal(comparison.newlyUnanswered[0].sharedIdentityNote, null);
  assert.equal(comparison.removed[0].sharedIdentityNote, null);
});

test("each recap group has a distinct heading when only the review ID changes", () => {
  const belt = {
    scope: "belt",
    subjectId: "launch",
    subjectName: "Launch",
    setting: "never-ask",
  };
  const view = invalidatedChoicesRecapView(
    [{ ...belt, reviewId: "r1" }],
    [{ ...belt, reviewId: "r2" }],
  );
  const html = renderNodes(view.body);
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(new Set(ids).size, ids.length);
  assert.match(sectionHtml(html, "Newly unanswered choices"), /review ID r2/);
  assert.match(sectionHtml(html, "Removed choices"), /review ID r1/);
  assert.doesNotMatch(sectionHtml(html, "Unchanged proposals"), /Launch/);
});

test("duplicate errors preserve visible escapes for the exact subject ID", () => {
  const belt = {
    scope: "belt",
    subjectId: "launch \t\u034fcafe\u0301\ud83d",
    subjectName: "Launch",
  };
  assert.throws(
    () => compareInvalidatedChoiceRecaps([], [belt, belt]),
    /Duplicate current recap subject: belt:launch%20%09%CD%8Fcafe%CC%81%uD83D$/,
  );
});

test("rejects duplicate entries and invalid input shapes", () => {
  const dup = {
    scope: "belt",
    subjectId: "belt:dup",
    subjectName: "Dup",
    setting: "one-time",
  };
  assert.throws(
    () => compareInvalidatedChoiceRecaps([dup, dup], []),
    TypeError,
  );
  assert.throws(
    () => compareInvalidatedChoiceRecaps([], [dup, dup]),
    TypeError,
  );
  assert.throws(
    () =>
      compareInvalidatedChoiceRecaps(
        [
          {
            scope: "invalid",
            subjectId: "x",
            subjectName: "X",
            setting: null,
          },
        ],
        [],
      ),
    TypeError,
  );
  assert.throws(
    () =>
      compareInvalidatedChoiceRecaps(
        [{ scope: "belt", subjectId: " ", subjectName: "X", setting: null }],
        [],
      ),
    TypeError,
  );
  assert.throws(() => invalidatedChoicesRecapSection(null), TypeError);
});
