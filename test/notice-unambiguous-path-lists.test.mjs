import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import {
  compareNestedInputChanges,
  formatInputPath,
  nestedInputChangesSection,
} from "../packages/picker/src/notice-nested-input-changes.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeNoticeObject(
  previousVersion,
  currentVersion,
  {
    name = "lookup",
    server = "alpha",
    changedFields = ["inputSchema"],
    changesUrl = null,
  } = {},
) {
  return {
    kind: "tool",
    name,
    server,
    previousVersion,
    currentVersion,
    changesUrl,
    changedFields,
    text: `${name} changed.`,
  };
}

async function makeNotice(before, after, options) {
  const previousVersion = await toolFingerprint(before);
  const currentVersion = await toolFingerprint(after);
  return makeNoticeObject(previousVersion, currentVersion, options);
}

function findElements(node, tag, results = []) {
  if (typeof node === "string") return results;
  if (node.tag === tag) results.push(node);
  for (const child of node.children) {
    findElements(child, tag, results);
  }
  return results;
}

function textContent(node) {
  if (typeof node === "string") return node;
  return node.children.map(textContent).join("");
}

function getGroupMap(section) {
  const inputSection = findElements(section, "section").find((el) =>
    el.children.some(
      (child) =>
        typeof child !== "string" &&
        child.tag === "h4" &&
        textContent(child) === "Input changes",
    ),
  );
  assert.ok(inputSection, "expected an Input changes section");
  const topList = inputSection.children.find((child) => child.tag === "ul");
  assert.ok(topList, "expected a top-level ul inside Input changes");

  const groups = new Map();
  for (const li of topList.children) {
    assert.equal(li.tag, "li");
    const nestedList = li.children.find(
      (child) => typeof child !== "string" && child.tag === "ul",
    );
    if (nestedList) {
      const labelNode = li.children.find((child) => typeof child === "string");
      assert.ok(labelNode, "expected a label before nested ul");
      const label = labelNode.trim().replace(/:$/, "");
      const items = nestedList.children.map((item) => {
        assert.equal(item.tag, "li");
        return textContent(item);
      });
      groups.set(label, { mode: "list", items });
    } else {
      const text = textContent(li);
      const colonIndex = text.indexOf(": ");
      assert.ok(colonIndex > 0, `expected label in row: ${text}`);
      const label = text.slice(0, colonIndex);
      groups.set(label, { mode: "inline", text });
    }
  }
  return groups;
}

test("keeps ordinary single-path change group output compatible", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        filter: {
          type: "object",
          properties: {
            query: { type: "string" },
            legacy: { type: "boolean" },
            limit: { type: "integer" },
          },
          required: ["legacy"],
        },
        dynamic: {
          type: "object",
          properties: { flag: { type: "boolean" } },
          additionalProperties: true,
        },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        filter: {
          type: "object",
          properties: {
            query: { type: "string" },
            cursor: { type: "string" },
            limit: { type: "integer", minimum: 1 },
          },
          required: ["query"],
        },
        dynamic: {
          type: "object",
          properties: { flag: { type: "string" } },
          additionalProperties: false,
        },
      },
    },
  };

  const itemNotice = await makeNotice(before, after);
  const section = await nestedInputChangesSection(itemNotice, before, after);
  const groups = getGroupMap(section);

  assert.deepEqual(groups.get("Added"), {
    mode: "inline",
    text: "Added: /filter/cursor.",
  });
  assert.deepEqual(groups.get("Removed"), {
    mode: "inline",
    text: "Removed: /filter/legacy.",
  });
  assert.deepEqual(groups.get("Now required"), {
    mode: "inline",
    text: "Now required: /filter/query.",
  });
  assert.deepEqual(groups.get("Changed definition"), {
    mode: "inline",
    text: "Changed definition: /filter/limit.",
  });
  assert.deepEqual(
    groups.get("Changed definition (unsupported nested schema)"),
    {
      mode: "inline",
      text: "Changed definition (unsupported nested schema): /dynamic.",
    },
  );

  const html = renderNodes([section]);
  assert.match(html, /<li>Added: \/filter\/cursor\.<\/li>/);
});

test("renders a single property containing comma-space unambiguously", async () => {
  const propName = "city, state";
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        address: {
          type: "object",
          properties: {},
        },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        address: {
          type: "object",
          properties: {
            [propName]: { type: "string" },
          },
        },
      },
    },
  };

  const itemNotice = await makeNotice(before, after);
  const result = await compareNestedInputChanges(itemNotice, before, after);
  assert.equal(result.status, "detailed");
  assert.deepEqual(result.added, ["/address/city, state"]);

  const section = await nestedInputChangesSection(itemNotice, before, after);
  const groups = getGroupMap(section);
  assert.deepEqual(groups.get("Added"), {
    mode: "list",
    items: ["/address/city, state"],
  });

  const html = renderNodes([section]);
  assert.ok(
    html.includes("<li>Added:<ul><li>/address/city, state</li></ul></li>"),
  );
});

