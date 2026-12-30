import { createHash } from "node:crypto";
import {
  toolFingerprint,
  type ToolDefinition,
} from "../../core/src/tool-fingerprint.ts";

export type ApiTool = { server: string; tool: ToolDefinition };

const reserved = new Set(
  "await break case catch class const continue debugger default delete do else enum export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield arguments eval constructor prototype __proto__".split(
    " ",
  ),
);
const identifier = /^[$_\p{ID_Start}][$_\u200c\u200d\p{ID_Continue}]*$/u;

function safeIdentifier(value: string): string {
  let result = Array.from(value, (character, index) => {
    const valid =
      index === 0
        ? /^[$_\p{ID_Start}\p{ID_Continue}]$/u.test(character)
        : /^[$_\u200c\u200d\p{ID_Continue}]$/u.test(character);
    return valid ? character : "_";
  }).join("");
  if (!result) result = "_";
  if (!/^[$_\p{ID_Start}]/u.test(result) || reserved.has(result))
    result = `_${result}`;
  return result;
}

function assignIdentifiers(values: readonly string[]): Map<string, string> {
  const groups = new Map<string, string[]>();
  for (const value of new Set(values)) {
    const base = safeIdentifier(value);
    const group = groups.get(base) ?? [];
    group.push(value);
    groups.set(base, group);
  }
  const result = new Map<string, string>();
  for (const [base, group] of groups) {
    group.sort();
    group.forEach((value, index) => {
      const suffix =
        index === 0
          ? ""
          : `_${createHash("sha256").update(value).digest("hex").slice(0, 6)}`;
      result.set(value, `${base}${suffix}`);
    });
  }
  const assigned = new Map<string, string[]>();
  for (const [value, name] of result) {
    const group = assigned.get(name) ?? [];
    group.push(value);
    assigned.set(name, group);
  }
  const claimed = new Set(result.values());
  for (const [name, group] of [...assigned].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  )) {
    if (group.length < 2) continue;
    group.sort();
    for (const value of group.slice(1)) {
      const hash = createHash("sha256").update(value).digest("hex").slice(0, 6);
      let candidate = `${name}_${hash}`;
      let suffix = 2;
      while (claimed.has(candidate)) candidate = `${name}_${hash}_${suffix++}`;
      result.set(value, candidate);
      claimed.add(candidate);
    }
  }
  return result;
}

function unknown(): string {
  return "unknown";
}

function schemaType(
  schema: unknown,
  depth: number,
  ancestors: Set<object>,
): string {
  if (
    depth > 8 ||
    schema === null ||
    typeof schema !== "object" ||
    Array.isArray(schema)
  )
    return unknown();
  if (ancestors.has(schema)) return unknown();
  ancestors.add(schema);
  try {
    const value = schema as Record<string, unknown>;
    if (Object.hasOwn(value, "$ref")) return unknown();
    if (Object.hasOwn(value, "const"))
      return JSON.stringify(value.const) ?? unknown();
    if (Array.isArray(value.enum)) {
      if (value.enum.length === 0 || value.enum.length > 200) return unknown();
      const literals = value.enum.map((item) => JSON.stringify(item));
      return literals.some((item) => item === undefined)
        ? unknown()
        : [...new Set(literals)].join(" | ");
    }
    for (const unionKey of ["anyOf", "oneOf"]) {
      if (Object.hasOwn(value, unionKey)) {
        const options = value[unionKey];
        if (
          !Array.isArray(options) ||
          options.length === 0 ||
          options.length > 200
        )
          return unknown();
        return [
          ...new Set(
            options.map((item) => schemaType(item, depth + 1, ancestors)),
          ),
        ].join(" | ");
      }
    }
    if (Array.isArray(value.type)) {
      if (!value.type.length || value.type.length > 20) return unknown();
      return [
        ...new Set(
          value.type.map((kind) =>
            schemaType({ ...value, type: kind }, depth + 1, ancestors),
          ),
        ),
      ].join(" | ");
    }
    switch (value.type) {
      case "string":
        return "string";
      case "number":
      case "integer":
        return "number";
      case "boolean":
        return "boolean";
      case "null":
        return "null";
      case "array":
        return `Array<${schemaType(value.items, depth + 1, ancestors)}>`;
      case "object": {
        const properties =
          value.properties === undefined ? {} : value.properties;
        if (
          properties === null ||
          typeof properties !== "object" ||
          Array.isArray(properties)
        )
          return unknown();
        const entries = Object.entries(properties);
        if (entries.length > 200) return unknown();
        if (
          entries.length > 0 &&
          value.additionalProperties !== undefined &&
          value.additionalProperties !== true &&
          value.additionalProperties !== false
        )
          return unknown();
        const required = new Set(
          Array.isArray(value.required)
            ? value.required.filter(
                (item): item is string => typeof item === "string",
              )
            : [],
        );
        const fields = entries.map(([name, child]) => {
          const key = identifier.test(name) ? name : JSON.stringify(name);
          return `${key}${required.has(name) ? "" : "?"}: ${schemaType(child, depth + 1, ancestors)}`;
        });
        if (value.additionalProperties !== false) {
          if (
            value.additionalProperties === undefined ||
            value.additionalProperties === true
          )
            fields.push("[key: string]: unknown");
          else
            fields.push(
              `[key: string]: ${schemaType(value.additionalProperties, depth + 1, ancestors)}`,
            );
        }
        return fields.length
          ? `{ ${fields.join("; ")} }`
          : "Record<string, never>";
      }
      default:
        return unknown();
    }
  } catch {
    return unknown();
  } finally {
    ancestors.delete(schema);
  }
}

