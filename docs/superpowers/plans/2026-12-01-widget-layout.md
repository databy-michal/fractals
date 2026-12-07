# Widget layout — implementation plan

Spec: `docs/superpowers/specs/2026-12-01-widget-layout-design.md`

**Goal:** one size system for all floating controls, new default layout (desktop / mobile), hold-to-move widgets with snapping and per-profile persistence.

**Architecture:** CSS owns sizes and default positions (no JS needed for first paint). A new standalone `web/widgets.js` (IIFE, `window.PF_WIDGETS`, loaded `defer` before `app.js`) owns gestures, snapping, collision, persistence and the reset button. `app.js` gets one call.

**Tech:** vanilla JS (Pointer Events, CSS `translate`/`scale` individual transform properties), no build step.

**Commits:** the working tree already holds the user's *uncommitted* work in `app.js`, `index.html`, `styles.css`, `i18n.js`, `CLAUDE.md`. Per-task commits would sweep it into these commits, so **no intermediate commits** — one checkpoint at the end, only with the user's go-ahead.

**Verification:** no test suite exists. Each task ends with a concrete check in the running dev server (`http://localhost:8080`, `-c-1`) — `node --check` for JS syntax, then Chrome (desktop + device emulation).

## File map

| File | Change |
|---|---|
| `web/widgets.js` | **new** — gesture, geometry, persistence, reset |
| `web/index.html` | drop 4 wrappers; `data-widget` / `data-no-drag`; reset button; controls hint; `?v=4`; load `widgets.js` |
| `web/styles.css` | §1 tokens; §5–8 rewritten as shared widget chrome + default positions; §9 HUD mobile width; §11 `--radius-sm`; §14 drop 560px hack; new §16 Widgets; header index |
| `web/i18n.js` | EN hint + reset label; fix stale "minimize" sentence |
| `web/app.js` | call `PF_WIDGETS.refreshResetButton?.()` at end of `applyLanguage` |
| `CLAUDE.md` | Widgets section, `ASSET_VER` 4, layout description |

---

## Task 1 — Tokens and radius cleanup (`styles.css` §1, §11)

1. In `:root`, after `--radius-chip: 999px;` add:
```css
    --radius-sm: 6px;

    /* Control widgets (§5, §16) — one size system for every floating control:
       48 = 36 item + 2×5 padding + 2×1 border. */
    --ctl-h: 48px;
    --ctl-item: 36px;
    --ctl-pad: 5px;
    --ctl-gap: 4px;
    --ctl-font: 11px;
    --edge: 16px;     /* viewport inset for widgets; 12px in mobile layout (§16) */
```
2. §11: the four `border-radius: 6px;` (kbd, code, `.win-content a`, `.link-inline`) → `var(--radius-sm)`; blockquote `border-radius: 10px;` → `var(--radius-ctl)`.

Check: `grep -n "border-radius: [0-9]" web/styles.css` → only `50%` (loader ring) remains.

## Task 2 — Markup (`index.html`)

Replace the `#topbar`, `#langbar`, `#actionbar`, `#aboutbar` blocks (wrappers removed, their `aria-label`s move to the widget):

```html
<div id="location-menu" data-widget="loc" role="group" aria-label="Location menu">
    …existing three .loc-item buttons unchanged…
</div>

<div id="lang-menu" data-widget="lang" role="group" aria-label="Přepnutí jazyka / Language switch">
    …existing CZ / EN buttons unchanged…
</div>
```
(the `#lang-menu` block stays where `#langbar` was; the zoom and about blocks stay where they are):
```html
<!-- Action menu (zoom + info) — +/− are data-no-drag: holding them zooms -->
<div id="action-menu" data-widget="zoom" role="group" aria-label="Zoom and info">
    <button type="button" id="btn-in" class="action-item" data-no-drag title="Zoom in (ArrowUp)">+</button>
    <button type="button" id="btn-out" class="action-item" data-no-drag title="Zoom out (ArrowDown)">−</button>
    <button type="button" id="btn-info" class="action-item" title="Info (I)">i</button>
</div>
<!-- About launcher (portrait miniature) -->
<button type="button" id="btn-about" data-widget="about" title="O mně" aria-haspopup="dialog">
    …existing .about-label + .about-avatar spans unchanged…
</button>
```

