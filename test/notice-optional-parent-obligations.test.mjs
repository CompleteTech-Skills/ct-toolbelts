import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import {
  compareOptionalParentObligations,
  optionalParentObligationsSection,
} from "../packages/picker/src/notice-optional-parent-obligations.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function notice(
  previousVersion,
  currentVersion,
  { changedFields = ["inputSchema"], changesUrl = null, server = "alpha" } = {},
) {
  return {
    kind: "tool",
    name: "lookup",
    server,
    previousVersion,
    currentVersion,
    changesUrl,
    changedFields,
    text: "lookup changed.",
  };
}

function plainText(node) {
  if (typeof node === "string") return node;
  return node.children.map(plainText).join(" ");
}

async function makeNotice(before, after, options) {
  const previousVersion = await toolFingerprint(before);
  const currentVersion = await toolFingerprint(after);
  return notice(previousVersion, currentVersion, options);
}

test("reports unchanged required leaf becoming always required when optional parent becomes required", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        cfg: {
          type: "object",
          properties: {
            token: { type: "string" },
            note: { type: "string" },
          },
          required: ["token"],
        },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        cfg: {
          type: "object",
          properties: {
            token: { type: "string" },
            note: { type: "string" },
          },
          required: ["token"],
        },
      },
      required: ["cfg"],
    },
  };
  const itemNotice = await makeNotice(before, after, {
    changesUrl: "https://github.com/example-org/tools/compare/v1...v2",
  });
  const result = await compareOptionalParentObligations(
    itemNotice,
    before,
    after,
  );

  assert.equal(result.status, "detailed");
  assert.deepEqual(result.directChanges.becameRequired, ["/cfg"]);
  assert.deepEqual(result.groups, [
    {
      ancestor: "/cfg",
      change: "became_required",
      paths: [
        {
          path: "/cfg/token",
          beforeStatus: "required_when_parent_supplied",
          afterStatus: "always_required",
          beforeNearestOptionalAncestor: "/cfg",
          afterNearestOptionalAncestor: null,
          beforeOptionalAncestors: ["/cfg"],
          afterOptionalAncestors: [],
          causedBy: "/cfg",
          changedAncestors: ["/cfg"],
        },
      ],
    },
  ]);

  const section = await optionalParentObligationsSection(
    itemNotice,
    before,
    after,
  );
  const text = plainText(section);
  assert.match(text, /Now required: \/cfg\./);
  assert.match(text, /Because \/cfg became required:/);
  assert.match(
    text,
    /\/cfg\/token: required only when optional parent \/cfg is supplied -> always required\./,
  );
  assert.doesNotMatch(text, /\/cfg\/note/);
  assert.doesNotMatch(text, /server behavior|behaves|compatible/i);
});

test("reports always required descendant becoming conditional when parent becomes optional", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        filter: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
        },
      },
      required: ["filter"],
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        filter: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"],
        },
      },
    },
  };
  const itemNotice = await makeNotice(before, after);
  const result = await compareOptionalParentObligations(
    itemNotice,
    before,
    after,
  );

  assert.equal(result.status, "detailed");
  assert.deepEqual(result.directChanges.becameOptional, ["/filter"]);
  assert.deepEqual(result.groups, [
    {
      ancestor: "/filter",
      change: "became_optional",
      paths: [
        {
          path: "/filter/query",
          beforeStatus: "always_required",
          afterStatus: "required_when_parent_supplied",
          beforeNearestOptionalAncestor: null,
          afterNearestOptionalAncestor: "/filter",
          beforeOptionalAncestors: [],
          afterOptionalAncestors: ["/filter"],
          causedBy: "/filter",
          changedAncestors: ["/filter"],
        },
      ],
    },
  ]);

  const text = plainText(
    await optionalParentObligationsSection(itemNotice, before, after),
  );
  assert.match(text, /Because \/filter became optional:/);
  assert.match(
    text,
    /\/filter\/query: always required -> required only when optional parent \/filter is supplied\./,
  );
});

