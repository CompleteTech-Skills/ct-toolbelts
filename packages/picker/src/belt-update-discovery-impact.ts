import { createHash } from "node:crypto";
import type { BeltOrigin, LibraryEntry } from "../../core/src/belt-library.ts";
import { readBelt } from "../../core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  type BeltUpdateLibrary,
  type BeltUpdateOffer,
  type BeltUpdateResult,
} from "../../core/src/belt-update-offer.ts";
import {
  taskText,
  type FieldOrigin,
  type IndexEntry,
} from "../../core/src/index-entry.ts";
import { inferFields } from "../../core/src/infer-fields.ts";
import type { LibraryIndividualReader } from "../../core/src/library-individual-read-reconciliation.ts";
import {
  readLibrarySearchSnapshot,
  type BeltLibraryReader,
} from "../../core/src/library-search-snapshot.ts";
import { el, type PickerView, type ViewNode } from "./picker-view.ts";

type DiscoveryBelt = Pick<LibraryEntry, "name" | "origin" | "version"> & {
  tasks: readonly string[];
  category: string | null;
  taskFilters: readonly string[];
  taskFilterOrigin: FieldOrigin | null;
  categoryFilter: string | null;
  categoryFilterOrigin: FieldOrigin | null;
};

type DiscoveryChoice = {
  status: BeltUpdateResult["status"] | "unavailable";
  problem: string | null;
  result: DiscoveryBelt | null;
  /** Whether the projected search listing includes the write. */
  resultListed: boolean;
  /** Details of the original retained separately, subject to searchBasis. */
  original: DiscoveryBelt | null;
  /** Projected outcome of refreshing the picker from the whole library. */
  pickerRefresh: "refreshed" | "preserved" | "unconfirmed";
};

export type BeltUpdateDiscoveryImpact = {
  reviewed: Pick<LibraryEntry, "name" | "origin" | "version">;
  proposedName: string;
  /** Null when the reviewed text could not be checked. */
  baseChanged: boolean | null;
  /** ID reads without a matching live listing cannot establish visibility. */
  searchBasis: "live" | "supplied" | "unconfirmed";
  update: DiscoveryChoice;
  saveAsNew: DiscoveryChoice;
};

