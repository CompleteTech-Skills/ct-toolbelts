# Worked belt update

This synthetic example updates one tool definition while retaining the skill and its pins. Both snippets are complete `sample-belt.yaml` files.

## Old file

```yaml
format_version: 1
name: sample-belt
version: 1.2.0
license: CC-BY-4.0
items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/sample-skills
    path: skills/site-check
    commit: 0123456789abcdef0123456789abcdef01234567
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.2.3
    tools:
      - name: check_links
        fingerprint: sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
```

## Proposed file

```yaml
format_version: 1
name: sample-belt
version: 1.3.0
license: CC-BY-4.0
items:
  - kind: skill
    name: site-check
    repo: github.com/example-org/sample-skills
    path: skills/site-check
    commit: 0123456789abcdef0123456789abcdef01234567
  - kind: tool
    server: site-tools
    package: npm:@example-org/site-tools@1.2.3
    tools:
      - name: check_links
        fingerprint: sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
```

The belt version changes because a tool definition changed. Keep `format_version` at `1`: the YAML still follows the same file format. The tool server's exact package version and the skill's repository, path, and commit stay pinned. Change the belt version for a content or intent change; choose the SemVer increment that describes its scope.

When reviewing, compare the tool's name, description, input and output schemas, and annotations with its fingerprint. Confirm the fingerprint reflects the proposed tool definition. Then compare the skill's repository, path, and full commit ID to confirm it is unchanged. These are manual comparisons; validating the belt shape does not establish that a remote tool behaves as described.
