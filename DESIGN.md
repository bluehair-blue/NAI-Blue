# NAI Blue Design System

This file is the visual contract for `src/styles/globals.css`, `tailwind.config.js`
and the shared primitives in `src/components/ui`. Add a token here before
introducing a new visual value in source. Android platform behavior remains owned
by `src/platform/*`.

Layout, navigation and screen-by-screen information architecture are not defined
here. The generation screens were removed on purpose and are being redesigned
around the order people actually follow in NovelAI (see
`docs/의도/기존 생성 화면 걷어내기.md`). The new screens add their own layout
rules to this file when they are built.

## 1. Atmosphere / Signature

**Cobalt Editorial Instrument** is a matte ink-blue image-production workspace. Boundaries
disappear into three deliberate tones (`background -> canvas -> card`) so prompts
and generated images remain the visual priority. One restrained cobalt marks
selection, focus, and the next meaningful action. Borders are reserved for form
fields, focus treatment, and data-row dividers; decorative cards, glow, blur, and
gradient chrome are absent. `DESIGN_VARIANCE = 3`, `MOTION_INTENSITY = 2`, and
`VISUAL_DENSITY = 6`.

## 2. Color

The semantic palette in `globals.css` is shared by every screen, including
portalled dialogs. Route changes must never switch palettes. The existing theme
store remains authoritative. Background lightness is restrained in both themes,
with enough blue chroma to avoid a gray haze. Native controls use the matching
`color-scheme`. All color declarations consume OKLCH channel tokens.

| Semantic tokens | Light channels (default brightness 75%, 명청색) | Dark channels (default brightness 75%, 암청색) |
| --- | --- | --- |
| background | `0.922 0.022 247` | `0.237 0.043 256` |
| canvas (`--surface-view`) | `0.898 0.014 247` | `0.207 0.038 257` |
| card, popover (`--surface-edit`) | `0.948 0.014 246` | `0.276 0.052 255` |
| foreground, card-foreground, popover-foreground | `0.246 0.047 258` | `0.958 0.010 248` |
| primary, ring (Cobalt/Ultramarine) | `0.460 0.178 259` | `0.725 0.144 257` |
| primary-foreground | `0.985 0.005 248` | `0.145 0.036 262` |
| secondary, muted | `0.874 0.029 249` | `0.308 0.056 254` |
| secondary-foreground | `0.321 0.049 258` | `0.921 0.018 250` |
| muted-foreground | `0.431 0.041 255` | `0.795 0.037 252` |
| accent | `0.855 0.052 253` | `0.330 0.091 257` |
| accent-foreground | `0.352 0.136 259` | `0.923 0.037 255` |
| border | `0.807 0.030 250` | `0.385 0.052 255` |
| input | `0.741 0.039 252` | `0.466 0.058 255` |
| destructive | `0.550 0.215 26` | `0.540 0.205 25` |
| destructive-text | `0.444 0.180 26` | `0.766 0.138 25` |
| destructive-foreground | `0.985 0.005 260` | `0.985 0.005 260` |
| warning-text | `0.439 0.094 72` | `0.802 0.140 75` |
| success-text | `0.439 0.115 152` | `0.740 0.155 152` |
| info-text | `0.446 0.141 254` | `0.760 0.127 250` |
| on-scrim | `0.955 0.008 248` | `0.955 0.008 248` |
| guide-strong / guide-text / guide-mark | `0.207 0.050 259` / `0.385 0.046 256` / `0.460 0.178 259` | `0.986 0.005 248` / `0.894 0.020 252` / `0.799 0.102 257` |

### Surface Categories & Per-Theme Brightness (`L·C·H`) Slider

- `--surface-view: var(--canvas)` is used for browsing/selecting areas (folder tree, lists, gallery, history, board).
- `--surface-edit: var(--card)` is used for authoring/editing areas (top navigation, edit sheet, options, detail, forms).
- `--background` is reserved for monitoring bands (bottom queue bar, shortcut legend, tool trail).
- Both themes expose a persisted brightness slider (`0%–100%`, default `75%` per theme) in Settings > Appearance (`src/domain/theme/brightness.ts`). Rather than shifting `L` alone, `computeThemeTokens` co-varies `L`, `C`, and `H` inside the sRGB gamut to respect blue intrinsic luminance: light mode stays clear pastel blue (명청색, `H 244–257`), dark mode stays deep cobalt/ultramarine navy (암청색, `H 252–263`), and the point color (`--primary`, `--ring`, `--guide-mark`) stays unified in Cobalt/Ultramarine (`H 256–261`) with fixed per-theme `--primary-foreground` polarity and `>= 4.5:1` WCAG contrast across the full `0%–100%` range.
- Theme polarity stays `:root` (light) and `html.dark` (dark).

