import beltSchema from "./belt.schema.json" with { type: "json" };

export type OfferServer = {
  readonly server: string;
  readonly package?: string;
  readonly url?: string;
  readonly tools: readonly { readonly name: string }[];
};

export type KnownServer = { server: string; package?: string; url?: string };

export type ServerOffer =
  | {
      server: string;
      tools: string[];
      kind: "runs-program";
      package: string;
      version: string;
      command: string[];
    }
  | {
      server: string;
      tools: string[];
      kind: "contacts-address";
      url: string;
      host: string;
    };

export type ServerPlan = {
  present: string[];
  offers: ServerOffer[];
  blocked: {
    server: string;
    reason: "no-address" | "name-in-use" | "bad-address";
  }[];
};

export type OfferDeps = {
  ask: (offer: ServerOffer) => Promise<unknown>;
  keyNames: (offer: ServerOffer) => Promise<readonly string[]>;
  storeKey: (server: string, keyName: string) => Promise<boolean>;
  saveServer: (entry: {
    offer: ServerOffer;
    keyNames: string[];
  }) => Promise<void>;
};

export type OfferOutcome = {
  server: string;
  status: "added" | "refused" | "key-missing" | "failed";
};

type Origin = { kind: "package" | "url"; value: string };
type ParsedAddress =
  | { kind: "package"; package: string; version: string; command: string[] }
  | { kind: "url"; url: string; host: string };

// Use the belt's own origin patterns and limits so planning follows its format.
const originFields = beltSchema.$defs.toolServer.properties;
const packagePattern = new RegExp(originFields.package.pattern);
const urlPattern = new RegExp(originFields.url.pattern);
const safeKeyName = /^[A-Z][A-Z0-9_]{0,63}$/;

function origin(server: {
  package?: string;
  url?: string;
}): Origin | undefined {
  if (server.package !== undefined && server.url !== undefined)
    return undefined;
  if (server.package !== undefined)
    return { kind: "package", value: server.package };
  if (server.url !== undefined) return { kind: "url", value: server.url };
  return undefined;
}

function parseAddress(source: OfferServer): ParsedAddress | undefined {
  if (source.package !== undefined && source.url !== undefined)
    return undefined;
  if (source.package !== undefined) {
    const raw = source.package;
    if (
      raw.length > originFields.package.maxLength ||
      !packagePattern.test(raw)
    )
      return undefined;
    const colon = raw.indexOf(":");
    if (colon < 1) return undefined;
    const kind = raw.slice(0, colon);
    const spec = raw.slice(colon + 1);
    if (kind !== "npm" && kind !== "oci") return undefined;
    const at = spec.lastIndexOf("@");
    if (at <= 0 || at === spec.length - 1) return undefined;
    const packageName = spec.slice(0, at);
    const version = spec.slice(at + 1);
    return {
      kind: "package",
      package: packageName,
      version,
      command:
        kind === "npm"
          ? ["npx", "--yes", `${packageName}@${version}`]
          : ["docker", "run", "--rm", "-i", `${packageName}:${version}`],
    };
  }
  if (source.url !== undefined) {
    const raw = source.url;
    if (raw.length > originFields.url.maxLength || !urlPattern.test(raw))
      return undefined;
    try {
      const parsed = new URL(raw);
      if (
        parsed.protocol !== "https:" ||
        parsed.username !== "" ||
        parsed.password !== "" ||
        parsed.host === ""
      ) {
        return undefined;
      }
      return { kind: "url", url: parsed.href, host: parsed.host };
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** Plan offers without contacting or starting any server. */
export function planServerOffers(
  servers: readonly OfferServer[],
  known: readonly KnownServer[],
): ServerPlan {
  const plan: ServerPlan = { present: [], offers: [], blocked: [] };
  for (const server of servers) {
    const named = known.filter((entry) => entry.server === server.server);
    const suppliedOrigin = origin(server);
    if (
      suppliedOrigin === undefined &&
      server.package !== undefined &&
      server.url !== undefined
    ) {
      plan.blocked.push({ server: server.server, reason: "bad-address" });
      continue;
    }
    if (suppliedOrigin === undefined) {
      if (named.length > 0) plan.present.push(server.server);
      else plan.blocked.push({ server: server.server, reason: "no-address" });
      continue;
    }
    const address = parseAddress(server);
    if (address === undefined) {
      plan.blocked.push({ server: server.server, reason: "bad-address" });
      continue;
    }
    const matching = named.some((entry) => {
      const knownOrigin = origin(entry);
      if (knownOrigin?.kind !== suppliedOrigin.kind) return false;
      if (knownOrigin.kind === "url" && address.kind === "url") {
        const knownAddress = parseAddress({
          server: entry.server,
          url: knownOrigin.value,
          tools: [],
        });
        return knownAddress?.kind === "url" && knownAddress.url === address.url;
      }
      return knownOrigin.value === suppliedOrigin.value;
    });
    if (matching) {
      plan.present.push(server.server);
      continue;
    }
    if (named.length > 0) {
      plan.blocked.push({ server: server.server, reason: "name-in-use" });
      continue;
    }
    const tools = server.tools.map((tool) => tool.name);
    if (address.kind === "package") {
      plan.offers.push({
        server: server.server,
        tools,
        kind: "runs-program",
        package: address.package,
        version: address.version,
        command: address.command,
      });
    } else {
      plan.offers.push({
        server: server.server,
        tools,
        kind: "contacts-address",
        url: address.url,
        host: address.host,
      });
    }
  }
  return plan;
}

function validKeyName(name: string): boolean {
  return (
    safeKeyName.test(name) &&
    name !== "PATH" &&
    name !== "HOME" &&
    !name.startsWith("NODE_") &&
    !name.startsWith("LD_") &&
    !name.startsWith("DYLD_")
  );
}

/** Ask in order and save only after explicit consent and successful key storage. */
export async function runServerOffers(
  offers: readonly ServerOffer[],
  deps: OfferDeps,
): Promise<OfferOutcome[]> {
  const outcomes: OfferOutcome[] = [];
  for (const offer of offers) {
    try {
      if ((await deps.ask(offer)) !== true) {
        outcomes.push({ server: offer.server, status: "refused" });
        continue;
      }
      const names = await deps.keyNames(offer);
      if (!Array.isArray(names) || !names.every(validKeyName)) {
        outcomes.push({ server: offer.server, status: "failed" });
        continue;
      }
      let missing = false;
      for (const name of names) {
        if ((await deps.storeKey(offer.server, name)) !== true) {
          missing = true;
          break;
        }
      }
      if (missing) {
        outcomes.push({ server: offer.server, status: "key-missing" });
        continue;
      }
      await deps.saveServer({ offer, keyNames: [...names] });
      outcomes.push({ server: offer.server, status: "added" });
    } catch {
      outcomes.push({ server: offer.server, status: "failed" });
    }
  }
  return outcomes;
}