export function schemaToType(schema: unknown): string {
  try {
    return schemaType(schema, 0, new Set());
  } catch {
    return unknown();
  }
}

function cleanOutsideText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/\*\//g, "* /")
    .replace(/[\u0000-\u001f\u007f-\u009f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function declaration(toolId: string, tool: ToolDefinition): string {
  const description = cleanOutsideText(tool.description);
  const input = schemaToType(tool.inputSchema);
  const output =
    tool.outputSchema === undefined
      ? "unknown"
      : schemaToType(tool.outputSchema);
  const inputType = input === "unknown" ? "Record<string, unknown>" : input;
  const comment = description ? `/** ${description} */\n` : "";
  return `${comment}function ${toolId}(input: ${inputType}): Promise<${output}>;`;
}

type Entry = {
  server: string;
  tool: ToolDefinition;
  key: string;
  call: string;
  fingerprint: string;
  declaration: string;
  summary: string;
};

export function createToolCodeApi(): {
  update(
    tools: readonly ApiTool[],
  ): Promise<{ created: string[]; removed: string[] }>;
  list(): { call: string; key: string; summary: string }[];
  lookUp(name: string): {
    key: string;
    call: string;
    fingerprint: string;
    declaration: string;
  };
  resolve(call: string): string;
} {
  let entries = new Map<string, Entry>();
  let updateQueue: Promise<void> = Promise.resolve();
  const byName = (name: string): Entry => {
    const entry =
      entries.get(name) ??
      [...entries.values()].find((candidate) => candidate.call === name);
    if (!entry) throw new Error(`${name} is not loaded`);
    return entry;
  };
  return {
    update(tools) {
      const operation = updateQueue.then(async () => {
        const keys = new Set<string>();
        for (const item of tools) {
          const name = item.tool.name;
          if (typeof item.server !== "string" || typeof name !== "string")
            throw new TypeError("Tool server and name must be strings");
          const key = `${item.server}/${name}`;
          if (keys.has(key)) throw new Error(`Duplicate tool key: ${key}`);
          keys.add(key);
        }
        const servers = assignIdentifiers(tools.map((item) => item.server));
        const toolNames = assignIdentifiers(
          tools.map((item) => item.tool.name as string),
        );
        const staged = new Map<string, Entry>();
        for (const item of tools) {
          const name = item.tool.name as string;
          const key = `${item.server}/${name}`;
          const call = `${servers.get(item.server)}.${toolNames.get(name)}`;
          const fingerprint = await toolFingerprint(item.tool);
          const old = entries.get(key);
          const declarationText =
            old && old.call === call && old.fingerprint === fingerprint
              ? old.declaration
              : declaration(toolNames.get(name) as string, item.tool);
          const summary = cleanOutsideText(item.tool.description).slice(0, 120);
          staged.set(key, {
            server: item.server,
            tool: item.tool,
            key,
            call,
            fingerprint,
            declaration: declarationText,
            summary,
          });
        }
        const created = [...staged.values()]
          .filter((entry) => {
            const old = entries.get(entry.key);
            return (
              !old ||
              old.call !== entry.call ||
              old.fingerprint !== entry.fingerprint
            );
          })
          .map((entry) => entry.key)
          .sort();
        const removed = [...entries.keys()]
          .filter((key) => !staged.has(key))
          .sort();
        entries = staged;
        return { created, removed };
      });
      updateQueue = operation.then(
        () => undefined,
        () => undefined,
      );
      return operation;
    },
    list() {
      return [...entries.values()].map(({ call, key, summary }) => ({
        call,
        key,
        summary,
      }));
    },
    lookUp(name) {
      const entry = byName(name);
      return {
        key: entry.key,
        call: entry.call,
        fingerprint: entry.fingerprint,
        declaration: entry.declaration,
      };
    },
    resolve(call) {
      return byName(call).call;
    },
  };
}
