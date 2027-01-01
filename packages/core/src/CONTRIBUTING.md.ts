// Preview the section 4 addition to CONTRIBUTING.md while #128 is pending.
const yamlQuotingExample = [
  "**When YAML looks right but fails.** Try these edits in a copy of the step 2 example named `belts/true.yaml`. Keep `license: CC-BY-4.0` and `category: testing-and-quality`. Go to the reported line (count `format_version` as line 1) and check the field.",
  '- **`name` (line 2)** “Expected text” here means the reader took `name: true` as a boolean. Use `name: "true"` to keep the belt name as text and match the filename.',
  '- **`items[0].commit` (line 14)** In the first skill, the reader takes `commit: 0123456789012345678901234567890123456789` as a number. Use `commit: "0123456789012345678901234567890123456789"` to keep all 40 digits, including the leading zero. These pins are fictional. Verify real sources and commits separately from the format check.',
  '- **`description` (line 4)** The reader rejects block scalars. Replace `description: >` and its indented lines `  Check links` and `  before release.` with one quoted line, `description: "Check links before release."`.',
];

export function withYamlQuotingExample(guide: string): string {
  const heading = "### Fixing duplicate entry errors";
  const newline = guide.includes("\r\n") ? "\r\n" : "\n";
  return guide.replace(
    heading,
    [...yamlQuotingExample, "", heading].join(newline),
  );
}
