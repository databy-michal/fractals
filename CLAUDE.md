# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

PF 2026 — an interactive web-based Mandelbrot zoom viewer. Two independent components:

1. **Rust generator** (`generator/`) — renders a pre-computed zoom sequence to WebP frames on disk.
2. **Vanilla JS viewer** (`web/`) — cross-fades between those frames to fake a continuous zoom.

Frames are *not* rendered in the browser. They're generated offline, uploaded to a public GCS bucket, and fetched by URL. The web app is a static site deployed to Cloud Run (nginx in Docker).

> `README.md` is **stale** — it describes an older Leaflet/XYZ-tile design that no longer exists. Don't trust it; trust this file and the source.

## Build & Run

### Generator (Rust)
```bash
cd generator
cargo build --release          # --release is mandatory; debug is unusably slow
cargo run --release                                    # default variant, frames 0..=45
cargo run --release -- l_1920x1080                     # positional shorthand for --variant
cargo run --release -- l_2560x1440 --from 10 --to 20
cargo run --release -- l_2560x1440 --main-only         # skip prelude tail
cargo run --release -- l_2560x1440 --prelude-only
cargo run --release -- --help
```

Variants: `l_1280x720`, `l_1920x1080`, `l_2560x1440`, `p_720x1280`, `p_1080x1920` (`l_` = landscape, `p_` = portrait).

**Frames are skipped if the output file already exists** (`exists_frame` in render.rs). To re-render after changing coordinates, palette, or iteration counts, **delete the output directory first** — otherwise the run silently no-ops.

There is no test suite, no linter config, and no CI. `cargo build` / `cargo clippy` are the only checks.

### Frontend
```bash
ln -sfn ../output/sets web/frames   # one-time, after a fresh clone
cd web && npx http-server -p 8080 -c-1
```

`-c-1` disables caching. **Without it `http-server` sends `Cache-Control: max-age=3600`**, so the browser keeps serving a stale `app.js`/`styles.css` for an hour and restarting the server changes nothing — edits appear to have no effect. If you hit that, hard-reload (Ctrl+Shift+R).
No build step, no bundler, no package.json. `web/` is served verbatim.

**Frame source is environment-dependent** (`resolveFrameBase` in app.js):

Resolution order at init (async, before `configureSet` runs):

1. `?frames=local` / `?frames=remote` — explicit override.
2. `location.hostname === PROD_HOST` → remote. Fast path so the live site skips the probe.
3. Otherwise **probe**: `HEAD frames/{default set}/{chosen variant}/frame_00000.webp`. 200 → local, anything else → remote.

The probe replaces hostname sniffing deliberately — dev gets reached over LAN IPs, `*.local` names, and tunnels, and a hostname allowlist silently falls through to (currently broken) GCS in those cases. `web/frames` is a **gitignored symlink to `../output/sets`**. The chosen source is logged to the console at startup. A frame missing locally still falls back to GCS per-request (warned once) rather than blanking the stage.

The symlink is required because the dev server's root is `web/`, which can't reach `../output/`. It's excluded in both `.gitignore` and `.dockerignore`, so it never reaches a built image.

### Generate + upload one variant
```bash
cd generator/scripts
BUCKET="fractals-516614-frames" bash 'script,sh' l_2560x1440 --upload
```
(The comma in the filename is not a typo.) The script has `seahorse_valley` **hardcoded** in its output and destination paths — edit `OUT_DIR`/`DEST` when working on a different set, or the upload lands in the wrong place.

### Deploy
```bash
docker build -t pf2026 . && docker run -p 8080:8080 pf2026
gcloud builds submit --config=cloudbuild.yaml --configuration=fractals   # → Artifact Registry → Cloud Run (europe-west1), project fractals-516614
```

## Architecture

### Frame numbering (the core contract)

This is the coupling that matters most; generator and viewer must agree on it.

| Range | Meaning |
|---|---|
| `0..=45` | Main zoom frames. Frame `z` covers view width `4 / 2^z` around (CX, CY). Count = `MAIN_MAX_ZOOM + 1`. |
| `46..=55` | Prelude tail — a 10-frame flyout (`PRELUDE_MIN_EXP..=PRELUDE_MAX_EXP`, i.e. exp `-10..=-1`) that drifts from the whole-set view at (-0.5, 0) toward the target center, fading in from black. |
| `56` | Seam frame — a byte copy of `frame_00000`, so the viewer's modular wrap-around is visually continuous. |

