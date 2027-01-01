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

const maxSchemaDepth = 8;
const maxSchemaNodes = 200;
const maxRefExpansions = 32;
const maxPointerSegments = 64;

const refMetadataKeys = new Set([
  "$ref",
  "$defs",
  "definitions",
  "$schema",
  "title",
  "description",
  "$comment",
  "default",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
]);

const allowedObjectCompositionKeys = new Set([
  "allOf",
  "type",
  "properties",
  "required",
  "additionalProperties",
  "$id",
  "$defs",
  "definitions",
  "$schema",
  "title",
  "description",
  "$comment",
  "default",
  "examples",
  "deprecated",
  "readOnly",
  "writeOnly",
]);

type SchemaState = {
  root: unknown;
  ancestors: Set<object>;
  remainingNodes: number;
  remainingRefExpansions: number;
};

function unknown(): string {
  return "unknown";
}

const unsupportedTupleKeywords = [
  "additionalItems",
  "unevaluatedItems",
  "contains",
  "minContains",
  "maxContains",
];

function nonNegativeInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

function arraySchemaType(
  value: Record<string, unknown>,
  depth: number,
  state: SchemaState,
  countNodeBudget: boolean,
  hasNestedResource: boolean,
): string {
  if (!Object.hasOwn(value, "prefixItems"))
    return `Array<${schemaType(value.items, depth + 1, state, countNodeBudget, hasNestedResource)}>`;
  if (
    unsupportedTupleKeywords.some((key) => Object.hasOwn(value, key)) ||
    !Array.isArray(value.prefixItems) ||
    value.prefixItems.length > maxSchemaNodes
  )
    return "Array<unknown>";
  const hasMin = value.minItems !== undefined;
  const hasMax = value.maxItems !== undefined;
  const minItems = hasMin ? nonNegativeInteger(value.minItems) : undefined;
  const maxItems = hasMax ? nonNegativeInteger(value.maxItems) : undefined;
  if ((hasMin && minItems === undefined) || (hasMax && maxItems === undefined))
    return "Array<unknown>";
  if (minItems !== undefined && maxItems !== undefined && minItems > maxItems)
    return "Array<unknown>";
  const items = value.items;
  const itemsIsFalse = items === false;
  const itemsIsOpen = items === undefined || items === true;
  if (
    !itemsIsFalse &&
    !itemsIsOpen &&
    (items === null || typeof items !== "object" || Array.isArray(items))
  )
    return "Array<unknown>";
  const prefixLength = value.prefixItems.length;
  if (itemsIsFalse && minItems !== undefined && minItems > prefixLength)
    return "Array<unknown>";
  const hasRest =
    !itemsIsFalse && (maxItems === undefined || maxItems > prefixLength);
  const tupleLength =
    maxItems === undefined ? prefixLength : Math.min(maxItems, prefixLength);
  if (tupleLength === 0 && hasRest) {
    const restType = itemsIsOpen
      ? unknown()
      : schemaType(items, depth + 1, state, countNodeBudget, hasNestedResource);
    return `Array<${restType}>`;
  }
  const requiredCount = minItems ?? 0;
  const parts: string[] = [];
  for (let index = 0; index < tupleLength; index += 1) {
    const member = Object.hasOwn(value.prefixItems, index)
      ? schemaType(
          value.prefixItems[index],
          depth + 1,
          state,
          countNodeBudget,
          hasNestedResource,
        )
      : unknown();
    if (index < requiredCount) {
      parts.push(member);
    } else {
      parts.push(
        hasTopLevelUnion(member) || hasTopLevelIntersection(member)
          ? `(${member})?`
          : `${member}?`,
      );
    }
  }
  if (hasRest) {
    const restType = itemsIsOpen
      ? unknown()
      : schemaType(items, depth + 1, state, countNodeBudget, hasNestedResource);
    parts.push(`...Array<${restType}>`);
  }
  return `[${parts.join(", ")}]`;
}

