import assert from "node:assert/strict";
import test from "node:test";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { pinnedSkillContextUsage } from "../packages/core/src/pinned-skill-usage.ts";

function toUnpinned(event) {
  if (event.kind === "skill") {
    const { skillId: _skillId, ...rest } = event;
    return rest;
  }
  return { ...event };
}

function replaySeparatelyById(events) {
  const byKey = new Map();
  const order = [];

  for (const event of events) {
    const key =
      event.kind === "skill"
        ? JSON.stringify(["skill", event.skillId])
        : JSON.stringify(["tool", event.serverId, event.name]);
    let group = byKey.get(key);
    if (group === undefined) {
      group = {
        kind: event.kind,
        ...(event.kind === "skill"
          ? { skillId: event.skillId }
          : { serverId: event.serverId }),
        events: [],
        label: event.name,
      };
      byKey.set(key, group);
      order.push(group);
    }
    group.label = event.name;
    group.events.push(toUnpinned(event));
  }

  return order.map((group) => {
    const single = contextUsage({ events: group.events });
    const item = single.items[0];
    if (group.kind === "skill") {
      return { ...item, skillId: group.skillId, name: group.label };
    }
    return { ...item };
  });
}

test("separates identical-label skills across every prefix against per-ID replays", () => {
  const skillA = "github.com/org-a/skills/deploy@1111111";
  const skillB = "github.com/org-b/skills/deploy@2222222";
  const events = [
    {
      kind: "skill",
      skillId: skillA,
      name: "deploy",
      event: "loaded",
      text: "A",
      textMode: "current",
    },
    {
      kind: "skill",
      skillId: skillB,
      name: "deploy",
      event: "loaded",
      text: "B",
      textMode: "current",
    },
    {
      kind: "tool",
      serverId: "deploy-srv",
      name: "deploy",
      event: "loaded",
      codeMode: true,
    },
    {
      kind: "skill",
      skillId: skillA,
      name: "deploy",
      event: "instructions-read",
      text: "12345",
      textMode: "additional",
      part: "guide.md",
      resident: true,
    },
    {
      kind: "skill",
      skillId: skillB,
      name: "deploy",
      event: "instructions-read",
      text: "12345",
      textMode: "additional",
      part: "guide.md",
    },
    {
      kind: "skill",
      skillId: skillA,
      name: "deploy",
      event: "instructions-read",
      text: "12345",
      textMode: "additional",
      part: "guide.md",
    },
    {
      kind: "tool",
      serverId: "deploy-srv",
      name: "deploy",
      event: "definition-shown",
      text: "schema-bytes",
      textMode: "current",
      resident: true,
    },
    {
      kind: "skill",
      skillId: skillB,
      name: "deploy",
      event: "instructions-read",
      text: "extra-b",
      textMode: "additional",
      part: "notes.md",
      resident: true,
    },
    {
      kind: "skill",
      skillId: skillA,
      name: "deploy",
      event: "unloaded",
    },
    {
      kind: "tool",
      serverId: "deploy-srv",
      name: "deploy",
      event: "called",
    },
    {
      kind: "skill",
      skillId: skillA,
      name: "deploy",
      event: "instructions-read",
      text: "9",
      textMode: "additional",
      part: "notes.md",
      resident: false,
    },
    {
      kind: "skill",
      skillId: skillA,
      name: "deploy",
      event: "loaded",
    },
    {
      kind: "skill",
      skillId: skillB,
      name: "deploy",
      event: "unloaded",
    },
    {
      kind: "skill",
      skillId: skillB,
      name: "deploy",
      event: "loaded",
      text: "bb",
      textMode: "current",
    },
  ];

  const snapshot = structuredClone(events);

  for (let len = 0; len <= events.length; len += 1) {
    const prefix = events.slice(0, len);
    const actual = pinnedSkillContextUsage({ events: prefix, trace: true });
    const expectedItems = replaySeparatelyById(prefix);
    const expectedTotal = expectedItems.reduce(
      (sum, item) => sum + item.tokens,
      0,
    );

    assert.equal(actual.basis, "estimated");
    assert.deepEqual(actual.items, expectedItems);
    assert.equal(actual.totalTokens, expectedTotal);
    assert.equal(actual.eventTrace?.length, len);

    for (let pos = 0; pos < len; pos += 1) {
      const trace = actual.eventTrace[pos];
      const source = prefix[pos];
      assert.equal(trace.position, pos);
      assert.equal(trace.kind, source.kind);
      assert.equal(trace.name, source.name);
      assert.equal(trace.event, source.event);
      if (source.kind === "skill") {
        assert.equal(trace.skillId, source.skillId);
      } else {
        assert.equal(trace.serverId, source.serverId);
      }
      assert.equal(trace.tokenDelta, trace.afterTokens - trace.beforeTokens);

      const matchesSource = (item) =>
        source.kind === "skill"
          ? item.kind === "skill" && item.skillId === source.skillId
          : item.kind === "tool" &&
            item.serverId === source.serverId &&
            item.name === source.name;
      const prevForId = replaySeparatelyById(prefix.slice(0, pos)).find(
        matchesSource,
      );
      const nextForId = replaySeparatelyById(prefix.slice(0, pos + 1)).find(
        matchesSource,
      );
      const singleBefore = prevForId === undefined ? 0 : prevForId.tokens;
      const singleAfter = nextForId.tokens;
      assert.equal(trace.beforeTokens, singleBefore);
      assert.equal(trace.afterTokens, singleAfter);
    }
  }

  assert.deepEqual(events, snapshot);

  const final = pinnedSkillContextUsage({ events });
  assert.equal(final.eventTrace, undefined);
  assert.equal(final.items.length, 3);
  const finalA = final.items.find(
    (item) => item.kind === "skill" && item.skillId === skillA,
  );
  const finalB = final.items.find(
    (item) => item.kind === "skill" && item.skillId === skillB,
  );
  const finalTool = final.items.find((item) => item.kind === "tool");

  // skillA: "A" (1) + "12345" (5) + "9" (1) = 7 code points -> ceil(7/4) = 2
  assert.equal(finalA.tokens, 2);
  assert.equal(finalA.loaded, true);
  assert.equal(finalA.resident, false);
  assert.equal("residentTokens" in finalA, false);
  assert.equal(finalA.inContext, true);

  // skillB: replaced by "bb" (2 code points) -> ceil(2/4) = 1
  // residentTokens remains at the marked snapshot: "B" + "12345" + "extra-b" (13 -> ceil(13/4) = 4)
  assert.equal(finalB.tokens, 1);
  assert.equal(finalB.loaded, true);
  assert.equal(finalB.resident, true);
  assert.equal(finalB.residentTokens, 4);
  assert.equal(finalB.inContext, true);

  // tool: "schema-bytes" (12 code points) -> ceil(12/4) = 3
  assert.equal(finalTool.tokens, 3);
  assert.equal(finalTool.definitionInContext, true);
  assert.equal(final.totalTokens, 6);
});