The viewer plays this as a **loop**: `SETS[x] = { first: 0, last: 56 }` in app.js and `state.virtualPos` wraps modulo the frame count. Change `MAIN_MAX_ZOOM` or the prelude exponent range and you must update `last` in app.js to match, or the loop will request 404s / skip frames.

### Generator (`generator/src/`)

- **main.rs** — arg parsing, then two phases: main frames, then `generate_prelude_tail`. Picks the render engine per frame by zoom depth.
- **config.rs** — all tunables. To render a *different location* you edit this file and recompile; there is no CLI flag for the set.
  - `CX_STR` / `CY_STR` — center as decimal strings (parsed to f64 *or* arbitrary-precision `DBig` depending on path, hence strings).
  - `OUT_ROOT` — **this is what actually determines the output directory.** `SET_NAME` is declared but never read anywhere; it's a stale label. Changing `SET_NAME` alone does nothing — change `OUT_ROOT`.
  - `MAIN_MAX_ZOOM` (45), `F64_MAX_ZOOM` (37), `VARIANTS`, `DEFAULT_VARIANT`.
- **render.rs** — two Mandelbrot code paths sharing one palette/coloring function:
  - `render_f64_main` for `z <= F64_MAX_ZOOM` (37). Plain f64, fast.
  - `render_dbig` for deeper zooms, where f64 mantissa runs out and the image would turn to blocky mush. Uses `dashu::DBig` at `prec_digits_for(z, w, h)` digits — orders of magnitude slower, hence the progress bar with ETA that only this path has.
  - Both parallelize over **rows** via `rayon` `par_chunks_mut(row_stride)` on a flat RGB byte buffer.
  - `max_iter_for(z) = 450 + z * 50` — iteration budget must grow with zoom or deep frames go flat black.
  - Coloring: 5-entry cyclic `PALETTE` with smooth escape-time (`nu`) interpolation at `scale = 25.0`. In-set points get `PALETTE[0]`. Prelude frames additionally force `PALETTE[0]` below `PRELUDE_BLACK_ESCAPE_CUTOFF` and multiply by a `fade` factor.

### Frontend (`web/app.js`)

One IIFE, no modules. The whole thing is a single `state` object plus `updateView()`.

- **Zoom illusion**: two stacked `<img>` elements. `virtualPos` is a float frame position; the integer part selects the pair `(base, base+1)`, the fraction `f` drives `scale(2^f)` on the current image and `scale(2^(f-1))` on the next, with a cos/sin opacity cross-fade. All input methods (wheel, arrow keys, +/-, pinch, hold-to-zoom buttons) do nothing but move `virtualPos` and call `updateView()`.
- **"Don't outrun network"**: if the next base's images aren't decoded yet, `updateView` pins `virtualPos` at the edge of the current frame (0.98 forward / 0.02 backward) instead of jumping. This is why zooming stalls rather than flashing blanks.
- **Preload** — two layers, both funnelled through `preload()` so dedup, `state.ready` bookkeeping, and the local→GCS fallback apply to each:
  - **Sliding window** (`warmAround`): `-2..+10` around the current base, warmed via `requestIdleCallback`. Still there, and still what gives a frame you're actually zooming toward priority over the bulk queue.
  - **Full-set prefetch** (`startPrefetch`): downloads *everything* in the background — the active set first (forward from the current position through the loop wrap, so the frames behind you come last), then the other sets in `SET_ORDER` order, same variant only. Concurrency `PREFETCH_CONCURRENCY` (4), invalidated by bumping `prefetchToken` (same pattern as `swapToken`), re-armed from `applyVariant`. Skipped entirely on saveData/2g (`prefetchDisabled`), which preserves the old data-saver behavior.
  - Prefetching warms the browser's image/HTTP cache; decoded bitmaps are **not** pinned (a whole variant would be GBs of RAM). `state.ready` tracks decoded images, which is what `isReadyForBase` gates on. The immutable `Cache-Control` on the GCS objects is what makes the re-fetch on decode free — without it this whole design regresses to re-downloading.
  - `MAX_CACHE_ENTRIES` is **200**: it must exceed 3 sets × 57 URLs of one variant, or the prefetch evicts what it just fetched.
  - The cache is **no longer wiped on set switches** — cache keys are full URLs (set + variant), so entries stay valid — only on a variant change (`variantChanged` in `applyVariant`). This is precisely what makes a prefetched set switch instantly.