test("handles two optional ancestors and shows nearest remaining optional ancestor", async () => {
  await test("inner optional ancestor becomes required while outer stays optional", async () => {
    const before = {
      name: "lookup",
      inputSchema: {
        type: "object",
        properties: {
          outer: {
            type: "object",
            properties: {
              inner: {
                type: "object",
                properties: { id: { type: "string" } },
                required: ["id"],
              },
            },
          },
        },
      },
    };
    const after = {
      name: "lookup",
      inputSchema: {
        type: "object",
        properties: {
          outer: {
            type: "object",
            properties: {
              inner: {
                type: "object",
                properties: { id: { type: "string" } },
                required: ["id"],
              },
            },
            required: ["inner"],
          },
        },
      },
    };
    const itemNotice = await makeNotice(before, after);
    const result = await compareOptionalParentObligations(
      itemNotice,
      before,
      after,
    );

    assert.equal(result.status, "detailed");
    assert.deepEqual(result.directChanges.becameRequired, ["/outer/inner"]);
    assert.deepEqual(result.groups, [
      {
        ancestor: "/outer/inner",
        change: "became_required",
        paths: [
          {
            path: "/outer/inner/id",
            beforeStatus: "required_when_parent_supplied",
            afterStatus: "required_when_parent_supplied",
            beforeNearestOptionalAncestor: "/outer/inner",
            afterNearestOptionalAncestor: "/outer",
            beforeOptionalAncestors: ["/outer", "/outer/inner"],
            afterOptionalAncestors: ["/outer"],
            causedBy: "/outer/inner",
            changedAncestors: ["/outer/inner"],
          },
        ],
      },
    ]);

    const text = plainText(
      await optionalParentObligationsSection(itemNotice, before, after),
    );
    assert.match(text, /Because \/outer\/inner became required:/);
    assert.match(
      text,
      /\/outer\/inner\/id: required only when optional parent \/outer\/inner is supplied -> required only when optional parent \/outer is supplied\./,
    );
  });

  await test("outer optional ancestor becomes required while inner stays optional", async () => {
    const before = {
      name: "lookup",
      inputSchema: {
        type: "object",
        properties: {
          outer: {
            type: "object",
            properties: {
              inner: {
                type: "object",
                properties: { id: { type: "string" } },
                required: ["id"],
              },
            },
          },
        },
      },
    };
    const after = {
      name: "lookup",
      inputSchema: {
        type: "object",
        properties: {
          outer: {
            type: "object",
            properties: {
              inner: {
                type: "object",
                properties: { id: { type: "string" } },
                required: ["id"],
              },
            },
          },
        },
        required: ["outer"],
      },
    };
    const itemNotice = await makeNotice(before, after);
    const result = await compareOptionalParentObligations(
      itemNotice,
      before,
      after,
    );

    assert.equal(result.status, "detailed");
    assert.deepEqual(result.directChanges.becameRequired, ["/outer"]);
    assert.deepEqual(result.groups, [
      {
        ancestor: "/outer",
        change: "became_required",
        paths: [
          {
            path: "/outer/inner/id",
            beforeStatus: "required_when_parent_supplied",
            afterStatus: "required_when_parent_supplied",
            beforeNearestOptionalAncestor: "/outer/inner",
            afterNearestOptionalAncestor: "/outer/inner",
            beforeOptionalAncestors: ["/outer", "/outer/inner"],
            afterOptionalAncestors: ["/outer/inner"],
            causedBy: "/outer",
            changedAncestors: ["/outer"],
          },
        ],
      },
    ]);
  });

  await test("both optional ancestors become required so leaf becomes always required", async () => {
    const before = {
      name: "lookup",
      inputSchema: {
        type: "object",
        properties: {
          outer: {
            type: "object",
            properties: {
              direct: { type: "string" },
              inner: {
                type: "object",
                properties: { id: { type: "string" } },
                required: ["id"],
              },
            },
            required: ["direct"],
          },
        },
      },
    };
    const after = {
      name: "lookup",
      inputSchema: {
        type: "object",
        properties: {
          outer: {
            type: "object",
            properties: {
              direct: { type: "string" },
              inner: {
                type: "object",
                properties: { id: { type: "string" } },
                required: ["id"],
              },
            },
            required: ["direct", "inner"],
          },
        },
        required: ["outer"],
      },
    };
    const itemNotice = await makeNotice(before, after);
    const result = await compareOptionalParentObligations(
      itemNotice,
      before,
      after,
    );

    assert.equal(result.status, "detailed");
    assert.deepEqual(result.directChanges.becameRequired, [
      "/outer",
      "/outer/inner",
    ]);
    assert.deepEqual(result.groups, [
      {
        ancestor: "/outer",
        change: "became_required",
        paths: [
          {
            path: "/outer/direct",
            beforeStatus: "required_when_parent_supplied",
            afterStatus: "always_required",
            beforeNearestOptionalAncestor: "/outer",
            afterNearestOptionalAncestor: null,
            beforeOptionalAncestors: ["/outer"],
            afterOptionalAncestors: [],
            causedBy: "/outer",
            changedAncestors: ["/outer"],
          },
        ],
      },
      {
        ancestor: "/outer/inner",
        change: "became_required",
        paths: [
          {
            path: "/outer/inner/id",
            beforeStatus: "required_when_parent_supplied",
            afterStatus: "always_required",
            beforeNearestOptionalAncestor: "/outer/inner",
            afterNearestOptionalAncestor: null,
            beforeOptionalAncestors: ["/outer", "/outer/inner"],
            afterOptionalAncestors: [],
            causedBy: "/outer/inner",
            changedAncestors: ["/outer", "/outer/inner"],
          },
        ],
      },
    ]);
  });

  await test("outer becomes required while inner becomes optional", async () => {
    const before = {
      name: "lookup",
      inputSchema: {
        type: "object",
        properties: {
          outer: {
            type: "object",
            properties: {
              inner: {
                type: "object",
                properties: { id: { type: "string" } },
                required: ["id"],
              },
            },
            required: ["inner"],
          },
        },
      },
    };
    const after = {
      name: "lookup",
      inputSchema: {
        type: "object",
        properties: {
          outer: {
            type: "object",
            properties: {
              inner: {
                type: "object",
                properties: { id: { type: "string" } },
                required: ["id"],
              },
            },
          },
        },
        required: ["outer"],
      },
    };
    const itemNotice = await makeNotice(before, after);
    const result = await compareOptionalParentObligations(
      itemNotice,
      before,
      after,
    );

    assert.equal(result.status, "detailed");
    assert.deepEqual(result.directChanges.becameRequired, ["/outer"]);
    assert.deepEqual(result.directChanges.becameOptional, ["/outer/inner"]);
    assert.deepEqual(result.groups, [
      {
        ancestor: "/outer/inner",
        change: "became_optional",
        paths: [
          {
            path: "/outer/inner/id",
            beforeStatus: "required_when_parent_supplied",
            afterStatus: "required_when_parent_supplied",
            beforeNearestOptionalAncestor: "/outer",
            afterNearestOptionalAncestor: "/outer/inner",
            beforeOptionalAncestors: ["/outer"],
            afterOptionalAncestors: ["/outer/inner"],
            causedBy: "/outer/inner",
            changedAncestors: ["/outer", "/outer/inner"],
          },
        ],
      },
    ]);
  });
});