function parse(text: string, origin: BeltOrigin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function matchesReview(
  current: LibraryEntry | undefined | null,
  reviewed: LibraryEntry,
): boolean {
  return (
    current?.id === reviewed.id &&
    current.origin === reviewed.origin &&
    current.name === reviewed.name &&
    current.version === reviewed.version &&
    current.text === reviewed.text
  );
}

type DiscoveryListing = {
  entries: readonly LibraryEntry[];
  /** The unreadable filenames returned by list(). */
  unreadable?: readonly string[];
  /** Omit if the library directory's filename comparison rules are unknown. */
  caseSensitiveFilenames?: boolean;
  /** Canonical reads and, when available, a fresh listing of the same library. */
  reader?: Pick<BeltUpdateLibrary, "get"> &
    LibraryIndividualReader &
    Partial<BeltLibraryReader>;
};

type DiscoveryInput = DiscoveryListing & {
  offer: BeltUpdateOffer;
  proposedName: string;
};

type PreviewResult =
  BeltUpdateResult | { status: "unavailable"; problems: string[] };

class DestinationUnavailable extends Error {}

const validId = /^[a-f0-9]{64}$/;

async function refreshListing(reader: DiscoveryListing["reader"]) {
  try {
    return await reader?.list?.();
  } catch {
    // A failed directory read need not prevent either canonical ID check.
    return undefined;
  }
}

type IdRead = LibraryEntry | "missing" | "unreadable";

async function readById(
  reader: LibraryIndividualReader,
  id: string,
): Promise<IdRead> {
  try {
    return (await reader.readOrThrow(id)) ?? "missing";
  } catch {
    return "unreadable";
  }
}

// list() only considers the literal ".json" suffix. A negative listing
// cannot rule out aliases such as ".JSON" on case-insensitive storage.
async function readOriginal(
  id: string,
  { reader, entries, unreadable, caseSensitiveFilenames }: DiscoveryListing,
): Promise<IdRead | null> {
  if (!validId.test(id)) return "missing";
  if (reader) {
    try {
      // Match replaceIfUnchanged's get() semantics for the update, but
      // distinguish absence from malformed content for the picker refresh.
      return (await reader.get(id)) ?? readById(reader, id);
    } catch {
      return null;
    }
  }
  const listed = entries.find((entry) => entry.id === id);
  if (listed) return listed;
  if (
    caseSensitiveFilenames &&
    unreadable &&
    !unreadable.includes(`${id}.json`)
  )
    return "missing";
  return null;
}

function matchesDestinationFile(
  file: string,
  id: string,
  includeAliases: boolean,
): boolean {
  return (includeAliases ? file.toLowerCase() : file) === `${id}.json`;
}

async function checkDestination(
  next: LibraryEntry,
  { reader, entries, unreadable, caseSensitiveFilenames }: DiscoveryListing,
): Promise<IdRead> {
  if (reader) return readById(reader, next.id);
  const existing = entries.find(
    (entry) =>
      entry.id === next.id ||
      (entry.origin === next.origin && entry.name === next.name),
  );
  if (existing) return existing;
  if (!unreadable) {
    throw new DestinationUnavailable(
      "The saved destination could not be checked.",
    );
  }
  if (
    unreadable.some((file) =>
      matchesDestinationFile(file, next.id, caseSensitiveFilenames === false),
    )
  ) {
    throw new DestinationUnavailable(
      "The listing marks the saved destination as unreadable. No copy would be added.",
    );
  }
  if (!caseSensitiveFilenames) {
    throw new DestinationUnavailable(
      "The saved destination could not be confirmed. The listing may omit files with different capitalization.",
    );
  }
  return "missing";
}

// Check both answers before projecting either write. Only a valid copy
// reaches put(), where we can check its exact destination by ID.
async function previewWrites(input: DiscoveryInput) {
  const { offer, proposedName } = input;
  const reviewed = offer.entry;
  const original = await readOriginal(reviewed.id, input);
  const current = typeof original === "string" ? undefined : original;
  const parsed = parse(reviewed.text, reviewed.origin);
  const reads = new Map<string, IdRead>();
  reads.set(reviewed.id, original ?? "unreadable");

  function prepare(
    text: string,
    origin: BeltOrigin,
  ): LibraryEntry | { status: "invalid"; problems: string[] } {
    const parsed = parse(text, origin);
    if (!parsed.ok)
      return {
        status: "invalid",
        problems: parsed.problems.map((problem) => problem.message),
      };
    const { name, version } = parsed.belt;
    return {
      id: createHash("sha256").update(`${origin}\0${name}`).digest("hex"),
      origin,
      name,
      version,
      text,
      storedAt: reviewed.storedAt,
    };
  }

  const library: BeltUpdateLibrary = {
    async get(id) {
      const read = reads.get(id);
      return typeof read === "object" ? read : undefined;
    },
    async put(text, origin) {
      const next = prepare(text, origin);
      if ("status" in next) return next;
      const destination = await checkDestination(next, input);
      reads.set(next.id, destination);
      if (destination === "unreadable") {
        throw new DestinationUnavailable(
          "The saved destination could not be confirmed because it could not be read.",
        );
      }
      if (destination === "missing") return { status: "stored", entry: next };
      return { status: "exists", entry: destination };
    },
    async replaceIfUnchanged(id, expectedText, text, origin) {
      if (!validId.test(id)) return { status: "changed" };
      const next = prepare(text, origin);
      if ("status" in next) return next;
      if (
        next.id !== id ||
        id !== reviewed.id ||
        origin !== reviewed.origin ||
        expectedText !== reviewed.text
      ) {
        return { status: "changed" };
      }
      if (current === null) {
        throw new DestinationUnavailable(
          "The original belt could not be confirmed for an update.",
        );
      }
      if (!matchesReview(current, reviewed)) return { status: "changed" };
      return { status: "stored", entry: next };
    },
  };

  async function answer(
    choice: "update" | "save-as-new",
  ): Promise<PreviewResult> {
    if (
      !parsed.ok ||
      parsed.belt.name !== reviewed.name ||
      parsed.belt.version !== reviewed.version
    ) {
      return {
        status: "invalid",
        problems: ["The reviewed belt could not be verified."],
      };
    }
    try {
      return await answerBeltUpdate({
        offer,
        belt: parsed.belt,
        answer:
          choice === "update" ? { choice } : { choice, name: proposedName },
        library,
      });
    } catch (error) {
      if (!(error instanceof DestinationUnavailable)) throw error;
      return { status: "unavailable", problems: [error.message] };
    }
  }

  const update = await answer("update");
  const saveAsNew = await answer("save-as-new");
  return { update, saveAsNew, reads, current };
}

function agreesWithReads(
  listing: Awaited<ReturnType<BeltLibraryReader["list"]>>,
  reads: ReadonlyMap<string, IdRead>,
  caseSensitiveFilenames?: boolean,
): boolean {
  for (const [id, current] of reads) {
    const listed = listing.entries.find((entry) => entry.id === id);
    // Without filename rules a case-only error could belong to this ID
    // or to a separate file. Neither interpretation confirms the listing.
    if (
      caseSensitiveFilenames === undefined &&
      listing.unreadable.some(
        (file) =>
          file !== `${id}.json` && matchesDestinationFile(file, id, true),
      )
    )
      return false;
    if (typeof current === "string") {
      if (listed) return false;
      const unreadable = listing.unreadable.some((file) =>
        matchesDestinationFile(file, id, caseSensitiveFilenames === false),
      );
      if (unreadable !== (current === "unreadable")) return false;
      continue;
    }
    // An alias can be readable by ID yet omitted or rejected by list().
    if (listed && !matchesReview(current, listed)) return false;
    if (
      listing.unreadable.includes(`${id}.json`) ||
      (!listed && caseSensitiveFilenames)
    )
      return false;
  }
  return true;
}

// File errors have already been checked against both reads. Only the
// entries change per choice, and replacing a hidden original keeps it hidden.
function projectedSnapshot(listing: DiscoveryListing, outcome: PreviewResult) {
  const entries = [...listing.entries];
  if ("entry" in outcome) {
    const { entry } = outcome;
    const index = entries.findIndex((item) => item.id === entry.id);
    if (index !== -1) entries[index] = entry;
    else if (outcome.status === "saved") entries.push(entry);
  }
  return readLibrarySearchSnapshot({
    async list() {
      return { entries, unreadable: listing.unreadable ?? [] };
    },
  });
}

// Keep the literal declarations even when the local index cannot turn a
// label into a structured task or a recognized category.
async function discoveryBelt(
  entry: LibraryEntry | undefined,
  indexed?: IndexEntry,
): Promise<DiscoveryBelt | null> {
  if (!entry) return null;
  const parsed = parse(entry.text, entry.origin);
  if (!parsed.ok) return null;
  // A hidden write or a newer ID read still has potential filter labels.
  // This lookup describes the belt only, never visibility or refresh status.
  if (!indexed) {
    const { candidates } = await readLibrarySearchSnapshot({
      async list() {
        return { entries: [entry], unreadable: [] };
      },
    });
    indexed = candidates[0]?.entry;
    if (!indexed) return null;
  }
  // Filtered navigation infers missing fields on the projected name and
  // description. The stored index and the belt declarations stay unchanged.
  const filters = inferFields(indexed);
  return {
    name: entry.name,
    origin: entry.origin,
    version: entry.version,
    tasks: parsed.belt.tasks ?? [],
    category: parsed.belt.category ?? null,
    taskFilters: filters.tasks?.value.map(taskText) ?? [],
    taskFilterOrigin: filters.tasks?.origin ?? null,
    categoryFilter: filters.category?.value ?? null,
    categoryFilterOrigin: filters.category?.origin ?? null,
  };
}

/** Compare both answers against the same library listing, without a writable handle. */
export async function previewBeltUpdateDiscovery({
  offer: requestedOffer,
  proposedName,
  reader,
  caseSensitiveFilenames,
  entries,
  unreadable,
}: DiscoveryInput): Promise<BeltUpdateDiscoveryImpact> {
  // Capture the form data before the caller can reuse it during a read.
  const offer = structuredClone(requestedOffer);
  const input = {
    offer,
    proposedName,
    reader,
    caseSensitiveFilenames,
    entries: entries.map((entry) => ({ ...entry })),
    unreadable: unreadable?.slice(),
  };
  const { name, version, origin, id } = offer.entry;
  let fresh = await refreshListing(reader);
  const writes = await previewWrites(input);
  const { current } = writes;
  // Both choices share one retry and must agree with both ID checks.
  if (fresh && !agreesWithReads(fresh, writes.reads, caseSensitiveFilenames)) {
    fresh = await refreshListing(reader);
  }
  const listing = fresh ?? input;
  const listed = listing.entries.find((entry) => entry.id === id);
  const searchBasis = !reader
    ? "supplied"
    : fresh && agreesWithReads(fresh, writes.reads, caseSensitiveFilenames)
      ? "live"
      : "unconfirmed";
  const baseChanged =
    current === null ? null : !matchesReview(current, offer.entry);

  async function project(outcome: PreviewResult): Promise<DiscoveryChoice> {
    const snapshot = await projectedSnapshot(listing, outcome);
    const indexed = (entryId: string) =>
      snapshot.candidates.find(({ entry }) => entry.id === entryId)?.entry;
    const written = "entry" in outcome ? outcome.entry : undefined;
    const resultIndex = written && indexed(written.id);
    const originalIndex =
      outcome.status === "updated" ? undefined : indexed(id);
    const original = originalIndex ? (current ?? undefined) : undefined;
    let pickerRefresh: DiscoveryChoice["pickerRefresh"] = "unconfirmed";
    if (searchBasis !== "unconfirmed") {
      if (snapshot.unreadable.length) pickerRefresh = "preserved";
      else if (listing.unreadable) pickerRefresh = "refreshed";
    }
    return {
      status: outcome.status,
      problem:
        "problems" in outcome && typeof outcome.problems[0] === "string"
          ? outcome.problems[0]
          : null,
      result: await discoveryBelt(written, resultIndex),
      resultListed: resultIndex !== undefined,
      original: await discoveryBelt(
        original,
        listed && matchesReview(original, listed) ? originalIndex : undefined,
      ),
      pickerRefresh,
    };
  }

  const [update, saveAsNew] = await Promise.all([
    project(writes.update),
    project(writes.saveAsNew),
  ]);
  return {
    reviewed: { name, version, origin },
    proposedName,
    baseChanged,
    searchBasis,
    update,
    saveAsNew,
  };
}

function identity(belt: BeltUpdateDiscoveryImpact["reviewed"]): string {
  return `${belt.name} · ${belt.version} (${belt.origin})`;
}

function labels(
  values: readonly string[],
  empty: string,
  origin: FieldOrigin | null = null,
): ViewNode {
  return values.length
    ? el(
        "ul",
        {},
        ...values.map((label) => el("li", {}, filterLabel(label, origin))),
      )
    : empty;
}

function filterLabel(label: string, origin: FieldOrigin | null): string {
  return origin === "worked-out"
    ? `${label} (worked out by Tool Belts)`
    : label;
}

function beltDetails(belt: DiscoveryBelt): ViewNode[] {
  const { tasks, category, taskFilters, categoryFilter } = belt;
  const sameTasks =
    tasks.length === taskFilters.length &&
    tasks.every((task, i) => task === taskFilters[i]);
  return [
    el("h4", {}, identity(belt)),
    el(
      "dl",
      {},
      el("dt", {}, "Stated tasks"),
      el("dd", {}, labels(tasks, "No stated tasks")),
      ...(!sameTasks
        ? [
            el("dt", {}, "Local task filters"),
            el(
              "dd",
              {},
              labels(taskFilters, "No task filters", belt.taskFilterOrigin),
            ),
          ]
        : []),
      el("dt", {}, "Stated category"),
      el("dd", {}, category ?? "No stated category"),
      ...(category !== categoryFilter
        ? [
            el("dt", {}, "Local category filter"),
            el(
              "dd",
              {},
              categoryFilter
                ? filterLabel(categoryFilter, belt.categoryFilterOrigin)
                : "No category filter",
            ),
          ]
        : []),
    ),
  ];
}

function choiceDetails(
  choice: DiscoveryChoice,
  impact: BeltUpdateDiscoveryImpact,
): ViewNode[] {
  const nodes: ViewNode[] = [];
  const listing =
    impact.searchBasis === "supplied"
      ? "the supplied listing"
      : "the library listing";
  if (choice.pickerRefresh === "preserved") {
    nodes.push(
      el(
        "p",
        {},
        "The listing contains unreadable files or records. Direct search still checks readable belts. Picker filters will keep showing the previous results until a complete refresh.",
      ),
    );
  } else if (choice.pickerRefresh === "unconfirmed") {
    nodes.push(
      el("p", {}, "A complete picker refresh could not be confirmed."),
    );
  }
  if (choice.result) {
    nodes.push(...beltDetails(choice.result));
    if (choice.status === "updated") {
      nodes.push(
        el(
          "p",
          {},
          impact.searchBasis !== "unconfirmed" && choice.resultListed
            ? `This version replaces ${identity(impact.reviewed)} in ${listing}.`
            : "The original can be updated by ID. Visibility of the new version in local search could not be confirmed.",
        ),
      );
      return nodes;
    }
    if (impact.baseChanged) {
      nodes.push(
        el(
          "p",
          {},
          "The copy keeps the reviewed text, stated tasks and category, excluding later edits, and starts at version 1.0.0.",
        ),
      );
    }
  } else if (choice.status === "changed") {
    nodes.push(
      el(
        "p",
        {},
        "The original changed or is missing. Request a fresh offer before updating.",
      ),
    );
  } else if (choice.status === "name-taken") {
    nodes.push(
      el(
        "p",
        {},
        `The saved name ${impact.proposedName} is already taken. No copy would be added.`,
      ),
    );
  } else {
    nodes.push(el("p", {}, choice.problem ?? "This choice is unavailable."));
  }
  if (impact.searchBasis === "unconfirmed" || impact.baseChanged === null) {
    nodes.push(
      el(
        "p",
        {},
        "The original's visibility in local search could not be confirmed.",
      ),
    );
  } else if (choice.original) {
    nodes.push(
      el(
        "p",
        {},
        `The original remains available in ${listing} without changes.`,
      ),
    );
  } else {
    nodes.push(el("p", {}, `The original is unavailable in ${listing}.`));
  }
  if (choice.original) nodes.push(...beltDetails(choice.original));
  return nodes;
}

/** Informational picker content only. No submission controls or library actions. */
export function beltUpdateDiscoveryView(
  impact: BeltUpdateDiscoveryImpact,
): PickerView {
  return {
    title: "How the library listing and picker filters would change",
    body: [
      el("h2", {}, `Preview for ${identity(impact.reviewed)}`),
      el(
        "p",
        {},
        "This preview leaves your library unchanged. Adding tools does not automatically add stated tasks.",
      ),
      el(
        "p",
        {},
        "Direct search skips common words and checks each listed belt’s name, description and indexed tasks for a match. After a complete refresh, the picker can work out filters from each belt’s name and description.",
      ),
      ...(impact.searchBasis === "live"
        ? []
        : [
            el(
              "p",
              {},
              "The supplied listing may be out of date. Current search results and picker filters may differ.",
            ),
          ]),
      el(
        "section",
        {},
        el("h3", {}, "Update"),
        ...choiceDetails(impact.update, impact),
      ),
      el(
        "section",
        {},
        el("h3", {}, "Save as new"),
        ...choiceDetails(impact.saveAsNew, impact),
      ),
    ],
    announcement: null,
  };
}
