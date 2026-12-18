# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

PF 2027 — an interactive web-based Mandelbrot zoom viewer (Michal's PF — *pour féliciter* — for 2027; live at `pf2027.michal.filipek.online`; the storage keys still say `pf2026`, on purpose). Two independent components:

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

**Whole local stack in one terminal:** `scripts/dev.sh` — site (8080, `-c-1`) + Auth emulator (9099, UI 4000) + studio (8787), prefixed logs; Ctrl+C sends SIGINT to the process group so the emulator exports its state. Prefer it over three separate shells.

**Studio server (local only)** — backend of the generator window; needs the Auth emulator below:
```bash
cd studio && npm install    # once (firebase-admin only)
node studio/server.js       # 127.0.0.1:8787; builds the generator (cargo --release) first
```
`studio/server.js`: plain `node:http`, no framework. Binds 127.0.0.1, CORS only for `localhost:8080`/`127.0.0.1:8080`, every route but `/api/health` verifies the Firebase ID token **and** the `advanced` claim with the Admin SDK (emulator by default; `STUDIO_AUTH=prod` for real tokens of `fractals-516614`). Jobs live in `output/sets/_studio/<YYYYMMDD-HHMMSS-xxxx>/` (`meta.json` + `<variant>/frame_*.webp`); one render at a time (a queue of job×variant), the generator spawned with an arg array — progress parsed from its `✅ Saved …frame_N.webp` lines, and — spawned with env `PF_PROGRESS=1` — from `⏳ frame=N rows=done/total` lines (render.rs `RowProgress`, ≤ 2/s; `set_current_frame` tells it the index, since indicatif's bar is TTY-only) → `job.frame` in `/api/jobs` → the per-frame bar + ETA under the card's thumbnail. **Publish** requires all 5 variants × 57 frames, then: read manifest (+ its generation) → slug from the label (diacritics stripped, unique vs manifest and `output/sets/`) → `gcloud storage rsync` each variant to `sets/<slug>/<variant>/` (immutable Cache-Control) → write the manifest with `--if-generation-match` (no lost update) → relative symlink `output/sets/<slug> → _studio/<job>` for local viewing. All gcloud calls use `--configuration=fractals` (env `STUDIO_GCLOUD_CONFIG`); bucket via `STUDIO_BUCKET` — point it at a throwaway bucket to test publishing without touching the live menu. Per variant (the row button in a job card): `▶` queues just that variant (`POST /api/jobs/<id>/render {variants:[v]}`), `⏸` on a running/queued one calls `POST /api/jobs/<id>/variants/<v>/pause` — dequeues it or SIGTERMs the generator (the frame in progress is lost, finished ones stay; the rest of the queue carries on). Server-side changes need a studio restart, which kills a running render and drops the in-memory queue. Published sets can't be deleted from the UI (no unpublish yet).

**Re-rendering deep frames of published sets** (`/api/regen`, the "Hluboké snímky v menu" section): after a generator fix, bump `GEN_REV` in studio/server.js; manifest entries with a lower `gen` (missing = 1) are offered, all at once or one by one. Frames 38–45 go to `output/sets/<id>/r<GEN_REV>/<variant>/` (progress is derived from disk, so it survives a restart), upload is a separate button → `sets/<id>/r<N>/<variant>/`, then the manifest entry gets `gen` + `patch: {dir, from, to}`. Originals are **never overwritten** — they're cached as immutable — so dropping `patch` from the manifest rolls back. Batch items queue behind ordinary jobs; all publishes run one at a time (`serially`). To test publishing safely, put a fake `gcloud` first in `PATH`.

**Editing texts in the browser** (`web/editor.js` + `studio/texts.js`, `GET/POST /api/texts/<key>`, key = `step-*` | `about-window` | `view:<set id>`): approved user + running studio + Czech → a `✎` in the title bar of the story, About and view windows; saving writes straight to `web/index.html` (the `data-i18n` section) or `web/views.js`, so an edit is an ordinary git diff to commit and deploy. English is **not** touched — afterwards translate whatever `git diff` shows into `i18n.js`. The text is loaded from disk, not from the page (KaTeX, no-break spaces); `rev` (hash) makes a save fail with 409 if the file changed meanwhile; the server allowlists tags/attributes and refuses changes to images, icons, buttons and `data-*`. `serialise()` of an untouched text must equal its source exactly, so keep those sections in the form `innerHTML` produces (`&amp;` in URLs, `<path …></path>`, one space between attributes). app.js calls `leaveEditor()` before anything that would replace or hide the text being edited (close, paging, set/language switch) — add it to any new such path.

**Login for approved users (local dev)** — needs the Firebase Auth emulator (firebase-tools + Java, both installed):
```bash
firebase emulators:start --only auth --project demo-fractals \
  --import .firebase-emulator --export-on-exit .firebase-emulator   # UI: http://127.0.0.1:4000/auth
scripts/grant-advanced.sh someone@example.com            # approve (creates the emulator account if missing)
scripts/grant-advanced.sh someone@example.com --revoke
```
Emulator state (accounts + claims) persists in the gitignored `.firebase-emulator/` — only when the emulator exits cleanly (Ctrl+C), since that's when `--export-on-exit` writes it. Without the emulator running, the login row still shows but sign-in fails (console warning).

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

The viewer plays this as a **loop**: every set is `{ first: 0, last: 56 }` in app.js (`applyManifest` hardcodes it — the manifest carries no frame range) and `state.virtualPos` wraps modulo the frame count. Change `MAIN_MAX_ZOOM` or the prelude exponent range and you must update `last` in app.js (and `FRAMES` in studio/server.js) to match, or the loop will request 404s / skip frames.

### Generator (`generator/src/`)

- **main.rs** — arg parsing, then two phases: main frames, then `generate_prelude_tail`. Picks the render engine per frame by zoom depth.
- **config.rs** — all tunables. The center defaults to `CX_STR`/`CY_STR` here, but **`--cx/--cy`** override it at runtime (`set_center` → `cx_str()`/`cy_str()`, a `OnceLock`; validated as plain decimals) and **`--out <root>`** overrides `OUT_ROOT`. The studio server uses exactly these flags.
- **Frame writes are atomic** (`save_frame` writes `frame_N.webp.part`, then renames): a killed run (the studio's "stop") never leaves a truncated frame that `exists_frame` would skip on resume.
  - `CX_STR` / `CY_STR` — center as decimal strings (parsed to f64 *or* arbitrary-precision `DBig` depending on path, hence strings).
  - `OUT_ROOT` — **this is what actually determines the output directory.** `SET_NAME` is declared but never read anywhere; it's a stale label. Changing `SET_NAME` alone does nothing — change `OUT_ROOT`.
  - `MAIN_MAX_ZOOM` (45), `F64_MAX_ZOOM` (37), `VARIANTS`, `DEFAULT_VARIANT`.
- **render.rs** — three Mandelbrot code paths sharing one palette/coloring function:
  - `render_f64_main` for `z <= F64_MAX_ZOOM` (37). Plain f64, fast.
  - `render_dd` for deeper zooms, where the f64 mantissa runs out: double-double (two f64, ~32 digits, hardware FMA when present) — seconds per frame.
  - `render_dbig` — arbitrary-precision reference for the same frames (`--engine dbig`), orders of magnitude slower. ⚠ `DBig::from(2)` carries **one** significant digit and results round to the operands' precision: `two.powi(z)` turned 2^39 into 5e11, so until 2026-12-16 every deep frame was off scale by up to ~13 % (`GEN_REV` 1). Convert exact integers and check zoom continuity (frame z's centre half ≈ frame z+1) after touching it.
  - Both parallelize over **rows** via `rayon` `par_chunks_mut(row_stride)` on a flat RGB byte buffer.
  - `max_iter_for(z) = 450 + z * 50` — iteration budget must grow with zoom or deep frames go flat black.
  - Coloring: 5-entry cyclic `PALETTE` with smooth escape-time (`nu`) interpolation at `scale = 25.0`. In-set points get `PALETTE[0]`. Prelude frames additionally force `PALETTE[0]` below `PRELUDE_BLACK_ESCAPE_CUTOFF` and multiply by a `fade` factor.

### Frontend (`web/app.js`)

One IIFE, no modules. The whole thing is a single `state` object plus `updateView()`.

- **Zoom illusion**: two stacked `<img>` elements. `virtualPos` is a float frame position; the integer part selects the pair `(base, base+1)`, the fraction `f` drives `scale(2^f)` on the current image and `scale(2^(f-1))` on the next, with a cos/sin opacity cross-fade. All input methods (wheel, arrow keys, +/-, pinch, hold-to-zoom buttons) do nothing but move `virtualPos` and call `updateView()`.
- **"Don't outrun network"**: if the next base's images aren't decoded yet, `updateView` pins `virtualPos` at the edge of the current frame (0.98 forward / 0.02 backward) instead of jumping. This is why zooming stalls rather than flashing blanks.
- **Preload** — two layers, both funnelled through `preload()` so dedup, `state.ready` bookkeeping, and the local→GCS fallback apply to each:
  - **Sliding window** (`warmAround`): `-2..+10` around the current base, warmed via `requestIdleCallback`. Still there, and still what gives a frame you're actually zooming toward priority over the bulk queue.
  - **Full-set prefetch** (`startPrefetch`): downloads the whole active set in the background (forward from the current position through the loop wrap, so the frames behind you come last), then **only the neighbouring sets** (next/previous in `SET_ORDER` — what ←/→ and a swipe reach), same variant only. On the largest variant (`PREFETCH_ACTIVE_ONLY`, `l_2560x1440`) not even those — only the active set, since every fetched byte is paid bucket egress. Not all sets: the manifest is meant to grow, and each set is 48–196 MB per variant. Concurrency `PREFETCH_CONCURRENCY` (4), invalidated by bumping `prefetchToken` (same pattern as `swapToken`), re-armed from `applyVariant`. Skipped entirely on saveData/2g (`prefetchDisabled`), which preserves the old data-saver behavior.
  - Prefetching warms the browser's image/HTTP cache; decoded bitmaps are **not** pinned (a whole variant would be GBs of RAM). `state.ready` tracks decoded images, which is what `isReadyForBase` gates on. The immutable `Cache-Control` on the GCS objects is what makes the re-fetch on decode free — without it this whole design regresses to re-downloading.
  - `maxCacheEntries()` = max(200, all sets × 57 + 30): it must exceed what the prefetch holds, or it evicts what it just fetched.
  - The cache is **no longer wiped on set switches** — cache keys are full URLs (set + variant), so entries stay valid — only on a variant change (`variantChanged` in `applyVariant`). This is precisely what makes a prefetched set switch instantly.
- **Loading UX** (`refreshLoadingGate` / `updateLoadingUi`) — a *quick-start gate*, not a full-set block: 57 frames is 48–196 MB depending on variant, far too much to wait on.
  - `#loader` overlay (spinner + `n/57` counter) stays up until play-order frames `0..GATE_AHEAD` (10) from the current position are decoded — a few MB. It is `pointer-events: none` and purely cosmetic: input still just moves `virtualPos`, and the existing outrun clamp does the real gating.
  - `GATE_TIMEOUT_MS` (12 s) failsafe hides it regardless, with a `console.warn` — a broken remote must never trap the user behind a spinner.
  - After the gate, `#prefetch-chip` (above the HUD) shows the same counter until the *active* set completes; the other sets prefetch silently. Switching to an already-prefetched set shows no overlay at all, since `gatePassed()` is true synchronously.
  - Strings go through `t("ui", "loaderLoading")`; the counter is appended at runtime.
- **Variant selection** (`chooseVariantKey`): orientation from viewport aspect → filter variants → smallest one whose width ≥ stage width × DPR (capped 3). `navigator.connection` saveData or 2g forces the smallest. Re-evaluated on resize/orientationchange; a variant change wipes the cache.
- **Widgets** (`web/widgets.js`, standalone IIFE, `window.PF_WIDGETS`, loaded before app.js): the floating controls — `#location-menu`, `#lang-menu`, `#action-menu` (+ − i), `#btn-about`, `#btn-pf` (the PF-story launcher, a round 48px chip like the avatar; top-left on desktop, above the avatar on mobile), and the window dock `#dock-menu` (see **Windows**) — are `[data-widget]` elements, `position: fixed` themselves (no wrappers: a `transform`ed wrapper would make `fixed` relative to it). One size system from `--ctl-*` tokens (48px outer, 36px items). **Defaults live in CSS** (§6 desktop: locations top-center, CZ/EN + avatar top-right, zoom bottom-right, dock bottom-left; §16 mobile: only the avatar bottom-left, zoom bottom-right, dock top-left). **Mobile (the `LAYOUT_MOBILE_MQ` query) has a fixed layout**: §16 hides `#btn-pf` and `#lang-menu`, the avatar opens the PF story instead of About (`WIDGETS_MOBILE_MQ` in app.js; About is reached from the story's last step), the language switches via a small `.win-lang` `[data-lang-toggle]` button in the title bar of the story, About and view windows (labelled with the *other* language, set in `applyLanguage`), and widgets.js `movable()` refuses to lift and ignores layouts saved for the mobile profiles. Everything below about dragging applies to desktop only. **Orientation** (`[data-orientable]`: loc, lang, zoom, dock — not the avatar): while dragging, a widget near only a side edge of the snap box (≤ `SNAP_RADIUS`) re-flows vertical, near only top/bottom horizontal; corner or free space keeps the current one (`orientForBox`; the keep-rule also prevents flip-flopping as the size changes). Lift pins the widget to explicit left/top so the live re-flow can re-centre it; revert restores the original orientation and placement. Stored as `o: "h"|"v"` in the layout entry and set as `[data-orient]`; without an entry the CSS default holds (styles §5 `:is(...)[data-orient]` — ID+attribute, so it beats §6/§16 ID rules). Vertical pills use an item-following radius, not `999px`, which would make a wide column an oval. A `[hidden]` widget (the empty dock) is skipped for placement and collisions; whoever shows or resizes one calls `PF_WIDGETS.relayout()`. Pill widgets set `display:flex`, so `#dock-menu[hidden]` restates `display:none`. Pick-up from **anywhere on the widget** (padding and gaps included): press and move > 8 px lifts it at once (mouse-style), or hold 400 ms still (touch long-press) → drag; drop snaps to 8 anchors of the `#widget-guides` box (which *is* the snap area — `--edge` + safe-area insets, measured, so never `display:none` it) within 48px, else free relative to the nearest anchor. Drop onto another widget or `#hud .pill` reverts; Esc reverts. `+`/`−` carry `data-no-drag`: they skip the hold-to-lift (holding them is continuous zoom), but moving them still picks the widget up — `lift()` dispatches `pf-widget-lift`, which stops that zoom in app.js `bindHold`. The click after a drop is swallowed for that widget only. Positions persist in `localStorage["pf2026_layout_v1"]` per profile (`desktop` / `mobile-portrait` / `mobile-landscape`); a widget with no saved entry has *no* inline geometry. The mobile query `(max-width: 720px), (max-height: 500px)` is duplicated in widgets.js (`LAYOUT_MOBILE_MQ`) and §16 — not the same as the ≤720px window-sheet query. The About "Obnovit rozmístění / Reset layout" button (`data-reset-layout`, hidden `<li>` unless custom) is delegated on `document`, and `applyLanguage` calls `PF_WIDGETS.refreshResetButton()` because it rewrites that markup.
- **Set switching**: arrow keys (desktop, no window open), horizontal swipe (portrait only), or the `.loc-item` menu. `swapToken` invalidates in-flight image loads across switches.
- **Windows** (`createWindowController` in app.js): *four* floating windows share one controller factory — the PF story window (`#info-*`, opened by the `pf` launcher `#btn-pf` or **P**), the **view window** (`#view-*`, opened by `i` in the zoom widget or **I**: title, centre `cx/cy` and one or two paragraphs about the *set on screen*, rebuilt by `renderViewInfo()` on every set/language switch; texts in `web/views.js` (cs, `window.PF_VIEWS`, inline HTML) / `PF_I18N.en.views`, keyed by set id, placeholder without one; centres from the manifest, or `BUILTIN_CENTERS` for the pre-manifest sets — `deep`'s was never committed, so it is measured back from its frames; ←/→ still switch sets while only this window is open), the generator window (`#gen-*`, see **Auth**) and the About window (`#about-*`, opened by the portrait launcher `#btn-about`, itself a movable widget — see **Widgets**). Markup carries shared `win-*` classes (`win-panel/backdrop/card/header/controls/content/resize`), which is what styles.css targets; the `#info-*`/`#about-*` ids are only for JS handles and per-window overrides. Per-instance closure state: `dragState`, `resizeState`, `dockItem`.
  - **Desktop (>720px)**: OS-window behavior — drag by title bar, resize by the corner grip, minimize (`.win-min`), maximize (also dbl-click the title bar). **Minimize hides the whole panel** (`.win-panel.minimized { display:none }` — card geometry and `.maximized` are untouched) and adds the window's `dockItem` (dot + title) to **`#dock-menu`**, a regular `[data-widget="dock"]` pill styled like the other controls — movable/snapping/persisted like them. `layoutDock()` fills it, sets `hidden` while empty, and calls `PF_WIDGETS.relayout()` because its width changed. A minimized window is still `isOpen()` but not `isActive()` — `anyWindowOpen()`, `topOpenWindow()` (Esc) and info step keys all use `isActive()`, so a docked window doesn't block input; `close()`/`open()`/`toggle()` restore it first. Crossing into the mobile layout restores all docked windows. *Non-modal*: no backdrop, wheel/buttons still zoom the fractal outside the windows. Geometry lives in inline styles (`ensureFreeGeometry`), surviving close/reopen within a page load; `.maximized` is an `!important` state class layered over it.
  - **Z-order**: `pointerdown` on a card (capture) and `open()` bump the panel's inline `z-index` from a module counter (`topZ`, starts at the CSS base 60). `topOpenWindow()` picks the Escape target — topmost open window; Esc-Esc closes both.
  - **Mobile (≤720px, `MOBILE_LAYOUT_MQ`)**: fixed modal sheets with backdrops; drag/resize/minimize/maximize disabled. The sheet geometry in styles §14 is `!important` so it beats stale desktop inline geometry when the viewport shrinks without a reload (e.g. DevTools device emulation) — don't remove that. `anyModalWindowOpen()` is the input gate — sheets block fractal input, floating windows don't. The topmost sheet's own backdrop covers the lower window; backdrop tap closes its own (topmost) window.
  - The `height=""` attribute on `<img>` maps to a UA presentational hint that defeats CSS `aspect-ratio` — `.about-portrait` needs its explicit `height: auto` (already there; keep it).
- **Shareable links** (URL params, all optional — without them nothing changes; parsed once into `URL_PARAMS` near the top of app.js): `?view=<set id>` starts on that set (validated against `SETS` after the manifest loads; unknown → default + `console.warn`) and **stays in the address bar until the user switches sets** (`configureSet` strips it via `stripUrlParams`). `?pf=2027` opens the PF story (must equal `PF_YEAR` — bump it with the next PF). `?open=view|none` (comma list; extendable to `about` …) opens other windows. `pf`/`open` are one-shot: `startupWindows()` strips them right away, and if either is valid it **replaces** the once-per-tab `autoOpenInfoOnce` (and marks the story as seen). `open=view` windows open after the manifest (so the text isn't the default set's); with `pf` too, the story is re-raised on top. Only `history.replaceState`, never `pushState`; other params (`?frames=`) survive. There is deliberately **no UI to create these links** (no share button) — they work for whoever knows them; build them by hand.
- **Info window content**: `.info-step` sections in index.html, navigated with ←/→ or a horizontal swipe on `#info-content` (touch; never closes on the last step; ignored when it starts in something scrolling sideways or being edited); the last "next" closes it. Auto-opens once per tab via `sessionStorage` (the About window never auto-opens). The step counter element is `#info-step` (a span), distinct from the `.info-step` sections — easy to confuse. Text for one layout only: blocks with class `desktop-only` / `mobile-only` (hidden by §14/§16 and the `(min-width: 721px) and (min-height: 501px)` rule at the end of styles.css; both classes are on the editor's allowlist) — the tip on step 1 and the list on step-controls come in both versions, in i18n.js too. Step nav and `#info-nav` are info-only; the About window body is `.about-body` (portrait + motto + `.about-list` of linked projects + `.about-links` icon row, `data-i18n="about-window"`). The last step (`step-next`, "Kam dál") is a signpost of `.next-card`s: `data-open-about` / `data-open-view` call `open()` on that window — which raises the panel too, so it also fronts an already-open one — and `data-close-info` closes the story. The Mandelbrot-set/about-this-site card is a non-interactive `.is-soon` placeholder until that section exists. The listener is **delegated on `#info-content`**, because `applyLanguage` replaces the step markup wholesale; a direct listener would be lost on the first language switch.
- **Auth / advanced features** (`web/auth.js`, ES module from the gstatic Firebase 13.4.0 CDN, loaded after app.js): Firebase Auth with the Google provider. "Approved" = custom claim **`advanced: true`** on the ID token, set by an admin (`scripts/grant-advanced.sh` for the emulator; prod will need an Admin SDK `setCustomUserClaims`). **No e-mail allowlist in the repo — it's public.** On a local dev host it talks to the emulator, project `demo-fractals` (the `demo-` prefix can't touch real resources); elsewhere it uses `PROD_CONFIG`, which is **`null`** until the real Firebase web app is created — so production shows no login UI at all. Session persistence is tab-scoped (`browserSessionPersistence`). auth.js ↔ app.js only via `window.PF_AUTH` (`available`, `user`, `advanced`, `signIn()`, `signOut()`) and the `pf-auth` window event → `renderAuth()` in app.js: the sign-in row `#account-bar` at the foot of the About window (outside the `data-i18n` section, built with `textContent`), and `#btn-gen` (`✦`) in the zoom widget, which opens the **generator window** (`#gen-*`, third `createWindowController` instance, body `.gen-body` / `data-i18n="gen-window"`, currently a TBD placeholder). ⚠ This gate is **cosmetic** — whatever the generator backend becomes must verify the ID token and the claim server-side.
- **Studio (generator window UI)** (`web/studio.js`, IIFE, loaded after app.js): form (center cx/cy as decimal strings + variant checkboxes, default only the `l_1280x720` preview) and job cards, polling `GET /api/jobs` every 1.5 s **only while the generator window is open and the user is approved** (a `MutationObserver` on `#gen-panel`'s class — the window controller has no open/close event). Cards are built once and updated in place, so a half-typed name survives polls. Delete is two-step (no `confirm()`). Previews load straight from the dev server (`frames/_studio/<job>/<variant>/frame_N.webp` via the `web/frames` symlink). Strings via `PF_APP.t("ui", …)` (`studio*`/`state*` keys); re-applied on the `pf-lang` event that `applyLanguage` dispatches.
- **Measurement** (`web/visits.js`, `window.PF_VISITS`, loaded before app.js; the neutral name is for ad blockers): GA4 via GTM, **only after consent** — GTM isn't even loaded before it, and earlier events are dropped, not queued. Event list in the file header; app.js sends them through `track()`. On localhost events only go to the console; elsewhere everything is off (no banner, no story step → 5 steps) if `GTM_ID` is null. Path: GTM web container → sGTM at `sgtm.michal.filipek.online` (Cloud Run `sgtm` + `sgtm-preview`, min 0 / max 1 instances to stay free; `scripts/setup-sgtm.sh` creates or updates them) → GA4. `gtm/*.json` are the import files of both containers; a new event needs a tag + trigger there as well as a `track()` call. The sGTM address must also be set by `gtag("set", …)` in visits.js before GTM loads: the GA4 tag starts by itself and ignores the one from the container, so hits silently bypass sGTM. Check with the browser's Network tab: `/g/collect` must go to `sgtm.…`. The server container config is a secret: Secret Manager `sgtm-container-config`, never in the repo. Consent is asked in the PF story (`#step-consent`: text in an inner `data-i18n` section, so `✎` can edit it; buttons outside it) or, when the page opens without the story, by `#consent-banner` (same text in both, keep them in step; its `data-open-consent` link opens the story at that step). The banner looks like a small window (`win-header` + `win-content`, same card styles, §17) and drags by its title bar on desktop (own small handler in app.js, kept on screen, not persisted; fixed under the location menu in the mobile layout); it is **not** a `createWindowController` instance — no dock, no Esc, and it doesn't block ←/→. Its × only hides it for that page load and decides nothing. Closing the story undecided shows no banner in that page load. The story step is also where the choice is changed; withdrawing sets `ga-disable-<GA4_ID>` and deletes `_ga*` cookies. Stored in `localStorage["pf2026_consent_v1"]`, asked again after a year. Continuing the story is **not** consent — only the button is.
- **Czech typesetting**: `applyCzechTypography()` binds single-letter prepositions/conjunctions (k s v z o u a i) to the next word with U+00A0 at init (ČSN 01 6910), skipping `code/kbd/.katex` and raw-TeX text nodes. `lang="cs"` on `<html>` enables Czech `hyphens: auto`. The reading measure sits on `.info-step`/`.about-body` (not their children) so serif headings and body text share a left edge — `ch` is font-relative.
- **Language switching** (`applyLanguage` in app.js): CZ/EN widget (`#lang-menu`; top-right on desktop, vertical bottom-left on mobile). Czech is the *source* language — info-step markup lives in index.html (sections keyed by `data-i18n`), runtime chrome strings in `CS_UI`. English lives in `web/i18n.js` (`window.PF_I18N.en`); any `null`/missing key falls back to Czech, so a partial translation never breaks the page. **As of 2026-08-13 EN is fully translated** — all five info steps, the About window body, and every `ui` string. The About texts are real in both languages (no lorem ipsum left). Switching swaps section `innerHTML` from a pre-KaTeX snapshot (`csStepHtml`), re-runs KaTeX (`renderInfoMath`), reapplies Czech typography (cs only), sets `<html lang>`, and persists to `localStorage` (`pf2026_lang`). Runtime strings go through `t("ui", key)` — don't hardcode new UI text, add a key.

Frame URL: `{FRAME_BASE}/{set}/{variant}/frame_XXXXX.webp` — see the dev/prod table above for `FRAME_BASE`.

Frames (and the OG image under `meta/`) live in the **public-read bucket `gs://fractals-516614-frames`** (europe-west1) in GCP project **`fractals-516614`**, owned by Michal's personal Google account (not the databy work account). (Until 2026-12 they were in `mandelbrot-set-by-michal-filipek`, which went private — 403 — and isn't reachable from that account; it's no longer referenced.) Objects are uploaded with `Cache-Control: public, max-age=31536000, immutable`. Use the dedicated, non-active gcloud configuration so the work account stays the default: append `--configuration=fractals` to gcloud commands.

The immutable Cache-Control matters: frames are immutable once rendered, and the viewer's full-set prefetch relies on repeat visits hitting the browser disk cache instead of re-downloading tens of MB. `script,sh` sets the same header on future uploads. Verify with `curl -sI …/frame_00000.webp` → expect `200` + that header.

The `VARIANTS` array and `FILE_PREFIX`/`FILE_DIGITS`/`FILE_EXT` are hand-duplicated from the Rust config — in app.js, studio/server.js and web/studio.js. There's no codegen — change one side, change the others.

### Sets manifest (`gs://fractals-516614-frames/sets/index.json`)

The **source of truth for which views exist**: `{ version: 1, sets: [{ id, label, title, cx?, cy?, gen?, patch?, addedAt? }] }` (`patch`: frames `from..to` come from `<id>/<dir>/<variant>/`, see `frameUrl` in app.js), served `no-cache` (revalidated, so a publish shows up at once). The bucket has a CORS rule (GET/HEAD from `*`) because the viewer reads it with `fetch` — `<img>` frames never needed one. app.js `loadManifest()` runs alongside `resolveFrameBase()` at init; `applyManifest` refills `SETS`/`SET_ORDER` in place (ids `^[a-z0-9_]{1,48}$`), `renderLocationMenu()` rebuilds `#location-menu` (click delegated), and `DEFAULT_SET` becomes the first entry if the old default is gone. If the manifest can't be loaded (4 s timeout), the three built-in sets are used. The location menu is a **carousel** (`renderLocWindow`/`locStep`/`setMenuActive` in app.js, styles §5 "Location carousel"): three fixed-width slots (prev · active · next, `--loc-slot` 116px / 76px mobile) inside `.loc-viewport`, plus a hidden slide-in slot each side in `.loc-track` (5 items, wrapping; duplicates when n is small). The `‹ ›` arrows (`.loc-nav`) switch to the previous/next set (`goPrevSet`/`goNextSet`, same as ←/→ and swipe), as does clicking an item; the window always re-centres on the active set — a neighbour slides one slot, anything further jumps. Slide distance is measured from item offsets, so the same code works vertical (`[data-orient="v"]`: slots stack, arrows rotate 90°). Fewer than 3 sets → plain row, no arrows (no `.is-carousel`).

### Frontend (`web/index.html`, `web/styles.css`)

Czech-language content (`lang="cs"`). KaTeX 0.16.27 and IBM Plex load from CDNs (jsdelivr / Google Fonts) — the page is not offline-capable. `styles.css` is organized into 17 numbered sections (tokens → base → stage → widgets → windows → states → responsive → loader → widget states; §7 is an intentionally empty merged slot), indexed in the header comment — keep that index in sync and append rather than renumber; design tokens live in `:root`, accent color is the palette orange `#f28c1f`. All interactive controls are real `<button>` elements (Enter/Space come free — don't add keydown handlers for them).

### Infrastructure

- **Dockerfile** — `nginx:stable-alpine`, copies `web/` to the nginx root. No build stage.
- **nginx.conf** — `index.html` and the manifest/favicon are cache-busting-friendly (`no-store` / 1h); everything else is `max-age=31536000, immutable`.
  - That pairing is a trap: a returning visitor gets **fresh markup with year-old scripts**, which silently half-breaks any change spanning HTML + JS/CSS (e.g. new markup whose event handler lives in a stale `app.js`). Symptom: a control renders but is unstyled and inert.
  - Fixed by query-string versioning in index.html — `styles.css?v=N`, `i18n.js?v=N`, `widgets.js?v=N`, `visits.js?v=N`, `app.js?v=N`, `studio.js?v=N`, `editor.js?v=N`, `auth.js?v=N`. **Bump all eight (`ASSET_VER`, currently `24`) whenever markup depends on a JS/CSS change.** The `location ~* \.(js|css|…)$` regex matches `$uri`, which excludes the query string, so versioned URLs still get the immutable header — each one is genuinely immutable. `views.js?v=` is separate: a hash of the file, rewritten by the text editor on save; change it yourself after editing `views.js` by hand.
  - Locally the same trap appears when `http-server` runs **without `-c-1`** (it then sends `max-age=3600`); a `?v=` bump fixes the assets but `index.html` itself still needs one hard reload.
- **cloudbuild.yaml** — creates the Artifact Registry repo if missing, builds, pushes `:$SHORT_SHA`, deploys to Cloud Run service `deep-dive-mandelbrot` in `europe-west1`, unauthenticated, port 8080.

## Gotchas

- **`.gitignore` excludes `*.png`, `*.webp`, `*.json`, and `Cargo.lock`.** The PNG favicons and `apple-touch-icon.png` in `web/` exist on disk but are **untracked** — a fresh clone won't have them. `.dockerignore` also strips `**/*.png`, so deployed images ship without them either. If icons matter, they need explicit `!` exceptions in both files.
- **The About portrait `web/databy_michal.jpg` is a `.jpg` on purpose.** Both `.gitignore` and `.dockerignore` blanket-strip `*.png`/`*.webp`/`*.avif`, so converting it to a "better" format would silently drop it from the repo *and* the deployed image, 404-ing the About window and its launcher. Keep it JPEG, or add `!` exceptions to both files first.
- `sets/` and `output/` are gitignored (frames live on GCS). `sets/` locally contains stale copies including `seahorse_valley (Copy)` and `elephant_valley`.
- Deep frames are cheap since the double-double path (1280x720: 0.2–8 s each on 12 threads, scales with pixel count); only `--engine dbig` is slow. Prefer `l_1280x720 --from N --to N` when verifying a rendering change.

## Git Workflow

- `main` for production/PRs, `development` for active work.
