# Showcase Artwork Provenance

## assets/icon.png

- Date: 2026-12-29
- Tool and model: Codex CLI 0.180.0 (agent model gpt-6.3-astra) / image model not exposed
- Seed: not supported
- Reference images: none
- Images requested: 1 per run; selected: 2 of 4 (candidate 1 drew a star in the buckle instead of a solid square)
- Post-processing: github-showcase-skill 1.0.0 `content icon normalize --ground transparent`; output sha256 `0b3246584d7bf51ae4446aa28cb18b1628ae81d4c65da275b00d790092102534`; 149 KB
- Prompt:

```text
Use your image generation tool to create exactly one image from the prompt below, then report the absolute path of the generated image file as your final message. Do not write code, do not draw it with a script.

NEON NIGHT REPO ICON · CompleteTech-Skills/ct-toolbelts

Create one square 1024 × 1024 px image of a single repository glyph.
Use a simple geometric silhouette with a luminous outline and one accent spark.
Fill the entire background with one perfectly flat #F8FAFC colour: no vignette, texture, gradient, shadow or glow in the background. Keep the glyph inside the central 688 × 688 px square.
Size class WIDE: the glyph spans close to the full 688 px width and is about 430 to 560 px tall.

GLYPH: Tool belt. One horizontal tool belt seen straight from the front: a thick gently curved strap spanning the full width, a square buckle at its centre, and one simple rounded pouch hanging on each side of the buckle. The left pouch holds a single open-ended wrench standing upright, the right pouch holds a single plug-in cube outline. Very thick uniform outlines, no stitching, no small details.
SPARK PLACEMENT: the solid square centre of the buckle
PALETTE: outline #005ADD, glow #0081ED; one spark in #A87C00.
The spark is the only filled shape and the only element in #A87C00; keep the
glyph outline in #005ADD so the spark remains distinct at small sizes.

No text, letters, numbers, words, logos, brand marks, human figures or third-party IP.

Produce one image.
The lock pass renders assets/icon.png as a flat glyph in the family's light-surface
inks, without a tile or glow. Do not render the repository name in the image.
```

## docs/images/belt-from-many.png

- Date: 2026-12-29
- Tool and model: Codex CLI 0.180.0 (agent model gpt-6.3-astra) / image model not exposed
- Seed: not supported
- Reference images: none
- Images requested: 1 per run; selected: 1 of 2 (every object stands on the platform)
- Post-processing: background flattened to the family ink colour, cropped and scaled; output sha256 `656c860b32558bbe1ea1d568e2cc59c719b7a5c4feb01cb62e55e1dbadd086a6`; 279 KB
- Prompt:

```text
Use your image generation tool to create exactly one image, then report the absolute path of the generated image file as your final message. Do not write code, do not draw it with a script.

[STYLE LOCK — COMPLETETECH]
Clean glossy isometric 3D product illustration, orthographic isometric camera from the front-left. Every scene sits on one rounded-rectangle platform: deep navy (#001F3F) top, ink (#0F172A) sides, a thin glowing sky-blue (#00A7FD) edge line, floating above an empty background with a soft contact shadow. Objects are smooth satin plastic in sky blue (#00A7FD), azure (#0081ED), royal blue (#005ADD) and off-white (#F1F5F9), with small warm-gold (#FFC300) details. Glass parts are frosted translucent blue. Thin gold circuit traces ending in round solder pads link the objects across the platform top. Soft rounded geometry, subtle bevels, bloom on gold details only, key light from the upper left, calm and uncluttered.

[SUBJECT]
Several separate tools become one set: a magnifier finds four different modules, and a single gold circuit trace links them in a row like items on a belt.

[OBJECTS]
One magnifier, one gear, one plug-in cube, one folder, one document sheet with blank ruled lines.

[COMPOSITION]
Isolated platform and objects on a perfectly flat, untextured #0F172A background; no floor, grid, gradient or glow touching the edges; 10% empty margin on all sides. Wide 1536x1024.

[PALETTE]
Use only these colors: #0F172A, #001F3F, #00A7FD, #0081ED, #005ADD, #FFC300, #F8FAFC, #F1F5F9, #64748B. Gold #FFC300 is for small details only.

[EXCLUSIONS]
No text, letters, numbers, symbols, words, labels, signatures, watermarks, logos, brand marks or interface text; every paper, screen and sign surface stays blank. No people, human faces or human hands. No photorealism, no clutter, no extra objects.
```

## docs/images/check-before-load.png

- Date: 2026-12-29
- Tool and model: Codex CLI 0.180.0 (agent model gpt-6.3-astra) / image model not exposed
- Seed: not supported
- Reference images: none
- Images requested: 1 per run; selected: 1 of 2 (clearest check-mark seal)
- Post-processing: background flattened to the family ink colour, cropped and scaled; output sha256 `4e68cd1ed9e3c29c66a6636b303cac9aacfc9b9858a88f01cb8151d4944292f0`; 261 KB
- Prompt:

```text
Use your image generation tool to create exactly one image, then report the absolute path of the generated image file as your final message. Do not write code, do not draw it with a script.

[STYLE LOCK — COMPLETETECH]
Clean glossy isometric 3D product illustration, orthographic isometric camera from the front-left. Every scene sits on one rounded-rectangle platform: deep navy (#001F3F) top, ink (#0F172A) sides, a thin glowing sky-blue (#00A7FD) edge line, floating above an empty background with a soft contact shadow. Objects are smooth satin plastic in sky blue (#00A7FD), azure (#0081ED), royal blue (#005ADD) and off-white (#F1F5F9), with small warm-gold (#FFC300) details. Glass parts are frosted translucent blue. Thin gold circuit traces ending in round solder pads link the objects across the platform top. Soft rounded geometry, subtle bevels, bloom on gold details only, key light from the upper left, calm and uncluttered.

[SUBJECT]
A safety check before anything loads: a shield stands guard in front of a plug-in cube that waits on the platform, with a check-mark seal and a key card beside it.

[OBJECTS]
One shield, one plug-in cube, one check-mark seal, one key card.

[COMPOSITION]
Isolated platform and objects on a perfectly flat, untextured #0F172A background; no floor, grid, gradient or glow touching the edges; 10% empty margin on all sides. Wide 1536x1024.

[PALETTE]
Use only these colors: #0F172A, #001F3F, #00A7FD, #0081ED, #005ADD, #FFC300, #F8FAFC, #F1F5F9, #64748B. Gold #FFC300 is for small details only.

[EXCLUSIONS]
No text, letters, numbers, symbols, words, labels, signatures, watermarks, logos, brand marks or interface text; every paper, screen and sign surface stays blank. No people, human faces or human hands. No photorealism, no clutter, no extra objects.
```

## Typeset Assets

`docs/images/banner.png` and `docs/images/card.svg` are typeset by github-showcase-skill 1.0.0 from `.github/showcase.yml` and `assets/icon.png`. Their hashes are in `docs/images/.showcase.json`.