function decodePointerToken(token: string): string | undefined {
  let result = "";
  for (let index = 0; index < token.length; index += 1) {
    const character = token[index];
    if (character !== "~") {
      result += character;
      continue;
    }
    const next = token[index + 1];
    if (next === "0") {
      result += "~";
      index += 1;
    } else if (next === "1") {
      result += "/";
      index += 1;
    } else {
      return undefined;
    }
  }
  return result;
}

function resolveLocalRef(
  ref: unknown,
  root: unknown,
): { found: true; target: unknown } | { found: false } {
  if (typeof ref !== "string") return { found: false };
  if (ref === "#") return { found: true, target: root };
  if (!ref.startsWith("#/")) return { found: false };
  let fragment = ref.slice(1);
  if (fragment.includes("%")) {
    try {
      fragment = decodeURIComponent(fragment);
    } catch {
      return { found: false };
    }
    if (!fragment.startsWith("/")) return { found: false };
  }
  const rawSegments = fragment.slice(1).split("/");
  if (rawSegments.length > maxPointerSegments) return { found: false };
  let current: unknown = root;
  for (const rawSegment of rawSegments) {
    const segment = decodePointerToken(rawSegment);
    if (segment === undefined) return { found: false };
    if (current === null || typeof current !== "object")
      return { found: false };
    if (Array.isArray(current)) {
      if (!/^(?:0|[1-9]\d*)$/.test(segment)) return { found: false };
      const index = Number(segment);
      if (
        !Number.isSafeInteger(index) ||
        index >= current.length ||
        !Object.hasOwn(current, index)
      )
        return { found: false };
      current = current[index];
    } else {
      if (!Object.hasOwn(current, segment)) return { found: false };
      current = (current as Record<string, unknown>)[segment];
    }
    if (
      current !== root &&
      current !== null &&
      typeof current === "object" &&
      !Array.isArray(current) &&
      Object.hasOwn(current, "$id")
    )
      return { found: false };
  }
  return { found: true, target: current };
}

function hasTopLevelUnion(type: string): boolean {
  return hasTopLevelOperator(type, "|");
}

function hasTopLevelIntersection(type: string): boolean {
  return hasTopLevelOperator(type, "&");
}

function hasTopLevelOperator(type: string, operator: string): boolean {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = 0; index < type.length; index += 1) {
    const ch = type[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === "(" || ch === "{" || ch === "[" || ch === "<") {
      depth += 1;
      continue;
    }
    if (ch === ")" || ch === "}" || ch === "]" || ch === ">") {
      if (depth > 0) depth -= 1;
      continue;
    }
    if (depth === 0 && ch === operator) return true;
  }
  return false;
}

function intersectFieldTypes(types: readonly string[]): string {
  const unique = [...new Set(types)];
  if (unique.length === 1) return unique[0] as string;
  return unique
    .map((member) => (hasTopLevelUnion(member) ? `(${member})` : member))
    .join(" & ");
}

