# Focus appearance

Use the user's Codex and Claude chat screenshots from 2026-10-26 as the visual reference. Keep this a quiet conversation view: a centered reading column, regular sans-serif text, muted expandable work details, and a compact composer with controls below the draft.

- Focus uses locally bundled Inter: 15px body text, 400 weight, 1.65 line height. UI headings use 500 weight; semantic bold inside answers remains available.
- Keep the existing light/dark colors, blue user bubbles, model picker, permission controls, and chat layout. Avoid adding decorative cards or extra branding.
- Scope appearance changes to `.focus-glass-stage`. Canvas keeps its system font, layout, and role as the startup view.
- The Dock icon is three overlapping, hollow, sharp-cornered squares. Its rounded outer tile is the macOS app shape. `resources/pane-mark.svg` is the source; regenerate app assets with `scripts/generate-pane-icons.cjs`.
- The Probe triangle logo stays inside the app and in its favicon. Never copy the Dock mark into those locations.
