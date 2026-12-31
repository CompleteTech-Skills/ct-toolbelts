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

async function snapshot(library: LibraryRevisionReader) {
  const { entries, unreadable } = await library.list();
  return { entries: entries.map(copyEntry), unreadable: [...unreadable] };
}

const itemPrefix = /^items\[(\d+)\](?=\.|$)/;
const toolPrefix = /^\.tools\[(\d+)\](?=\.|$)/;

type Server = { name: string; tools: (string | null)[]; repeated: Set<string> };

function describeServer(name: string, tools: unknown[]): Server {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  const names = tools.map((tool) => {
    if (
      !tool ||
      typeof tool !== "object" ||
      !("name" in tool) ||
      typeof tool.name !== "string" ||
      !tool.name.trim()
    )
      return null;
    if (seen.has(tool.name)) repeated.add(tool.name);
    seen.add(tool.name);
    return tool.name;
  });
  return { name, tools: names, repeated };
}

// Use the reader's source parser for labels even when a schema error prevents
// readBelt from returning a belt. Duplicate names cannot identify a server.
function readServers(text: string): (Server | null)[] {
  try {
    const { value } = parseBeltSource(text);
    if (
      !value ||
      typeof value !== "object" ||
      !("items" in value) ||
      !Array.isArray(value.items)
    )
      return [];
    const counts = new Map<string, number>();
    const servers = value.items.map((item: unknown) => {
      if (
        !item ||
        typeof item !== "object" ||
        !("kind" in item) ||
        item.kind !== "tool" ||
        !("server" in item) ||
        typeof item.server !== "string" ||
        !item.server.trim()
      )
        return null;
      counts.set(item.server, (counts.get(item.server) ?? 0) + 1);
      const tools =
        "tools" in item && Array.isArray(item.tools) ? item.tools : [];
      return describeServer(item.server, tools);
    });
    return servers.map((server) =>
      server && counts.get(server.name) === 1 ? server : null,
    );
  } catch {
    return [];
  }
}

type Revision = { issues: Issue[]; servers: Map<string, Server> };

function revisionIssues(
  review: LibraryPortabilityEntryReview,
  text: string,
): Revision {
  let byIndex: (Server | null)[] | undefined;
  const servers = new Map<string, Server>();
  const result: Issue[] = [];
  function add(scope: Issue["scope"], problems: BeltProblem[]) {
    for (const problem of problems) {
      const match = itemPrefix.exec(problem.field);
      let server = null;
      if (match) {
        byIndex ??= readServers(text);
        server = byIndex[Number(match[1])];
        if (server) servers.set(server.name, server);
      }
      result.push({ ...problem, scope, server: server?.name ?? null });
    }
  }
  add("shared", review.sharedProblems);
  add("local-only", review.localOnlyProblems);
  add("portable-only", review.portableOnlyProblems);
  return { issues: result, servers };
}

function issueKey(
  { scope, server, field, message, fix }: Issue,
  revision: Revision,
  other: Revision,
): string {
  let tool = null;
  const source = server ? revision.servers.get(server) : undefined;
  if (source) {
    field = field.replace(itemPrefix, "");
    const match = toolPrefix.exec(field);
    const name = match && source.tools[Number(match[1])];
    // A repeat in either copy makes the name ambiguous for both.
    if (
      name &&
      !source.repeated.has(name) &&
      !other.servers.get(source.name)?.repeated.has(name)
    ) {
      tool = name;
      field = field.slice(match[0].length);
    }
  }
  // Duplicate fixes cite the first occurrence, which can move independently.
  const advice = fix.replace(
    /^(Keep the first (?:entry|server|tool)) at \S+ \(line \d+\)/,
    "$1",
  );
  return JSON.stringify([scope, server, tool, field, message, advice]);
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
  const matches = review.entries.filter(
    (candidate) => candidate.id === prior.id,
  );
  const previousReview = await reviewLibraryPortability({
    list: async () => ({ entries: [prior], unreadable: [] }),
  });
  const previous = previousReview.entries[0];
  if (review.unreadable.length || matches.length !== 1 || !previous) {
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
  const current = matches[0];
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