Head: `styles.css?v=4`, `i18n.js?v=4`, add `<script defer src="widgets.js?v=4"></script>` **between** i18n.js and app.js, `app.js?v=4`.

`step-controls` section: add a list item before `Esc` and fix the stale minimize sentence:
```html
                    <li>Ovládací prvky můžeš přesunout – podrž je a táhni kamkoli po ploše.</li>
```
```html
                <p class="muted desktop-only">
                    Panel se chová jako okno: přetáhni ho za horní lištu, změň velikost úchytem
                    v pravém dolním rohu, maximalizuj dvojklikem na lištu.
                </p>
```
`.about-links`: append
```html
                    <li hidden><button type="button" class="link-inline" data-reset-layout>Obnovit rozmístění</button></li>
```

Check: `grep -c 'data-widget' web/index.html` → 4; no `topbar|langbar|actionbar|aboutbar` left (`grep -cE 'id="(topbar|langbar|actionbar|aboutbar)"'` → 0).

## Task 3 — Widget chrome + default positions (`styles.css` §5–8)

Replace §5 (Top bar), §6 (Language switcher), §7 (Action bar) and the positioning part of §8 with:

```css
/* =========================
   5. Control widgets — shared chrome
   (every floating control is a [data-widget]; sizes from §1 --ctl-*;
    hold-to-move lives in widgets.js, its states in §16)
   ========================= */
[data-widget]{
    position: fixed;
    z-index: 46;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none; /* iOS long-press "Save image" on the avatar */
    touch-action: none;
    transition: scale 140ms ease, box-shadow 140ms ease;
}

#location-menu,
#lang-menu,
#action-menu{
    display: flex;
    align-items: center;
    gap: var(--ctl-gap);
    padding: var(--ctl-pad);
    border-radius: var(--radius-chip);
    border: 1px solid var(--chip-border);
    background: var(--chip-bg);
    color: var(--ink-mid);
    backdrop-filter: blur(8px);
    -webkit-backdrop-filter: blur(8px);

    font-family: var(--font-mono);
    font-size: var(--ctl-font);
    letter-spacing: 1.2px;
    text-transform: uppercase;
}

.loc-item,
.lang-item,
.action-item{
    height: var(--ctl-item);
    min-width: var(--ctl-item);
    padding: 0 12px;
    display: grid;
    place-items: center;
    border: 1px solid transparent;
    border-radius: var(--radius-chip);
    color: rgba(255,255,255,0.82);
    white-space: nowrap;
    transition: background 120ms ease, border-color 120ms ease,
                color 120ms ease, transform 120ms ease;
}
/* Square items */
.lang-item,
.action-item{ width: var(--ctl-item); padding: 0; }

.loc-item:hover, .lang-item:hover, .action-item:hover{ background: var(--chip-hover); }
.loc-item:active, .lang-item:active, .action-item:active{ transform: scale(0.98); }
.loc-item:focus-visible, .lang-item:focus-visible, .action-item:focus-visible{
    outline: 2px solid rgba(255,255,255,0.30);
    outline-offset: 2px;
}
.loc-item.active,
.lang-item.active{
    background: var(--chip-active);
    border-color: rgba(255,255,255,0.18);
    color: var(--ink);
}

.action-item{ color: rgba(255,255,255,0.90); }
#btn-in, #btn-out{ font-size: 18px; line-height: 1; letter-spacing: 0; }
#btn-info{ font-size: 13px; line-height: 1; letter-spacing: 0; text-transform: none; }

/* =========================
   6. Widget default positions — desktop
   (mobile overrides in §16; a moved widget gets inline left/top from widgets.js)
   ========================= */
#location-menu{
    top: calc(var(--edge) + env(safe-area-inset-top, 0px));
    left: 50%;
    transform: translateX(-50%);
}
#lang-menu{
    top: calc(var(--edge) + env(safe-area-inset-top, 0px));
    right: calc(var(--edge) + var(--ctl-h) + 8px + env(safe-area-inset-right, 0px));
}
#btn-about{
    top: calc(var(--edge) + env(safe-area-inset-top, 0px));
    right: calc(var(--edge) + env(safe-area-inset-right, 0px));
}
#action-menu{
    flex-direction: column;
    right: calc(var(--edge) + env(safe-area-inset-right, 0px));
    bottom: calc(var(--edge) + env(safe-area-inset-bottom, 0px));
}

/* =========================
   7. (merged into §5/§6 — number kept so later sections don't renumber)
   ========================= */
```