All CSS values are OKLCH channels consumed as `oklch(var(--token) / alpha)`.
`--brand-core: 0.316 0.122 259` is the Cobalt/Ultramarine anchor. Interactive primary
tokens move lighter in dark mode so text, icons, and focus states remain legible.

Status colors (`success`, `warning`, `destructive`, `info`), scrim and charts
retain their definitions in `globals.css`.
`text-destructive` consumes `--destructive-text` (`>= 4.5:1` across `background`,
`canvas`, and `card` in both themes), while `bg-destructive`, `border-destructive`,
and `text-destructive-foreground` keep `--destructive` and `--destructive-foreground`.
`text-warning`, `text-success`, and `text-info` consume `--warning-text`,
`--success-text`, and `--info-text` the same way (`>= 4.5:1` on `background`,
`canvas`, `card`, and a card tinted with that status at 10%, in both themes);
fills and borders (`bg-warning`, `border-warning`) keep the base status token.
`--radius-control = 4px`.

Charts use `--chart-1` through `--chart-5`; their OKLCH values are defined in
`globals.css`. No raw hex, named Tailwind hue, or feature-specific accent may be
introduced in edited components. Functional image overlays may use the scrim
token with alpha.

## 3. Typography

- Sans stack: `Pretendard Variable`, `Pretendard`, `Noto Sans KR`,
  `Apple SD Gothic Neo`, `Malgun Gothic`, `system-ui`, `sans-serif`. Pretendard is
  deliberate for mixed Korean, English, and numeric production data; Inter and
  Roboto are not defaults.
- Mono stack: `JetBrains Mono`, `D2Coding`, `Consolas`, `monospace`, reserved for
  seeds, balances, paths, dimensions, and job timing.
- Workbench 6-step typography scale (authoritative for new screens & common shell):
  - `--text-meta: 13px` (counts, shortcut badges, paths, secondary metadata)
  - `--text-label: 14px` (field labels, chips, bottom shortcut legend)
  - `--text-body: 16px` (prompts, list item names)
  - `--text-control: 18px` (top navigation, default body control copy)
  - `--text-title: 20px` (block headings; row height aligned via `--head-row: 36px`)
  - `--text-head: 24px` (currently open scene/item title)
- Legacy page scale (retained during migration): Page title `30px`/`36px`, Section title `22px`, Control/body `16px`, Quiet metadata `14px`, Label `12px`, Metadata `11px` (never below `11px`).
- Prompt text: user-configurable `12–24px`; default `14px / 400 / 1.5`.
- Letter spacing is normal. Uppercase tracking is reserved for machine metadata,
  not headings.

## 4. Spacing

The base unit is `4px`, with the main rhythm aligned to an `8px` grid.
Allowed rhythm tokens are `4, 8, 12, 16, 20, 24, 32, 40, 44, 48, 64px`; `1px`
is allowed only for borders. Tailwind equivalents are `1, 2, 3, 4, 5, 6, 8,
10, 11, 12, 16`, backed by `--space-1` through `--space-12` where defined.

- Workbench coupling gap scale (4 steps):
  - `--gap-pair: 10px` (label ↔ field)
  - `--gap-inline: 12px` (same-row text ↔ control)
  - `--gap-field: 28px` (between fields)
  - `--gap-group: 36px` (between sections)
- Shell chrome rhythm: `--nav: 52px` (top navigation), `--bar: 52px` (bottom queue bar), `--head-row: 36px` (block title row height), `--more: 44px` (scroll-more indicator height), `--key-idle: 0.45` (dark) / `0.60` (light), `--key-ghost: 0.14`.

- `--touch-target = 44px`; every coarse-pointer action uses at least this hit box.
- Control padding: `8px 12px`; dense icon controls keep a 44px hit box and a
  `16–20px` icon.
- Panel padding: `20px` standard, `24px` dialog. Dense `12px` padding is reserved
  for repeated data rows.
- Page inset: `32px` (`16px` below `640px`); `24px` between a page heading
  and its content; `32px` between major regions. `workspace.css` owns these.
- The outer frame and fixed overlays apply `env(safe-area-inset-*)` and never
  cover system bars. Pages must not scroll horizontally at 390, 768, or 1280px,
  or at 200% text zoom.

