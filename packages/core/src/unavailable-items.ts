export type LoadableItem =
  | {
      readonly kind: "skill";
      readonly name: string;
      readonly repo: string;
      readonly path: string;
      readonly commit: string;
    }
  | {
      readonly kind: "tool";
      readonly server: string;
      readonly package?: string;
      readonly url?: string;
      readonly tools: readonly {
        readonly name: string;
        readonly fingerprint: string;
      }[];
    };

export type RecipientFacts = {
  repoAccess: (repo: string) => "readable" | "no-access" | "unknown";
  serverPresent: (server: string) => boolean;
};

export type UnavailableReason =
  | "repo-no-access"
  | "repo-not-checked"
  | "server-without-address"
  | "server-presence-not-checked";

export type UnavailableItem<T> = {
  item: T;
  label: string;
  tools: string[];
  reason: UnavailableReason;
  message: string;
};

export type Availability<T> = {
  available: T[];
  unavailable: UnavailableItem<T>[];
  choices: ("load-all" | "load-rest" | "cancel")[];
};

function skillAccess(
  item: Extract<LoadableItem, { kind: "skill" }>,
  facts: RecipientFacts,
): "readable" | "no-access" | "not-checked" {
  try {
    const access: unknown = facts.repoAccess(item.repo);
    if (access === "readable") return "readable";
    if (access === "no-access") return "no-access";
  } catch {
    // A failed check is unknown access and cannot make an item loadable.
  }
  return "not-checked";
}

/**
 * Classify items using supplied recipient facts without changing the items.
 * Addressed servers are left for the separate add step; this function only
 * checks addressless servers against the recipient's local server list.
 */
export function checkAvailability<T extends LoadableItem>(
  items: readonly T[],
  facts: RecipientFacts,
): Availability<T> {
  const available: T[] = [];
  const unavailable: UnavailableItem<T>[] = [];

  for (const item of items) {
    if (item.kind === "skill") {
      const access = skillAccess(item, facts);
      if (access === "readable") {
        available.push(item);
        continue;
      }
      const reason: UnavailableReason =
        access === "no-access" ? "repo-no-access" : "repo-not-checked";
      unavailable.push({
        item,
        label: item.name,
        tools: [],
        reason,
        message:
          access === "no-access"
            ? `Repository access is unavailable; the repo may be private, deleted or renamed: ${item.repo}.`
            : `Repository access could not be checked: ${item.repo}.`,
      });
      continue;
    }

    const hasAddress = item.package !== undefined || item.url !== undefined;
    if (hasAddress) {
      available.push(item);
      continue;
    }

    let present: unknown;
    try {
      present = facts.serverPresent(item.server);
    } catch {
      // An unavailable local check cannot establish that the server exists.
    }
    if (present === true) {
      available.push(item);
    } else {
      unavailable.push({
        item,
        label: item.server,
        tools: item.tools.map((tool) => tool.name),
        reason:
          present === false
            ? "server-without-address"
            : "server-presence-not-checked",
        message:
          present === false
            ? `The local server “${item.server}” is not present and has no package or URL address.`
            : `The presence of local server “${item.server}” could not be checked and it has no package or URL address.`,
      });
    }
  }

  const choices: Availability<T>["choices"] =
    unavailable.length === 0
      ? ["load-all", "cancel"]
      : available.length > 0
        ? ["load-rest", "cancel"]
        : ["cancel"];
  return { available, unavailable, choices };
}

/** Continue only reflects the offered selection; normal approvals and scans still follow. */
export function chooseItems<T>(
  availability: Availability<T>,
  choice: unknown,
):
  | { status: "continue"; items: T[] }
  | { status: "cancelled"; items: [] }
  | { status: "needs-choice"; items: [] } {
  if (
    !availability.choices.includes(
      choice as (typeof availability.choices)[number],
    )
  ) {
    return { status: "needs-choice", items: [] };
  }
  if (choice === "cancel") return { status: "cancelled", items: [] };
  if (choice === "load-all") {
    return { status: "continue", items: [...availability.available] };
  }
  if (choice === "load-rest") {
    return { status: "continue", items: [...availability.available] };
  }
  return { status: "needs-choice", items: [] };
}
