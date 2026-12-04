# NAI Blue Design Contract (Irreducible)

OKLCH light/dark token values, sRGB gamut & `>= 4.5:1` contrast (`0%–100%`), font defaults, raw-color bans, and workbench chrome/keydown guards are enforced by `tests/domain/theme-brightness.test.ts` and `tests/architecture/design-contract.test.ts`. This file keeps only irreducible aesthetic and interaction rules.

- **Atmosphere & Depth**: Matte ink-blue **Cobalt Editorial Instrument**. Separate regions via tonal fills (`--background`, `--canvas`/`--surface-view`, `--card`/`--surface-edit`), NOT panel borders, cards-inside-cards, shadows, glows, blur, or gradients. 1px border is allowed only on inputs/dividers/focus rings; `--shadow-overlay` is reserved for popovers, dialogs, sheets, and functional drag overlays.
- **Color, Type & Touch**: Consume OKLCH tokens from `src/styles/globals.css` (no named Tailwind hues or raw literals). Use the 6-step workbench scale (`--text-meta` 13px .. `--text-head` 24px) and 4-step gap scale (`--gap-pair` 10px, `--gap-inline` 12px, `--gap-field` 28px, `--gap-group` 36px). Keep `44px` coarse-pointer touch targets, safe-area insets, and zero horizontal scrolling. Color never carries severity alone—pair every severity state with icon and text.
- **Keyboard, Toggle & Focus**:
  - Any trigger button/shortcut that opens a panel must close it when triggered again, mark active state (`aria-expanded`), close on `Escape`, and restore focus to the trigger. Dialogs/sheets trap focus.
  - Global shortcuts stand down in inputs/textareas, IME composition, modals/menus/open select listboxes, and key repeat; keep native Tab traversal.
  - Label order everywhere: `기능 이름 → 단축키` (name first, shortcut second). Empty states show concrete workflow guidance and disappear when data exists.
- **Platform & Safety**: Represent platform-only capabilities via capability adapters (never viewport width); never shorten permission scope, costs, or destructive conditions.