## 5. Primitives

- **Buttons:** control radius `4px`. Primary is a flat `--primary` fill; hover
  changes tone, active uses a slight opacity/transform response, focus uses a
  2px `--ring`, and disabled retains its footprint at 45% opacity. No gradient.
  The primary button is the only filled accent action in a work area.
- **Checkbox choices:** use a 24px control with a 2px visible unchecked boundary.
  Permission, consent and selection rows have a 56px minimum height, 12px gap
  between control and copy, and 8px between repeated permission rows. The whole
  label is clickable; adjacent actions remain outside it. Titles use 16px,
  short scope descriptions 14px. `choices.css` owns the shared row styling,
  including portalled dialogs. Native checkboxes retain input semantics and use
  system appearance in forced colors. Never shorten away permission scope, data
  destinations, costs or destructive conditions. Separate execution mode, edit
  permissions and upload permissions; show two columns only when the form itself
  is at least 880px wide.
- **Inputs/selects/textareas:** `4px` radius, input border, canvas/card surface,
  44px touch height on coarse pointers, blue focus ring, readable disabled state.
- **Panels:** page, panel, section, and repeated settings-group radius is `0`.
  Popovers and dialogs may use up to `8px`; repeated rows use dividers or tonal
  fills, not cards inside cards.
- **Sheets and dialogs:** full viewport width below `640px`; close target is 44px, the title reserves its space, and
  content respects all four safe areas. They trap focus, close with Escape and
  restore focus to the launch control.
- **Severity:** warnings use `--warning`; errors use `--destructive` and
  `role="alert"`. Color never carries severity alone; every state includes an
  icon and text.
- **Long text:** names, paths, prompt text, hashes, and error messages stay inside
  `min-width: 0` regions. Human text wraps; machine IDs and paths use `break-all`.
  Truncation is allowed only when the full value remains available through an
  accessible name, adjacent detail, or `title`.
- **Icons:** Lucide only except existing product logos. Every icon-only action has
  an accessible name and tooltip where hover exists.
- **Global shortcuts:** stand down while a modal dialog, alert dialog, open menu
  or open select listbox is up, and on key repeat; the browser default (find bar,
  print, reload) stays blocked in those cases. Keys an inner owner already handled
  and IME composition pass through untouched. Unmodified Tab and Shift+Tab always
  keep native focus traversal.
- **Startup rescue:** database-unavailable startup renders one bounded alert panel
  without navigation or generation/edit/save entry points. Retry, diagnostic
  export, backup guidance, and safe exit remain direct native-button actions
  with 44px touch targets and visible keyboard focus.

## 6. Motion

- Fast feedback: `120ms`; standard state transition: `180ms`; overlays: `240ms`.
- Easing: `cubic-bezier(0.2, 0, 0, 1)` for entrances and standard ease-out for
  color changes.
- Animate only `transform`, `opacity`, or `filter`. Width progress is the sole
  functional exception because it communicates streamed generation progress.
- `prefers-reduced-motion: reduce` removes transforms, animated scrolling, pulse,
  ping, and spinners beyond the minimum state indication.
- Background-position animation, blur, glow, gradient text, and gradients inside
  cards or controls are prohibited.

## 7. Depth

Depth is tonal-first and borders are exceptional.

- Region separation uses only `--background`, `--canvas`, and `--card`.
- A 1px border is allowed on input, textarea, select, table-row dividers, and
  focus-ring offsets. Panels, cards, grid cells, and buttons do not use borders.
- One shadow token, `--shadow-overlay`, is allowed only on popovers, dialogs,
  sheets, and functional drag overlays. Panels, thumbnails, and buttons have no
  shadow.
- Hover and active states change tone with `--accent` instead of drawing an edge.
- No glow, glassmorphism, persistent backdrop blur, or decorative shadow ladder.

## Do / Do Not

- Do keep blue to active, focus, link, progress, and primary-action semantics.
- Do separate regions and actions through tone, typography, and whitespace.
- Do preserve Android gates, safe areas, storage adapters, and every command.
- Do not use panel borders, cards inside cards, thumbnail shadows, decorative
  pills, persistent glassmorphism, oversized empty-state art, or hidden
  functionality.
- Do not solve responsive failures with page-level horizontal scrolling.

## 8. Platform capability

- Platform-only actions are represented by a capability adapter; shared UI does
  not infer support from viewport width.
- An unsupported capability stays visible with a concrete reason and a safe
  alternative workflow. Disabled controls must not silently fall back to a
  different output path or operation.
