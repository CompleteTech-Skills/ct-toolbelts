import type { LibraryEntry } from "../../core/src/belt-library.ts";
import {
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

async function snapshot(library: LibraryRevisionReader, selectedId: string) {
  const { entries, unreadable } = await library.list();
  const copies = entries.map(copyEntry);
  const failures = [...unreadable];
  // Reject ambiguous IDs before selection can choose the first match.
  if (
    !failures.length &&
    copies.filter((entry) => entry.id === selectedId).length > 1
  )
    failures.push(selectedId);
  return { entries: copies, unreadable: failures };
}

const itemPrefix = /^items\[(\d+)\](?=\.|$)/;
const toolPrefix = /^\.tools\[(\d+)\](?=\.|$)/;

type Item = {
  key: string;
  server: string | null;
  tools?: { names: (string | null)[]; repeated: Set<string> };
};

function usableIdentity(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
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

// Use the reader's source parser for labels even when a schema error prevents
// readBelt from returning a belt. Use the same identities as its duplicate checks.
function readItems(text: string): (Item | null)[] {
  try {
    const { value } = parseBeltSource(text);
    if (
      !value ||
      typeof value !== "object" ||
      !("items" in value) ||
      !Array.isArray(value.items)
    )
      return [];
    return value.items.map((item: unknown, index) => {
      if (!item || typeof item !== "object" || !("kind" in item)) return null;
      if (
        item.kind === "skill" &&
        "repo" in item &&
        usableIdentity(item.repo) &&
        "path" in item &&
        usableIdentity(item.path)
      ) {
        return {
          key: JSON.stringify(["skill", item.repo, item.path]),
          server: null,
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
    });
  } catch {
    return [];
  }
}

type Revision = {
  issues: Issue[];
  items: (Item | null)[];
  // A null value marks a repeated identity. Keep each occurrence in items.
  byKey: Map<string, Item | null>;
};

function revisionIssues(
  review: LibraryPortabilityEntryReview,
  text: string,
): Revision {
  let items: (Item | null)[] | undefined;
  const result: Issue[] = [];
  function add(scope: Issue["scope"], problems: BeltProblem[]) {
    for (const problem of problems) {
      const match = itemPrefix.exec(problem.field);
      let server = null;
      if (match) {
        items ??= readItems(text);
        server = items[Number(match[1])]?.server ?? null;
      }
      result.push({ ...problem, scope, server });
    }
  }
  add("shared", review.sharedProblems);
  add("local-only", review.localOnlyProblems);
  add("portable-only", review.portableOnlyProblems);
  const byKey = new Map<string, Item | null>();
  for (const item of items ?? []) {
    if (item) byKey.set(item.key, byKey.has(item.key) ? null : item);
  }
  return { issues: result, items: items ?? [], byKey };
}

function fieldKey(field: string, revision: Revision, other: Revision) {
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

function location(issue: Issue): string {
  return `${issue.field}, line ${issue.line}`;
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
  const listing = snapshot(library, prior.id);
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
  if (selection.status === "incomplete") {
    const message =
      selection.reason === "read-failed"
        ? "The library could not be read. The comparison is incomplete."
        : `The comparison is incomplete. Unreadable records include ${selection.unreadable.join(", ")}.`;
    return { ...unavailable, ...selection, view: screen(message) };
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
  if (
    selection.status === "alternative" ||
    entry.origin !== prior.origin ||
    entry.name !== prior.name
  ) {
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

  const review = await reviewLibraryPortability(reader);
  const current = review.entries.find((candidate) => candidate.id === prior.id);
  const previousReview = await reviewLibraryPortability({
    list: async () => ({ entries: [prior], unreadable: [] }),
  });
  const previous = previousReview.entries[0];
  if (review.unreadable.length || !current || !previous) {
    return {
      ...unavailable,
      status: "incomplete",
      reason: "unreadable-records",
      unreadable: review.unreadable.length ? review.unreadable : [prior.id],
      view: screen(
        "The comparison is incomplete. The library could not identify both revisions reliably.",
      ),
    };
  }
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