test("isolates sibling branches and excludes directly edited descendants from inherited groups", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        changed: {
          type: "object",
          properties: {
            kept: { type: "string" },
            edited: { type: "string" },
            newlyRequired: { type: "string" },
          },
          required: ["kept", "edited"],
        },
        untouched: {
          type: "object",
          properties: {
            id: { type: "string" },
          },
          required: ["id"],
        },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        changed: {
          type: "object",
          properties: {
            kept: { type: "string" },
            edited: { type: "integer" },
            newlyRequired: { type: "string" },
          },
          required: ["kept", "edited", "newlyRequired"],
        },
        untouched: {
          type: "object",
          properties: {
            id: { type: "string" },
          },
          required: ["id"],
        },
      },
      required: ["changed"],
    },
  };
  const itemNotice = await makeNotice(before, after);
  const result = await compareOptionalParentObligations(
    itemNotice,
    before,
    after,
  );

  assert.equal(result.status, "detailed");
  assert.deepEqual(result.directChanges.becameRequired, [
    "/changed",
    "/changed/newlyRequired",
  ]);
  assert.deepEqual(result.directChanges.changedDefinitions, [
    "/changed/edited",
  ]);
  assert.deepEqual(result.groups.length, 1);
  assert.equal(result.groups[0].ancestor, "/changed");
  assert.deepEqual(
    result.groups[0].paths.map((item) => item.path),
    ["/changed/kept"],
  );

  const text = plainText(
    await optionalParentObligationsSection(itemNotice, before, after),
  );
  assert.doesNotMatch(text, /untouched/);
});