test("sums per-item ceilings rather than pooling characters across folders", () => {
  const result = pinnedSkillContextUsage({
    events: [
      {
        kind: "skill",
        skillId: "folder-a",
        name: "shared",
        event: "loaded",
        text: "a",
        textMode: "current",
      },
      {
        kind: "skill",
        skillId: "folder-b",
        name: "shared",
        event: "loaded",
        text: "b",
        textMode: "current",
      },
      {
        kind: "skill",
        skillId: "folder-c",
        name: "shared",
        event: "loaded",
        text: "c",
        textMode: "current",
      },
    ],
  });

  // 3 items of 1 char each: ceil(1/4) + ceil(1/4) + ceil(1/4) = 3 (not ceil(3/4) = 1)
  assert.deepEqual(
    result.items.map((item) => [item.skillId, item.tokens]),
    [
      ["folder-a", 1],
      ["folder-b", 1],
      ["folder-c", 1],
    ],
  );
  assert.equal(result.totalTokens, 3);
});

test("does not collide when skillId resembles an internal key and preserves trace labels", () => {
  const events = [
    {
      kind: "skill",
      skillId: "__ct_pinned_skill_0",
      name: "alpha",
      event: "loaded",
      text: "1234",
      textMode: "current",
    },
    {
      kind: "skill",
      skillId: "__ct_pinned_skill_1",
      name: "alpha",
      event: "loaded",
      text: "12345678",
      textMode: "current",
    },
    {
      kind: "skill",
      skillId: "__ct_pinned_skill_0",
      name: "alpha-renamed",
      event: "instructions-read",
      text: "xy",
      textMode: "additional",
      part: "extra.md",
    },
  ];

  const result = pinnedSkillContextUsage({ events, trace: true });
  assert.equal(result.items.length, 2);
  assert.equal(result.eventTrace[0].skillId, "__ct_pinned_skill_0");
  assert.equal(result.eventTrace[0].name, "alpha");
  assert.equal(result.eventTrace[1].skillId, "__ct_pinned_skill_1");
  assert.equal(result.eventTrace[1].name, "alpha");
  assert.equal(result.eventTrace[2].skillId, "__ct_pinned_skill_0");
  assert.equal(result.eventTrace[2].name, "alpha-renamed");
});

