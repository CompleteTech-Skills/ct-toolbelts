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

function identityProblem({ id, name, version }: LibraryEntry) {
  if (!usableIdentity(id)) return "invalid-library-entry";
  if (!usableIdentity(name) || !usableIdentity(version)) return id;
}

function failsOriginCheck(review: LibraryPortabilityEntryReview): boolean {
  const problems =
    review.origin === "saved"
      ? review.localOnlyProblems
      : review.portableOnlyProblems;
  return review.sharedProblems.length > 0 || problems.length > 0;
}

async function snapshot(library: LibraryRevisionReader, prior: LibraryEntry) {
  const listing = await library.list();
  const copies = listing.entries.map(copyEntry);
  const unreadable = [...listing.unreadable];
  const review = await reviewLibraryPortability({
    list: async () => ({ entries: copies, unreadable }),
  });
  const invalid = new Set(review.unreadable);
  const priorProblem = identityProblem(prior);
  if (priorProblem) invalid.add(priorProblem);
  const byId = new Map<string, LibraryEntry>();
  const candidates: LibraryEntry[] = [];
  for (const entry of copies) {
    const { id, name, origin } = entry;
    const problem = identityProblem(entry);
    if (problem) invalid.add(problem);
    if (!usableIdentity(id)) continue;
    if (byId.has(id)) invalid.add(id);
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

  // Check every source, including namesakes. Keep source failures separate
  // from listing errors so reconciliation can identify the copy whose parse
  // error needs to be shown. Only namesakes need their parsed data retained.
  const failedSources: string[] = [];
  const checked = new Map<
    string,
    {
      review: LibraryPortabilityEntryReview;
      source: ReturnType<typeof copySource>;
    }
  >();
  for (const record of review.entries) {
    const entry = byId.get(record.id);
    if (!entry || invalid.has(record.id)) continue;
    const source = copySource(entry, record);
    // Schema problems on the selected copy are the subject of the comparison.
    // An alternative must first be readable in its own library mode.
    const alternative =
      record.name === prior.name &&
      (record.id !== prior.id || record.origin !== prior.origin);
    if ("error" in source || (alternative && failsOriginCheck(record)))
      failedSources.push(record.id);
    if (record.name === prior.name)
      checked.set(record.id, { review: record, source });
  }
  return {
    entries: candidates,
    unreadable: [...invalid],
    failedSources,
    checked,
  };
}

const itemPrefix = /^items\[(\d+)\](?=\.|$)/;
const toolPrefix = /^\.tools\[(\d+)\](?=\.|$)/;
const taskField = /^tasks\[(\d+)\]$/;
const siteField = /^\.found_on\[(\d+)\]$/;

type ListKey = [value: string, occurrence: number];

type Member = {
  key: ListKey;
  valueKey: ListKey;
  needsMatch: boolean;
  reorderedKey?: string;
};

type Item = Member & {
  server: string | null;
  foundOn?: ListKey[];
  tools?: Member[];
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

// Even invalid non-text entries can repeat. Match the reader's treatment
// of mappings as independent of key order.
function canonicalValue(value: unknown): string {
  return JSON.stringify(value, (_, part: unknown) => {
    if (!part || typeof part !== "object" || Array.isArray(part)) return part;
    return Object.fromEntries(
      Object.entries(part).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  });
}

function listKeys(values: unknown): ListKey[] {
  if (!Array.isArray(values)) return [];
  const nextKey = occurrenceCounter();
  return values.map((value: unknown) => nextKey(canonicalValue(value)));
}

function reorderedItemKey(
  item: object,
  field: "found_on" | "tools",
  children: ListKey[],
) {
  if (children.length < 2) return;
  // Sort only this list's values. Keep repeats and every other item field.
  return canonicalValue({
    ...item,
    [field]: children.map(([value]) => value).sort(),
  });
}

function memberKeys(values: unknown[]) {
  const valueKeys = listKeys(values);
  const nextKey = occurrenceCounter();
  return (index: number, ...identity: (string | null)[]): Member => {
    const incomplete = identity.includes(null);
    const id = JSON.stringify(identity);
    return {
      key: incomplete ? [id, index] : nextKey(id),
      valueKey: valueKeys[index],
      needsMatch: incomplete,
    };
  };
}

function describeTools(tools: unknown[]) {
  const keys = memberKeys(tools);
  return tools.map((tool, index) => {
    const name =
      tool &&
      typeof tool === "object" &&
      "name" in tool &&
      usableIdentity(tool.name)
        ? tool.name
        : null;
    return keys(index, name);
  });
}

function describeItems(items: unknown[]): Item[] {
  const keys = memberKeys(items);
  return items.map((item, index) => {
    if (
      !item ||
      typeof item !== "object" ||
      !("kind" in item) ||
      (item.kind !== "skill" && item.kind !== "tool")
    )
      return { ...keys(index, null), server: null };
    if (item.kind === "skill") {
      const repo =
        "repo" in item && usableIdentity(item.repo) ? item.repo : null;
      const path =
        "path" in item && usableIdentity(item.path) ? item.path : null;
      const member = keys(index, "skill", repo, path);
      const foundOn = "found_on" in item ? listKeys(item.found_on) : [];
      if (member.needsMatch)
        member.reorderedKey = reorderedItemKey(item, "found_on", foundOn);
      return { ...member, server: null, foundOn };
    }
    const server =
      "server" in item && usableIdentity(item.server) ? item.server : null;
    const member = keys(index, "tool", server);
    const tools = describeTools(
      "tools" in item && Array.isArray(item.tools) ? item.tools : [],
    );
    if (member.needsMatch)
      member.reorderedKey = reorderedItemKey(
        item,
        "tools",
        tools.map((tool) => tool.valueKey),
      );
    return { ...member, server, tools };
  });
}

// Reserve exact matches, then match reordered children. Unmatched members
// retain their partial identity and position as a last resort.
function pairIncomplete(previous: Member[], current: Member[]) {
  function reserve(keyOf: (member: Member) => string | undefined) {
    const byValue = new Map<string, Member[]>();
    // Pop in occurrence order, counting only members left in this pass.
    for (let i = previous.length - 1; i >= 0; i--) {
      const prior = previous[i];
      if (!prior.needsMatch) continue;
      const key = keyOf(prior);
      if (key === undefined) continue;
      const bucket = byValue.get(key) ?? [];
      bucket.push(prior);
      byValue.set(key, bucket);
    }
    for (const [index, member] of current.entries()) {
      if (!member.needsMatch) continue;
      const key = keyOf(member);
      if (key === undefined) continue;
      const prior = byValue.get(key)?.pop();
      if (!prior) continue;
      prior.key = ["matched", index];
      member.key = prior.key;
      prior.needsMatch = member.needsMatch = false;
    }
  }
  reserve((member) => member.valueKey[0]);
  reserve((member) => member.reorderedKey);
}

type Revision = {
  issues: Issue[];
  tasks: ListKey[];
  items: Item[];
  literalFields: Map<string, Issue>;
};

function revisionIssues(
  review: LibraryPortabilityEntryReview,
  root: object,
): Revision {
  const tasks = "tasks" in root ? listKeys(root.tasks) : [];
  const rawItems: unknown[] =
    "items" in root && Array.isArray(root.items) ? root.items : [];
  const items = describeItems(rawItems);
  const literalFields = new Map<string, Issue>();
  const result: Issue[] = [];
  function add(scope: Issue["scope"], problems: BeltProblem[]) {
    for (const problem of problems) {
      const match = itemPrefix.exec(problem.field);
      const server = match ? (items[Number(match[1])]?.server ?? null) : null;
      const issue = { ...problem, scope, server };
      result.push(issue);
      // The reader reports unknown item keys before visiting tools. When a
      // literal key and a nested field print identically, only the first
      // unknown field belongs to the item itself.
      if (match && problem.message === "Unknown field.") {
        const item = rawItems[Number(match[1])];
        const key = problem.field.slice(match[0].length + 1);
        if (
          item &&
          typeof item === "object" &&
          Object.hasOwn(item, key) &&
          !literalFields.has(problem.field)
        )
          literalFields.set(problem.field, issue);
      }
    }
  }
  add("shared", review.sharedProblems);
  add("local-only", review.localOnlyProblems);
  add("portable-only", review.portableOnlyProblems);
  return { issues: result, tasks, items, literalFields };
}

function fieldKey(issue: Issue, revision: Revision) {
  const { field } = issue;
  const task = taskField.exec(field);
  if (task) return ["tasks", revision.tasks[Number(task[1])]];
  const prefix = itemPrefix.exec(field);
  if (!prefix) return field;
  const index = Number(prefix[1]);
  const item = revision.items[index];
  if (!item) return field;

  const relative = field.slice(prefix[0].length);
  if (revision.literalFields.get(field) === issue) return [item.key, relative];
  // Only the reader's uniqueItems check compares entire entries. Repeated
  // names and repository/path pairs still follow their own occurrences.
  const duplicate = issue.message === "Duplicate entry.";
  if (duplicate && !relative) return ["items", item.valueKey];
  const site = siteField.exec(relative);
  const siteKey = site && item.foundOn?.[Number(site[1])];
  if (siteKey) return [item.key, "found_on", siteKey];
  const tool = toolPrefix.exec(relative);
  const member = tool && item.tools?.[Number(tool[1])];
  if (member)
    return [
      item.key,
      duplicate ? member.valueKey : member.key,
      relative.slice(tool[0].length),
    ];
  return [item.key, relative];
}

function issueKey(issue: Issue, revision: Revision): string {
  const { scope, message, fix } = issue;
  // Duplicate fixes cite the first occurrence, which can move independently.
  const advice = fix.replace(
    /^(Keep the first (?:entry|server|tool)) at \S+ \(line \d+\)/,
    "$1",
  );
  return JSON.stringify([scope, fieldKey(issue, revision), message, advice]);
}

function compare(previous: Revision, current: Revision): Changes {
  pairIncomplete(previous.items, current.items);
  const previousItems = new Map(
    previous.items.map((item) => [JSON.stringify(item.key), item]),
  );
  for (const item of current.items) {
    const prior = previousItems.get(JSON.stringify(item.key));
    if (prior?.tools && item.tools) pairIncomplete(prior.tools, item.tools);
  }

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
  let prior: LibraryEntry | undefined;
  function screen(message: string, ...details: ViewNode[]): PickerView {
    const body: ViewNode[] = [];
    if (prior) {
      body.push(
        el(
          "p",
          {},
          `${prior.name} · ${prior.origin} copy · version ${prior.version}`,
        ),
      );
    }
    body.push(
      el("p", {}, message),
      ...details,
      el("p", {}, EXPORT_CLEARANCE_NOTICE),
    );
    return { title: "Belt portability", body, announcement: message };
  }

  const unavailable = { changes: null, exportCleared: false } as const;
  function readFailed(): LibraryPortabilityRevisionReturn {
    return {
      ...unavailable,
      status: "incomplete",
      reason: "read-failed",
      unreadable: [],
      view: screen(
        "The library could not be read. The comparison is incomplete.",
      ),
    };
  }

  try {
    prior = copyEntry(selected);
  } catch {
    return readFailed();
  }
  const listing = snapshot(library, prior);
  const selection = await reconcileLibraryRevisionSelection(prior, {
    list: () => listing,
  });
  if (selection.status === "incomplete" && selection.reason === "read-failed")
    return readFailed();

  const snapshotResult = await listing;
  const ids = new Set([
    ...snapshotResult.unreadable,
    ...snapshotResult.failedSources,
  ]);
  const details: ViewNode[] = [];
  function incomplete(): LibraryPortabilityRevisionReturn {
    const unreadable = [...ids].sort();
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

  if (selection.status === "incomplete") return incomplete();
  const previousReview = await reviewLibraryPortability({
    list: async () => ({ entries: [prior], unreadable: [] }),
  });
  const previous = previousReview.entries[0];
  if (!previous) {
    ids.add(prior.id);
    return incomplete();
  }
  const before = copySource(prior, previous);
  if ("error" in before) {
    ids.add(prior.id);
    details.push(el("p", {}, `Previous copy ${before.error}`));
  }

  if (selection.status === "missing") {
    if (ids.size) return incomplete();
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
  const copy = snapshotResult.checked.get(entry.id);
  if (!copy) {
    ids.add(entry.id);
    return incomplete();
  }
  const { review: current, source: after } = copy;
  const alternative =
    selection.status === "alternative" || entry.origin !== prior.origin;
  if ("error" in after) {
    details.push(
      el(
        "p",
        {},
        `${alternative ? "Alternative" : "Current"} copy ${after.error}`,
      ),
    );
  }
  if (ids.size || "error" in before || "error" in after) return incomplete();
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