test("ignores reordered required lists in isolation and alongside real changes", async () => {
  const reorderedBefore = {
    name: "lookup",
    description: "v1",
    inputSchema: {
      type: "object",
      properties: {
        a: { type: "string" },
        b: {
          type: "object",
          properties: { x: { type: "string" }, y: { type: "string" } },
          required: ["x", "y"],
        },
      },
      required: ["a", "b"],
    },
  };
  const reorderedAfter = {
    name: "lookup",
    description: "v2",
    inputSchema: {
      required: ["b", "a"],
      properties: {
        b: {
          required: ["y", "x"],
          properties: { y: { type: "string" }, x: { type: "string" } },
          type: "object",
        },
        a: { type: "string" },
      },
      type: "object",
    },
  };
  const reorderedNotice = await makeNotice(reorderedBefore, reorderedAfter, {
    changedFields: ["description"],
  });
  const reorderedResult = await compareOptionalParentObligations(
    reorderedNotice,
    reorderedBefore,
    reorderedAfter,
  );
  assert.equal(reorderedResult.status, "fallback");
  assert.deepEqual(reorderedResult.groups, []);

  const mixedBefore = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        stable: {
          type: "object",
          properties: { x: { type: "string" }, y: { type: "string" } },
          required: ["x", "y"],
        },
        target: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
    },
  };
  const mixedAfter = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        stable: {
          type: "object",
          properties: { y: { type: "string" }, x: { type: "string" } },
          required: ["y", "x"],
        },
        target: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
      required: ["target"],
    },
  };
  const mixedNotice = await makeNotice(mixedBefore, mixedAfter);
  const mixedResult = await compareOptionalParentObligations(
    mixedNotice,
    mixedBefore,
    mixedAfter,
  );
  assert.equal(mixedResult.status, "detailed");
  assert.deepEqual(
    mixedResult.groups.map((group) => group.ancestor),
    ["/target"],
  );
  assert.deepEqual(
    mixedResult.groups[0].paths.map((item) => item.path),
    ["/target/id"],
  );
});

