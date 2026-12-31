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

async function snapshot(library: LibraryRevisionReader, prior: LibraryEntry) {
  const { entries, unreadable } = await library.list();
  const copies = entries.map(copyEntry);
  const review = await reviewLibraryPortability({
    list: async () => ({ entries: copies, unreadable: [...unreadable] }),
  });
  const invalid = new Set(review.unreadable);
  const byId = new Map<string, LibraryEntry>();
  const candidates: LibraryEntry[] = [];
  for (const entry of copies) {
    const { id, name, origin, version } = entry;
    if (!usableIdentity(id)) {
      invalid.add("invalid-library-entry");
      continue;
    }
    if (byId.has(id) || !usableIdentity(name) || !usableIdentity(version))
      invalid.add(id);
    byId.set(id, entry);

    // Only a namesake can be selected, even if a reader reused the ID.
    if (name !== prior.name) continue;
    const other = candidates.find((candidate) => candidate.origin === origin);
    if (other) {
      invalid.add(other.id);
      invalid.add(id);
    } else if (origin === prior.origin) {
      // Reconciliation checks the ID first, then takes the first namesake.
      candidates.unshift(entry);
    } else candidates.push(entry);
  }

  // A wrong label can hide a matching copy. Check the excluded records too,
  // after ruling out duplicate IDs so each review belongs to its own text.
  for (const record of review.entries) {
    if (record.name === prior.name || invalid.has(record.id)) continue;
    const entry = byId.get(record.id);
    if (!entry || "error" in copySource(entry, record)) invalid.add(record.id);
  }
  return {
    entries: candidates,
    unreadable: [...invalid].sort(),
    review,
  };
}

const itemPrefix = /^items\[(\d+)\](?=\.|$)/;
const toolPrefix = /^\.tools\[(\d+)\](?=\.|$)/;
const taskField = /^tasks\[(\d+)\]$/;
const siteField = /^\.found_on\[(\d+)\]$/;

type ListKey = [value: string, occurrence: number];

type Item = {
  key: ListKey;
  server: string | null;
  foundOn?: ListKey[];
  tools?: (ListKey | null)[];
};

