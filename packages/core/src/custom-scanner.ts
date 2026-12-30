import type {
  ProgramResult,
  ScanFinding,
  ScanSeverity,
  SkillScanner,
} from "./scan-runner.ts";

export type JsonFields = {
  findings: string;
  rule: string;
  severity: string;
  type?: string;
  message?: string;
  file?: string;
  line?: string;
  matched?: string;
};

export type CustomScanner = {
  id: string;
  name: string;
  program: string;
  args: readonly string[];
  versionArgs: readonly string[];
  version: string;
  sendsDataOut: boolean;
  timeoutMs: number;
  okExitCodes: readonly number[];
  output:
    | { format: "sarif" }
    | {
        format: "json";
        fields: JsonFields;
        severities: Readonly<Record<string, ScanSeverity>>;
      };
};

const reservedIds = new Set([
  "folder",
  "cisco-skill-scanner",
  "skillspector",
  "razin",
  "snyk-agent-scan",
]);
const validSeverities = new Set<ScanSeverity>([
  "info",
  "low",
  "medium",
  "high",
  "critical",
]);
const fieldNames = [
  "findings",
  "rule",
  "severity",
  "type",
  "message",
  "file",
  "line",
  "matched",
] as const;
const placeholder = "{folder}";

function record(value: unknown, label: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${label} must be an object`);
  return value as Record<string, unknown>;
}

function exactKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
  required: readonly string[],
  label: string,
): void {
  for (const key of Reflect.ownKeys(value))
    if (typeof key !== "string" || !allowed.includes(key))
      throw new TypeError(`${label} has an unknown field`);
  for (const key of required)
    if (!Object.hasOwn(value, key))
      throw new TypeError(`${label}.${key} is required`);
}

function string(value: unknown, label: string, nonblank = false): string {
  if (typeof value !== "string" || (nonblank && !value.trim()))
    throw new TypeError(
      `${label} must be ${nonblank ? "a nonblank " : "a "}string`,
    );
  return value;
}

function stringArray(
  value: unknown,
  label: string,
  nonblank = false,
): string[] {
  if (!Array.isArray(value)) throw new TypeError(`${label} must be an array`);
  return value.map((item, index) =>
    string(item, `${label}[${index}]`, nonblank),
  );
}

function fieldPath(value: unknown, label: string): string {
  const path = string(value, label, true);
  const parts = path.split(".");
  if (
    parts.some(
      (part) =>
        !part ||
        part === "__proto__" ||
        part === "prototype" ||
        part === "constructor",
    )
  )
    throw new TypeError(`${label} is not a safe dotted field name`);
  return path;
}

function ownPath(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const part of path.split(".")) {
    if (
      current === null ||
      typeof current !== "object" ||
      !Object.hasOwn(current, part)
    )
      return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function optionalText(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string")
    throw new TypeError(`${label} must be a string`);
  return value;
}

function safeFile(value: unknown): string | null {
  const file = optionalText(value, "file");
  if (file === null || !file.trim()) return null;
  if (
    /^[a-z][a-z\d+.-]*:/i.test(file) ||
    file.startsWith("/") ||
    file.startsWith("\\")
  )
    return null;
  if (/^[a-z]:[\\/]/i.test(file)) return null;
  if (file.split(/[\\/]/).includes("..")) return null;
  return file;
}

function safeLine(value: unknown): number | null {
  if (value === undefined || value === null || value === "") return null;
  const line =
    typeof value === "number"
      ? value
      : typeof value === "string"
        ? Number(value)
        : NaN;
  return Number.isInteger(line) && line > 0 ? line : null;
}

function requiredText(value: unknown, label: string): string {
  const text = optionalText(value, label);
  if (text === null || !text.trim())
    throw new TypeError(`${label} must be a nonblank string`);
  return text;
}

function jsonFindings(
  text: string,
  fields: JsonFields,
  severities: Readonly<Record<string, ScanSeverity>>,
): Omit<ScanFinding, "scanner">[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TypeError("JSON output is invalid");
  }
  const entries = ownPath(parsed, fields.findings);
  if (!Array.isArray(entries))
    throw new TypeError("JSON findings must be an array");
  return entries.map((entry, index) => {
    record(entry, `findings[${index}]`);
    const rule = requiredText(
      ownPath(entry, fields.rule),
      `findings[${index}].rule`,
    );
    const rawSeverity = requiredText(
      ownPath(entry, fields.severity),
      `findings[${index}].severity`,
    );
    if (!Object.hasOwn(severities, rawSeverity))
      throw new TypeError(`Unknown severity: ${rawSeverity}`);
    const type = fields.type ? ownPath(entry, fields.type) : undefined;
    return {
      severity: severities[rawSeverity],
      type:
        type === undefined
          ? "security"
          : requiredText(type, `findings[${index}].type`),
      rule,
      file: fields.file ? safeFile(ownPath(entry, fields.file)) : null,
      line: fields.line ? safeLine(ownPath(entry, fields.line)) : null,
      matched: fields.matched
        ? optionalText(ownPath(entry, fields.matched), "matched")
        : null,
      message: fields.message
        ? (optionalText(ownPath(entry, fields.message), "message") ?? "")
        : "",
    };
  });
}

function sarifFindings(text: string): Omit<ScanFinding, "scanner">[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TypeError("SARIF output is invalid JSON");
  }
  const root = record(parsed, "SARIF output");
  if (root.version !== "2.1.0")
    throw new TypeError("SARIF version must be 2.1.0");
  if (!Array.isArray(root.runs) || root.runs.length === 0)
    throw new TypeError("SARIF must contain at least one run");
  const findings: Omit<ScanFinding, "scanner">[] = [];
  for (const [runIndex, rawRun] of root.runs.entries()) {
    const run = record(rawRun, `runs[${runIndex}]`);
    if (!Array.isArray(run.results))
      throw new TypeError(`runs[${runIndex}].results must be an array`);
    const tool = record(run.tool, `runs[${runIndex}].tool`);
    const driver = record(tool.driver, `runs[${runIndex}].tool.driver`);
    const rules = driver.rules === undefined ? [] : driver.rules;
    if (!Array.isArray(rules))
      throw new TypeError("SARIF driver.rules must be an array");
    const extensions = tool.extensions === undefined ? [] : tool.extensions;
    if (!Array.isArray(extensions))
      throw new TypeError("SARIF tool.extensions must be an array");
    const components = [
      driver,
      ...extensions.map((extension, index) =>
        record(extension, `tool.extensions[${index}]`),
      ),
    ];
    const componentRules = components.map((component, index) => {
      const componentRulesValue =
        index === 0
          ? rules
          : component.rules === undefined
            ? []
            : component.rules;
      if (!Array.isArray(componentRulesValue))
        throw new TypeError("SARIF component.rules must be an array");
      return componentRulesValue.map((rawRule, ruleIndex) =>
        record(rawRule, `component.rules[${ruleIndex}]`),
      );
    });
    const componentIndexFor = (
      reference: unknown,
      defaultComponent: number,
    ): number => {
      if (reference === undefined) return defaultComponent;
      const descriptor = record(reference, "rule descriptor");
      let componentIndex = defaultComponent;
      if (descriptor.toolComponent !== undefined) {
        const componentRef = record(
          descriptor.toolComponent,
          "rule toolComponent",
        );
        if (
          typeof componentRef.index === "number" &&
          Number.isInteger(componentRef.index)
        )
          componentIndex = componentRef.index + 1;
        else if (typeof componentRef.guid === "string")
          componentIndex = components.findIndex(
            (component) => component.guid === componentRef.guid,
          );
        else if (typeof componentRef.name === "string")
          componentIndex = components.findIndex(
            (component) => component.name === componentRef.name,
          );
        else componentIndex = -1;
      }
      if (!componentRules[componentIndex])
        throw new TypeError("SARIF rule component could not be resolved");
      return componentIndex;
    };
    const ruleFor = (
      reference: unknown,
      defaultComponent: number,
      referencedId?: string,
    ): Record<string, unknown> | undefined => {
      if (reference === undefined) return undefined;
      const descriptor = record(reference, "rule descriptor");
      const componentIndex = componentIndexFor(reference, defaultComponent);
      const availableRules = componentRules[componentIndex];
      if (!availableRules)
        throw new TypeError("SARIF rule component could not be resolved");
      if (
        typeof descriptor.index === "number" &&
        Number.isInteger(descriptor.index)
      ) {
        const indexedRule = availableRules[descriptor.index];
        if (!indexedRule)
          throw new TypeError("SARIF rule index could not be resolved");
        return indexedRule;
      }
      const id =
        typeof descriptor.id === "string" ? descriptor.id : referencedId;
      if (id !== undefined) {
        const matchedRule = availableRules.find((item) => item.id === id);
        if (
          !matchedRule &&
          (descriptor.toolComponent !== undefined ||
            descriptor.index !== undefined)
        )
          throw new TypeError("SARIF rule identifier could not be resolved");
        return matchedRule;
      }
      if (
        descriptor.toolComponent !== undefined ||
        descriptor.index !== undefined
      )
        throw new TypeError("SARIF rule reference could not be resolved");
      return undefined;
    };
    const configuredLevels = new Map<string, unknown>();
    if (run.invocations !== undefined) {
      if (!Array.isArray(run.invocations))
        throw new TypeError("SARIF invocations must be an array");
      for (const invocation of run.invocations) {
        const item = record(invocation, "invocation");
        if (item.executionSuccessful === false)
          throw new TypeError("SARIF invocation failed");
        if (item.ruleConfigurationOverrides !== undefined) {
          if (!Array.isArray(item.ruleConfigurationOverrides))
            throw new TypeError(
              "SARIF invocation.ruleConfigurationOverrides must be an array",
            );
          for (const rawOverride of item.ruleConfigurationOverrides) {
            const override = record(rawOverride, "rule configuration override");
            const descriptor =
              override.descriptor === undefined
                ? undefined
                : record(override.descriptor, "override descriptor");
            const overrideRule = descriptor
              ? ruleFor(
                  descriptor,
                  0,
                  typeof descriptor.id === "string" ? descriptor.id : undefined,
                )
              : undefined;
            const ruleId =
              typeof overrideRule?.id === "string"
                ? overrideRule.id
                : typeof descriptor?.id === "string"
                  ? descriptor.id
                  : undefined;
            if (ruleId === undefined) continue;
            const componentIndex = componentIndexFor(descriptor, 0);
            const configuration =
              override.configuration === undefined
                ? undefined
                : record(override.configuration, "override configuration");
            if (configuration && Object.hasOwn(configuration, "level"))
              configuredLevels.set(
                `${componentIndex}:${ruleId}`,
                configuration.level,
              );
          }
        }
        for (const property of [
          "toolExecutionNotifications",
          "toolConfigurationNotifications",
        ]) {
          const notifications = item[property];
          if (notifications === undefined) continue;
          if (!Array.isArray(notifications))
            throw new TypeError(
              `SARIF invocation.${property} must be an array`,
            );
          if (
            notifications.some((rawNotification) => {
              const notification = record(rawNotification, "notification");
              return notification.level === "error";
            })
          )
            throw new TypeError("SARIF invocation reported an error");
        }
      }
    }
    for (const [resultIndex, rawResult] of run.results.entries()) {
      const result = record(rawResult, `results[${resultIndex}]`);
      const resultRule =
        result.rule === undefined
          ? undefined
          : record(result.rule, "SARIF result.rule");
      const rule = requiredText(
        result.ruleId ?? resultRule?.id ?? ruleFor(resultRule, 0)?.id,
        "SARIF result.ruleId or rule.id",
      );
      const componentIndex = componentIndexFor(resultRule, 0);
      const ruleEntry = resultRule
        ? ruleFor(resultRule, 0, rule)
        : componentRules[0]?.find((item) => item.id === rule);
      const defaultConfiguration =
        ruleEntry?.defaultConfiguration === undefined
          ? undefined
          : record(ruleEntry.defaultConfiguration, "rule.defaultConfiguration");
      const level =
        result.level ??
        configuredLevels.get(`${componentIndex}:${rule}`) ??
        defaultConfiguration?.level ??
        "warning";
      let severity: ScanSeverity;
      const kind = result.kind;
      if (
        kind !== undefined &&
        kind !== "notApplicable" &&
        kind !== "pass" &&
        kind !== "fail" &&
        kind !== "review" &&
        kind !== "open" &&
        kind !== "informational"
      )
        throw new TypeError("SARIF result has an unknown kind");
      const properties = ruleEntry?.properties;
      const securitySeverity =
        properties && typeof properties === "object"
          ? (properties as Record<string, unknown>)["security-severity"]
          : undefined;
      const score =
        typeof securitySeverity === "number"
          ? securitySeverity
          : typeof securitySeverity === "string" && securitySeverity.trim()
            ? Number(securitySeverity)
            : NaN;
      if (
        kind === "pass" ||
        kind === "notApplicable" ||
        kind === "informational"
      )
        severity = "info";
      else if (Number.isFinite(score) && score > 0)
        severity =
          score >= 9
            ? "critical"
            : score >= 7
              ? "high"
              : score >= 4
                ? "medium"
                : "low";
      else if (level === "error") severity = "high";
      else if (level === "warning" || level === undefined) severity = "medium";
      else if (level === "note") severity = "low";
      else if (level === "none") severity = "info";
      else throw new TypeError("SARIF result has an unknown level");
      const locations = result.locations === undefined ? [] : result.locations;
      if (!Array.isArray(locations))
        throw new TypeError("SARIF locations must be an array");
      const first = locations.length
        ? record(locations[0], "location")
        : undefined;
      const physical =
        first?.physicalLocation === undefined
          ? undefined
          : record(first.physicalLocation, "physicalLocation");
      const artifact =
        physical?.artifactLocation === undefined
          ? undefined
          : record(physical.artifactLocation, "artifactLocation");
      const region =
        physical?.region === undefined
          ? undefined
          : record(physical.region, "region");
      const message =
        result.message === undefined
          ? undefined
          : record(result.message, "message");
      findings.push({
        severity,
        type: "security",
        rule,
        file: safeFile(artifact?.uri),
        line: safeLine(region?.startLine),
        matched: optionalText(
          region?.snippet === undefined
            ? undefined
            : record(region.snippet, "snippet").text,
          "snippet.text",
        ),
        message: optionalText(message?.text, "message.text") ?? "",
      });
    }
  }
  return findings;
}

export function createCustomScanner(
  definition: unknown,
  actor: "user" | "agent" | "skill" | "belt-file",
): SkillScanner {
  if (actor !== "user")
    throw new TypeError("Only a user may define a custom scanner");
  const root = record(definition, "definition");
  exactKeys(
    root,
    [
      "id",
      "name",
      "program",
      "args",
      "versionArgs",
      "version",
      "sendsDataOut",
      "timeoutMs",
      "okExitCodes",
      "output",
    ],
    [
      "id",
      "name",
      "program",
      "args",
      "versionArgs",
      "version",
      "sendsDataOut",
      "timeoutMs",
      "okExitCodes",
      "output",
    ],
    "definition",
  );
  const id = string(root.id, "id", true);
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) || reservedIds.has(id))
    throw new TypeError("id is invalid or reserved");
  string(root.name, "name", true);
  const program = string(root.program, "program", true);
  const args = stringArray(root.args, "args");
  if (args.filter((arg) => arg === placeholder).length !== 1)
    throw new TypeError("args must contain exactly one {folder}");
  const versionArgs = stringArray(root.versionArgs, "versionArgs", true);
  if (versionArgs.length === 0)
    throw new TypeError("versionArgs must contain at least one argument");
  const version = string(root.version, "version", true);
  if (typeof root.sendsDataOut !== "boolean")
    throw new TypeError("sendsDataOut must be a boolean");
  if (
    typeof root.timeoutMs !== "number" ||
    !Number.isInteger(root.timeoutMs) ||
    root.timeoutMs < 1000 ||
    root.timeoutMs > 600000
  )
    throw new TypeError("timeoutMs must be an integer from 1000 to 600000");
  if (
    !Array.isArray(root.okExitCodes) ||
    root.okExitCodes.length === 0 ||
    root.okExitCodes.some(
      (code) =>
        typeof code !== "number" ||
        !Number.isInteger(code) ||
        code < 0 ||
        code > 255,
    )
  )
    throw new TypeError("okExitCodes must contain integers from 0 to 255");
  const output = record(root.output, "output");
  if (output.format === "sarif")
    exactKeys(output, ["format"], ["format"], "output");
  else if (output.format === "json") {
    exactKeys(
      output,
      ["format", "fields", "severities"],
      ["format", "fields", "severities"],
      "output",
    );
    const rawFields = record(output.fields, "output.fields");
    exactKeys(
      rawFields,
      fieldNames,
      ["findings", "rule", "severity"],
      "output.fields",
    );
    const fields: Record<string, string> = {};
    for (const key of fieldNames)
      if (Object.hasOwn(rawFields, key))
        fields[key] = fieldPath(rawFields[key], `output.fields.${key}`);
    const rawSeverities = record(output.severities, "output.severities");
    const severities: Record<string, ScanSeverity> = Object.create(null);
    for (const key of Object.keys(rawSeverities)) {
      const severity = rawSeverities[key];
      if (
        typeof severity !== "string" ||
        !validSeverities.has(severity as ScanSeverity)
      )
        throw new TypeError(`Invalid mapped severity for ${key}`);
      severities[key] = severity as ScanSeverity;
    }
    return {
      id,
      version,
      versionArgs,
      program,
      offline: !root.sendsDataOut,
      timeoutMs: root.timeoutMs,
      okExitCodes: root.okExitCodes as number[],
      args: (folder) => args.map((arg) => (arg === placeholder ? folder : arg)),
      parse: (result: ProgramResult) =>
        jsonFindings(result.stdout, fields as JsonFields, severities),
    };
  } else throw new TypeError("output.format must be sarif or json");
  return {
    id,
    version,
    versionArgs,
    program,
    offline: !root.sendsDataOut,
    timeoutMs: root.timeoutMs,
    okExitCodes: root.okExitCodes as number[],
    args: (folder) => args.map((arg) => (arg === placeholder ? folder : arg)),
    parse: (result) => sarifFindings(result.stdout),
  };
}