function hasClosedObjectConstraint(
  schema: unknown,
  root: unknown,
  insideNestedResource = false,
  depth = 0,
  visited = new Set<object>(),
  remainingNodes = { value: maxSchemaNodes },
): boolean {
  if (schema === null || typeof schema !== "object") return false;
  if (Array.isArray(schema)) {
    if (depth > maxSchemaDepth) return true;
    if (visited.has(schema)) return false;
    if (remainingNodes.value <= 0) return true;
    remainingNodes.value -= 1;
    visited.add(schema);
    return schema.some((item) =>
      hasClosedObjectConstraint(
        item,
        root,
        insideNestedResource,
        depth + 1,
        visited,
        remainingNodes,
      ),
    );
  }
  if (depth > maxSchemaDepth) return true;
  if (visited.has(schema)) return false;
  if (remainingNodes.value <= 0) return true;
  remainingNodes.value -= 1;
  visited.add(schema);
  const value = schema as Record<string, unknown>;
  const hasNestedResource =
    insideNestedResource || (schema !== root && Object.hasOwn(value, "$id"));
  if (value.additionalProperties === false) return true;
  let hasClosedChild = false;
  if (Object.hasOwn(value, "$ref")) {
    if (!hasNestedResource) {
      const resolved = resolveLocalRef(value.$ref, root);
      hasClosedChild =
        resolved.found &&
        hasClosedObjectConstraint(
          resolved.target,
          root,
          false,
          depth + 1,
          visited,
          remainingNodes,
        );
    }
  }
  const children = [
    ...(value.properties !== null && typeof value.properties === "object"
      ? Object.values(value.properties)
      : []),
    ...(Object.hasOwn(value, "items") ? [value.items] : []),
    ...(Array.isArray(value.prefixItems) ? value.prefixItems : []),
    ...(Array.isArray(value.allOf) ? value.allOf : []),
    ...(Array.isArray(value.anyOf) ? value.anyOf : []),
    ...(Array.isArray(value.oneOf) ? value.oneOf : []),
  ];
  return (
    hasClosedChild ||
    children.some((child) =>
      hasClosedObjectConstraint(
        child,
        root,
        hasNestedResource,
        depth + 1,
        visited,
        remainingNodes,
      ),
    )
  );
}

function collectOpenObjectBranchFields(
  value: Record<string, unknown>,
  depth: number,
  state: SchemaState,
  hasNestedResource: boolean,
  fields: Map<string, string[]>,
  closedFields: Set<string>,
  required: Set<string>,
  objectTypeEvidence: { found: boolean },
): boolean {
  if (Object.keys(value).some((key) => !allowedObjectCompositionKeys.has(key)))
    return false;
  if (value.type !== undefined && value.type !== "object") return false;
  if (value.type === "object") objectTypeEvidence.found = true;
  if (
    value.additionalProperties !== undefined &&
    value.additionalProperties !== true
  )
    return false;
  if (value.properties !== undefined) {
    if (
      value.properties === null ||
      typeof value.properties !== "object" ||
      Array.isArray(value.properties)
    )
      return false;
    for (const [name, child] of Object.entries(value.properties)) {
      if (!fields.has(name) && fields.size >= maxSchemaNodes) return false;
      const list = fields.get(name) ?? [];
      if (!fields.has(name)) fields.set(name, list);
      list.push(schemaType(child, depth + 1, state, true, hasNestedResource));
      if (hasClosedObjectConstraint(child, state.root, hasNestedResource))
        closedFields.add(name);
    }
  }
  if (value.required !== undefined) {
    if (
      !Array.isArray(value.required) ||
      value.required.length > maxSchemaNodes
    )
      return false;
    for (const item of value.required) {
      if (typeof item !== "string") return false;
      required.add(item);
    }
  }
  if (Object.hasOwn(value, "allOf")) {
    const branches = value.allOf;
    if (
      !Array.isArray(branches) ||
      branches.length === 0 ||
      branches.length > maxSchemaNodes
    )
      return false;
    for (const branch of branches) {
      if (
        !collectOpenObjectBranch(
          branch,
          depth + 1,
          state,
          hasNestedResource,
          fields,
          closedFields,
          required,
          objectTypeEvidence,
        )
      )
        return false;
    }
  }
  return true;
}