§8 keeps the avatar/label styling but: delete the `#aboutbar` rule; in `#btn-about` delete `pointer-events: auto; position: relative;` (it is now `position: fixed` via `[data-widget]`, which is still the label's containing block); `.about-avatar` width/height → `var(--ctl-h)`; delete the `@media (max-width: 420px){ .about-avatar{…} }` block.

Check (desktop 1440×900 in Chrome): location menu top-centre, CZ|EN + avatar top-right in one row, zoom column bottom-right; all four exactly 48px tall/wide (`[...document.querySelectorAll('[data-widget]')].map(e=>[e.dataset.widget,e.offsetWidth,e.offsetHeight])` → loc/lang height 48, zoom width 48, about 48×48).

## Task 4 — Mobile defaults + §14 cleanup + §16 states (`styles.css`)

1. §14: delete the `@media (max-width: 560px){ #langbar{…} }` block and its comment.
2. Append §16 at the end (and add `16. Widgets — mobile layout, lifted state, snap guides` to the header index):

```css
/* =========================
   16. Widgets — mobile layout, lifted state, snap guides
   Mobile layout query is shared with widgets.js (LAYOUT_MOBILE_MQ) —
   change both together. Not the same as the ≤720px window-sheet query (§14).
   ========================= */
@media (max-width: 720px), (max-height: 500px){
    :root{ --edge: 12px; }

    /* Left column: avatar above a vertical CZ/EN */
    #lang-menu{
        flex-direction: column;
        top: auto;
        right: auto;
        left: calc(var(--edge) + env(safe-area-inset-left, 0px));
        bottom: calc(var(--edge) + env(safe-area-inset-bottom, 0px));
    }
    #btn-about{
        top: auto;
        right: auto;
        left: calc(var(--edge) + env(safe-area-inset-left, 0px));
        /* sit 8px above the lang column: 2 items + gap + padding + border */
        bottom: calc(var(--edge) + env(safe-area-inset-bottom, 0px)
                     + 2 * var(--ctl-item) + var(--ctl-gap) + 2 * var(--ctl-pad) + 2px + 8px);
    }

    /* Keep the HUD clear of both side columns */
    .hud-progress{ width: min(260px, 40vw); }
}

/* Name label is a hover affordance only */
@media (hover: none){
    .about-label{ display: none; }
}

/* Avatar in the left half → label slides out to the right (set by widgets.js) */
#btn-about[data-label-side="right"] .about-label{
    right: auto;
    left: calc(100% + 10px);
    transform: translateY(-50%) translateX(-6px);
}
#btn-about[data-label-side="right"]:hover .about-label,
#btn-about[data-label-side="right"]:focus-visible .about-label{
    transform: translateY(-50%) translateX(0);
}

/* Lifted (being dragged) */
[data-widget].widget-lifted{
    z-index: 55;
    scale: 1.06;
    cursor: grabbing;
    box-shadow: 0 12px 32px rgba(0,0,0,0.55);
}
html.widgets-dragging,
html.widgets-dragging *{ cursor: grabbing !important; }

/* Snap guides — the box itself is the snap area (widgets.js measures it) */
#widget-guides{
    position: fixed;
    top: calc(var(--edge) + env(safe-area-inset-top, 0px));
    right: calc(var(--edge) + env(safe-area-inset-right, 0px));
    bottom: calc(var(--edge) + env(safe-area-inset-bottom, 0px));
    left: calc(var(--edge) + env(safe-area-inset-left, 0px));
    z-index: 54;
    pointer-events: none;
    opacity: 0;            /* never display:none — it must keep its geometry */
    transition: opacity 140ms ease;
}
html.widgets-dragging #widget-guides{ opacity: 1; }

#widget-guides i{
    position: absolute;
    width: 8px;
    height: 8px;
    margin: -4px 0 0 -4px;
    border-radius: 50%;
    background: rgba(255,255,255,0.35);
    box-shadow: 0 0 0 1px rgba(0,0,0,0.35);
    transition: background 120ms ease, scale 120ms ease;
}
#widget-guides i.near{ background: var(--accent); scale: 1.5; }
#widget-guides [data-anchor="tl"]{ left: 0;    top: 0; }
#widget-guides [data-anchor="tc"]{ left: 50%;  top: 0; }
#widget-guides [data-anchor="tr"]{ left: 100%; top: 0; }
#widget-guides [data-anchor="ml"]{ left: 0;    top: 50%; }
#widget-guides [data-anchor="mr"]{ left: 100%; top: 50%; }
#widget-guides [data-anchor="bl"]{ left: 0;    top: 100%; }
#widget-guides [data-anchor="bc"]{ left: 50%;  top: 100%; }
#widget-guides [data-anchor="br"]{ left: 100%; top: 100%; }

@media (prefers-reduced-motion: reduce){
    [data-widget], #widget-guides, #widget-guides i{ transition: none; }
    [data-widget].widget-lifted{ scale: none; }
}
```

Check: device emulation iPhone SE (375×667) and 320×568 — location menu top-centre fits; avatar above vertical CZ/EN bottom-left; zoom bottom-right; HUD between, no overlap. Landscape 667×375: same arrangement, nothing clipped.

## Task 5 — `web/widgets.js`

```js
/* ==========================================================================
   PF 2026 — widgets.js
   Hold-to-move for the floating controls ([data-widget]).

   Gesture: hold 400 ms without moving → widget lifts → drag → drop.
   Drop snaps to one of 8 anchors (corners + edge midpoints of the
   #widget-guides box) within SNAP_RADIUS, else stays free, stored relative
   to the nearest anchor. Overlapping another widget or the HUD reverts.

   Positions persist per layout profile in localStorage; defaults live in
   CSS (styles.css §6/§16), so a widget without a saved position carries
   no inline geometry at all. Standalone: does not depend on app.js.
   ========================================================================== */
(() => {
    "use strict";

    const STORAGE_KEY = "pf2026_layout_v1";
    // Must match the §16 media query in styles.css.
    const LAYOUT_MOBILE_MQ = window.matchMedia("(max-width: 720px), (max-height: 500px)");
    // Window sheet mode (app.js MOBILE_LAYOUT_MQ) — sheets are modal.
    const SHEET_MQ = window.matchMedia("(max-width: 720px)");
    const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)");

    const HOLD_MS = 400;
    const MOVE_TOLERANCE = 8;
    const SNAP_RADIUS = 48;
    const ANIM_MS = 160;
    const CLICK_SUPPRESS_MS = 400;

    const ANCHORS = ["tl", "tc", "tr", "ml", "mr", "bl", "bc", "br"];
    // Fraction of the box width/height at which each anchor sits.
    const FX = { l: 0, c: 0.5, r: 1 };
    const FY = { t: 0, m: 0.5, b: 1 };

    const widgets = Array.from(document.querySelectorAll("[data-widget]"));
    if (!widgets.length) return;

    // Guides box doubles as the snap area: CSS insets it by --edge + safe-area.
    const guides = document.createElement("div");
    guides.id = "widget-guides";
    guides.setAttribute("aria-hidden", "true");
    ANCHORS.forEach((a) => {
        const dot = document.createElement("i");
        dot.dataset.anchor = a;
        guides.appendChild(dot);
    });
    document.body.appendChild(guides);

    // -------------------------
    // Persistence
    // -------------------------
    function profile() {
        if (!LAYOUT_MOBILE_MQ.matches) return "desktop";
        return window.innerWidth >= window.innerHeight ? "mobile-landscape" : "mobile-portrait";
    }

    function loadAll() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            const all = raw ? JSON.parse(raw) : {};
            return all && typeof all === "object" && !Array.isArray(all) ? all : {};
        } catch (_) {
            return {};
        }
    }

    function saveAll(all) {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
        } catch (_) {}
    }

    function isValidEntry(e) {
        return (
            !!e &&
            ANCHORS.includes(e.a) &&
            Number.isFinite(e.dx) &&
            Number.isFinite(e.dy)
        );
    }

    function profileEntries() {
        const p = loadAll()[profile()];
        return p && typeof p === "object" ? p : {};
    }

    function getEntry(name) {
        const e = profileEntries()[name];
        return isValidEntry(e) ? e : null;
    }

    function setEntry(name, entry) {
        const all = loadAll();
        const p = profile();
        if (!all[p] || typeof all[p] !== "object") all[p] = {};
        all[p][name] = entry;
        saveAll(all);
    }

    function hasCustomLayout() {
        const entries = profileEntries();
        return widgets.some((w) => isValidEntry(entries[w.dataset.widget]));
    }

    // -------------------------
    // Geometry
    // -------------------------
    function area() {
        return guides.getBoundingClientRect();
    }

    function pointOf(box, a) {
        return {
            x: box.left + FX[a[1]] * box.width,
            y: box.top + FY[a[0]] * box.height,
        };
    }

    // Unscaled box of a widget whose visual centre is (cx, cy).
    function boxAt(el, cx, cy) {
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        return { left: cx - w / 2, top: cy - h / 2, width: w, height: h };
    }

    function centerOf(rect) {
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }

    function nearestAnchor(box, ar) {
        let best = null;
        ANCHORS.forEach((a) => {
            const p = pointOf(box, a);
            const q = pointOf(ar, a);
            const d = Math.hypot(p.x - q.x, p.y - q.y);
            if (!best || d < best.d) best = { a, d, dx: p.x - q.x, dy: p.y - q.y };
        });
        return best;
    }

    function clampBox(box, ar) {
        const left = Math.min(Math.max(box.left, ar.left), Math.max(ar.left, ar.right - box.width));
        const top = Math.min(Math.max(box.top, ar.top), Math.max(ar.top, ar.bottom - box.height));
        return { left, top, width: box.width, height: box.height };
    }

    function intersects(a, b) {
        return (
            a.left < b.left + b.width &&
            b.left < a.left + a.width &&
            a.top < b.top + b.height &&
            b.top < a.top + a.height
        );
    }

    function obstacles(except) {
        const rects = widgets.filter((w) => w !== except).map((w) => w.getBoundingClientRect());
        const hud = document.querySelector("#hud .pill");
        if (hud) rects.push(hud.getBoundingClientRect());
        return rects;
    }

    // -------------------------
    // Placement
    // -------------------------
    function clearPlacement(el) {
        ["left", "top", "right", "bottom", "transform"].forEach((p) => el.style.removeProperty(p));
    }

    function placeAt(el, left, top) {
        el.style.left = `${Math.round(left)}px`;
        el.style.top = `${Math.round(top)}px`;
        el.style.right = "auto";
        el.style.bottom = "auto";
        el.style.transform = "none";
    }

    function placeFromEntry(el, entry) {
        const ar = area();
        const q = pointOf(ar, entry.a);
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        const box = clampBox(
            {
                left: q.x + entry.dx - FX[entry.a[1]] * w,
                top: q.y + entry.dy - FY[entry.a[0]] * h,
                width: w,
                height: h,
            },
            ar
        );
        placeAt(el, box.left, box.top);
    }

    function updateLabelSide() {
        widgets.forEach((el) => {
            if (el.dataset.widget !== "about") return;
            const c = centerOf(el.getBoundingClientRect());
            if (c.x < window.innerWidth / 2) el.dataset.labelSide = "right";
            else delete el.dataset.labelSide;
        });
    }

    function refreshResetButton() {
        const custom = hasCustomLayout();
        document.querySelectorAll("[data-reset-layout]").forEach((btn) => {
            const host = btn.closest("li") || btn;
            host.hidden = !custom;
        });
    }

    function applyAll() {
        widgets.forEach((el) => {
            const entry = getEntry(el.dataset.widget);
            if (entry) placeFromEntry(el, entry);
            else clearPlacement(el);
        });
        updateLabelSide();
        refreshResetButton();
    }

    // FLIP: animate from a previous visual rect to wherever the element is now.
    function animateFrom(el, beforeRect) {
        if (REDUCED_MOTION.matches) return;
        const b = centerOf(beforeRect);
        const a = centerOf(el.getBoundingClientRect());
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
        el.style.transition = "none";
        el.style.translate = `${dx}px ${dy}px`;
        void el.offsetWidth; // commit the start position
        // Keep §5's scale/shadow transitions so the un-lift still eases.
        el.style.transition = `translate ${ANIM_MS}ms ease-out, scale 140ms ease, box-shadow 140ms ease`;
        el.style.translate = "";
        const done = () => {
            el.style.removeProperty("transition");
            el.removeEventListener("transitionend", done);
        };
        el.addEventListener("transitionend", done);
        setTimeout(done, ANIM_MS + 60); // transitionend is not guaranteed
    }

    // -------------------------
    // Gesture
    // -------------------------
    let g = null; // { el, pointerId, startX, startY, timer, lifted }
    let lastDropAt = -Infinity;
    let lastDropEl = null;

    function modalSheetOpen() {
        return SHEET_MQ.matches && !!document.querySelector(".win-panel.open");
    }

    function highlightNearest(el) {
        const r = el.getBoundingClientRect();
        const c = centerOf(r);
        const n = nearestAnchor(boxAt(el, c.x, c.y), area());
        guides.querySelectorAll("i").forEach((dot) => {
            dot.classList.toggle("near", dot.dataset.anchor === n.a && n.d <= SNAP_RADIUS);
        });
    }

    function lift() {
        if (!g) return;
        g.lifted = true;
        g.el.classList.add("widget-lifted");
        document.documentElement.classList.add("widgets-dragging");
        try {
            g.el.setPointerCapture(g.pointerId);
        } catch (_) {}
        if (navigator.vibrate) navigator.vibrate(10);
        highlightNearest(g.el);
    }

    function endGesture() {
        if (!g) return;
        clearTimeout(g.timer);
        if (g.lifted) {
            g.el.classList.remove("widget-lifted");
            document.documentElement.classList.remove("widgets-dragging");
            guides.querySelectorAll("i.near").forEach((d) => d.classList.remove("near"));
            try {
                g.el.releasePointerCapture(g.pointerId);
            } catch (_) {}
            lastDropAt = performance.now();
            lastDropEl = g.el;
        }
        g = null;
    }

    function revert() {
        const el = g.el;
        const before = el.getBoundingClientRect();
        el.style.translate = "";
        endGesture();
        animateFrom(el, before);
    }

    function drop() {
        const el = g.el;
        const name = el.dataset.widget;
        const before = el.getBoundingClientRect();
        const c = centerOf(before);
        const ar = area();

        let box = boxAt(el, c.x, c.y);
        const n = nearestAnchor(box, ar);
        const snapped = n.d <= SNAP_RADIUS;
        if (snapped) {
            const q = pointOf(ar, n.a);
            box.left = q.x - FX[n.a[1]] * box.width;
            box.top = q.y - FY[n.a[0]] * box.height;
        }
        box = clampBox(box, ar);

        if (obstacles(el).some((r) => intersects(box, r))) {
            revert();
            return;
        }

        // Store relative to the nearest anchor of the final (clamped) box.
        const fin = nearestAnchor(box, ar);
        const entry = snapped
            ? { a: n.a, dx: 0, dy: 0 }
            : { a: fin.a, dx: Math.round(fin.dx), dy: Math.round(fin.dy) };

        el.style.translate = "";
        endGesture();
        setEntry(name, entry);
        placeFromEntry(el, entry);
        animateFrom(el, before);
        updateLabelSide();
        refreshResetButton();
    }

    function onPointerDown(e) {
        // A second pointer (pinch) cancels whatever is pending.
        if (g) {
            if (g.lifted) revert();
            else endGesture();
            return;
        }
        if (e.pointerType === "mouse" && e.button !== 0) return;
        if (e.target.closest("[data-no-drag]")) return;
        if (modalSheetOpen()) return;

        const el = e.currentTarget;
        g = {
            el,
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            lifted: false,
            timer: setTimeout(lift, HOLD_MS),
        };
    }

    function onPointerMove(e) {
        if (!g || e.pointerId !== g.pointerId) return;
        const dx = e.clientX - g.startX;
        const dy = e.clientY - g.startY;
        if (!g.lifted) {
            if (Math.hypot(dx, dy) > MOVE_TOLERANCE) endGesture();
            return;
        }
        e.preventDefault();
        g.el.style.translate = `${dx}px ${dy}px`;
        highlightNearest(g.el);
    }

    function onPointerUp(e) {
        if (!g || e.pointerId !== g.pointerId) return;
        if (g.lifted) drop();
        else endGesture();
    }

    function onPointerCancel(e) {
        if (!g || e.pointerId !== g.pointerId) return;
        if (g.lifted) revert();
        else endGesture();
    }

    widgets.forEach((el) => {
        el.addEventListener("pointerdown", onPointerDown);
        el.addEventListener("contextmenu", (e) => e.preventDefault());
    });
    window.addEventListener("pointerdown", (e) => {
        // pointerdown outside the gesture's widget (second finger elsewhere)
        if (g && e.pointerId !== g.pointerId && !g.el.contains(e.target)) {
            if (g.lifted) revert();
            else endGesture();
        }
    });
    window.addEventListener("pointermove", onPointerMove, { passive: false });
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);

    // The click that follows a drop must not switch language / open windows.
    window.addEventListener(
        "click",
        (e) => {
            if (
                performance.now() - lastDropAt < CLICK_SUPPRESS_MS &&
                lastDropEl &&
                lastDropEl.contains(e.target)
            ) {
                e.preventDefault();
                e.stopImmediatePropagation();
            }
        },
        true
    );

    // Esc while dragging → back to where it was (and don't close a window).
    window.addEventListener(
        "keydown",
        (e) => {
            if (e.key === "Escape" && g && g.lifted) {
                e.preventDefault();
                e.stopImmediatePropagation();
                revert();
            }
        },
        true
    );

    // -------------------------
    // Reset + resize
    // -------------------------
    function reset() {
        const all = loadAll();
        delete all[profile()];
        saveAll(all);
        const before = widgets.map((el) => el.getBoundingClientRect());
        applyAll();
        widgets.forEach((el, i) => animateFrom(el, before[i]));
    }

    // Delegated: the About window markup is replaced on every language switch.
    document.addEventListener("click", (e) => {
        if (e.target.closest("[data-reset-layout]")) reset();
    });

    let resizeRaf = 0;
    window.addEventListener("resize", () => {
        if (resizeRaf) return;
        resizeRaf = requestAnimationFrame(() => {
            resizeRaf = 0;
            if (g) {
                if (g.lifted) revert();
                else endGesture();
            }
            applyAll();
        });
    });

    applyAll();

    window.PF_WIDGETS = { reset, hasCustomLayout, refreshResetButton };
})();
```

Note on the gesture-cancel listener: the per-widget `onPointerDown` already handles a second pointer *on a widget*; the window listener covers a second finger landing elsewhere. Both run for a second touch on the same widget — harmless, the first call nulls `g`.

Check: `node --check web/widgets.js` → no output.

## Task 6 — Language hooks (`app.js`, `i18n.js`)

`app.js`, end of `applyLanguage` after `updateLoadingUi();`:
```js
        // The About markup was just replaced — re-sync the reset-layout button.
        if (window.PF_WIDGETS) window.PF_WIDGETS.refreshResetButton();
```
`i18n.js` `step-controls`: add before the `Esc` item
```html
                    <li>You can move the controls – press and hold, then drag them anywhere.</li>
```
and replace the minimize sentence with `… resize it with the grip in the bottom-right corner, maximize it by double-clicking the title bar.`
`i18n.js` `about-window` `.about-links`: append
```html
                    <li hidden><button type="button" class="link-inline" data-reset-layout>Reset layout</button></li>
```

Check: `node --check web/app.js web/i18n.js`.

## Task 7 — Manual verification (Chrome, dev server)

Run the spec §8 checklist on desktop (1440×900) and emulated iPhone SE portrait + landscape, plus 320×568:
1. Defaults match the sketches; sizes per Task 3 check; no overlap with HUD.
2. Tap location / CZ-EN / avatar / `i` behave as before.
3. Holding `+`/`−` zooms continuously, never lifts.
4. Hold 400 ms → lift + guides; drop near an anchor snaps; release causes no click.
5. Drop onto another widget / HUD → animated revert.
6. Reload keeps positions; rotating uses the other profile's positions.
7. About → "Obnovit rozmístění" visible only when moved; reset works; survives CZ↔EN switch.
8. Esc while dragging reverts and does not close an open window. Console clean.

## Task 8 — Docs + checkpoint

`CLAUDE.md`:
- Frontend section: new **Widgets** bullet (summary of widgets.js: `[data-widget]`, `data-no-drag`, 400 ms hold, 8 anchors from `#widget-guides`, collision revert, `pf2026_layout_v1` per profile, CSS-owned defaults, `LAYOUT_MOBILE_MQ` duplicated in §16, reset button delegated + `refreshResetButton` after `applyLanguage`).
- Replace stale layout wording (location menu "centered", lang "drops below the location menu under 560px", About "fixed right-center in `#aboutbar`") with the new defaults.
- `ASSET_VER` currently `3` → `4`; styles.css has **16** sections.

Then report to the user and ask before committing (shared files hold their uncommitted work).