test("falls back on unsupported root schemas and does not recurse into unsupported nested schemas", async () => {
  const rootBefore = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      allOf: [],
    },
  };
  const rootAfter = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      allOf: [],
    },
  };
  const changesUrl = "https://github.com/example-org/tools/compare/a...b";
  const rootNotice = await makeNotice(rootBefore, rootAfter, {
    changesUrl,
    server: "beta",
  });
  const rootResult = await compareOptionalParentObligations(
    rootNotice,
    rootBefore,
    rootAfter,
  );
  assert.equal(rootResult.status, "fallback");
  assert.equal(rootResult.server, "beta");
  assert.equal(rootResult.previousVersion, rootNotice.previousVersion);
  assert.equal(rootResult.currentVersion, rootNotice.currentVersion);
  assert.equal(rootResult.changesUrl, changesUrl);
  assert.deepEqual(rootResult.groups, []);

  const nestedBefore = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        parent: {
          type: "object",
          properties: {
            dynamic: {
              type: "object",
              properties: { inner: { type: "string" } },
              required: ["inner"],
              additionalProperties: true,
            },
            plain: { type: "string" },
          },
          required: ["dynamic", "plain"],
        },
      },
    },
  };
  const nestedAfter = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        parent: {
          type: "object",
          properties: {
            dynamic: {
              type: "object",
              properties: { inner: { type: "string" } },
              required: ["inner"],
              additionalProperties: true,
            },
            plain: { type: "string" },
          },
          required: ["dynamic", "plain"],
        },
      },
      required: ["parent"],
    },
  };
  const nestedNotice = await makeNotice(nestedBefore, nestedAfter);
  const nestedResult = await compareOptionalParentObligations(
    nestedNotice,
    nestedBefore,
    nestedAfter,
  );
  assert.equal(nestedResult.status, "detailed");
  assert.deepEqual(nestedResult.groups, [
    {
      ancestor: "/parent",
      change: "became_required",
      paths: [
        {
          path: "/parent/dynamic",
          beforeStatus: "required_when_parent_supplied",
          afterStatus: "always_required",
          beforeNearestOptionalAncestor: "/parent",
          afterNearestOptionalAncestor: null,
          beforeOptionalAncestors: ["/parent"],
          afterOptionalAncestors: [],
          causedBy: "/parent",
          changedAncestors: ["/parent"],
        },
        {
          path: "/parent/plain",
          beforeStatus: "required_when_parent_supplied",
          afterStatus: "always_required",
          beforeNearestOptionalAncestor: "/parent",
          afterNearestOptionalAncestor: null,
          beforeOptionalAncestors: ["/parent"],
          afterOptionalAncestors: [],
          causedBy: "/parent",
          changedAncestors: ["/parent"],
        },
      ],
    },
  ]);
  const text = plainText(
    await optionalParentObligationsSection(
      nestedNotice,
      nestedBefore,
      nestedAfter,
    ),
  );
  assert.doesNotMatch(text, /\/parent\/dynamic\/inner/);
});

test("preserves version, server, and comparison link context and rejects invalid notices", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        cfg: {
          type: "object",
          properties: { token: { type: "string" } },
          required: ["token"],
        },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        cfg: {
          type: "object",
          properties: { token: { type: "string" } },
          required: ["token"],
        },
      },
      required: ["cfg"],
    },
  };
  const changesUrl = "https://github.com/example-org/tools/compare/abc...def";
  const itemNotice = await makeNotice(before, after, {
    changesUrl,
    server: "gamma",
  });
  const section = await optionalParentObligationsSection(
    itemNotice,
    before,
    after,
  );
  const html = renderNodes([section]);

  assert.match(html, /tool: lookup on server gamma/);
  assert.ok(html.includes(itemNotice.previousVersion));
  assert.ok(html.includes(itemNotice.currentVersion));
  assert.ok(html.includes(`href="${changesUrl}"`));
  assert.ok(html.includes('rel="noopener noreferrer"'));

  const missingAfter = await compareOptionalParentObligations(
    itemNotice,
    before,
  );
  assert.equal(missingAfter.status, "fallback");
  assert.equal(missingAfter.server, "gamma");
  assert.equal(missingAfter.previousVersion, itemNotice.previousVersion);
  assert.equal(missingAfter.currentVersion, itemNotice.currentVersion);
  assert.equal(missingAfter.changesUrl, changesUrl);
  assert.deepEqual(missingAfter.groups, []);

  const skillNotice = {
    ...itemNotice,
    kind: "skill",
    server: null,
  };
  assert.equal(
    await compareOptionalParentObligations(skillNotice, before, after),
    null,
  );
  assert.equal(
    await optionalParentObligationsSection(skillNotice, before, after),
    null,
  );
});
