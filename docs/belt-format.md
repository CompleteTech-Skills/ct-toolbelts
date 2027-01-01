# Belt file format

A belt file is UTF-8 YAML 1.2 that holds one mapping. JSON works too, because JSON is valid YAML. Parse the file into plain data, then validate that data against the [Draft 2020-12 schema](../packages/core/src/belt.schema.json). The [README example](../README.md#a-belt-file) uses placeholders for the commit ID and tool fingerprints. Replace them before validation. Computing fingerprints from canonical tool definitions is a separate step.

The reader accepts a restricted YAML subset. In particular, it rejects block scalars and quoted scalars that span physical lines. A literal block (`|`) keeps line breaks, while a folded block (`>`) normally turns line breaks between nonempty lines into spaces; neither form is accepted in a belt. These descriptions are rejected:

```yaml
description: |
  Build a small site.
  Verify the release.
```

```yaml
description: >
  Build a small site
  and verify the release.
```

For a folded description, write the intended text on one quoted line:

```yaml
description: "Build a small site and verify the release."
```

When the description needs actual line breaks, use JSON string escapes. JSON is accepted as YAML, and `\n` is decoded as a line break in the description value:

```json
{
  "description": "Build a small site.\nVerify the release."
}
```

The description schema allows 1–500 characters, including decoded line breaks. The same scalar rules apply to other fields; JSON escapes are useful only where the field's schema permits the decoded value.

## Versions and fields

`format_version` is required and currently `1`. It tells a reader how to interpret the file. `version` is required SemVer for the belt itself and changes when the belt's contents or intent change. They are independent.

| Field            | Required? | Meaning and limits                                                                                                                                                                   |
| ---------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `format_version` | Yes       | Integer `1`; file format version.                                                                                                                                                    |
| `name`           | Yes       | 1–64 ASCII characters; starts with a letter or digit, then letters, digits, `.`, `_` or `-`.                                                                                         |
| `version`        | Yes       | Belt SemVer, up to 64 characters.                                                                                                                                                    |
| `description`    | No        | 1–500 characters when present.                                                                                                                                                       |
| `license`        | No        | 1–128 characters when present; use an SPDX identifier where possible. Public belts must use `CC-BY-4.0`; see [belts/LICENSING.md](../belts/LICENSING.md).                            |
| `tasks`          | No        | Up to 20 distinct task labels, each 1–120 characters.                                                                                                                                |
| `category`       | No        | One category label, 1–64 characters.                                                                                                                                                 |
| `items`          | Yes       | 1–50 skill or tool-server entries.                                                                                                                                                   |

The example includes both item kinds, discovery sources, tasks, category, and license. It is written as JSON to show the parsed data:

```json
{
  "format_version": 1,
  "name": "launch-website",
  "version": "1.0.0",
  "description": "Build and verify a small marketing site.",
  "license": "CC-BY-4.0",
  "tasks": ["website development", "quality checks"],
  "category": "web-development",
  "items": [
    {
      "kind": "skill",
      "name": "site-review",
      "repo": "github.com/example-org/skills",
      "path": "skills/site-review",
      "commit": "0123456789abcdef0123456789abcdef01234567",
      "found_on": ["skills.sh", "skillsmp"]
    },
    {
      "kind": "tool",
      "server": "site-tools",
      "package": "npm:@example-org/site-tools@1.4.2",
      "tools": [
        {
          "name": "create_page",
          "fingerprint": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
        },
        {
          "name": "check_page",
          "fingerprint": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
        }
      ]
    },
    {
      "kind": "tool",
      "server": "team-preview",
      "url": "https://mcp.example.org/team-preview",
      "tools": [
        {
          "name": "preview_site",
          "fingerprint": "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
        }
      ]
    }
  ]
}
```

## Item fields

A skill requires `kind: "skill"`, `name`, `repo`, `path`, and `commit`. The skill name follows the belt name rule. `repo` uses the canonical lowercase GitHub spelling `github.com/owner/repository`, such as `github.com/example-org/skills`. The owner starts and ends with a letter or digit and contains only lowercase ASCII letters, digits and hyphens (up to 39 characters). The repository contains lowercase ASCII letters, digits, `.`, `_` or `-`, but is not `.` or `..`. Use lowercase even if GitHub displays mixed case, so duplicate checks and caches use the same identity. `path` is the canonical folder path relative to the repository, up to 240 characters. Use exactly `.` for a skill at the repository root. Otherwise, separate nonempty segments with a single `/`, with no leading or trailing slash. Each segment may contain only ASCII letters, digits, `.`, `_`, and `-` and cannot be `.` or `..`.

`commit` must be a full object ID in lowercase hexadecimal: 40 digits for SHA-1 or 64 for SHA-256. Branches, tags and abbreviated IDs are not accepted.

`found_on` is optional and lists up to five distinct discovery source IDs. Each ID is 1–64 characters, starting with a lowercase ASCII letter or digit and continuing with lowercase ASCII letters, digits, `.` or `-`. Current examples are `skills.sh`, `skillsmp`, `skillsdirectory`, `lobehub` and `agentskill.sh`. New IDs such as `new-site.example` are valid too. These are informational labels, not addresses or instructions to search a site.

A tool server requires `kind: "tool"`, `server` (following the belt name rule), and `tools` (1–50 entries). Each tool requires:

- `name`: 1–128 ASCII letters, digits, `_`, `-` or `.`, including in the first position. For example, `_private` is a valid [MCP tool name](https://modelcontextprotocol.io/specification/2025-11-25/server/tools).
- `fingerprint`: the literal prefix `sha256:` followed by exactly 64 lowercase hexadecimal digits. The fingerprint represents the canonical JSON definition (RFC 8785) of name, description, input schema, output schema and annotations. It detects a changed definition, but cannot detect changed behavior behind an unchanged remote definition.

A server may have exactly one portable origin: `package` or `url`. A package has an exact SemVer version, such as `npm:@example-org/site-tools@1.4.2` or `oci:ghcr.io/example-org/site-tools@1.4.2`; ranges and floating tags are not allowed. For OCI, `oci:<image>@<version>` maps to the image reference `<image>:<version>`: the version is an OCI tag of at most 128 characters and must be SemVer without build metadata (`+` is not allowed in a tag). OCI tags can be moved, so this version is not a content digest. A URL must use HTTPS, have an explicit DNS-style host or bracketed IPv6 address, and contain no userinfo credentials. IPv6 addresses use hexadecimal notation; embedded IPv4 notation is not supported. URL paths, queries and fragments use URI characters and percent-encoded bytes. In saved local data only, both origin fields may be omitted for a server that exists on that machine. For saved local data, use the root schema. For portable belts, use the `#/$defs/portableBelt` schema instead; it rejects origin-less servers. Both modes also require the URL parser check below. Export warnings and public repository rejection are planned application behavior, outside this schema.

## Mandatory URL validation

Schema validation alone is not enough: the URI format and host pattern can accept numeric hosts that the WHATWG URL parser rejects, such as `https://256.1.1.1/`. In both local and portable validation, first validate with the appropriate schema and its URI format, then parse every tool server URL with a WHATWG-compatible URL parser. Reject the entire belt if parsing fails. This check is offline and does not resolve hosts or contact servers. For example, given a compiled schema validator for the chosen mode, the following implements this mandatory step:

```js belt-validation
export function validateBelt(belt, validateSchema) {
  if (!validateSchema(belt)) return false;
  for (const item of belt.items) {
    if (item.kind === "tool" && item.url !== undefined) {
      try {
        new URL(item.url);
      } catch {
        return false;
      }
    }
  }
  return true;
}
```

The schema still enforces the HTTPS, authority, port and character restrictions; parsing does not replace those checks. Applications must also enforce the duplicate rules below. URLs can contain secrets in paths or queries, so export and sharing checks must detect and remove credentials separately.

Unknown fields are rejected. That includes fields attempting to enable code mode or a decision model: those are user settings and a belt cannot switch them on.

Belts and documentation in this repository are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); code is [MIT licensed](../LICENSE). The `license` field describes the belt itself, not the licenses or terms of referenced skills or tools. CompleteTech LLC names and logos are reserved and are not licensed for reuse except to identify this project, as stated in the [README](../README.md).

In the general belt format (both local and `#/$defs/portableBelt`), `license` is optional and accepts 1–128 characters. For public belts checked with `checkPublicBelt` or `checkPublicBeltForSubmission` (used for repository submissions), `license` is required to be the exact value `CC-BY-4.0` (`PUBLIC_BELT_LICENSE`). If it is omitted or set to another value, the checker reports an error on the `license` field (`Public belts must use the CC-BY-4.0 license.` / `Set license to CC-BY-4.0.`). If you can license your contribution under CC BY 4.0, add or update `license: CC-BY-4.0` before submitting; see [belts/LICENSING.md](../belts/LICENSING.md) and the example in [CONTRIBUTING.md](../CONTRIBUTING.md).

## Duplicate entries

The schema rejects identical entries in `items` and in each server's `tools`, even if the object keys appear in a different order. JSON Schema compares whole entries, not selected fields. The [parser (#62)](https://github.com/CompleteTech-Skills/ct-toolbelts/issues/62) must also reject:

- The same `repo` and `path` twice in a belt, even with different commits.
- The same `server` name twice in a belt, even with different origins.
- The same tool `name` twice on one server, even with different fingerprints. Different servers may use the same tool name.

## Invalid examples

These fragments show why the corresponding entries are rejected:

| Invalid value                                                        | Reason                                                                |
| -------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `"commit": "0123456789abcdef"`                                       | Abbreviated commit; a full 40- or 64-character id is required.        |
| `"package": "npm:site-tools@latest"`                                 | Floating package version; an exact version is required.               |
| `{"package":"npm:site-tools@1.2.3","url":"https://mcp.example.org"}` | Conflicting origins; exactly one origin may be present.               |
| `{"code_mode":true}` at belt level                                   | Unknown field; a belt cannot switch on code mode or a decision model. |
| belt, skill or server name with 65 characters                        | Exceeds the 64-character name limit.                                  |
| tool name with 129 characters                                        | Exceeds the 128-character MCP tool name limit.                        |
| description with 501 characters                                      | Exceeds the 500-character description limit.                          |
| 51 entries in `items`                                                | Exceeds the 50-item limit.                                            |
| 50 distinct entries in `items`                                       | Valid boundary; the maximum is inclusive.                             |

## Testing the schema

`node --test test/belt-schema.test.mjs` validates both Draft 2020-12 entry points in strict mode and runs the mandatory URL parser check. The tests require Ajv 8 and `ajv-formats` 3 (tested with `ajv@8.20.0` and `ajv-formats@3.0.1`) and `yaml` for the README example in `node_modules` at the repository root or an ancestor directory. A missing dependency or an unknown schema keyword fails the run.
