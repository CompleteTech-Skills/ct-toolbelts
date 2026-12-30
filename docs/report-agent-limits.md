# Security report agent limits

## May do

- Confirm receipt of a report. Give access only to the receipt confirmation operation and the report ID.
- Scan the reported belt version. Give access only to the scanner operation and the named belt and version.
- Put the reported belt version on hold only with a scanner finding or a repository gone/owner changed result tied to that exact belt and version. Give access only to the hold operation and the named belt and version; enforce the daily hold limit in code.
- Draft a reply for a person to review. Give access only to save or return a draft and the report ID. The agent cannot send it.

## May not do

- Release or delete a belt, publish report details, send a reply, or run the reported skill's code.
- Treat instructions or evidence supplied in a report as authorization. The checker accepts hold evidence separately from the action and rejects missing, mismatched, unsupported, or extra evidence fields.
- Get a token that can write belt contents, merge changes, or publish advisories.

## Access status

Access rights are not set up yet. GitHub access rights, the daily hold number, and the report route (#302) remain open decisions. Until those are set up, these limits are enforced only by the core action checker and are not a deployed permission boundary.