function collectOpenObjectBranch(
  schema: unknown,
  depth: number,
  state: SchemaState,
  insideNestedResource: boolean,
  fields: Map<string, string[]>,
  closedFields: Set<string>,
  required: Set<string>,
  objectTypeEvidence: { found: boolean },
): boolean {
  if (
    depth > maxSchemaDepth ||
    state.remainingNodes <= 0 ||
    schema === null ||
    typeof schema !== "object" ||
    Array.isArray(schema)
  )
    return false;
  if (state.ancestors.has(schema)) return false;
  state.remainingNodes -= 1;
  state.ancestors.add(schema);
  try {
    const value = schema as Record<string, unknown>;
    const hasNestedResource =
      insideNestedResource ||
      (schema !== state.root && Object.hasOwn(value, "$id"));
    if (Object.hasOwn(value, "$ref")) {
      if (hasNestedResource) return false;
      if (state.remainingRefExpansions <= 0) return false;
      if (Object.keys(value).some((key) => !refMetadataKeys.has(key)))
        return false;
      const resolved = resolveLocalRef(value.$ref, state.root);
      if (!resolved.found) return false;
      state.remainingRefExpansions -= 1;
      return collectOpenObjectBranch(
        resolved.target,
        depth + 1,
        state,
        false,
        fields,
        closedFields,
        required,
        objectTypeEvidence,
      );
    }
    return collectOpenObjectBranchFields(
      value,
      depth,
      state,
      hasNestedResource,
      fields,
      closedFields,
      required,
      objectTypeEvidence,
    );
  } catch {
    return false;
  } finally {
    state.ancestors.delete(schema);
  }
}

function allOfObjectSchemaType(
  value: Record<string, unknown>,
  depth: number,
  state: SchemaState,
  hasNestedResource: boolean,
): string {
  const fields = new Map<string, string[]>();
  const closedFields = new Set<string>();
  const required = new Set<string>();
  const objectTypeEvidence = { found: false };
  const ok = collectOpenObjectBranchFields(
    value,
    depth,
    state,
    hasNestedResource,
    fields,
    closedFields,
    required,
    objectTypeEvidence,
  );
  if (!ok || !objectTypeEvidence.found) return unknown();
  for (const name of required) {
    if (!fields.has(name)) {
      if (fields.size >= maxSchemaNodes) return unknown();
      fields.set(name, [unknown()]);
    }
  }
  const rendered: string[] = [];
  for (const [name, types] of fields) {
    const key = identifier.test(name) ? name : JSON.stringify(name);
    rendered.push(
      `${key}${required.has(name) ? "" : "?"}: ${
        types.length > 1 && closedFields.has(name)
          ? unknown()
          : intersectFieldTypes(types)
      }`,
    );
  }
  rendered.push("[key: string]: unknown");
  return `{ ${rendered.join("; ")} }`;
}

function objectUnionSchemaType(
  value: Record<string, unknown>,
  unionKey: "anyOf" | "oneOf",
  depth: number,
  state: SchemaState,
  countNodeBudget: boolean,
  hasNestedResource: boolean,
): string | undefined {
  const options = value[unionKey];
  const properties = value.properties;
  const required = value.required;
  const allowedKeys = new Set([
    "type",
    "properties",
    "required",
    "additionalProperties",
    unionKey,
    "$id",
    "$defs",
    "definitions",
    "$schema",
    "title",
    "description",
    "$comment",
    "default",
    "examples",
    "deprecated",
    "readOnly",
    "writeOnly",
  ]);
  if (
    value.type !== "object" ||
    (properties !== undefined &&
      (properties === null ||
        typeof properties !== "object" ||
        Array.isArray(properties))) ||
    (required !== undefined &&
      (!Array.isArray(required) ||
        required.some((name) => typeof name !== "string"))) ||
    (value.additionalProperties !== undefined &&
      value.additionalProperties !== true) ||
    Object.hasOwn(value, unionKey === "anyOf" ? "oneOf" : "anyOf") ||
    Object.keys(value).some((key) => !allowedKeys.has(key)) ||
    !Array.isArray(options) ||
    options.length === 0 ||
    options.length > maxSchemaNodes ||
    options.some((item) =>
      hasClosedObjectConstraint(item, state.root, hasNestedResource),
    )
  )
    return undefined;
  const commonSchema = { ...value };
  delete commonSchema.anyOf;
  delete commonSchema.oneOf;
  // The synthesized schema is not a resource boundary. Keep root-local refs
  // resolvable even when the original root declares an $id.
  delete commonSchema.$id;
  const commonProperties = {
    ...(properties as Record<string, unknown> | undefined),
  };
  for (const name of (required as string[] | undefined) ?? [])
    if (!Object.hasOwn(commonProperties, name)) commonProperties[name] = {};
  commonSchema.properties = commonProperties;
  const common = schemaType(
    commonSchema,
    depth,
    state,
    countNodeBudget,
    hasNestedResource,
  );
  const branches = options.map((item) =>
    schemaType(item, depth + 1, state, countNodeBudget, hasNestedResource),
  );
  const branchUnion = [...new Set(branches)].join(" | ");
  return `${hasTopLevelUnion(common) ? `(${common})` : common} & (${branchUnion})`;
}

