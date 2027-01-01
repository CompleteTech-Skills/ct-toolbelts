# Licensing

Belt files in this directory are licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Documentation is also licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), and the project's code is licensed under the [MIT License](../LICENSE).

In the [general belt format](../docs/belt-format.md), the `license` field is optional and accepts 1–128 characters. For public belts in this directory, the public belt checks (`checkPublicBelt` and `checkPublicBeltForSubmission`) require the `license` field to be set to the exact value `CC-BY-4.0` (`PUBLIC_BELT_LICENSE`).

```yaml
license: CC-BY-4.0
```

If `license` is omitted or set to a different value, those checks report an error on the `license` field (`Public belts must use the CC-BY-4.0 license.` / `Set license to CC-BY-4.0.`). For a contribution you can license under CC BY 4.0, add or update `license: CC-BY-4.0` as shown in [CONTRIBUTING.md](../CONTRIBUTING.md).

This field identifies the license for the belt itself and does not change the licenses or terms for third-party items referenced by the belt. CompleteTech LLC names and logos are reserved and are not licensed for reuse except to identify this project, as stated in the [README](../README.md).
