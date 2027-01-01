import assert from "node:assert/strict";
import test from "node:test";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { createToolCodeApi } from "../packages/server/src/tool-code-api.ts";

function revision(description, property, valueType = "string") {
  return {
    name: "same-tool",
    description,
    inputSchema: {
      type: "object",
      properties: { [property]: { type: valueType } },
      required: [property],
      additionalProperties: false,
    },
    outputSchema: { type: "string" },
  };
}

test("queued updates use detached tool snapshots through failure, collisions, and removal", async () => {
  const api = createToolCodeApi();
  const mutable = revision("first revision", "firstField");
  // Worked out before the updates start. Waiting for it between them lets the
  // second update replace the first result before it is checked.
  const firstExpected = await toolFingerprint(
    revision("first revision", "firstField"),
  );
  const firstBatch = [{ server: "first-server", tool: mutable }];
  const first = api.update(firstBatch);

  mutable.description = "second revision";
  mutable.inputSchema = revision(
    "second revision",
    "secondField",
    "number",
  ).inputSchema;
  firstBatch.push({
    server: "late-server",
    tool: revision("late", "lateField"),
  });
  const second = api.update([{ server: "first-server", tool: mutable }]);

  mutable.description = "third revision";
  mutable.inputSchema.properties = { thirdField: { type: "boolean" } };
  const cyclic = revision("bad revision", "badField");
  cyclic.inputSchema.properties.badField.self = cyclic.inputSchema;
  const colliding = [
    { server: "a-b", tool: revision("collision one", "one") },
    { server: "a b", tool: revision("collision two", "two") },
  ];

  assert.deepEqual(await first, {
    created: ["first-server/same-tool"],
    removed: [],
  });
  assert.equal(api.list().length, 1);
  assert.equal(api.lookUp("first-server/same-tool").fingerprint, firstExpected);
  assert.match(
    api.lookUp("first-server/same-tool").declaration,
    /firstField: string/,
  );
  assert.doesNotMatch(
    api.lookUp("first-server/same-tool").declaration,
    /secondField|thirdField/,
  );

  assert.deepEqual(await second, {
    created: ["first-server/same-tool"],
    removed: [],
  });
  const secondExpected = await toolFingerprint(
    revision("second revision", "secondField", "number"),
  );
  const secondLookup = api.lookUp("first-server/same-tool");
  assert.equal(secondLookup.fingerprint, secondExpected);
  assert.equal(api.list()[0].summary, "second revision");
  assert.match(secondLookup.declaration, /second revision/);
  assert.match(secondLookup.declaration, /secondField: number/);
  assert.doesNotMatch(secondLookup.declaration, /thirdField/);

  const failed = api.update([{ server: "first-server", tool: cyclic }]);
  await assert.rejects(failed, /JSON data must not contain cycles/);
  assert.equal(
    api.lookUp("first-server/same-tool").fingerprint,
    secondExpected,
  );
  const collisionUpdate = api.update(colliding);
  assert.deepEqual(await collisionUpdate, {
    created: ["a b/same-tool", "a-b/same-tool"],
    removed: ["first-server/same-tool"],
  });
  const collisionEntries = api.list();
  assert.equal(collisionEntries.length, 2);
  assert.notEqual(collisionEntries[0].call, collisionEntries[1].call);
  for (const item of collisionEntries) {
    const lookup = api.lookUp(item.key);
    const source = colliding.find(
      (candidate) => `${candidate.server}/${candidate.tool.name}` === item.key,
    );
    assert.equal(lookup.fingerprint, await toolFingerprint(source.tool));
    assert.match(lookup.declaration, new RegExp(source.tool.description));
    assert.match(
      lookup.declaration,
      new RegExp(`${source.tool.inputSchema.required[0]}: string`),
    );
    assert.equal(item.call, lookup.call);
  }
  const removal = api.update([]);
  assert.deepEqual(await removal, {
    created: [],
    removed: ["a b/same-tool", "a-b/same-tool"],
  });
  assert.deepEqual(api.list(), []);
  assert.throws(() => api.lookUp("a-b/same-tool"), /is not loaded/);
});

test("ignored tool properties are not traversed and deep snapshot failures stay asynchronous", async () => {
  const api = createToolCodeApi();
  let extra = {};
  for (let i = 0; i < 12000; i += 1) extra = { nested: extra };
  const ignored = { ...revision("plain", "value"), extra };
  const update = api.update([{ server: "s", tool: ignored }]);
  assert.deepEqual(await update, {
    created: ["s/same-tool"],
    removed: [],
  });

  let annotations = {};
  for (let i = 0; i < 12000; i += 1) annotations = { nested: annotations };
  const deep = { ...revision("deep", "value"), annotations };
  let deepUpdate;
  assert.doesNotThrow(() => {
    deepUpdate = api.update([{ server: "s", tool: deep }]);
  });
  await assert.rejects(deepUpdate, RangeError);
  assert.equal(api.list()[0].summary, "plain");
});

