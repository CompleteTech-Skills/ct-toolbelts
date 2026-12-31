import type { ActionValues } from "./picker-view.ts";

const FIELDS = [
  { key: "warning", label: "Warning limit" },
  { key: "slowDown", label: "Slow down limit" },
  { key: "strongWarning", label: "Strong warning limit" },
  { key: "multiplier", label: "Multiplier" },
] as const;

const PLAIN_DECIMAL = /^\d+(?:\.\d+)?$/;

function normalizedDecimal(value: string): string {
  const [integer, fraction = ""] = value.split(".");
  const normalizedInteger = integer.replace(/^0+(?=\d)/, "");
  const normalizedFraction = fraction.replace(/0+$/, "");
  return normalizedFraction.length === 0
    ? normalizedInteger
    : `${normalizedInteger}.${normalizedFraction}`;
}

function plainDecimal(value: number): string {
  const text = String(value);
  const exponentIndex = text.search(/[eE]/);
  if (exponentIndex === -1) return text;

  const mantissa = text.slice(0, exponentIndex);
  const exponent = Number(text.slice(exponentIndex + 1));
  const dotIndex = mantissa.indexOf(".");
  const decimalIndex = dotIndex === -1 ? mantissa.length : dotIndex;
  const digits = mantissa.replace(".", "");
  const nextDecimalIndex = decimalIndex + exponent;
  if (nextDecimalIndex <= 0) {
    return `0.${"0".repeat(-nextDecimalIndex)}${digits}`;
  }
  if (nextDecimalIndex >= digits.length) {
    return `${digits}${"0".repeat(nextDecimalIndex - digits.length)}`;
  }
  return `${digits.slice(0, nextDecimalIndex)}.${digits.slice(nextDecimalIndex)}`;
}

export function scoreSettingsPrecisionFeedback(values: ActionValues): {
  problems: string[];
  submittedValues: ActionValues;
} {
  const problems: string[] = [];

  for (const field of FIELDS) {
    const entries = values[field.key];
    if (
      !Array.isArray(entries) ||
      entries.length !== 1 ||
      typeof entries[0] !== "string" ||
      !PLAIN_DECIMAL.test(entries[0])
    ) {
      continue;
    }

    const reopened = plainDecimal(Number(entries[0]));
    if (normalizedDecimal(entries[0]) !== normalizedDecimal(reopened)) {
      problems.push(
        `${field.label} would reopen as "${reopened}". Enter a value that is preserved when saved.`,
      );
    }
  }

  return { problems, submittedValues: values };
}
