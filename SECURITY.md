# Security Policy

## Report a problem privately

[Report it on GitHub](https://github.com/CompleteTech-Skills/ct-toolbelts/security/advisories/new). Only you and the maintainers can see the report. Please don't open a public issue for a security problem.

Say what you found, which version or commit it affects, and how to see it happen. Use made-up data. Leave out real passwords, keys and personal information.

## What this policy covers

- **Tool Belts itself:** the code in this repository, such as a way around an approval, a security scan or a trust setting.
- **Public belts:** a belt in this repository that points to a harmful skill or tool, or that was changed after its review.

A problem in a skill, tool or scanner that someone else publishes should also go to its publisher. Tell us too if a public belt here points to it.

Tool Belts has no release yet. Until the first one, only the newest commit on `main` gets fixes.

## What happens to a report

- We don't promise a response time.
- Agents may act on a report first. They can confirm it, check it, and put a public belt on hold when the evidence supports it. That takes a new scanner finding on the exact version, or a skill whose repository is gone or has changed owner. The report's own words are never enough.
- A person makes the final decision. A hold can be undone, and only a maintainer can release a belt or remove it for good.

The automatic steps are [planned](docs/decisions.md#security-reports) and not built yet. Until then, a maintainer handles each report.

## How a harmful belt is removed

A maintainer takes the belt out of the public list. New searches then no longer find it.

This only stops new people from finding it. It doesn't remove the belt, or its skills and tools, from a computer that already has them. If you use a belt that was removed, unload it and delete your copy.
