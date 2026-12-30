import type {
  Belt,
  BeltItem,
  SkillItem,
  ToolServerItem,
} from "./belt-reader.ts";
import {
  planServerOffers,
  type KnownServer,
  type ServerOffer,
  type ServerPlan,
} from "./missing-server-offer.ts";

export type ServerOfferAnswer = "add" | "refuse" | "unanswered";

export type ExcludedReason =
  "refused" | "name-in-use" | "no-address" | "bad-address";

export type ExcludedServerEntry = {
  readonly itemIndex: number;
  readonly server: string;
  readonly reason: ExcludedReason;
  readonly tools: readonly string[];
  readonly message: string;
};

export type PendingServerOffer = {
  readonly itemIndex: number;
  readonly server: string;
  readonly status: "unanswered";
  readonly offer: ServerOffer;
  readonly tools: readonly string[];
  readonly message: string;
};

export type SetupNeededServer = {
  readonly itemIndex: number;
  readonly server: string;
  readonly status: "needs-setup";
  readonly installed: false;
  readonly offer: ServerOffer;
  readonly tools: readonly string[];
  readonly message: string;
};

export type PreservedServerEntry = {
  readonly itemIndex: number;
  readonly server: string;
  readonly tools: readonly string[];
};

export type ServerRefusalRemainderOptions = {
  readonly belt: Belt;
  readonly known: readonly KnownServer[];
  readonly answers?:
    | ReadonlyMap<string, ServerOfferAnswer>
    | Readonly<Record<string, ServerOfferAnswer>>;
};

export type ServerRefusalRemainder = {
  readonly proposedOnly: true;
  readonly plan: ServerPlan;
  readonly remainder: Belt;
  readonly emptyRemainder: boolean;
  readonly preservedSkills: readonly string[];
  readonly presentServers: readonly PreservedServerEntry[];
  readonly excluded: readonly ExcludedServerEntry[];
  readonly pendingOffers: readonly PendingServerOffer[];
  readonly needsSetup: readonly SetupNeededServer[];
};

function isValidAnswer(value: unknown): value is ServerOfferAnswer {
  return value === "add" || value === "refuse" || value === "unanswered";
}

function readAnswer(
  answers: ServerRefusalRemainderOptions["answers"],
  server: string,
): ServerOfferAnswer {
  if (answers === undefined) return "unanswered";
  if (answers instanceof Map) {
    if (!answers.has(server)) return "unanswered";
    const value: unknown = answers.get(server);
    if (!isValidAnswer(value)) {
      throw new RangeError(
        `Invalid server offer answer for ${server}: expected "add", "refuse", or "unanswered"`,
      );
    }
    return value;
  }
  if (!Object.hasOwn(answers, server)) return "unanswered";
  const value: unknown = (answers as Readonly<Record<string, unknown>>)[server];
  if (!isValidAnswer(value)) {
    throw new RangeError(
      `Invalid server offer answer for ${server}: expected "add", "refuse", or "unanswered"`,
    );
  }
  return value;
}

function cloneSkill(item: SkillItem): SkillItem {
  const cloned: SkillItem = {
    kind: "skill",
    name: item.name,
    repo: item.repo,
    path: item.path,
    commit: item.commit,
  };
  if (item.found_on !== undefined) {
    cloned.found_on = [...item.found_on];
  }
  return cloned;
}

function cloneToolServer(item: ToolServerItem): ToolServerItem {
  const cloned: ToolServerItem = {
    kind: "tool",
    server: item.server,
    tools: item.tools.map((tool) => ({
      name: tool.name,
      fingerprint: tool.fingerprint,
    })),
  };
  if (item.package !== undefined) {
    cloned.package = item.package;
  }
  if (item.url !== undefined) {
    cloned.url = item.url;
  }
  return cloned;
}

function cloneOffer(offer: ServerOffer): ServerOffer {
  if (offer.kind === "runs-program") {
    return {
      server: offer.server,
      tools: [...offer.tools],
      kind: "runs-program",
      package: offer.package,
      version: offer.version,
      command: [...offer.command],
    };
  }
  return {
    server: offer.server,
    tools: [...offer.tools],
    kind: "contacts-address",
    url: offer.url,
    host: offer.host,
  };
}

function cloneRemainderBelt(belt: Belt, items: BeltItem[]): Belt {
  const remainder: Belt = {
    format_version: belt.format_version,
    name: belt.name,
    version: belt.version,
    items,
  };
  if (belt.description !== undefined) remainder.description = belt.description;
  if (belt.license !== undefined) remainder.license = belt.license;
  if (belt.tasks !== undefined) remainder.tasks = [...belt.tasks];
  if (belt.category !== undefined) remainder.category = belt.category;
  return remainder;
}

function formatToolsPhrase(tools: readonly string[]): string {
  if (tools.length === 0) return "no listed tools";
  if (tools.length === 1) return `tool ${tools[0]}`;
  return `tools ${tools.join(", ")}`;
}

