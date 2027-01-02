import type { ToolDefinition } from "../../core/src/tool-fingerprint.ts";
import type { UpdateNotice } from "../../core/src/update-notice.ts";
import {
  compareNestedInputChanges,
  formatInputPath,
  type NestedInputChanges,
  type NestedInputChangesStatus,
} from "./notice-nested-input-changes.ts";
import { el, type ViewElement, type ViewNode } from "./picker-view.ts";

const allowedSchemaKeys = new Set(["type", "properties", "required"]);
const maxNestingDepth = 32;

type ObjectSchema = {
  properties: Record<string, unknown>;
  required: ReadonlySet<string>;
};

export type ObligationStatus =
  "always_required" | "required_when_parent_supplied";

export type AncestorChangeKind = "became_required" | "became_optional";

type AncestorChange = {
  readonly path: string;
  readonly change: AncestorChangeKind;
};

export type ObligationChangePath = {
  readonly path: string;
  readonly beforeStatus: ObligationStatus;
  readonly afterStatus: ObligationStatus;
  readonly beforeNearestOptionalAncestor: string | null;
  readonly afterNearestOptionalAncestor: string | null;
  readonly beforeOptionalAncestors: readonly string[];
  readonly afterOptionalAncestors: readonly string[];
  readonly causedBy: string;
  readonly changedAncestors: readonly string[];
};

export type ObligationChangeGroup = {
  readonly ancestor: string;
  readonly change: AncestorChangeKind;
  readonly paths: readonly ObligationChangePath[];
};

export type OptionalParentObligations = {
  readonly status: NestedInputChangesStatus;
  readonly reason: string | null;
  readonly name: string;
  readonly server: string | null;
  readonly previousVersion: string;
  readonly currentVersion: string;
  readonly changesUrl: string | null;
  readonly changedFields: readonly string[];
  readonly directChanges: NestedInputChanges;
  readonly groups: readonly ObligationChangeGroup[];
};

function record(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null
    ? (value as Record<string, unknown>)
    : null;
}