- **Loading UX** (`refreshLoadingGate` / `updateLoadingUi`) — a *quick-start gate*, not a full-set block: 57 frames is 48–196 MB depending on variant, far too much to wait on.
  - `#loader` overlay (spinner + `n/57` counter) stays up until play-order frames `0..GATE_AHEAD` (10) from the current position are decoded — a few MB. It is `pointer-events: none` and purely cosmetic: input still just moves `virtualPos`, and the existing outrun clamp does the real gating.
  - `GATE_TIMEOUT_MS` (12 s) failsafe hides it regardless, with a `console.warn` — a broken remote must never trap the user behind a spinner.
  - After the gate, `#prefetch-chip` (above the HUD) shows the same counter until the *active* set completes; the other sets prefetch silently. Switching to an already-prefetched set shows no overlay at all, since `gatePassed()` is true synchronously.
  - Strings go through `t("ui", "loaderLoading")`; the counter is appended at runtime.
- **Variant selection** (`chooseVariantKey`): orientation from viewport aspect → filter variants → smallest one whose width ≥ stage width × DPR (capped 3). `navigator.connection` saveData or 2g forces the smallest. Re-evaluated on resize/orientationchange; a variant change wipes the cache.
- **Widgets** (`web/widgets.js`, standalone IIFE, `window.PF_WIDGETS`, loaded before app.js): the floating controls — `#location-menu`, `#lang-menu`, `#action-menu` (+ − i), `#btn-about`, and the window dock `#dock-menu` (see **Windows**) — are `[data-widget]` elements, `position: fixed` themselves (no wrappers: a `transform`ed wrapper would make `fixed` relative to it). One size system from `--ctl-*` tokens (48px outer, 36px items). **Defaults live in CSS** (§6 desktop: locations top-center, CZ/EN + avatar top-right, zoom bottom-right, dock bottom-left; §16 mobile: avatar above a vertical CZ/EN bottom-left, zoom bottom-right, dock top-left). **Orientation** (`[data-orientable]`: loc, lang, zoom, dock — not the avatar): while dragging, a widget near only a side edge of the snap box (≤ `SNAP_RADIUS`) re-flows vertical, near only top/bottom horizontal; corner or free space keeps the current one (`orientForBox`; the keep-rule also prevents flip-flopping as the size changes). Lift pins the widget to explicit left/top so the live re-flow can re-centre it; revert restores the original orientation and placement. Stored as `o: "h"|"v"` in the layout entry and set as `[data-orient]`; without an entry the CSS default holds (styles §5 `:is(...)[data-orient]` — ID+attribute, so it beats §6/§16 ID rules). Vertical pills use an item-following radius, not `999px`, which would make a wide column an oval. A `[hidden]` widget (the empty dock) is skipped for placement and collisions; whoever shows or resizes one calls `PF_WIDGETS.relayout()`. Pill widgets set `display:flex`, so `#dock-menu[hidden]` restates `display:none`. Hold 400 ms without moving (>8px cancels) → lift → drag; drop snaps to 8 anchors of the `#widget-guides` box (which *is* the snap area — `--edge` + safe-area insets, measured, so never `display:none` it) within 48px, else free relative to the nearest anchor. Drop onto another widget or `#hud .pill` reverts; Esc reverts. `+`/`−` carry `data-no-drag` — holding them is continuous zoom. The click after a drop is swallowed for that widget only. Positions persist in `localStorage["pf2026_layout_v1"]` per profile (`desktop` / `mobile-portrait` / `mobile-landscape`); a widget with no saved entry has *no* inline geometry. The mobile query `(max-width: 720px), (max-height: 500px)` is duplicated in widgets.js (`LAYOUT_MOBILE_MQ`) and §16 — not the same as the ≤720px window-sheet query. The About "Obnovit rozmístění / Reset layout" button (`data-reset-layout`, hidden `<li>` unless custom) is delegated on `document`, and `applyLanguage` calls `PF_WIDGETS.refreshResetButton()` because it rewrites that markup.
- **Set switching**: arrow keys (desktop, no window open), horizontal swipe (portrait only), or the `.loc-item` menu. `swapToken` invalidates in-flight image loads across switches.
- **Windows** (`createWindowController` in app.js): *two* floating windows share one controller factory — the info window (`#info-*`) and the About window (`#about-*`, opened by the portrait launcher `#btn-about`, itself a movable widget — see **Widgets**). Markup carries shared `win-*` classes (`win-panel/backdrop/card/header/controls/content/resize`), which is what styles.css targets; the `#info-*`/`#about-*` ids are only for JS handles and per-window overrides. Per-instance closure state: `dragState`, `resizeState`, `dockItem`.
  - **Desktop (>720px)**: OS-window behavior — drag by title bar, resize by the corner grip, minimize (`.win-min`), maximize (also dbl-click the title bar). **Minimize hides the whole panel** (`.win-panel.minimized { display:none }` — card geometry and `.maximized` are untouched) and adds the window's `dockItem` (dot + title) to **`#dock-menu`**, a regular `[data-widget="dock"]` pill styled like the other controls — movable/snapping/persisted like them. `layoutDock()` fills it, sets `hidden` while empty, and calls `PF_WIDGETS.relayout()` because its width changed. A minimized window is still `isOpen()` but not `isActive()` — `anyWindowOpen()`, `topOpenWindow()` (Esc) and info step keys all use `isActive()`, so a docked window doesn't block input; `close()`/`open()`/`toggle()` restore it first. Crossing into the mobile layout restores all docked windows. *Non-modal*: no backdrop, wheel/buttons still zoom the fractal outside the windows. Geometry lives in inline styles (`ensureFreeGeometry`), surviving close/reopen within a page load; `.maximized` is an `!important` state class layered over it.
  - **Z-order**: `pointerdown` on a card (capture) and `open()` bump the panel's inline `z-index` from a module counter (`topZ`, starts at the CSS base 60). `topOpenWindow()` picks the Escape target — topmost open window; Esc-Esc closes both.
  - **Mobile (≤720px, `MOBILE_LAYOUT_MQ`)**: fixed modal sheets with backdrops; drag/resize/minimize/maximize disabled. The sheet geometry in styles §14 is `!important` so it beats stale desktop inline geometry when the viewport shrinks without a reload (e.g. DevTools device emulation) — don't remove that. `anyModalWindowOpen()` is the input gate — sheets block fractal input, floating windows don't. The topmost sheet's own backdrop covers the lower window; backdrop tap closes its own (topmost) window.
  - The `height=""` attribute on `<img>` maps to a UA presentational hint that defeats CSS `aspect-ratio` — `.about-portrait` needs its explicit `height: auto` (already there; keep it).
