import type {
  ConnectorResult,
  FetchLike,
  SearchInput,
} from "./connector-contract.ts";
import { createReplayFetch } from "./replay-fetch.ts";

export type ConnectorInputIsolationFactory = (fetch: FetchLike) => {
  search(input: SearchInput): Promise<ConnectorResult>;
};

export type ConnectorInputIsolationPlan = {
  repeated: {
    input: SearchInput;
    fixtures: readonly [unknown, unknown];
  };
  sequence: {
    inputs: readonly [SearchInput, SearchInput];
    fixtures: readonly [unknown, unknown];
  };
};

export type ConnectorInputIsolationStep = {
  scenario: "repeated" | "sequence";
  position: 1 | 2;
  inputMutated: boolean;
  requestMatched: boolean;
  inheritedOptions: string[];
  resultMatchesIsolated: boolean;
  result:
    { ok: true; count: number; more: boolean } | { ok: false; kind: string };
};

export type ConnectorInputIsolationReport = {
  equal: boolean;
  steps: ConnectorInputIsolationStep[];
};

function canonicalUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    url.searchParams.sort();
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

function expectedUrls(saved: unknown): string[] {
  if (
    typeof saved !== "object" ||
    saved === null ||
    !("exchanges" in saved) ||
    !Array.isArray(saved.exchanges)
  )
    return [];
  return saved.exchanges.flatMap((exchange) => {
    if (
      typeof exchange !== "object" ||
      exchange === null ||
      !("request" in exchange) ||
      typeof exchange.request !== "object" ||
      exchange.request === null ||
      !("url" in exchange.request) ||
      typeof exchange.request.url !== "string"
    )
      return [];
    const url = canonicalUrl(exchange.request.url);
    return url === undefined ? [] : [url];
  });
}

function differingOptions(
  expected: readonly string[],
  actual: readonly string[],
): string[] {
  const expectedParams = expected.map((url) => new URL(url).searchParams);
  const actualParams = actual.map((url) => new URL(url).searchParams);
  const names = new Set<string>();
  for (const params of [...expectedParams, ...actualParams])
    for (const name of params.keys()) names.add(name);
  return [...names]
    .filter((name) => {
      const left = expectedParams.flatMap((params) => params.getAll(name));
      const right = actualParams.flatMap((params) => params.getAll(name));
      return JSON.stringify(left) !== JSON.stringify(right);
    })
    .sort();
}

function sameResult(left: ConnectorResult, right: ConnectorResult): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function summarize(
  result: ConnectorResult,
): ConnectorInputIsolationStep["result"] {
  return result.ok
    ? { ok: true, count: result.results.length, more: result.more }
    : { ok: false, kind: result.kind };
}

async function runOne(
  factory: ConnectorInputIsolationFactory,
  saved: unknown,
  input: SearchInput,
): Promise<{
  result: ConnectorResult;
  requestMatched: boolean;
  inheritedOptions: string[];
}> {
  const replay = createReplayFetch(saved, {
    mode: "sequential",
    trackCompletion: true,
  });
  const expected = expectedUrls(saved);
  const actual: string[] = [];
  const fetch: FetchLike = async (url, init) => {
    const canonical = canonicalUrl(url);
    if (canonical !== undefined) actual.push(canonical);
    return replay(url, init);
  };
  const connector = factory(fetch);
  let result: ConnectorResult;
  try {
    result = await connector.search(input);
  } catch {
    result = {
      ok: false,
      kind: "bad-response",
      message: "The replay call failed.",
    };
  }
  let complete = false;
  try {
    replay.assertComplete?.();
    complete = true;
  } catch {
    // An unused exchange means the connector did not make the expected request.
  }
  const inheritedOptions = differingOptions(expected, actual);
  return {
    result,
    requestMatched:
      complete &&
      expected.length === actual.length &&
      expected.every((url, index) => url === actual[index]),
    inheritedOptions,
  };
}

async function runScenario(
  scenario: "repeated" | "sequence",
  factory: ConnectorInputIsolationFactory,
  inputs: readonly [SearchInput, SearchInput],
  fixtures: readonly [unknown, unknown],
): Promise<ConnectorInputIsolationStep[]> {
  let activeReplay: ReturnType<typeof createReplayFetch> | undefined;
  let expected: string[] = [];
  let actual: string[] = [];
  const connector = factory(async (url, init) => {
    if (activeReplay === undefined)
      throw new Error("No active replay fixture.");
    const canonical = canonicalUrl(url);
    if (canonical !== undefined) actual.push(canonical);
    return activeReplay(url, init);
  });
  const steps: ConnectorInputIsolationStep[] = [];
  for (let index = 0; index < 2; index += 1) {
    const input = inputs[index];
    const before = JSON.stringify(input);
    activeReplay = createReplayFetch(fixtures[index], {
      mode: "sequential",
      trackCompletion: true,
    });
    expected = expectedUrls(fixtures[index]);
    actual = [];
    let result: ConnectorResult;
    try {
      result = await connector.search(input);
    } catch {
      result = {
        ok: false,
        kind: "bad-response",
        message: "The replay call failed.",
      };
    }
    let complete = false;
    try {
      activeReplay.assertComplete?.();
      complete = true;
    } catch {
      // An unused exchange means the connector did not make the expected request.
    }
    const inheritedOptions = differingOptions(expected, actual);
    const isolated = await runOne(factory, fixtures[index], input);
    steps.push({
      scenario,
      position: (index + 1) as 1 | 2,
      inputMutated: JSON.stringify(input) !== before,
      requestMatched:
        complete &&
        expected.length === actual.length &&
        expected.every((url, position) => url === actual[position]),
      inheritedOptions,
      resultMatchesIsolated: sameResult(result, isolated.result),
      result: summarize(result),
    });
  }
  return steps;
}

/** Compare repeated and changing search inputs against independent offline fixtures. */
export async function diagnoseConnectorReplayInputIsolation(
  factory: ConnectorInputIsolationFactory,
  plan: ConnectorInputIsolationPlan,
): Promise<ConnectorInputIsolationReport> {
  const steps = [
    ...(await runScenario(
      "repeated",
      factory,
      [plan.repeated.input, plan.repeated.input],
      plan.repeated.fixtures,
    )),
    ...(await runScenario(
      "sequence",
      factory,
      plan.sequence.inputs,
      plan.sequence.fixtures,
    )),
  ];
  return {
    equal: steps.every(
      (step) =>
        !step.inputMutated &&
        step.requestMatched &&
        step.inheritedOptions.length === 0 &&
        step.resultMatchesIsolated,
    ),
    steps,
  };
}