test("distinguishes one property with comma-space from genuine multiple paths", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        group: {
          type: "object",
          properties: {
            "a, /b": { type: "string" },
            a: { type: "string" },
            b: { type: "string" },
          },
          required: ["a, /b"],
        },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        group: {
          type: "object",
          properties: {
            "a, /b": { type: "string" },
            a: { type: "string" },
            b: { type: "string" },
            "x, y": { type: "string" },
            x: { type: "string" },
            "y/z": { type: "string" },
            "t~1": { type: "string" },
          },
          required: ["a", "b"],
        },
      },
    },
  };

  assert.equal(formatInputPath(["group", "a, /b"]), "/group/a, ~1b");
  assert.equal(formatInputPath(["group", "y/z"]), "/group/y~1z");
  assert.equal(formatInputPath(["group", "t~1"]), "/group/t~01");

  const itemNotice = await makeNotice(before, after);
  const result = await compareNestedInputChanges(itemNotice, before, after);
  assert.equal(result.status, "detailed");
  assert.deepEqual(result.added, [
    "/group/t~01",
    "/group/x",
    "/group/x, y",
    "/group/y~1z",
  ]);
  assert.deepEqual(result.becameRequired, ["/group/a", "/group/b"]);
  assert.deepEqual(result.becameOptional, ["/group/a, ~1b"]);

  const section = await nestedInputChangesSection(itemNotice, before, after);
  const groups = getGroupMap(section);

  assert.deepEqual(groups.get("Added"), {
    mode: "list",
    items: ["/group/t~01", "/group/x", "/group/x, y", "/group/y~1z"],
  });
  assert.deepEqual(groups.get("Now required"), {
    mode: "list",
    items: ["/group/a", "/group/b"],
  });
  assert.deepEqual(groups.get("Now optional"), {
    mode: "list",
    items: ["/group/a, ~1b"],
  });

  const html = renderNodes([section]);
  assert.ok(
    html.includes(
      "<li>Added:<ul><li>/group/t~01</li><li>/group/x</li><li>/group/x, y</li><li>/group/y~1z</li></ul></li>",
    ),
  );
  assert.ok(
    html.includes(
      "<li>Now required:<ul><li>/group/a</li><li>/group/b</li></ul></li>",
    ),
  );
  assert.ok(
    html.includes("<li>Now optional:<ul><li>/group/a, ~1b</li></ul></li>"),
  );
});

test("handles unsupported nested branches and punctuation alongside identity and link", async () => {
  const before = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        "meta, v1": {
          type: "object",
          properties: { note: { type: "string" } },
          additionalProperties: true,
        },
        "a, b": {
          type: "object",
          properties: { item: { type: "string" } },
          allOf: [],
        },
        "c.d": { type: "string" },
      },
    },
  };
  const after = {
    name: "lookup",
    inputSchema: {
      type: "object",
      properties: {
        "meta, v1": {
          type: "object",
          properties: { note: { type: "number" } },
          additionalProperties: false,
        },
        "a, b": {
          type: "object",
          properties: { item: { type: "number" } },
          allOf: [],
        },
        "c.d": { type: "string", minLength: 1 },
        "e, <tag> & f": { type: "boolean" },
      },
    },
  };

  const changesUrl = "https://github.com/example-org/tools/compare/v1...v2";
  const itemNotice = await makeNotice(before, after, {
    name: "lookup",
    server: "beta",
    changesUrl,
  });

  const result = await compareNestedInputChanges(itemNotice, before, after);
  assert.equal(result.status, "detailed");
  assert.deepEqual(result.added, ["/e, <tag> & f"]);
  assert.deepEqual(result.changedDefinitions, ["/c.d"]);
  assert.deepEqual(result.unsupportedPaths, ["/a, b", "/meta, v1"]);

  const section = await nestedInputChangesSection(itemNotice, before, after);
  const groups = getGroupMap(section);

  assert.deepEqual(groups.get("Added"), {
    mode: "list",
    items: ["/e, <tag> & f"],
  });
  assert.deepEqual(groups.get("Changed definition"), {
    mode: "inline",
    text: "Changed definition: /c.d.",
  });
  assert.deepEqual(
    groups.get("Changed definition (unsupported nested schema)"),
    {
      mode: "list",
      items: ["/a, b", "/meta, v1"],
    },
  );

  const html = renderNodes([section]);
  assert.ok(html.includes("tool: lookup on server beta"));
  assert.ok(html.includes(itemNotice.previousVersion));
  assert.ok(html.includes(itemNotice.currentVersion));
  assert.ok(html.includes(`href="${changesUrl}"`));
  assert.ok(html.includes('rel="noopener noreferrer"'));
  assert.ok(
    html.includes("<li>Added:<ul><li>/e, &lt;tag&gt; &amp; f</li></ul></li>"),
  );
  assert.ok(
    html.includes(
      "<li>Changed definition (unsupported nested schema):<ul><li>/a, b</li><li>/meta, v1</li></ul></li>",
    ),
  );
});

test("preserves item, server, versions, and link in fallback view", async () => {
  const before = {
    name: "lookup",
    inputSchema: { type: "object", properties: { "a, b": { type: "string" } } },
  };
  const after = {
    name: "lookup",
    inputSchema: { type: "object", properties: { "a, b": { type: "number" } } },
  };
  const changesUrl = "https://github.com/example-org/tools/compare/old...new";
  const itemNotice = await makeNotice(before, after, {
    name: "lookup",
    server: "gamma",
    changesUrl,
  });

  const section = await nestedInputChangesSection(itemNotice, before);
  const html = renderNodes([section]);
  assert.ok(html.includes("tool: lookup on server gamma"));
  assert.ok(html.includes(itemNotice.previousVersion));
  assert.ok(html.includes(itemNotice.currentVersion));
  assert.ok(html.includes(`href="${changesUrl}"`));
  assert.match(html, /Changed fields: inputSchema\./);
});