function objectSchema(value: unknown): ObjectSchema | null {
  const schema = record(value);
  if (schema === null) return null;
  if (Object.keys(schema).some((key) => !allowedSchemaKeys.has(key))) {
    return null;
  }
  if (schema.type !== "object") return null;

  const properties =
    schema.properties === undefined ? {} : record(schema.properties);
  if (properties === null) return null;
  const required = schema.required === undefined ? [] : schema.required;
  if (
    !Array.isArray(required) ||
    required.some((name) => typeof name !== "string") ||
    new Set(required).size !== required.length ||
    required.some((name) => !Object.hasOwn(properties, name))
  ) {
    return null;
  }
  return { properties, required: new Set(required as string[]) };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const object = record(value);
  if (object !== null) {
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(object[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function canonicalObjectSchema(schema: ObjectSchema): string {
  const props = Object.keys(schema.properties)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonical(schema.properties[key])}`)
    .join(",");
  const req = [...schema.required]
    .sort()
    .map((key) => JSON.stringify(key))
    .join(",");
  return `{"properties":{${props}},"required":[${req}],"type":"object"}`;
}

function sameSchema(prior: unknown, current: unknown): boolean {
  const priorObj = objectSchema(prior);
  const currentObj = objectSchema(current);
  if (priorObj !== null && currentObj !== null) {
    return (
      canonicalObjectSchema(priorObj) === canonicalObjectSchema(currentObj)
    );
  }
  return canonical(prior) === canonical(current);
}

function obligationStatus(
  optionalAncestors: readonly string[],
): ObligationStatus {
  return optionalAncestors.length === 0
    ? "always_required"
    : "required_when_parent_supplied";
}

function collectObligationChanges(
  prior: ObjectSchema,
  current: ObjectSchema,
  prefix: readonly string[],
  depth: number,
  beforeOptionalAncestors: readonly string[],
  afterOptionalAncestors: readonly string[],
  changedAncestors: readonly AncestorChange[],
  grouped: Map<
    string,
    {
      ancestor: string;
      change: AncestorChangeKind;
      paths: ObligationChangePath[];
    }
  >,
): void {
  const priorNames = Object.keys(prior.properties).sort();

  for (const name of priorNames) {
    if (!Object.hasOwn(current.properties, name)) continue;
    const pathSegments = [...prefix, name];
    const path = formatInputPath(pathSegments);

    const wasRequired = prior.required.has(name);
    const isRequired = current.required.has(name);
    const priorChild = prior.properties[name];
    const currentChild = current.properties[name];
    const childUnchanged = sameSchema(priorChild, currentChild);

    if (
      changedAncestors.length > 0 &&
      wasRequired &&
      isRequired &&
      childUnchanged
    ) {
      const nearestChange = changedAncestors[changedAncestors.length - 1];
      const key = `${nearestChange.path}\0${nearestChange.change}`;
      let entry = grouped.get(key);
      if (entry === undefined) {
        entry = {
          ancestor: nearestChange.path,
          change: nearestChange.change,
          paths: [],
        };
        grouped.set(key, entry);
      }
      entry.paths.push(
        Object.freeze({
          path,
          beforeStatus: obligationStatus(beforeOptionalAncestors),
          afterStatus: obligationStatus(afterOptionalAncestors),
          beforeNearestOptionalAncestor: beforeOptionalAncestors.at(-1) ?? null,
          afterNearestOptionalAncestor: afterOptionalAncestors.at(-1) ?? null,
          beforeOptionalAncestors: Object.freeze([...beforeOptionalAncestors]),
          afterOptionalAncestors: Object.freeze([...afterOptionalAncestors]),
          causedBy: nearestChange.path,
          changedAncestors: Object.freeze(
            changedAncestors.map((item) => item.path),
          ),
        }),
      );
    }

    const nextChangedAncestors: readonly AncestorChange[] =
      !wasRequired && isRequired
        ? [...changedAncestors, { path, change: "became_required" }]
        : wasRequired && !isRequired
          ? [...changedAncestors, { path, change: "became_optional" }]
          : changedAncestors;

    if (childUnchanged && nextChangedAncestors.length === 0) continue;

    const priorChildSchema = objectSchema(priorChild);
    const currentChildSchema = objectSchema(currentChild);
    if (
      priorChildSchema === null ||
      currentChildSchema === null ||
      depth >= maxNestingDepth
    ) {
      continue;
    }

    const nextBeforeOptionalAncestors = wasRequired
      ? beforeOptionalAncestors
      : [...beforeOptionalAncestors, path];
    const nextAfterOptionalAncestors = isRequired
      ? afterOptionalAncestors
      : [...afterOptionalAncestors, path];

    collectObligationChanges(
      priorChildSchema,
      currentChildSchema,
      pathSegments,
      depth + 1,
      nextBeforeOptionalAncestors,
      nextAfterOptionalAncestors,
      nextChangedAncestors,
      grouped,
    );
  }
}

function freezeGroups(
  grouped: Map<
    string,
    {
      ancestor: string;
      change: AncestorChangeKind;
      paths: ObligationChangePath[];
    }
  >,
): readonly ObligationChangeGroup[] {
  return Object.freeze(
    [...grouped.values()]
      .sort((left, right) => {
        if (left.ancestor !== right.ancestor) {
          return left.ancestor < right.ancestor ? -1 : 1;
        }
        return left.change < right.change ? -1 : 1;
      })
      .map((entry) =>
        Object.freeze({
          ancestor: entry.ancestor,
          change: entry.change,
          paths: Object.freeze(
            [...entry.paths].sort((left, right) =>
              left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
            ),
          ),
        }),
      ),
  );
}

/**
 * Extend nested input schema comparison with effective obligation changes for
 * unchanged required descendants whose ancestor switched between optional and
 * required. Reuses compareNestedInputChanges for direct edits, version binding,
 * and fallback handling. Preserves version, server, and comparison-link context.
 */
export async function compareOptionalParentObligations(
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<OptionalParentObligations | null> {
  const directChanges = await compareNestedInputChanges(notice, before, after);
  if (directChanges === null) return null;

  if (directChanges.status === "fallback") {
    return Object.freeze({
      status: directChanges.status,
      reason: directChanges.reason,
      name: directChanges.name,
      server: directChanges.server,
      previousVersion: directChanges.previousVersion,
      currentVersion: directChanges.currentVersion,
      changesUrl: directChanges.changesUrl,
      changedFields: directChanges.changedFields,
      directChanges,
      groups: Object.freeze([]),
    });
  }

  const prior = objectSchema(before?.inputSchema);
  const current = objectSchema(after?.inputSchema);
  if (prior === null || current === null) {
    return Object.freeze({
      status: "fallback",
      reason: "unsupported input schema shape",
      name: directChanges.name,
      server: directChanges.server,
      previousVersion: directChanges.previousVersion,
      currentVersion: directChanges.currentVersion,
      changesUrl: directChanges.changesUrl,
      changedFields: directChanges.changedFields,
      directChanges,
      groups: Object.freeze([]),
    });
  }

  const grouped = new Map<
    string,
    {
      ancestor: string;
      change: AncestorChangeKind;
      paths: ObligationChangePath[];
    }
  >();
  collectObligationChanges(prior, current, [], 0, [], [], [], grouped);

  return Object.freeze({
    status: directChanges.status,
    reason: directChanges.reason,
    name: directChanges.name,
    server: directChanges.server,
    previousVersion: directChanges.previousVersion,
    currentVersion: directChanges.currentVersion,
    changesUrl: directChanges.changesUrl,
    changedFields: directChanges.changedFields,
    directChanges,
    groups: freezeGroups(grouped),
  });
}

function directChangeRow(label: string, paths: readonly string[]): ViewElement {
  if (paths.length === 1 && !paths[0].includes(", ")) {
    return el("li", {}, `${label}: ${paths[0]}.`);
  }
  return el(
    "li",
    {},
    `${label}:`,
    el("ul", {}, ...paths.map((path) => el("li", {}, path))),
  );
}

function directChangeRows(result: NestedInputChanges): ViewElement[] {
  const groups: ReadonlyArray<readonly [string, readonly string[]]> = [
    ["Added", result.added],
    ["Removed", result.removed],
    ["Now required", result.becameRequired],
    ["Now optional", result.becameOptional],
    ["Changed definition", result.changedDefinitions],
    ["Changed definition (unsupported nested schema)", result.unsupportedPaths],
  ];
  return groups.flatMap(([label, paths]) =>
    paths.length > 0 ? [directChangeRow(label, paths)] : [],
  );
}

function describeObligation(
  status: ObligationStatus,
  nearestOptionalAncestor: string | null,
): string {
  if (status === "always_required" || nearestOptionalAncestor === null) {
    return "always required";
  }
  return `required only when optional parent ${nearestOptionalAncestor} is supplied`;
}

function describeGroupHeading(group: ObligationChangeGroup): string {
  return group.change === "became_required"
    ? `Because ${group.ancestor} became required:`
    : `Because ${group.ancestor} became optional:`;
}

function describeObligationPath(item: ObligationChangePath): string {
  const before = describeObligation(
    item.beforeStatus,
    item.beforeNearestOptionalAncestor,
  );
  const after = describeObligation(
    item.afterStatus,
    item.afterNearestOptionalAncestor,
  );
  return `${item.path}: ${before} -> ${after}.`;
}

function fallbackParagraph(changedFields: readonly string[]): ViewElement {
  return el(
    "p",
    {},
    changedFields.length > 0
      ? `Changed fields: ${changedFields.join(", ")}.`
      : "No comparison is available.",
  );
}

/**
 * Render an informational view section showing direct nested input schema edits
 * and any effective obligation changes for unchanged required descendants whose
 * ancestor switched between optional and required.
 */
export async function optionalParentObligationsSection(
  notice: UpdateNotice,
  before?: ToolDefinition | null,
  after?: ToolDefinition | null,
): Promise<ViewElement | null> {
  const result = await compareOptionalParentObligations(notice, before, after);
  if (result === null) return null;

  const identity =
    result.server !== null
      ? `${result.name} on server ${result.server}`
      : result.name;

  const details: ViewNode[] = [
    el("h3", {}, `tool: ${identity}`),
    el(
      "p",
      {},
      "Previous version: ",
      el("code", {}, result.previousVersion),
      "; current version: ",
      el("code", {}, result.currentVersion),
      ".",
    ),
  ];

  if (result.changesUrl !== null) {
    details.push(
      el("p", {}, el("a", { href: result.changesUrl }, "Compare versions")),
    );
  }

  if (result.status === "detailed") {
    details.push(
      el(
        "section",
        {},
        el("h4", {}, "Input changes"),
        el("ul", {}, ...directChangeRows(result.directChanges)),
      ),
    );
    if (result.groups.length > 0) {
      details.push(
        el(
          "section",
          {},
          el("h4", {}, "Effective obligation changes"),
          el(
            "ul",
            {},
            ...result.groups.map((group) =>
              el(
                "li",
                {},
                describeGroupHeading(group),
                el(
                  "ul",
                  {},
                  ...group.paths.map((item) =>
                    el("li", {}, describeObligationPath(item)),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    }
  } else {
    details.push(fallbackParagraph(result.changedFields));
  }

  return el("section", {}, ...details);
}