test("accessor values are materialized and detached at update time", async () => {
  const api = createToolCodeApi();
  class PrivateDescriptionTool {
    #description = "private description";

    constructor() {
      this.name = "private-tool";
      this.inputSchema = { type: "object", properties: {} };
      Object.defineProperty(this, "description", {
        enumerable: true,
        configurable: true,
        get() {
          return this.#description;
        },
      });
    }
  }

  const privateUpdate = api.update([
    { server: "s", tool: new PrivateDescriptionTool() },
  ]);
  assert.deepEqual(await privateUpdate, {
    created: ["s/private-tool"],
    removed: [],
  });
  assert.equal(api.list()[0].summary, "private description");

  let description = "first";
  let propertyType = "string";
  const tool = revision("unused", "field");
  Object.defineProperty(tool, "description", {
    enumerable: true,
    configurable: true,
    get() {
      return description;
    },
  });
  Object.defineProperty(tool.inputSchema.properties, "field", {
    enumerable: true,
    configurable: true,
    get() {
      return { type: propertyType };
    },
  });

  const update = api.update([{ server: "s", tool }]);
  description = "second";
  propertyType = "number";
  assert.deepEqual(await update, {
    created: ["s/same-tool"],
    removed: ["s/private-tool"],
  });
  assert.equal(api.list()[0].summary, "first");
  assert.match(api.lookUp("s/same-tool").declaration, /field: string/);
  assert.doesNotMatch(api.lookUp("s/same-tool").declaration, /field: number/);
  assert.equal(
    api.lookUp("s/same-tool").fingerprint,
    await toolFingerprint(revision("first", "field", "string")),
  );
});

test("inherited fields are captured from the original and remain outside the fingerprint", async () => {
  const api = createToolCodeApi();
  class PrivateTool {
    #name = "private";
    #description = "private description";
    get name() {
      return this.#name;
    }
    get description() {
      return this.#description;
    }
  }
  class IdTool {
    id = "by-id";
    get name() {
      return this.id;
    }
  }
  const inherited = {
    description: "first inherited",
    inputSchema: {
      type: "object",
      properties: { first: { type: "string" } },
      required: ["first"],
    },
  };
  const tool = Object.assign(Object.create(inherited), { name: "inherited" });
  const expected = await toolFingerprint(tool);
  const first = api.update([
    { server: "s", tool: new PrivateTool() },
    { server: "s", tool: new IdTool() },
    { server: "s", tool },
    { server: "s", tool: revision("plain", "field") },
  ]);
  inherited.description = "second inherited";
  inherited.inputSchema.properties.first.type = "number";
  await first;
  assert.equal(
    api.list().find((entry) => entry.key === "s/private").summary,
    "private description",
  );
  assert.ok(api.lookUp("s/by-id"));
  assert.equal(
    api.list().find((entry) => entry.key === "s/inherited").summary,
    "first inherited",
  );
  assert.equal(api.lookUp("s/inherited").fingerprint, expected);
  assert.match(api.lookUp("s/inherited").declaration, /first: string/);
  await api.update([{ server: "s", tool }]);
  assert.equal(api.list()[0].summary, "second inherited");
  assert.equal(api.lookUp("s/inherited").fingerprint, expected);
  assert.match(api.lookUp("s/inherited").declaration, /second inherited/);
  assert.match(api.lookUp("s/inherited").declaration, /first: number/);
});

test("prototype getters capture shared state at update time", async () => {
  const api = createToolCodeApi();
  let description = "before";
  const schema = {
    type: "object",
    properties: { field: { type: "string" } },
    required: ["field"],
  };
  class Tool {
    name = "getter";
    get description() {
      return description;
    }
    get inputSchema() {
      return schema;
    }
  }
  const tool = new Tool();
  const expected = await toolFingerprint(tool);
  const update = api.update([{ server: "s", tool }]);
  description = "after";
  schema.properties.field.type = "number";
  await update;
  assert.equal(api.list()[0].summary, "before");
  assert.match(api.lookUp("s/getter").declaration, /field: string/);
  assert.equal(api.lookUp("s/getter").fingerprint, expected);
});