function usableIdentity(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

// Count within one list and identity so unrelated insertions never shift a key.
function occurrenceCounter() {
  const counts = new Map<string, number>();
  return (key: string): ListKey => {
    const occurrence = counts.get(key) ?? 0;
    counts.set(key, occurrence + 1);
    return [key, occurrence];
  };
}

function listKeys(values: unknown): ListKey[] {
  if (!Array.isArray(values)) return [];
  const nextKey = occurrenceCounter();
  return values.map((value: unknown) => {
    // Even invalid non-text entries can repeat. Match the reader's treatment
    // of mappings as independent of key order.
    const key = JSON.stringify(value, (_, part: unknown) => {
      if (!part || typeof part !== "object" || Array.isArray(part)) return part;
      return Object.fromEntries(
        Object.entries(part).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
      );
    });
    return nextKey(key);
  });
}

function describeTools(tools: unknown[]) {
  const nextKey = occurrenceCounter();
  return tools.map((tool) => {
    if (
      !tool ||
      typeof tool !== "object" ||
      !("name" in tool) ||
      !usableIdentity(tool.name)
    )
      return null;
    return nextKey(tool.name);
  });
}

function describeItems(items: unknown[]): (Item | null)[] {
  const nextKey = occurrenceCounter();
  return items.map((item, index) => {
    if (!item || typeof item !== "object" || !("kind" in item)) return null;
    if (item.kind === "skill") {
      const repo =
        "repo" in item && usableIdentity(item.repo) ? item.repo : null;
      const path =
        "path" in item && usableIdentity(item.path) ? item.path : null;
      return {
        key: nextKey(
          JSON.stringify(["skill", repo, path, repo && path ? null : index]),
        ),
        server: null,
        foundOn: "found_on" in item ? listKeys(item.found_on) : [],
      };
    }
    if (item.kind !== "tool") return null;
    const server =
      "server" in item && usableIdentity(item.server) ? item.server : null;
    return {
      key: nextKey(JSON.stringify(["tool", server ?? index])),
      server,
      tools: describeTools(
        "tools" in item && Array.isArray(item.tools) ? item.tools : [],
      ),
    };
  });
}

type Revision = {
  issues: Issue[];
  tasks: ListKey[];
  items: (Item | null)[];
};

function revisionIssues(
  review: LibraryPortabilityEntryReview,
  root: object,
): Revision {
  const tasks = "tasks" in root ? listKeys(root.tasks) : [];
  const items =
    "items" in root && Array.isArray(root.items)
      ? describeItems(root.items)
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
  return { issues: result, tasks, items };
}

function fieldKey(field: string, revision: Revision) {
  const task = taskField.exec(field);
  if (task) return ["tasks", revision.tasks[Number(task[1])]];
  const prefix = itemPrefix.exec(field);
  if (!prefix) return field;
  const index = Number(prefix[1]);
  const item = revision.items[index];
  if (!item) return field;

  const relative = field.slice(prefix[0].length);
  const site = siteField.exec(relative);
  const siteKey = site && item.foundOn?.[Number(site[1])];
  if (siteKey) return [item.key, "found_on", siteKey];
  const tool = toolPrefix.exec(relative);
  const toolKey = tool && item.tools?.[Number(tool[1])];
  if (toolKey) return [item.key, toolKey, relative.slice(tool[0].length)];
  return [item.key, relative];
}

function issueKey(
  { scope, field, message, fix }: Issue,
  revision: Revision,
): string {
  // Duplicate fixes cite the first occurrence, which can move independently.
  const advice = fix.replace(
    /^(Keep the first (?:entry|server|tool)) at \S+ \(line \d+\)/,
    "$1",
  );
  return JSON.stringify([scope, fieldKey(field, revision), message, advice]);
}

function compare(previous: Revision, current: Revision): Changes {
  const remaining = new Map<string, Issue[]>();
  for (const issue of previous.issues) {
    const key = issueKey(issue, previous);
    const bucket = remaining.get(key) ?? [];
    bucket.push(issue);
    remaining.set(key, bucket);
  }
  const changes: Changes = { resolved: [], continuing: [], new: [] };
  for (const issue of current.issues) {
    const prior = remaining.get(issueKey(issue, current))?.shift();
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

function copySource(
  entry: LibraryEntry,
  review: LibraryPortabilityEntryReview,
): { root: object } | { error: string } {
  try {
    // A schema error can prevent readBelt from returning the parsed fields.
    // Keep the reader's size and depth limits even for those copies.
    if (review.needsEditing) ensureBeltSourceParseable(entry.text);
    const { value } = parseBeltSource(entry.text);
    if (
      !value ||
      typeof value !== "object" ||
      !("name" in value) ||
      value.name !== entry.name ||
      !("version" in value) ||
      value.version !== entry.version
    )
      return {
        error: "has a name or version that does not match its library record.",
      };
    return { root: value };
  } catch {
    // Both modes stop at the same parse error, before any schema checks.
    const [problem] = review.sharedProblems;
    return {
      error: `could not be parsed at ${location(problem)}. ${problem.message} ${problem.fix}`,
    };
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
  const listing = snapshot(library, prior);
  const selection = await reconcileLibraryRevisionSelection(prior, {
    list: () => listing,
  });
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
  const previousReview = await reviewLibraryPortability({
    list: async () => ({ entries: [prior], unreadable: [] }),
  });
  const previous = previousReview.entries[0];
  if (!previous) return incomplete(previousReview.unreadable);
  const before = copySource(prior, previous);
  if (selection.status === "missing") {
    if ("error" in before)
      return incomplete(
        [prior.id],
        el("p", {}, `Previous copy ${before.error}`),
      );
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
  const { review } = await listing;
  const current = review.entries.find((candidate) => candidate.id === entry.id);
  if (!current) return incomplete([entry.id]);
  const alternative =
    selection.status === "alternative" || entry.origin !== prior.origin;
  const after = copySource(entry, current);
  if ("error" in before || "error" in after) {
    const ids = new Set<string>();
    const details: ViewNode[] = [];
    if ("error" in before) {
      ids.add(prior.id);
      details.push(el("p", {}, `Previous copy ${before.error}`));
    }
    if ("error" in after) {
      ids.add(entry.id);
      details.push(
        el(
          "p",
          {},
          `${alternative ? "Alternative" : "Current"} copy ${after.error}`,
        ),
      );
    }
    return incomplete([...ids], ...details);
  }
  if (alternative) {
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

  const changes = compare(
    revisionIssues(previous, before.root),
    revisionIssues(current, after.root),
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