- **Info window content**: `.info-step` sections in index.html, navigated with ←/→; the last "next" closes it. Auto-opens once per tab via `sessionStorage` (the About window never auto-opens). The step counter element is `#info-step` (a span), distinct from the `.info-step` sections — easy to confuse. Step nav and `#info-nav` are info-only; the About window body is `.about-body` (portrait + motto + bio + `.about-links` row, `data-i18n="about-window"`). The name in the last info step is a `<button class="link-inline" data-open-about>` (styled to read as a link) that calls `aboutWin.open()` — which raises the panel too, so it also fronts an already-open About window. Its listener is **delegated on `#info-content`**, because `applyLanguage` replaces the step markup wholesale; a direct listener would be lost on the first language switch.
- **Czech typesetting**: `applyCzechTypography()` binds single-letter prepositions/conjunctions (k s v z o u a i) to the next word with U+00A0 at init (ČSN 01 6910), skipping `code/kbd/.katex` and raw-TeX text nodes. `lang="cs"` on `<html>` enables Czech `hyphens: auto`. The reading measure sits on `.info-step`/`.about-body` (not their children) so serif headings and body text share a left edge — `ch` is font-relative.
- **Language switching** (`applyLanguage` in app.js): CZ/EN widget (`#lang-menu`; top-right on desktop, vertical bottom-left on mobile). Czech is the *source* language — info-step markup lives in index.html (sections keyed by `data-i18n`), runtime chrome strings in `CS_UI`. English lives in `web/i18n.js` (`window.PF_I18N.en`); any `null`/missing key falls back to Czech, so a partial translation never breaks the page. **As of 2026-08-13 EN is fully translated** — all five info steps, the About window body, and every `ui` string. The bio paragraphs are still lorem ipsum placeholder in *both* languages, so they are duplicated verbatim; translate them for real when the actual bio lands. Switching swaps section `innerHTML` from a pre-KaTeX snapshot (`csStepHtml`), re-runs KaTeX (`renderInfoMath`), reapplies Czech typography (cs only), sets `<html lang>`, and persists to `localStorage` (`pf2026_lang`). Runtime strings go through `t("ui", key)` — don't hardcode new UI text, add a key.