function schemaType(
  schema: unknown,
  depth: number,
  state: SchemaState,
  countNodeBudget = false,
  insideNestedResource = false,
): string {
  if (
    depth > maxSchemaDepth ||
    (countNodeBudget && state.remainingNodes <= 0) ||
    schema === null ||
    typeof schema !== "object" ||
    Array.isArray(schema)
  )
    return unknown();
  if (state.ancestors.has(schema)) return unknown();
  if (countNodeBudget) state.remainingNodes -= 1;
  state.ancestors.add(schema);
  try {
    const value = schema as Record<string, unknown>;
    const hasNestedResource =
      insideNestedResource ||
      (schema !== state.root && Object.hasOwn(value, "$id"));
    if (Object.hasOwn(value, "$ref")) {
      if (hasNestedResource) return unknown();
      if (state.remainingRefExpansions <= 0) return unknown();
      if (Object.keys(value).some((key) => !refMetadataKeys.has(key)))
        return unknown();
      const resolved = resolveLocalRef(value.$ref, state.root);
      if (!resolved.found) return unknown();
      state.remainingRefExpansions -= 1;
      return schemaType(resolved.target, depth + 1, state, true);
    }
    if (Object.hasOwn(value, "allOf"))
      return allOfObjectSchemaType(value, depth, state, hasNestedResource);
    if (Object.hasOwn(value, "const"))
      return JSON.stringify(value.const) ?? unknown();
    if (Array.isArray(value.enum)) {
      if (value.enum.length === 0 || value.enum.length > 200) return unknown();
      const literals = value.enum.map((item) => JSON.stringify(item));
      return literals.some((item) => item === undefined)
        ? unknown()
        : [...new Set(literals)].join(" | ");
    }
    for (const unionKey of ["anyOf", "oneOf"] as const) {
      if (Object.hasOwn(value, unionKey)) {
        if (
          value.type === "object" &&
          (value.properties !== undefined ||
            (Array.isArray(value.required) && value.required.length > 0))
        ) {
          const merged = objectUnionSchemaType(
            value,
            unionKey,
            depth,
            state,
            countNodeBudget,
            hasNestedResource,
          );
          if (merged !== undefined) return merged;
        }
        const options = value[unionKey];
        if (
          !Array.isArray(options) ||
          options.length === 0 ||
          options.length > 200
        )
          return unknown();
        return [
          ...new Set(
            options.map((item) =>
              schemaType(
                item,
                depth + 1,
                state,
                countNodeBudget,
                hasNestedResource,
              ),
            ),
          ),
        ].join(" | ");
      }
    }
    if (Array.isArray(value.type)) {
      if (!value.type.length || value.type.length > 20) return unknown();
      return [
        ...new Set(
          value.type.map((kind) =>
            schemaType(
              { ...value, type: kind },
              depth + 1,
              state,
              countNodeBudget,
              hasNestedResource,
            ),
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
        return arraySchemaType(
          value,
          depth,
          state,
          countNodeBudget,
          hasNestedResource,
        );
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
          return `${key}${required.has(name) ? "" : "?"}: ${schemaType(child, depth + 1, state, countNodeBudget, hasNestedResource)}`;
        });
        if (value.additionalProperties !== false) {
          if (
            value.additionalProperties === undefined ||
            value.additionalProperties === true
          )
            fields.push("[key: string]: unknown");
          else
            fields.push(
              `[key: string]: ${schemaType(value.additionalProperties, depth + 1, state, countNodeBudget, hasNestedResource)}`,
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
    state.ancestors.delete(schema);
  }
}

export function schemaToType(schema: unknown): string {
  try {
    return schemaType(schema, 0, {
      root: schema,
      ancestors: new Set(),
      remainingNodes: maxSchemaNodes,
      remainingRefExpansions: maxRefExpansions,
    });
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

function detachedSnapshot(
  value: unknown,
  copies = new Map<object, object>(),
): unknown {
  if (value === null || typeof value !== "object") return value;
  const existing = copies.get(value);
  if (existing !== undefined) return existing;
  const makeCopy = (source: object): object =>
    Array.isArray(source) ? [] : Object.create(Object.getPrototypeOf(source));
  const root = makeCopy(value);
  copies.set(value, root);
  const pending: [object, object][] = [[value, root]];
  while (pending.length > 0) {
    const [source, target] = pending.pop() as [object, object];
    for (const key of Reflect.ownKeys(source)) {
      if (Array.isArray(source) && key === "length") continue;
      const descriptor = Object.getOwnPropertyDescriptor(source, key);
      if (!descriptor) continue;
      const hasValue = "value" in descriptor;
      const value = hasValue ? descriptor.value : Reflect.get(source, key);
      let copiedDescriptor = descriptor;
      if (value !== null && typeof value === "object") {
        const objectValue = value as object;
        let child = copies.get(objectValue);
        if (child === undefined) {
          child = makeCopy(objectValue);
          copies.set(objectValue, child);
          pending.push([objectValue, child]);
        }
        if (hasValue) descriptor.value = child;
        else
          copiedDescriptor = {
            value: child,
            writable: true,
            enumerable: descriptor.enumerable,
            configurable: descriptor.configurable,
          };
      } else if (!hasValue) {
        copiedDescriptor = {
          value,
          writable: true,
          enumerable: descriptor.enumerable,
          configurable: descriptor.configurable,
        };
      }
      Object.defineProperty(target, key, copiedDescriptor);
    }
    if (Array.isArray(source))
      Object.defineProperty(target, "length", {
        value: source.length,
        writable: true,
        enumerable: false,
        configurable: false,
      });
  }
  return root;
}

const fingerprintFields = [
  "name",
  "description",
  "inputSchema",
  "outputSchema",
  "annotations",
] as const;

function snapshotTools(tools: readonly ApiTool[]): readonly ApiTool[] {
  const copies = new Map<object, object>();
  return tools.map(({ server, tool }) => {
    const selected = Object.create(
      Object.getPrototypeOf(tool),
    ) as ToolDefinition;
    for (const field of fingerprintFields) {
      const descriptor = Object.getOwnPropertyDescriptor(tool, field);
      if (!descriptor) continue;
      if ("value" in descriptor) {
        descriptor.value = detachedSnapshot(descriptor.value, copies);
      } else {
        Object.defineProperty(selected, field, {
          value: detachedSnapshot(Reflect.get(tool, field), copies),
          writable: true,
          enumerable: descriptor.enumerable,
          configurable: descriptor.configurable,
        });
        continue;
      }
      Object.defineProperty(selected, field, descriptor);
    }
    return { server, tool: selected };
  });
}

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
      let snapshot: readonly ApiTool[];
      try {
        snapshot = snapshotTools(tools);
      } catch (error) {
        return Promise.reject(error);
      }
      const operation = updateQueue.then(async () => {
        const keys = new Set<string>();
        for (const item of snapshot) {
          const name = item.tool.name;
          if (typeof item.server !== "string" || typeof name !== "string")
            throw new TypeError("Tool server and name must be strings");
          const key = `${item.server}/${name}`;
          if (keys.has(key)) throw new Error(`Duplicate tool key: ${key}`);
          keys.add(key);
        }
        const servers = assignIdentifiers(snapshot.map((item) => item.server));
        const toolNames = assignIdentifiers(
          snapshot.map((item) => item.tool.name as string),
        );
        const staged = new Map<string, Entry>();
        for (const item of snapshot) {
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
