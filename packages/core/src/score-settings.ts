import {
  calculateLoadScore,
  type LoadScore,
  type LoadScoreInput,
} from "./load-score.ts";

export type ScoreSettings = {
  warning: number;
  slowDown: number;
  strongWarning: number;
  multiplier: number;
};

export const DEFAULT_SCORE_SETTINGS: Readonly<ScoreSettings> = Object.freeze({
  warning: 25,
  slowDown: 50,
  strongWarning: 75,
  multiplier: 5,
});

export type SettingsFile = {
  read(): Promise<string | undefined>;
  replace(text: string): Promise<void>;
};

export type SettingsCheck =
  { ok: true; settings: ScoreSettings } | { ok: false; problems: string[] };

const SETTING_KEYS = [
  "warning",
  "slowDown",
  "strongWarning",
  "multiplier",
] as const;

const SETTING_LABELS: Readonly<Record<(typeof SETTING_KEYS)[number], string>> =
  {
    warning: "Warning limit",
    slowDown: "Slow down limit",
    strongWarning: "Strong warning limit",
    multiplier: "Multiplier",
  };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasAtMostOneDecimal(value: number): boolean {
  const text = value.toString().toLowerCase();
  if (text.includes("e")) {
    const [mantissa, expText] = text.split("e");
    const [, decimals = ""] = mantissa.split(".");
    const exponent = Number(expText);
    return decimals.length - exponent <= 1;
  }
  const dot = text.indexOf(".");
  return dot === -1 || text.length - dot - 1 <= 1;
}

function decimalToTenths(value: number): bigint {
  const [mantissa, exponentText = "0"] = value
    .toString()
    .toLowerCase()
    .split("e");
  const [whole, decimals = ""] = mantissa.split(".");
  const shift = 1 + Number(exponentText) - decimals.length;
  return BigInt(whole + decimals) * 10n ** BigInt(shift);
}

function displayToTenths(display: string): bigint {
  const dot = display.indexOf(".");
  if (dot === -1) {
    return BigInt(display) * 10n;
  }
  return BigInt(display.slice(0, dot) + display.slice(dot + 1));
}

export function checkScoreSettings(value: unknown): SettingsCheck {
  if (!isRecord(value)) {
    return { ok: false, problems: ["Settings must be an object."] };
  }

  const problems: string[] = [];
  const allowedKeys = new Set<string>(SETTING_KEYS);

  for (const key of Object.keys(value)) {
    if (!allowedKeys.has(key)) {
      problems.push(`Unknown setting: ${key}.`);
    }
  }

  const parsed: Partial<ScoreSettings> = {};
  for (const key of SETTING_KEYS) {
    if (!Object.hasOwn(value, key)) {
      problems.push(`${SETTING_LABELS[key]} is missing.`);
      continue;
    }
    const raw = value[key];
    if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) {
      problems.push(`${SETTING_LABELS[key]} must be a finite number above 0.`);
      continue;
    }
    if (key !== "multiplier" && !hasAtMostOneDecimal(raw)) {
      problems.push(
        `${SETTING_LABELS[key]} must have at most one decimal place.`,
      );
    }
    parsed[key] = raw;
  }

  if (
    parsed.warning !== undefined &&
    parsed.slowDown !== undefined &&
    !(parsed.warning < parsed.slowDown)
  ) {
    problems.push("Warning limit must be lower than slow down limit.");
  }

  if (
    parsed.slowDown !== undefined &&
    parsed.strongWarning !== undefined &&
    !(parsed.slowDown < parsed.strongWarning)
  ) {
    problems.push("Slow down limit must be lower than strong warning limit.");
  }

  if (problems.length > 0) {
    return { ok: false, problems };
  }

  return {
    ok: true,
    settings: {
      warning: parsed.warning as number,
      slowDown: parsed.slowDown as number,
      strongWarning: parsed.strongWarning as number,
      multiplier: parsed.multiplier as number,
    },
  };
}

/** Classify a displayed score using validated settings and the displayed tenths. */
export function scoreLevelForDisplayedScore(
  display: string,
  settings: ScoreSettings,
): LoadScore["level"] {
  const shown = displayToTenths(display);
  return shown >= decimalToTenths(settings.strongWarning)
    ? "strong-warning"
    : shown >= decimalToTenths(settings.slowDown)
      ? "slow-down"
      : shown >= decimalToTenths(settings.warning)
        ? "warning"
        : "good";
}

export function scoreWithSettings(
  input: Omit<LoadScoreInput, "multiplier">,
  settings: ScoreSettings,
): LoadScore {
  const checked = checkScoreSettings(settings);
  if (!checked.ok) {
    throw new RangeError(checked.problems.join(" "));
  }

  const score = calculateLoadScore({
    ...input,
    multiplier: checked.settings.multiplier,
  });
  if (score.level === null) {
    return score;
  }

  const level = scoreLevelForDisplayedScore(score.display, checked.settings);

  return { ...score, level };
}

export function openScoreSettings(file: SettingsFile): {
  read(): Promise<{ settings: ScoreSettings; problem: string | null }>;
  save(value: unknown): Promise<SettingsCheck>;
  restoreDefaults(): Promise<ScoreSettings>;
} {
  return {
    async read(): Promise<{ settings: ScoreSettings; problem: string | null }> {
      let raw: string | undefined;
      try {
        raw = await file.read();
      } catch {
        return {
          settings: { ...DEFAULT_SCORE_SETTINGS },
          problem: "Could not read score settings; using defaults.",
        };
      }

      if (raw === undefined) {
        return { settings: { ...DEFAULT_SCORE_SETTINGS }, problem: null };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return {
          settings: { ...DEFAULT_SCORE_SETTINGS },
          problem: "Score settings file is not valid JSON; using defaults.",
        };
      }

      const checked = checkScoreSettings(parsed);
      if (!checked.ok) {
        return {
          settings: { ...DEFAULT_SCORE_SETTINGS },
          problem: `Score settings file is invalid: ${checked.problems.join(" ")} Using defaults.`,
        };
      }

      return { settings: checked.settings, problem: null };
    },

    async save(value: unknown): Promise<SettingsCheck> {
      const checked = checkScoreSettings(value);
      if (!checked.ok) {
        return checked;
      }
      await file.replace(JSON.stringify(checked.settings, null, 2) + "\n");
      return checked;
    },

    async restoreDefaults(): Promise<ScoreSettings> {
      const defaults: ScoreSettings = { ...DEFAULT_SCORE_SETTINGS };
      await file.replace(JSON.stringify(defaults, null, 2) + "\n");
      return defaults;
    },
  };
}