Frame URL: `{FRAME_BASE}/{set}/{variant}/frame_XXXXX.webp` — see the dev/prod table above for `FRAME_BASE`.

Frames (and the OG image under `meta/`) live in the **public-read bucket `gs://fractals-516614-frames`** (europe-west1) in GCP project **`fractals-516614`**, owned by Michal's personal Google account (not the databy work account). (Until 2026-12 they were in `mandelbrot-set-by-michal-filipek`, which went private — 403 — and isn't reachable from that account; it's no longer referenced.) Objects are uploaded with `Cache-Control: public, max-age=31536000, immutable`. Use the dedicated, non-active gcloud configuration so the work account stays the default: append `--configuration=fractals` to gcloud commands.

The immutable Cache-Control matters: frames are immutable once rendered, and the viewer's full-set prefetch relies on repeat visits hitting the browser disk cache instead of re-downloading tens of MB. `script,sh` sets the same header on future uploads. Verify with `curl -sI …/frame_00000.webp` → expect `200` + that header.

The `VARIANTS` array, `FILE_PREFIX`/`FILE_DIGITS`/`FILE_EXT`, and the set names in `SETS`/`SET_ORDER` are hand-duplicated from the Rust config. There's no codegen — change one side, change the other.

### Frontend (`web/index.html`, `web/styles.css`)

Czech-language content (`lang="cs"`). KaTeX 0.16.27 and IBM Plex load from CDNs (jsdelivr / Google Fonts) — the page is not offline-capable. `styles.css` is organized into 16 numbered sections (tokens → base → stage → widgets → windows → states → responsive → loader → widget states; §7 is an intentionally empty merged slot), indexed in the header comment — keep that index in sync and append rather than renumber; design tokens live in `:root`, accent color is the palette orange `#f28c1f`. All interactive controls are real `<button>` elements (Enter/Space come free — don't add keydown handlers for them).

### Infrastructure

- **Dockerfile** — `nginx:stable-alpine`, copies `web/` to the nginx root. No build stage.
- **nginx.conf** — `index.html` and the manifest/favicon are cache-busting-friendly (`no-store` / 1h); everything else is `max-age=31536000, immutable`.
  - That pairing is a trap: a returning visitor gets **fresh markup with year-old scripts**, which silently half-breaks any change spanning HTML + JS/CSS (e.g. new markup whose event handler lives in a stale `app.js`). Symptom: a control renders but is unstyled and inert.
  - Fixed by query-string versioning in index.html — `styles.css?v=N`, `i18n.js?v=N`, `widgets.js?v=N`, `app.js?v=N`. **Bump all four (`ASSET_VER`, currently `9`) whenever markup depends on a JS/CSS change.** The `location ~* \.(js|css|…)$` regex matches `$uri`, which excludes the query string, so versioned URLs still get the immutable header — each one is genuinely immutable.
  - Locally the same trap appears when `http-server` runs **without `-c-1`** (it then sends `max-age=3600`); a `?v=` bump fixes the assets but `index.html` itself still needs one hard reload.
- **cloudbuild.yaml** — creates the Artifact Registry repo if missing, builds, pushes `:$SHORT_SHA`, deploys to Cloud Run service `deep-dive-mandelbrot` in `europe-west1`, unauthenticated, port 8080.

## Gotchas

- **`.gitignore` excludes `*.png`, `*.webp`, `*.json`, and `Cargo.lock`.** The PNG favicons and `apple-touch-icon.png` in `web/` exist on disk but are **untracked** — a fresh clone won't have them. `.dockerignore` also strips `**/*.png`, so deployed images ship without them either. If icons matter, they need explicit `!` exceptions in both files.
- **The About portrait `web/databy_michal.jpg` is a `.jpg` on purpose.** Both `.gitignore` and `.dockerignore` blanket-strip `*.png`/`*.webp`/`*.avif`, so converting it to a "better" format would silently drop it from the repo *and* the deployed image, 404-ing the About window and its launcher. Keep it JPEG, or add `!` exceptions to both files first.
- `sets/` and `output/` are gitignored (frames live on GCS). `sets/` locally contains stale copies including `seahorse_valley (Copy)` and `elephant_valley`.
- Generated frames aren't reproducible cheaply — a full deep run at 2560x1440 takes a long time in the DBig path. Prefer `l_1280x720 --from N --to N` when verifying a rendering change.

## Git Workflow

- `main` for production/PRs, `development` for active work.