test("keeps reported measurements separate from event estimates", () => {
  const reported = [
    {
      kind: "skill",
      skillId: "org-a/deploy",
      name: "deploy",
      tokens: 17,
      loaded: true,
      resident: true,
      residentTokens: 17,
    },
    {
      kind: "skill",
      skillId: "org-b/deploy",
      name: "deploy",
      tokens: 23,
      loaded: false,
      resident: false,
    },
  ];
  const events = [
    {
      kind: "skill",
      skillId: "org-a/deploy",
      name: "deploy",
      event: "loaded",
      text: "x".repeat(400),
      textMode: "current",
    },
  ];

  const withoutTrace = pinnedSkillContextUsage({ reported, events });
  assert.equal(withoutTrace.basis, "reported");
  assert.equal(withoutTrace.totalTokens, 40);
  assert.deepEqual(withoutTrace.items, reported);
  assert.equal(withoutTrace.eventTrace, undefined);

  const withTrace = pinnedSkillContextUsage({ reported, events, trace: true });
  assert.equal(withTrace.basis, "reported");
  assert.equal(withTrace.totalTokens, 40);
  assert.deepEqual(withTrace.eventTrace, []);

  // Mutating returned items does not mutate caller input.
  withoutTrace.items[0].tokens = 999;
  assert.equal(reported[0].tokens, 17);
});

test("rejects invalid inputs without side effects", () => {
  assert.throws(
    () =>
      pinnedSkillContextUsage({
        events: [
          { kind: "skill", skillId: "", name: "deploy", event: "loaded" },
        ],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      pinnedSkillContextUsage({
        events: [{ kind: "skill", name: "deploy", event: "loaded" }],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      pinnedSkillContextUsage({
        events: [
          {
            kind: "skill",
            skillId: "id-a",
            serverId: "srv",
            name: "deploy",
            event: "loaded",
          },
        ],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      pinnedSkillContextUsage({
        events: [
          {
            kind: "tool",
            serverId: "srv",
            skillId: "id-a",
            name: "deploy",
            event: "loaded",
          },
        ],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      pinnedSkillContextUsage({
        events: [{ kind: "tool", name: "deploy", event: "loaded" }],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      pinnedSkillContextUsage({
        events: [{ kind: "skill", skillId: "id-a", name: "", event: "loaded" }],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      pinnedSkillContextUsage({
        events: [
          {
            kind: "skill",
            skillId: "id-a",
            name: "deploy",
            event: "loaded",
            textMode: "replace",
          },
        ],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      pinnedSkillContextUsage({
        reported: [
          {
            kind: "skill",
            skillId: "id-a",
            name: "deploy",
            tokens: -1,
            loaded: true,
            resident: false,
          },
        ],
        events: [],
      }),
    RangeError,
  );
  assert.throws(
    () =>
      pinnedSkillContextUsage({
        reported: [
          {
            kind: "skill",
            skillId: "",
            name: "deploy",
            tokens: 1,
            loaded: true,
            resident: false,
          },
        ],
        events: [],
      }),
    TypeError,
  );
  assert.throws(
    () =>
      pinnedSkillContextUsage({
        reported: [],
        events: [
          {
            kind: "skill",
            skillId: "id-a",
            name: "deploy",
            event: "loaded",
            part: "",
          },
        ],
      }),
    TypeError,
  );
});
