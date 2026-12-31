import type { LibraryEntry } from "../../core/src/belt-library.ts";
import {
  ensureBeltSourceParseable,
  parseBeltSource,
  type BeltProblem,
} from "../../core/src/belt-reader.ts";
import {
  EXPORT_CLEARANCE_NOTICE,
  reviewLibraryPortability,
  type LibraryPortabilityEntryReview,
} from "../../core/src/library-portability-review.ts";
import {
  reconcileLibraryRevisionSelection,
  type LibraryRevisionReader,
  type LibraryRevisionSelection,
} from "../../core/src/library-revision-selection.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

type Issue = BeltProblem & {
  scope: "shared" | "local-only" | "portable-only";
  server: string | null;
};

type Changes = {
  resolved: Issue[];
  continuing: { previous: Issue; current: Issue }[];
  new: Issue[];
};

export type LibraryPortabilityRevisionReturn = {
  exportCleared: false;
  view: PickerView;
} & (
  | {
      status: "unchanged" | "revised";
      differences: Extract<
        LibraryRevisionSelection,
        { entry: LibraryEntry }
      >["differences"];
      previous: LibraryPortabilityEntryReview;
      current: LibraryPortabilityEntryReview;
      changes: Changes;
    }
  | ({ changes: null } & (
      | Extract<LibraryRevisionSelection, { status: "missing" | "incomplete" }>
      | { status: "alternative"; alternative: Omit<LibraryEntry, "text"> }
    ))
);

function copyEntry({
  id,
  origin,
  name,
  version,
  storedAt,
  text,
}: LibraryEntry): LibraryEntry {
  return { id, origin, name, version, storedAt, text };
}

async function snapshot(library: LibraryRevisionReader) {
  const { entries, unreadable } = await library.list();
  return { entries: entries.map(copyEntry), unreadable: [...unreadable] };
}

const itemPrefix = /^items\[(\d+)\](?=\.|$)/;
const toolPrefix = /^\.tools\[(\d+)\](?=\.|$)/;
const taskField = /^tasks\[(\d+)\]$/;
const siteField = /^\.found_on\[(\d+)\]$/;

type ListKey = [value: string, occurrence: number];

type Item = {
  key: string;
  server: string | null;
  foundOn?: ListKey[];
  tools?: { names: (string | null)[]; repeated: Set<string> };
};