function excludedMessage(
  server: string,
  reason: ExcludedReason,
  tools: readonly string[],
): string {
  const affected = formatToolsPhrase(tools);
  switch (reason) {
    case "refused":
      return `Excluded server ${server} (${affected}) because the offer was refused.`;
    case "name-in-use":
      return `Excluded server ${server} (${affected}) because another server already uses this name with a different address.`;
    case "no-address":
      return `Excluded server ${server} (${affected}) because no package or HTTPS address was provided.`;
    case "bad-address":
      return `Excluded server ${server} (${affected}) because the supplied package or HTTPS address is invalid or ambiguous.`;
  }
}

function validateAnswers(
  answers: ServerRefusalRemainderOptions["answers"],
): void {
  if (answers === undefined) return;
  if (answers instanceof Map) {
    for (const [server, value] of answers) {
      if (!isValidAnswer(value)) {
        throw new RangeError(
          `Invalid server offer answer for ${server}: expected "add", "refuse", or "unanswered"`,
        );
      }
    }
    return;
  }
  if (
    answers === null ||
    typeof answers !== "object" ||
    Array.isArray(answers)
  ) {
    throw new TypeError("answers must be a Map or plain object");
  }
  for (const key of Object.keys(answers)) {
    const value: unknown = (answers as Readonly<Record<string, unknown>>)[key];
    if (!isValidAnswer(value)) {
      throw new RangeError(
        `Invalid server offer answer for ${key}: expected "add", "refuse", or "unanswered"`,
      );
    }
  }
}

/**
 * Translate a missing-server review into a proposed remainder for an imported
 * belt without installing, contacting, executing, or saving anything.
 *
 * Skills and compatible servers already present are preserved. Refused and
 * blocked/conflicting servers are excluded along with every tool they declare.
 * Unanswered offers stay distinct from refusals, and affirmative answers stay
 * marked as needing separate setup rather than installed.
 */
export function buildServerRefusalRemainder(
  options: ServerRefusalRemainderOptions,
): ServerRefusalRemainder {
  if (options === null || typeof options !== "object") {
    throw new TypeError("options must be an object");
  }
  if (
    options.belt === null ||
    typeof options.belt !== "object" ||
    !Array.isArray(options.belt.items)
  ) {
    throw new TypeError("belt must be a Belt object with an items array");
  }
  if (!Array.isArray(options.known)) {
    throw new TypeError("known must be an array");
  }
  validateAnswers(options.answers);

  const toolItems: ToolServerItem[] = [];
  for (const item of options.belt.items) {
    if (item.kind === "tool") {
      toolItems.push(item);
    }
  }

  const plan = planServerOffers(toolItems, options.known);
  const keptItems: BeltItem[] = [];
  const preservedSkills: string[] = [];
  const presentServers: PreservedServerEntry[] = [];
  const excluded: ExcludedServerEntry[] = [];
  const pendingOffers: PendingServerOffer[] = [];
  const needsSetup: SetupNeededServer[] = [];

  for (let itemIndex = 0; itemIndex < options.belt.items.length; itemIndex++) {
    const item = options.belt.items[itemIndex]!;
    if (item.kind === "skill") {
      keptItems.push(cloneSkill(item));
      preservedSkills.push(item.name);
      continue;
    }

    const singlePlan = planServerOffers([item], options.known);
    const tools = item.tools.map((tool) => tool.name);

    if (singlePlan.present.length === 1) {
      keptItems.push(cloneToolServer(item));
      presentServers.push({ itemIndex, server: item.server, tools });
      continue;
    }

    if (singlePlan.blocked.length === 1) {
      const reason = singlePlan.blocked[0]!.reason;
      excluded.push({
        itemIndex,
        server: item.server,
        reason,
        tools,
        message: excludedMessage(item.server, reason, tools),
      });
      continue;
    }

    const offer = cloneOffer(singlePlan.offers[0]!);
    const decision = readAnswer(options.answers, item.server);

    if (decision === "refuse") {
      excluded.push({
        itemIndex,
        server: item.server,
        reason: "refused",
        tools,
        message: excludedMessage(item.server, "refused", tools),
      });
      continue;
    }

    if (decision === "add") {
      needsSetup.push({
        itemIndex,
        server: item.server,
        status: "needs-setup",
        installed: false,
        offer,
        tools,
        message: `Server ${item.server} (${formatToolsPhrase(tools)}) was marked to add, but still needs separate setup and is not installed yet.`,
      });
      continue;
    }

    pendingOffers.push({
      itemIndex,
      server: item.server,
      status: "unanswered",
      offer,
      tools,
      message: `Server ${item.server} (${formatToolsPhrase(tools)}) has no answer yet and remains pending.`,
    });
  }

  return {
    proposedOnly: true,
    plan,
    remainder: cloneRemainderBelt(options.belt, keptItems),
    emptyRemainder: keptItems.length === 0,
    preservedSkills,
    presentServers,
    excluded,
    pendingOffers,
    needsSetup,
  };
}
