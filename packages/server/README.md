# Skill delivery

Skill delivery currently requires the `yaml` development dependency at runtime
when parsing skill front matter. An installation that omits development
dependencies cannot import the skill delivery module. Production support needs a
runtime YAML parser before this module can be used in that environment.

The project currently has no runtime dependencies or other YAML parser. An owner
must decide how to provide a supported parser under that dependency contract.
