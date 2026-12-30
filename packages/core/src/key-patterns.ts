type KeyPattern = { label: string; pattern: RegExp };

const keyPatterns: readonly KeyPattern[] = [
  { label: "AWS access key", pattern: /(?:AKIA|ASIA)[A-Z0-9]{16}/ },
  {
    label: "GitHub token",
    pattern: /(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)/,
  },
  { label: "GitLab token", pattern: /glpat-[A-Za-z0-9_-]+/ },
  { label: "npm token", pattern: /npm_[A-Za-z0-9]+/ },
  { label: "Slack token", pattern: /xox[A-Za-z0-9]*-[A-Za-z0-9-]+/ },
  { label: "Google AI key", pattern: /AIza[A-Za-z0-9_-]+/ },
  { label: "Stripe live key", pattern: /(?:sk|rk)_live_[A-Za-z0-9]+/ },
  {
    label: "secret key",
    pattern: /sk-[A-Za-z0-9_-]{20,}(?=.*[0-9])(?=.*[A-Z])/,
  },
  {
    label: "JWT",
    pattern: /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/,
  },
  {
    label: "PEM private key",
    pattern: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
  },
];

/** Return human-readable labels for key-like text, never the matched values. */
export function findKeyPatterns(text: string): string[] {
  const labels: string[] = [];
  for (const { label, pattern } of keyPatterns) {
    const guarded = new RegExp(`(?<![A-Za-z0-9])(?:${pattern.source})`);
    if (guarded.test(text)) labels.push(label);
  }
  return labels;
}

const sensitiveParameter =
  /(?:^|[_-])(?:key|token|secret|password|auth|sig|credential)(?:$|[_-])/i;
const mixedLongValue = /^(?=.*[A-Za-z])(?=.*[0-9])[A-Za-z0-9_-]{24,}$/;

function decodeRepeatedly(value: string): string[] {
  const decoded = [value];
  for (let i = 0; i < 3; i += 1) {
    try {
      const next = decodeURIComponent(decoded.at(-1)!);
      if (next === decoded.at(-1)) break;
      decoded.push(next);
    } catch {
      break;
    }
  }
  return decoded;
}

/** Find credential and opaque-secret indicators in a URL without returning its contents. */
export function urlKeyProblems(url: string): string[] {
  const problems = new Set<string>();
  const variants = decodeRepeatedly(url);
  for (const variant of variants) {
    for (const label of findKeyPatterns(variant)) problems.add(label);
  }

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    // URL validity belongs to belt validation; still inspect the raw text above.
    return [...problems];
  }

  if (parsed.username || parsed.password) problems.add("URL userinfo");
  const inspectParams = (params: URLSearchParams) => {
    for (const [name, value] of params) {
      if (value && sensitiveParameter.test(name))
        problems.add("sensitive URL parameter");
      if (mixedLongValue.test(value)) problems.add("long mixed URL value");
      for (const variant of decodeRepeatedly(value)) {
        for (const label of findKeyPatterns(variant)) problems.add(label);
      }
    }
  };
  inspectParams(parsed.searchParams);
  if (parsed.hash.length > 1) {
    const fragment = parsed.hash.slice(1);
    if (
      decodeRepeatedly(fragment).some((value) => mixedLongValue.test(value))
    ) {
      problems.add("long mixed URL value");
    }
    for (const value of decodeRepeatedly(fragment)) {
      for (const label of findKeyPatterns(value)) problems.add(label);
    }
    inspectParams(new URLSearchParams(fragment));
  }

  const pathSegments = parsed.pathname.split("/").filter(Boolean);
  for (const segment of pathSegments) {
    const decoded = decodeRepeatedly(segment);
    if (decoded.some((value) => mixedLongValue.test(value)))
      problems.add("long mixed URL value");
    for (const value of decoded) {
      for (const label of findKeyPatterns(value)) problems.add(label);
    }
  }
  return [...problems];
}
