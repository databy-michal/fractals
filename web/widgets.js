/* ==========================================================================
   PF 2027 — widgets.js
   Hold-to-move for the floating controls ([data-widget]).

   Gesture — two ways to pick a widget up, from anywhere on it (its
   padding and gaps included):
   - press and move > MOVE_TOLERANCE → lifts at once and drags (mouse-style)
   - press and hold 400 ms without moving → lifts (touch long-press style)
   [data-no-drag] items (the +/− hold-to-zoom buttons) only take the first:
   holding them still zooms; moving them picks the widget up instead, and
   the "pf-widget-lift" event tells app.js to stop that zoom.
   Drop snaps to one of 8 anchors (corners + edge midpoints of the
   #widget-guides box) within SNAP_RADIUS, else stays free, stored relative
   to the nearest anchor. Overlapping another widget or the HUD reverts.

   Positions persist per layout profile in localStorage; defaults live in
   CSS (styles.css §6/§16), so a widget without a saved position carries
   no inline geometry at all. Standalone: does not depend on app.js.

   Orientation: a [data-orientable] widget (a row of items) re-flows by
   where it is dropped — near a side edge → vertical, near the top/bottom
   edge → horizontal; in a corner or free in space it keeps its last
   orientation. Applied live while dragging, stored with the position as
   `o` ("h"/"v") and set as [data-orient]; without it the CSS default holds.

   A widget may be [hidden] (the window dock while nothing is minimized):
   it is skipped for placement and collisions; whoever shows it or changes
   its size calls PF_WIDGETS.relayout() so it is re-placed from its anchor.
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
            Number.isFinite(e.dy) &&
            (e.o === undefined || e.o === "h" || e.o === "v")
        );
    }

    // Mobile has a fixed layout (product decision, 2026-12): nothing moves,
    // and layouts saved there earlier are ignored rather than deleted.
    function movable() {
        return !LAYOUT_MOBILE_MQ.matches;
    }

    function profileEntries() {
        if (!movable()) return {};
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
        const rects = widgets
            .filter((w) => w !== except && !w.hidden)
            .map((w) => w.getBoundingClientRect());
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

    // -------------------------
    // Orientation
    // -------------------------
    function isOrientable(el) {
        return el.hasAttribute("data-orientable");
    }

    // Effective orientation: explicit [data-orient], else the CSS default.
    function orientOf(el) {
        if (el.dataset.orient) return el.dataset.orient;
        return getComputedStyle(el).flexDirection.startsWith("column") ? "v" : "h";
    }

    function setOrient(el, o) {
        if (o) el.dataset.orient = o;
        else delete el.dataset.orient;
    }

    // Which orientation a box at this spot asks for: near a side edge only →
    // "v", near the top/bottom only → "h", corner or free space → null (keep).
    function orientForBox(box, ar) {
        const nearX = Math.min(box.left - ar.left, ar.right - (box.left + box.width)) <= SNAP_RADIUS;
        const nearY = Math.min(box.top - ar.top, ar.bottom - (box.top + box.height)) <= SNAP_RADIUS;
        if (nearX && !nearY) return "v";
        if (nearY && !nearX) return "h";
        return null;
    }

    function placeFromEntry(el, entry) {
        if (isOrientable(el)) setOrient(el, entry.o || null);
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

    function placeOne(el) {
        const entry = getEntry(el.dataset.widget);
        if (entry) placeFromEntry(el, entry);
        else {
            if (isOrientable(el)) setOrient(el, null);
            clearPlacement(el);
        }
    }

    function applyAll() {
        widgets.forEach((el) => {
            if (el.hidden) return; // no size to place by; relayout() on show
            placeOne(el);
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
    let g = null; // { el, pointerId, startX, startY, timer, lifted, origOrient }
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
        // Pin to explicit left/top before scaling (the rect is still unscaled),
        // so a live orientation change can re-centre the widget under the
        // pointer. CSS-default placement may use right/bottom/transform.
        const r = g.el.getBoundingClientRect();
        placeAt(g.el, r.left, r.top);
        g.origOrient = g.el.dataset.orient || null;
        g.lifted = true;
        // Stops a hold-to-zoom that the same press started on +/−.
        window.dispatchEvent(new CustomEvent("pf-widget-lift"));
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
        const lifted = g.lifted;
        const origOrient = g.origOrient;
        el.style.translate = "";
        endGesture();
        if (lifted) {
            if (isOrientable(el)) setOrient(el, origOrient);
            placeOne(el); // undo the lift-time pinning
        }
        animateFrom(el, before);
    }

    // Live re-flow while dragging; keeps the widget's centre where it is.
    function updateDragOrient(el, dx, dy) {
        if (!isOrientable(el)) return;
        const c = centerOf(el.getBoundingClientRect());
        const want = orientForBox(boxAt(el, c.x, c.y), area());
        if (!want || want === orientOf(el)) return;
        setOrient(el, want);
        // placeAt sets the untranslated box; translate (dx, dy) still applies.
        placeAt(el, c.x - dx - el.offsetWidth / 2, c.y - dy - el.offsetHeight / 2);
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
        // Remember the orientation it was dropped with (corner/free → kept).
        if (isOrientable(el)) entry.o = orientOf(el);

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
        if (modalSheetOpen() || !movable()) return;

        const el = e.currentTarget;
        // On +/− a still hold means "zoom", so no hold-to-lift there.
        const noHold = !!e.target.closest("[data-no-drag]");
        g = {
            el,
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            lifted: false,
            timer: noHold ? null : setTimeout(lift, HOLD_MS),
        };
    }

    function onPointerMove(e) {
        if (!g || e.pointerId !== g.pointerId) return;
        const dx = e.clientX - g.startX;
        const dy = e.clientY - g.startY;
        if (!g.lifted) {
            if (Math.hypot(dx, dy) <= MOVE_TOLERANCE) return;
            clearTimeout(g.timer);
            lift(); // moved: pick it up now and follow the pointer
        }
        e.preventDefault();
        g.el.style.translate = `${dx}px ${dy}px`;
        updateDragOrient(g.el, dx, dy);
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

    // A widget was shown or resized (dock items added/removed).
    function relayout() {
        if (g) return; // never yank a widget out from under a drag
        applyAll();
    }

    window.PF_WIDGETS = { reset, relayout, hasCustomLayout, refreshResetButton };
})();