function usableIdentity(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function listKeys(values: unknown): ListKey[] {
  if (!Array.isArray(values)) return [];
  const counts = new Map<string, number>();
  return values.map((value: unknown) => {
    // Even invalid non-text entries can repeat. Match the reader's treatment
    // of mappings as independent of key order.
    const key = JSON.stringify(value, (_, part: unknown) => {
      if (!part || typeof part !== "object" || Array.isArray(part)) return part;
      return Object.fromEntries(
        Object.entries(part).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      );
    });
    const occurrence = counts.get(key) ?? 0;
    counts.set(key, occurrence + 1);
    return [key, occurrence];
  });
}

function describeTools(tools: unknown[]) {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  const names = tools.map((tool) => {
    if (
      !tool ||
      typeof tool !== "object" ||
      !("name" in tool) ||
      !usableIdentity(tool.name)
    )
      return null;
    if (seen.has(tool.name)) repeated.add(tool.name);
    seen.add(tool.name);
    return tool.name;
  });
  return { names, repeated };
}

function describeItem(item: unknown, index: number): Item | null {
  if (!item || typeof item !== "object" || !("kind" in item)) return null;
  if (item.kind === "skill") {
    const repo = "repo" in item && usableIdentity(item.repo) ? item.repo : null;
    const path = "path" in item && usableIdentity(item.path) ? item.path : null;
    return {
      key: JSON.stringify(["skill", repo, path, repo && path ? null : index]),
      server: null,
      foundOn: "found_on" in item ? listKeys(item.found_on) : [],
    };
  }
  if (item.kind !== "tool") return null;
  const server =
    "server" in item && usableIdentity(item.server) ? item.server : null;
  return {
    key: JSON.stringify(["tool", server ?? index]),
    server,
    tools: describeTools(
      "tools" in item && Array.isArray(item.tools) ? item.tools : [],
    ),
  };
}

type Revision = {
  issues: Issue[];
  tasks: ListKey[];
  items: (Item | null)[];
  // A null value marks a repeated identity. Keep each occurrence in items.
  byKey: Map<string, Item | null>;
};

function revisionIssues(
  review: LibraryPortabilityEntryReview,
  text: string,
): Revision {
  // Both sources parsed, but a schema error can prevent readBelt from
  // returning the values needed to identify a moved list entry.
  const value = review.needsEditing ? parseBeltSource(text).value : null;
  const root = value && typeof value === "object" ? value : {};
  const tasks = "tasks" in root ? listKeys(root.tasks) : [];
  const items =
    "items" in root && Array.isArray(root.items)
      ? root.items.map(describeItem)
      : [];
  const result: Issue[] = [];
  function add(scope: Issue["scope"], problems: BeltProblem[]) {
    for (const problem of problems) {
      const match = itemPrefix.exec(problem.field);
      const server = match ? (items[Number(match[1])]?.server ?? null) : null;
      result.push({ ...problem, scope, server });
    }
  }
  add("shared", review.sharedProblems);
  add("local-only", review.localOnlyProblems);
  add("portable-only", review.portableOnlyProblems);
  const byKey = new Map<string, Item | null>();
  for (const item of items) {
    if (item) byKey.set(item.key, byKey.has(item.key) ? null : item);
  }
  return { issues: result, tasks, items, byKey };
}

function fieldKey(field: string, revision: Revision, other: Revision) {
  const task = taskField.exec(field);
  if (task) return ["tasks", revision.tasks[Number(task[1])]];
  const prefix = itemPrefix.exec(field);
  if (!prefix) return field;
  const index = Number(prefix[1]);
  const item = revision.items[index];
  if (!item) return field;

  // Retain the identity and add a position on both sides if either repeats it.
  const peer = other.byKey.get(item.key);
  const repeated = revision.byKey.get(item.key) === null || peer === null;
  const itemKey = [item.key, repeated ? index : null];
  const relative = field.slice(prefix[0].length);
  const site = siteField.exec(relative);
  const siteKey = site && item.foundOn?.[Number(site[1])];
  if (siteKey) return [itemKey, "found_on", siteKey];
  const tool = toolPrefix.exec(relative);
  if (!tool || !item.tools) return [itemKey, relative];
  const toolIndex = Number(tool[1]);
  const name = item.tools.names[toolIndex];
  if (!name) return [itemKey, relative];

  const counterpart = repeated ? other.items[index] : peer;
  const repeatedTool =
    item.tools.repeated.has(name) || counterpart?.tools?.repeated.has(name);
  const toolKey = [name, repeatedTool ? toolIndex : null];
  return [itemKey, toolKey, relative.slice(tool[0].length)];
}

function issueKey(
  { scope, field, message, fix }: Issue,
  revision: Revision,
  other: Revision,
): string {
  // Duplicate fixes cite the first occurrence, which can move independently.
  const advice = fix.replace(
    /^(Keep the first (?:entry|server|tool)) at \S+ \(line \d+\)/,
    "$1",
  );
  return JSON.stringify([
    scope,
    fieldKey(field, revision, other),
    message,
    advice,
  ]);
}

function compare(previous: Revision, current: Revision): Changes {
  const remaining = new Map<string, Issue[]>();
  for (const issue of previous.issues) {
    const key = issueKey(issue, previous, current);
    const bucket = remaining.get(key) ?? [];
    bucket.push(issue);
    remaining.set(key, bucket);
  }
  const changes: Changes = { resolved: [], continuing: [], new: [] };
  for (const issue of current.issues) {
    const prior = remaining.get(issueKey(issue, current, previous))?.shift();
    if (prior) changes.continuing.push({ previous: prior, current: issue });
    else changes.new.push(issue);
  }
  for (const bucket of remaining.values()) changes.resolved.push(...bucket);
  return changes;
}

const checks = {
  shared: "Local and portable checks.",
  "local-only": "Local check.",
  "portable-only": "Portable check.",
};

function location(issue: BeltProblem): string {
  return `${issue.field}, line ${issue.line}`;
}

function parseErrors(
  label: string,
  text: string,
  review: LibraryPortabilityEntryReview,
): ViewNode[] {
  try {
    ensureBeltSourceParseable(text);
    return [];
  } catch {
    // Both modes stop at the same parse error, before any schema checks.
    const [problem] = review.sharedProblems;
    return [
      el(
        "p",
        {},
        `${label} copy could not be parsed at ${location(problem)}. ${problem.message} ${problem.fix}`,
      ),
    ];
  }
}

function section(
  title: "Resolved" | "Continuing" | "New",
  problems: Issue[] | Changes["continuing"],
): ViewNode[] {
  if (!problems.length) return [];
  const groups = new Map<string | null, ViewNode[]>();
  for (const problem of problems) {
    const issue = "current" in problem ? problem.current : problem;
    const items = groups.get(issue.server) ?? [];
    const details = [checks[issue.scope], issue.message];
    if (title === "Resolved") {
      details.push(`Previously at ${location(issue)}.`);
    } else {
      details.push(`Now at ${location(issue)}.`);
      if (
        "previous" in problem &&
        location(problem.previous) !== location(issue)
      ) {
        details.push(`Previously at ${location(problem.previous)}.`);
      }
      details.push(issue.fix);
    }
    items.push(el("li", {}, details.join(" ")));
    groups.set(issue.server, items);
  }
  const nodes: ViewNode[] = [el("h2", {}, `${title} (${problems.length})`)];
  for (const [server, items] of groups) {
    nodes.push(
      el("h3", {}, server ? `Server ${server}` : "Other fields"),
      el("ul", {}, ...items),
    );
  }
  return nodes;
}

/** Compare the retained copy with one read-only snapshot, never with a namesake. */
export async function reviewLibraryPortabilityRevisionReturn(
  selected: LibraryEntry,
  library: LibraryRevisionReader,
): Promise<LibraryPortabilityRevisionReturn> {
  const prior = copyEntry(selected);
  const listing = snapshot(library);
  const reader = { list: () => listing };
  const selection = await reconcileLibraryRevisionSelection(prior, reader);
  function screen(message: string, ...details: ViewNode[]): PickerView {
    return {
      title: "Belt portability",
      body: [
        el(
          "p",
          {},
          `${prior.name} · ${prior.origin} copy · version ${prior.version}`,
        ),
        el("p", {}, message),
        ...details,
        el("p", {}, EXPORT_CLEARANCE_NOTICE),
      ],
      announcement: message,
    };
  }

  const unavailable = { changes: null, exportCleared: false } as const;
  function incomplete(
    unreadable: readonly string[],
    ...details: ViewNode[]
  ): LibraryPortabilityRevisionReturn {
    return {
      ...unavailable,
      status: "incomplete",
      reason: "unreadable-records",
      unreadable,
      view: screen(
        `The comparison is incomplete. Unreadable records include ${unreadable.join(", ")}.`,
        ...details,
      ),
    };
  }

  if (selection.status === "incomplete") {
    if (selection.reason === "unreadable-records")
      return incomplete(selection.unreadable);
    return {
      ...unavailable,
      ...selection,
      view: screen(
        "The library could not be read. The comparison is incomplete.",
      ),
    };
  }
  if (selection.status === "missing") {
    return {
      ...unavailable,
      status: "missing",
      view: screen("The selected copy is missing from the library."),
    };
  }

  const entry =
    selection.status === "alternative"
      ? selection.alternative
      : selection.entry;
  // Selection takes the first match. Check its ID across the entire snapshot,
  // including records with a different name or origin.
  if (!usableIdentity(entry.id)) return incomplete(["invalid-library-entry"]);
  if (
    (await listing).entries.filter((candidate) => candidate.id === entry.id)
      .length !== 1
  )
    return incomplete([entry.id]);

  const review = await reviewLibraryPortability(reader);
  if (review.unreadable.length) return incomplete(review.unreadable);
  const current = review.entries.find((candidate) => candidate.id === entry.id);
  if (!current) return incomplete([entry.id]);
  if (
    selection.status === "alternative" ||
    entry.origin !== prior.origin ||
    entry.name !== prior.name
  ) {
    const errors = parseErrors("Alternative", entry.text, current);
    if (errors.length) return incomplete([entry.id], ...errors);
    const { id, origin, name, version, storedAt } = entry;
    return {
      ...unavailable,
      status: "alternative",
      alternative: { id, origin, name, version, storedAt },
      view: screen(
        `An alternative ${origin} copy of ${name} exists at version ${version}. Review it separately. No comparison was made.`,
      ),
    };
  }

  const previousReview = await reviewLibraryPortability({
    list: async () => ({ entries: [prior], unreadable: [] }),
  });
  const previous = previousReview.entries[0];
  if (!previous) return incomplete([prior.id]);
  const errors = [
    ...parseErrors("Previous", prior.text, previous),
    ...parseErrors("Current", entry.text, current),
  ];
  if (errors.length) return incomplete([entry.id], ...errors);
  const changes = compare(
    revisionIssues(previous, prior.text),
    revisionIssues(current, entry.text),
  );
  const { status, differences } = selection;
  const message =
    status === "unchanged"
      ? "The selected copy is unchanged."
      : differences.version
        ? `The current version is ${current.version}.`
        : "The text changed at the same version.";
  return {
    status,
    differences,
    previous,
    current,
    changes,
    exportCleared: false,
    view: screen(
      message,
      el(
        "p",
        {},
        current.formatPortable
          ? "The current copy passes the format checks."
          : "The current copy needs editing.",
      ),
      ...section("Resolved", changes.resolved),
      ...section("Continuing", changes.continuing),
      ...section("New", changes.new),
    ),
  };
}
