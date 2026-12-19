/* ==========================================================================
   Deep Dive Mandelbrot — app.js
   - GCS hosted frames
   - per-set switching
   - auto variant selection by orientation + viewport + (optional) network hints
   - sliding preload window + "don't outrun network" clamp
   - Portrait: swipe left/right to switch sets
   - Desktop/keyboard: ArrowLeft/ArrowRight to switch sets (when info is closed)
   - Reticle overlay shown on load / set switch, hides on first zoom intent
   - Info panel: step-by-step story with ←/→ navigation + closes on last →
   - Language switcher (CZ/EN, top-right) — EN strings live in i18n.js and
     fall back to Czech until translated
   ========================================================================== */

(() => {
    // -------------------------
    // CONFIG
    // -------------------------
    // Frames live twice: the first ones of a set (frameUrl) come from
    // europe-west1, quick to reach from Czechia, so a set starts fast; the rest
    // prefetches in the background from us-central1, the only region with free
    // egress (100 GB/month). The manifest lives in the start bucket.
    const GCS_START = "https://storage.googleapis.com/fractals-516614-frames/sets";
    const REMOTE_BASE = "https://storage.googleapis.com/fractals-516614-frames-us/sets";

    // web/frames is a symlink to ../output/sets, so locally generated frames are
    // reachable from a static server started inside web/.
    const LOCAL_BASE = "frames";

    // The live site — short-circuits the probe below so prod costs nothing.
    const PROD_HOST = "pf2027.michal.filipek.online";

    // Resolved at init. Rather than guess "am I in dev?" from the hostname
    // (breaks on LAN IPs, custom hostnames, tunnels), just ask whether local
    // frames are actually reachable. Override with ?frames=local|remote.
    let FRAME_BASE = REMOTE_BASE;
    let USING_LOCAL = false;

    async function localFramesAvailable() {
        // file:// can't be probed with fetch; assume local.
        if (location.protocol === "file:") return true;

        const url = `${LOCAL_BASE}/${DEFAULT_SET}/${chooseVariantKey()}/${frameName(0)}`;
        try {
            const res = await fetch(url, { method: "HEAD", cache: "no-store" });
            return res.ok;
        } catch (_) {
            return false;
        }
    }

    async function resolveFrameBase() {
        const forced = new URLSearchParams(location.search).get("frames");
        if (forced === "local") return LOCAL_BASE;
        if (forced === "remote") return REMOTE_BASE;
        if (location.hostname === PROD_HOST) return REMOTE_BASE;
        return (await localFramesAvailable()) ? LOCAL_BASE : REMOTE_BASE;
    }

    const FILE_PREFIX = "frame_";
    const FILE_DIGITS = 5;
    const FILE_EXT = ".webp";

    const STEPS_PER_OCTAVE = 1;
    const RATIO_PER_STEP = Math.pow(2, 1 / STEPS_PER_OCTAVE);

    const WARM_AHEAD = 10;
    const WARM_BEHIND = 2;
    // Must hold every frame of one variant across all sets (3 × 57 = 171),
    // or the background prefetch would evict what it just fetched. Grows with
    // the manifest (sets × frames + headroom).
    function maxCacheEntries() {
        const frames = SET_ORDER.reduce((n, id) => n + (SETS[id].last - SETS[id].first + 1), 0);
        return Math.max(200, frames + 30);
    }

    // Quick-start gate: the loading overlay stays until play-order frames
    // 0..GATE_AHEAD from the current position are decoded.
    const GATE_AHEAD = 10;
    const GATE_TIMEOUT_MS = 12000;
    const PREFETCH_CONCURRENCY = 4;
    // Variants whose sets are too big to prefetch the neighbours too: on a
    // large monitor the active set alone is up to ~260 MB, and every byte
    // fetched from the bucket is paid egress. The neighbours then load on
    // switching (sliding window + this set's own prefetch).
    const PREFETCH_ACTIVE_ONLY = new Set(["l_2560x1440"]);

    const RETICLE_AUTOHIDE_MS = 2200;

    // Last frame of the main zoom (generator config.rs), for zoom_depth events.
    const MAIN_MAX_ZOOM = 45;
    const ZOOM_MARKS = [25, 50, 75, 100];

    // The set list comes from the manifest gs://<bucket>/sets/index.json
    // (written by the studio server on publish — studio/server.js). These
    // built-ins are the fallback if it can't be loaded; both containers are
    // filled in place by applyManifest(), never reassigned.
    const SETS = {
        seahorse_valley: { label: "Seahorse", title: "Seahorse Valley", first: 0, last: 56 },
        tante_renate: { label: "Tante Renate", title: "Tante Renate", first: 0, last: 56 },
        deep: { label: "Deep", title: "Deep", first: 0, last: 56 },
    };

    // Centres of the sets that predate the manifest (it has none for them):
    // the generator's CX_STR/CY_STR they were rendered with (git history of
    // generator/src/config.rs). "deep" was never committed: its centre is
    // measured back from the rendered frames, so the last digit is approximate.
    const BUILTIN_CENTERS = {
        seahorse_valley: { cx: "-0.743643887037151", cy: "0.13182590420533" },
        tante_renate: { cx: "-0.7746806106269039", cy: "-0.1374168856037867" },
        deep: { cx: "-1.999999117587405", cy: "0" },
    };
    const DECIMAL_RE = /^-?\d+(\.\d+)?$/;
    function centerOf(id, entry) {
        if (entry && DECIMAL_RE.test(entry.cx || "") && DECIMAL_RE.test(entry.cy || "")) {
            return { cx: entry.cx, cy: entry.cy };
        }
        return BUILTIN_CENTERS[id] || null;
    }
    Object.keys(SETS).forEach((id) => (SETS[id].center = centerOf(id, null)));

    // Notes for the view window (Czech): web/views.js, written by the text
    // editor. English in i18n.js `views`.
    const VIEW_TEXT = window.PF_VIEWS || {};

    const SET_ORDER = ["seahorse_valley", "tante_renate", "deep"];

    const MANIFEST_URL = `${GCS_START}/index.json`;
    const MANIFEST_TIMEOUT_MS = 4000;
    const SET_ID_RE = /^[a-z0-9_]{1,48}$/;

    // Every set plays frames 0..56 (MAIN_MAX_ZOOM + prelude + seam), the
    // generator's frame contract — the manifest carries no frame range.
    // Re-rendered frames: { dir: "r2", from, to } → those frames are taken from
    // <set>/<dir>/<variant>/ (the originals are cached as immutable, so a fix
    // needs new URLs). Written by studio/server.js.
    function patchOf(p) {
        const ok = p && /^r\d{1,3}$/.test(p.dir) && Number.isInteger(p.from) && Number.isInteger(p.to);
        return ok ? { dir: p.dir, from: p.from, to: p.to } : null;
    }

    function applyManifest(data) {
        const list = data && Array.isArray(data.sets) ? data.sets : [];
        const valid = list.filter(
            (e) => e && typeof e.id === "string" && SET_ID_RE.test(e.id) && typeof e.label === "string"
        );
        if (!valid.length) return false;
        Object.keys(SETS).forEach((k) => delete SETS[k]);
        SET_ORDER.length = 0;
        valid.forEach((e) => {
            if (SETS[e.id]) return; // duplicate id: first wins
            SETS[e.id] = {
                label: e.label.slice(0, 40),
                title: typeof e.title === "string" ? e.title.slice(0, 80) : e.label,
                center: centerOf(e.id, e),
                patch: patchOf(e.patch),
                first: 0,
                last: 56,
            };
            SET_ORDER.push(e.id);
        });
        return true;
    }

    async function loadManifest() {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), MANIFEST_TIMEOUT_MS);
        try {
            // no-cache: revalidate, so a newly published set shows up at once.
            const res = await fetch(MANIFEST_URL, { cache: "no-cache", signal: ctl.signal });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            if (!applyManifest(await res.json())) throw new Error("no valid sets");
            console.info(`[PF2027] sets: manifest (${SET_ORDER.length})`);
        } catch (err) {
            console.warn("[PF2027] sets manifest unavailable, using built-ins:", err.message || err);
        } finally {
            clearTimeout(timer);
        }
    }

    const VARIANTS = [
        { key: "l_1280x720", w: 1280, h: 720, o: "landscape" },
        { key: "l_1920x1080", w: 1920, h: 1080, o: "landscape" },
        { key: "l_2560x1440", w: 2560, h: 1440, o: "landscape" },
        { key: "p_720x1280", w: 720, h: 1280, o: "portrait" },
        { key: "p_1080x1920", w: 1080, h: 1920, o: "portrait" },
    ];

    // First set of the manifest once it's loaded (see init); this is what the
    // local-frames probe uses before that.
    let DEFAULT_SET = "seahorse_valley";

    // -------------------------
    // Shareable links — all parameters optional; without them nothing changes.
    //   ?view=<set id>   start on that set (kept in the address bar until the
    //                    user switches sets, so reload/copy still work)
    //   ?pf=2027         open the PF story (the year must match PF_YEAR)
    //   ?open=view|none  other windows to open (comma list; future: about)
    // pf/open are one-shot: stripped right after start-up. If either is
    // present (and valid), the once-per-tab auto-open of the story is
    // replaced by exactly what the link says.
    // -------------------------
    const PF_YEAR = "2027";
    const URL_PARAMS = (() => {
        const p = new URLSearchParams(location.search);
        return { view: p.get("view"), pf: p.get("pf"), open: p.get("open") };
    })();
    // The set id the address bar currently carries (null once stripped).
    let linkedView = URL_PARAMS.view;

    function stripUrlParams(...names) {
        try {
            const u = new URL(location.href);
            let changed = false;
            names.forEach((n) => {
                if (u.searchParams.has(n)) {
                    u.searchParams.delete(n);
                    changed = true;
                }
            });
            if (changed) history.replaceState(history.state, "", u.pathname + u.search + u.hash);
        } catch (_) {}
    }

    const BLANK_SRC =
        "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==";

    // -------------------------
    // DOM
    // -------------------------
    const stage = document.getElementById("stage");
    const imgCurr = document.getElementById("img-curr");
    const imgNext = document.getElementById("img-next");

    const hudProgress = document.getElementById("hud-progress");
    const hudFill = hudProgress ? hudProgress.querySelector(".hud-progress-fill") : null;

    // Loading overlay + background prefetch chip
    const loader = document.getElementById("loader");
    const loaderText = document.getElementById("loader-text");
    const prefetchChip = document.getElementById("prefetch-chip");

    // Action menu
    const btnIn = document.getElementById("btn-in");
    const btnOut = document.getElementById("btn-out");
    const btnInfo = document.getElementById("btn-info");

    // Info panel / window
    const infoPanel = document.getElementById("info-panel");
    const infoBackdrop = document.getElementById("info-backdrop");
    const infoCard = document.getElementById("info-card");
    const infoHeader = document.getElementById("info-header");
    const infoMin = document.getElementById("info-min");
    const infoMax = document.getElementById("info-max");
    const infoClose = document.getElementById("info-close");
    const infoResize = document.getElementById("info-resize");
    const infoContent = document.getElementById("info-content");

    // About panel / window
    const aboutPanel = document.getElementById("about-panel");
    const aboutBackdrop = document.getElementById("about-backdrop");
    const aboutCard = document.getElementById("about-card");
    const aboutHeader = document.getElementById("about-header");
    const aboutMin = document.getElementById("about-min");
    const aboutMax = document.getElementById("about-max");
    const aboutClose = document.getElementById("about-close");
    const aboutResize = document.getElementById("about-resize");
    const aboutContent = document.getElementById("about-content");
    const aboutTitleText = document.getElementById("about-title-text");
    const btnAbout = document.getElementById("btn-about");

    // Generator window (approved users only — see auth.js) + sign-in row
    const genPanel = document.getElementById("gen-panel");
    const genBackdrop = document.getElementById("gen-backdrop");
    const genCard = document.getElementById("gen-card");
    const genHeader = document.getElementById("gen-header");
    const genMin = document.getElementById("gen-min");
    const genMax = document.getElementById("gen-max");
    const genClose = document.getElementById("gen-close");
    const genResize = document.getElementById("gen-resize");
    const genTitleText = document.getElementById("gen-title-text");
    const btnGen = document.getElementById("btn-gen");

    // View window (about the set on screen) + the PF launcher widget
    const viewPanel = document.getElementById("view-panel");
    const viewBackdrop = document.getElementById("view-backdrop");
    const viewCard = document.getElementById("view-card");
    const viewHeader = document.getElementById("view-header");
    const viewMin = document.getElementById("view-min");
    const viewMax = document.getElementById("view-max");
    const viewClose = document.getElementById("view-close");
    const viewResize = document.getElementById("view-resize");
    const viewContent = document.getElementById("view-content");
    const viewBody = document.getElementById("view-body");
    const viewTitleText = document.getElementById("view-title-text");
    const btnPf = document.getElementById("btn-pf");
    const accountBar = document.getElementById("account-bar");

    // Bottom story nav
    const infoPrev = document.getElementById("info-prev");
    const infoNext = document.getElementById("info-next");
    // IMPORTANT: your HTML uses <span id="info-step">1/5</span>
    const infoCounter = document.getElementById("info-step");

    const reticle = document.getElementById("reticle");

    const menu = document.getElementById("location-menu");
    // Rebuilt from SET_ORDER by renderLocationMenu() once the manifest is in.
    let menuItems = menu ? Array.from(menu.querySelectorAll(".loc-item")) : [];

    if (imgCurr) imgCurr.src = BLANK_SRC;
    if (imgNext) imgNext.src = BLANK_SRC;

    // -------------------------
    // Helpers
    // -------------------------
    function mod(n, m) {
        return ((n % m) + m) % m;
    }
    function range(a, b) {
        const out = [];
        for (let i = a; i <= b; i++) out.push(i);
        return out;
    }
    function frameName(i) {
        return `${FILE_PREFIX}${String(i).padStart(FILE_DIGITS, "0")}${FILE_EXT}`;
    }
    function orientationFromViewport() {
        return window.innerWidth >= window.innerHeight ? "landscape" : "portrait";
    }
    function getNetworkHint() {
        const c = navigator.connection;
        if (!c) return { slow: false, saveData: false };
        const slow = c.effectiveType === "slow-2g" || c.effectiveType === "2g";
        return { slow, saveData: !!c.saveData };
    }

    // Below this width the windows are fixed modal sheets;
    // above it, they behave like floating OS windows (drag/resize/minimize/maximize).
    const MOBILE_LAYOUT_MQ = window.matchMedia("(max-width: 720px)");
    function isMobileLayout() {
        return MOBILE_LAYOUT_MQ.matches;
    }
    // A minimized window is docked out of the way: it doesn't block keys or
    // count as open for input gating.
    function anyWindowOpen() {
        return windows.some((w) => w.isActive());
    }
    // "Modal" = a sheet blocks fractal input. Floating windows don't.
    function anyModalWindowOpen() {
        return anyWindowOpen() && isMobileLayout();
    }

    function applyStageLayout(variant) {
        if (!stage) return;

        const vw = window.innerWidth;
        const vh = window.innerHeight;

        const maxW = vw * 0.95;
        const maxH = vh * 0.95;

        const aspect = variant.w / variant.h;

        let w = maxW;
        let h = w / aspect;
        if (h > maxH) {
            h = maxH;
            w = h * aspect;
        }

        stage.style.width = `${Math.floor(w)}px`;
        stage.style.height = `${Math.floor(h)}px`;
    }

    function chooseVariantKey() {
        const o = orientationFromViewport();
        const candidates = VARIANTS.filter((v) => v.o === o).sort((a, b) => a.w - b.w);

        const { slow, saveData } = getNetworkHint();
        if (saveData || slow) return candidates[0].key;

        const aspect = candidates[0].w / candidates[0].h;
        const vw = window.innerWidth;
        const vh = window.innerHeight;

        const maxW = vw * 0.95;
        const maxH = vh * 0.95;

        let stageW = maxW;
        let stageH = stageW / aspect;
        if (stageH > maxH) {
            stageH = maxH;
            stageW = stageH * aspect;
        }

        const dpr = Math.min(window.devicePixelRatio || 1, 3);
        const targetW = stageW * dpr;

        for (const v of candidates) {
            if (v.w >= targetW) return v.key;
        }
        return candidates[candidates.length - 1].key;
    }

    // A frame always maps to the same URL (one bucket, never both), or the
    // browser cache would download it twice.
    function frameUrl(setName, variantKey, i) {
        const p = SETS[setName] && SETS[setName].patch;
        const dir = p && i >= p.from && i <= p.to ? `${setName}/${p.dir}` : setName;
        const base = FRAME_BASE === REMOTE_BASE && i <= GATE_AHEAD ? GCS_START : FRAME_BASE;
        return `${base}/${dir}/${variantKey}/${frameName(i)}`;
    }

    // Same frame, but served from GCS — used as a dev fallback when a set or
    // variant hasn't been generated locally.
    function remoteFallbackUrl(localUrl) {
        return REMOTE_BASE + localUrl.slice(LOCAL_BASE.length);
    }

    // -------------------------
    // Reticle
    // -------------------------
    let reticleTimer = null;
    let reticleArmed = false;

    function showReticle() {
        if (!reticle) return;
        reticle.classList.add("visible");
        reticleArmed = true;

        if (reticleTimer) clearTimeout(reticleTimer);
        reticleTimer = setTimeout(hideReticle, RETICLE_AUTOHIDE_MS);
    }

    function hideReticle() {
        if (!reticle) return;
        reticle.classList.remove("visible");
        reticleArmed = false;

        if (reticleTimer) clearTimeout(reticleTimer);
        reticleTimer = null;
    }

    function onUserZoomIntent() {
        if (reticleArmed) hideReticle();
    }

    // -------------------------
    // State
    // -------------------------
    const state = {
        setName: DEFAULT_SET,
        variantKey: null,
        variant: null,

        playFrames: [],
        virtualPos: 0.0,
        lastVirtualPos: 0.0,
        lastBase: null,
        lastWarmBase: null,
        swapToken: 0,

        cache: new Map(), // url -> Promise(url)
        ready: new Set(), // url decoded
    };

    // -------------------------
    // Set switching
    // -------------------------
    function setIndex(name) {
        const i = SET_ORDER.indexOf(name);
        return i >= 0 ? i : 0;
    }

    // -------------------------
    // Location carousel — three visible slots (prev · active · next) plus a
    // hidden one each side for the slide. `locCenter` is the SET_ORDER index
    // in the middle slot and always follows the active set: arrows, a click
    // on an item, ←/→ and swipes all switch, then it re-centres. With fewer
    // than 3 sets it's a plain row. Layout/sizes: styles §5 "Location carousel".
    // -------------------------
    const locTrack = menu ? menu.querySelector(".loc-track") : null;
    let locCenter = 0;
    let locActive = null; // set shown as active (may be scrolled out of view)
    let locTimer = null; // pending end of a slide
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const LOC_SLIDE_MS = 260;

    function markLocActive() {
        menuItems.forEach((i) => i.classList.toggle("active", i.dataset.set === locActive));
    }

    function renderLocWindow() {
        if (!menu || !locTrack) return;
        const n = SET_ORDER.length;
        const carousel = n >= 3;
        menu.classList.toggle("is-carousel", carousel);
        const ids = carousel
            ? [-2, -1, 0, 1, 2].map((k) => SET_ORDER[mod(locCenter + k, n)])
            : SET_ORDER.slice();
        menuItems = ids.map((id, slot) => {
            const b = document.createElement("button");
            b.type = "button";
            b.className = "loc-item";
            b.dataset.set = id;
            b.textContent = SETS[id].label;
            b.title = SETS[id].title;
            if (carousel && (slot === 0 || slot === 4)) {
                // Off-screen slide-in slots: not focusable, not announced.
                b.tabIndex = -1;
                b.setAttribute("aria-hidden", "true");
            }
            return b;
        });
        locTrack.style.transition = "";
        locTrack.style.transform = "";
        locTrack.replaceChildren(...menuItems);
        markLocActive();
    }

    function finishLocSlide() {
        if (locTimer === null) return;
        clearTimeout(locTimer);
        locTimer = null;
        renderLocWindow();
    }

    // Rotate the window by one slot (dir ±1), sliding unless reduced motion.
    function locStep(dir) {
        const n = SET_ORDER.length;
        if (n < 3) return;
        finishLocSlide();
        locCenter = mod(locCenter + dir, n);
        // Slot distance along whichever axis the widget is laid out on.
        const a = menuItems[1], b = menuItems[2];
        const dx = b.offsetLeft - a.offsetLeft;
        const dy = b.offsetTop - a.offsetTop;
        if (reducedMotion.matches || (!dx && !dy)) return renderLocWindow();
        locTrack.style.transition = `transform ${LOC_SLIDE_MS}ms cubic-bezier(0.2, 0.7, 0.2, 1)`;
        locTrack.style.transform = `translate(${-dir * dx}px, ${-dir * dy}px)`;
        locTimer = setTimeout(finishLocSlide, LOC_SLIDE_MS + 20);
    }

    function setMenuActive(setName) {
        locActive = setName;
        markLocActive();
        const n = SET_ORDER.length;
        const idx = SET_ORDER.indexOf(setName);
        if (n < 3 || idx < 0 || idx === locCenter) return;
        // A neighbour of the centre slides in; anything further jumps.
        const d = mod(idx - locCenter, n);
        if (d === 1) locStep(1);
        else if (d === n - 1) locStep(-1);
        else {
            finishLocSlide();
            locCenter = idx;
            renderLocWindow();
        }
    }

    function goToSetIndex(i) {
        if (!leaveEditor("view")) return;
        const n = SET_ORDER.length;
        const idx = mod(i, n);
        const nextSet = SET_ORDER[idx];

        if (nextSet !== state.setName) track("view_select", { view_id: nextSet });
        setMenuActive(nextSet);
        configureSet(nextSet, { preservePos: false });
    }

    function goNextSet() {
        goToSetIndex(setIndex(state.setName) + 1);
    }

    function goPrevSet() {
        goToSetIndex(setIndex(state.setName) - 1);
    }

    // -------------------------
    // Preload / Cache
    // -------------------------
    function pruneCache(protectSet) {
        for (const url of state.cache.keys()) {
            if (state.cache.size <= maxCacheEntries()) break;
            if (protectSet && protectSet.has(url)) continue;
            state.cache.delete(url);
            state.ready.delete(url);
        }
    }

    function loadImage(url) {
        return new Promise((resolve, reject) => {
            const im = new Image();
            im.decoding = "async";
            im.onload = async () => {
                if (im.decode) {
                    try {
                        await im.decode();
                    } catch (_) {}
                }
                resolve(url);
            };
            im.onerror = () => reject(new Error("Failed to load " + url));
            im.src = url;
        });
    }

    let warnedLocalMiss = false;

    function preload(url) {
        if (state.cache.has(url)) return state.cache.get(url);

        let p = loadImage(url);

        // Dev: fall back to the hosted frames if this set/variant wasn't
        // generated locally, so the stage never goes blank.
        if (USING_LOCAL) {
            p = p.catch(() => {
                if (!warnedLocalMiss) {
                    warnedLocalMiss = true;
                    console.warn(
                        `[PF2027] Missing local frame ${url} — falling back to GCS. ` +
                            `Generate it, or use ?frames=remote.`
                    );
                }
                return loadImage(remoteFallbackUrl(url));
            });
        }

        // state.ready is keyed by the requested url (what isReadyForBase checks),
        // while the promise resolves to the url that actually loaded.
        p = p.then((loadedUrl) => {
            state.ready.add(url);
            updateLoadingUi();
            return loadedUrl;
        });

        state.cache.set(url, p);
        return p;
    }

    function urlForFrameIndex(frameIndexNumber) {
        return frameUrl(state.setName, state.variantKey, frameIndexNumber);
    }

    function urlForPlayPos(playPosInt) {
        const idx = state.playFrames[mod(playPosInt, state.playFrames.length)];
        return urlForFrameIndex(idx);
    }

    function warmAround(baseInt) {
        const protect = new Set();
        for (let k = -WARM_BEHIND; k <= WARM_AHEAD; k++) {
            const u = urlForPlayPos(baseInt + k);
            protect.add(u);
            preload(u).catch(() => {});
        }
        pruneCache(protect);
    }

    function scheduleWarm(baseInt) {
        if ("requestIdleCallback" in window) {
            window.requestIdleCallback(() => warmAround(baseInt), { timeout: 250 });
        } else {
            setTimeout(() => warmAround(baseInt), 0);
        }
    }

    // -------------------------
    // Full-set prefetch + quick-start gate
    //
    // Frames download far faster than the zoom consumes them, so after a
    // short blocking gate (GATE_AHEAD frames behind an overlay) the rest of
    // the active set — and then the remaining sets — fetch in the background.
    // "Prefetch" warms the browser image cache via Image(); decoded bitmaps
    // are not pinned (a full variant would be GBs of RAM). The immutable
    // Cache-Control header on the GCS objects is what makes re-decodes cheap.
    // -------------------------
    let prefetchToken = 0;
    let loaderTimer = null;

    function prefetchDisabled() {
        const { slow, saveData } = getNetworkHint();
        return slow || saveData;
    }

    function setFrameUrls(setName) {
        const cfg = SETS[setName];
        return range(cfg.first, cfg.last).map(
            (i) => frameUrl(setName, state.variantKey, i)
        );
    }

    function readyCount(setName) {
        let n = 0;
        for (const url of setFrameUrls(setName)) if (state.ready.has(url)) n++;
        return n;
    }

    function gatePassed() {
        const base = Math.floor(state.virtualPos);
        const n = Math.min(GATE_AHEAD + 1, state.playFrames.length);
        for (let k = 0; k < n; k++) {
            if (!state.ready.has(urlForPlayPos(base + k))) return false;
        }
        return true;
    }

    function showLoader() {
        if (!loader) return;
        loader.classList.add("visible");

        // Failsafe: never trap the user behind the spinner if frames error
        // out or crawl (e.g. remote outage) — the outrun clamp handles the rest.
        if (loaderTimer) clearTimeout(loaderTimer);
        loaderTimer = setTimeout(() => {
            if (loader.classList.contains("visible")) {
                console.warn(
                    "[PF2027] Loader failsafe: frames slow or failing, showing stage anyway."
                );
                hideLoader();
            }
        }, GATE_TIMEOUT_MS);
    }

    function hideLoader() {
        if (!loader) return;
        loader.classList.remove("visible");
        if (loaderTimer) {
            clearTimeout(loaderTimer);
            loaderTimer = null;
        }
        updateLoadingUi(); // the chip takes over from the overlay
    }

    function updateLoadingUi() {
        if (!state.playFrames.length || !state.variantKey) return;

        const total = state.playFrames.length;
        const done = readyCount(state.setName);
        const text = `${t("ui", "loaderLoading")} ${done}/${total}`;

        if (loader && loader.classList.contains("visible")) {
            if (loaderText) loaderText.textContent = text;
            if (gatePassed()) hideLoader();
            return; // the overlay already shows progress; no chip underneath
        }

        if (prefetchChip) {
            prefetchChip.textContent = text;
            prefetchChip.classList.toggle("visible", done < total && !prefetchDisabled());
        }
    }

    function refreshLoadingGate() {
        if (gatePassed()) hideLoader();
        else showLoader();
        updateLoadingUi();
    }

    function startPrefetch() {
        const token = ++prefetchToken;
        if (!state.variantKey || prefetchDisabled()) return;

        // Active set first, forward from the current position through the
        // wrap (so the few frames behind come last), then the other sets in
        // menu order — same variant only.
        const queue = [];
        const base = Math.floor(state.virtualPos);
        for (let k = 0; k < state.playFrames.length; k++) queue.push(urlForPlayPos(base + k));
        // Only the neighbours (what ←/→ and a swipe reach next), not every
        // set: with a growing manifest "all" would mean hundreds of MB. On
        // the largest variant not even those (PREFETCH_ACTIVE_ONLY).
        const i = setIndex(state.setName);
        const n = SET_ORDER.length;
        const neighbours = new Set([SET_ORDER[mod(i + 1, n)], SET_ORDER[mod(i - 1, n)]]);
        neighbours.delete(state.setName);
        if (PREFETCH_ACTIVE_ONLY.has(state.variantKey)) neighbours.clear();
        neighbours.forEach((name) => queue.push(...setFrameUrls(name)));

        let idx = 0;
        const pump = () => {
            if (token !== prefetchToken) return;
            while (idx < queue.length && state.cache.has(queue[idx])) idx++;
            if (idx >= queue.length) return;
            preload(queue[idx++])
                .catch(() => {})
                .then(pump);
        };
        for (let i = 0; i < PREFETCH_CONCURRENCY; i++) pump();
    }

    function isReadyForBase(baseInt) {
        return (
            state.ready.has(urlForPlayPos(baseInt)) &&
            state.ready.has(urlForPlayPos(baseInt + 1))
        );
    }

    async function setSourcesForBase(baseInt) {
        const token = ++state.swapToken;

        const currUrl = urlForPlayPos(baseInt);
        const nextUrl = urlForPlayPos(baseInt + 1);

        const p1 = preload(currUrl);
        const p2 = preload(nextUrl);

        try {
            const [u1, u2] = await Promise.all([p1, p2]);
            if (token !== state.swapToken) return;

            if (imgCurr) imgCurr.src = u1;
            if (imgNext) imgNext.src = u2;

            scheduleWarm(baseInt);
        } catch (e) {
            console.warn("[PF2027] Image load failed:", e);
        }
    }

    // -------------------------
    // Render loop
    // -------------------------
    function updateView() {
        const len = state.playFrames.length;
        if (!len || !state.variant || !imgCurr || !imgNext) return;

        while (state.virtualPos < 0) state.virtualPos += len;
        while (state.virtualPos >= len) state.virtualPos -= len;

        let base = Math.floor(state.virtualPos);
        let f = state.virtualPos - base;

        let delta = state.virtualPos - state.lastVirtualPos;
        if (delta > len / 2) delta -= len;
        if (delta < -len / 2) delta += len;

        // Don’t outrun network
        if (state.lastBase !== null && base !== state.lastBase && !isReadyForBase(base)) {
            const edgeForward = 0.98;
            const edgeBackward = 0.02;

            state.virtualPos = state.lastBase + (delta >= 0 ? edgeForward : edgeBackward);

            while (state.virtualPos < 0) state.virtualPos += len;
            while (state.virtualPos >= len) state.virtualPos -= len;

            base = Math.floor(state.virtualPos);
            f = state.virtualPos - base;
        }

        if (base !== state.lastBase) {
            state.lastBase = base;
            setSourcesForBase(base);

            if (base !== state.lastWarmBase) {
                state.lastWarmBase = base;
                scheduleWarm(base);
            }
        }

        applyStageLayout(state.variant);

        const sCurr = Math.pow(RATIO_PER_STEP, f);
        const sNext = Math.pow(RATIO_PER_STEP, f - 1);

        imgCurr.style.transform = `scale(${sCurr})`;
        imgNext.style.transform = `scale(${sNext})`;

        const opacityCurr = Math.cos(f * Math.PI * 0.5);
        const opacityNext = Math.sin(f * Math.PI * 0.5);

        imgCurr.style.opacity = opacityCurr.toFixed(4);
        imgNext.style.opacity = opacityNext.toFixed(4);

        // HUD progress
        const pos = base + f;
        const progress = len <= 1 ? 1 : pos / (len - 1);
        const clamped = Math.max(0, Math.min(1, progress));
        const pct = Math.round(clamped * 100);

        if (hudFill) hudFill.style.width = `${pct}%`;
        if (hudProgress) hudProgress.setAttribute("aria-valuenow", String(pct));
        if (hudProgress) hudProgress.classList.toggle("buffering", !isReadyForBase(base));

        // Depth reached while zooming in: share of the main zoom (the flyout
        // behind it doesn't count, nor does getting there backwards).
        if (delta > 0) {
            ZOOM_MARKS.forEach((percent) => {
                const at = (MAIN_MAX_ZOOM * percent) / 100;
                if (state.lastVirtualPos < at && state.virtualPos >= at) {
                    track("zoom_depth", { view_id: state.setName, percent }, `zoom:${state.setName}:${percent}`);
                }
            });
        }

        state.lastVirtualPos = state.virtualPos;
    }

    // -------------------------
    // Configure set + variant
    // -------------------------
    function resetCaches() {
        state.cache.clear();
        state.ready.clear();
    }

    function applyVariant(variantKey, { preservePos = true } = {}) {
        const variantChanged = variantKey !== state.variantKey;
        state.variantKey = variantKey;
        state.variant = VARIANTS.find((v) => v.key === variantKey) || null;

        // Cache keys are full URLs (set + variant), so entries survive set
        // switches — that's what makes a prefetched set switch instantly.
        // Only a variant change invalidates them.
        if (variantChanged) resetCaches();
        state.swapToken++;
        state.lastBase = null;
        state.lastWarmBase = null;

        if (imgCurr) imgCurr.src = BLANK_SRC;
        if (imgNext) imgNext.src = BLANK_SRC;

        if (!preservePos) {
            state.virtualPos = 0.0;
            state.lastVirtualPos = 0.0;
        }

        if (state.variant) applyStageLayout(state.variant);

        refreshLoadingGate();
        startPrefetch();

        const base = Math.floor(state.virtualPos);
        setSourcesForBase(base).finally(updateView);
    }

    function configureSet(setName, { preservePos = false } = {}) {
        state.setName = setName;
        if (linkedView !== null && setName !== linkedView) {
            stripUrlParams("view");
            linkedView = null;
        }
        if (viewWin.isOpen()) renderViewInfo();

        if (!preservePos) showReticle();

        const cfg = SETS[state.setName];
        state.playFrames = range(cfg.first, cfg.last);

        if (!preservePos) {
            state.virtualPos = 0.0;
            state.lastVirtualPos = 0.0;
        } else {
            const len = state.playFrames.length;
            while (state.virtualPos < 0) state.virtualPos += len;
            while (state.virtualPos >= len) state.virtualPos -= len;
            state.lastVirtualPos = state.virtualPos;
        }

        const chosenVariant = chooseVariantKey();
        applyVariant(chosenVariant, { preservePos: true });
    }

    // Resize/orientation
    let resizeRaf = null;
    function onResize() {
        if (resizeRaf) return;
        resizeRaf = requestAnimationFrame(() => {
            resizeRaf = null;

            if (!state.variantKey) return;

            const desired = chooseVariantKey();
            if (desired !== state.variantKey) applyVariant(desired, { preservePos: true });
            else if (state.variant) applyStageLayout(state.variant);

            windows.forEach((w) => w.clamp());
            updateView();
        });
    }

    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("orientationchange", onResize, { passive: true });

    // Location menu — delegated, since the items are rebuilt from the manifest.
    function renderLocationMenu() {
        if (!menu) return;
        finishLocSlide();
        locActive = state.setName;
        locCenter = Math.max(0, SET_ORDER.indexOf(state.setName));
        renderLocWindow();
        // Width changed: re-place the widget from its saved anchor.
        if (window.PF_WIDGETS) window.PF_WIDGETS.relayout();
    }

    if (menu) {
        menu.addEventListener("click", (e) => {
            const nav = e.target.closest(".loc-nav");
            // Arrows switch straight to the neighbouring set (like ←/→).
            if (nav) return nav.dataset.dir === "-1" ? goPrevSet() : goNextSet();
            const item = e.target.closest(".loc-item");
            if (!item) return;
            const idx = SET_ORDER.indexOf(item.getAttribute("data-set"));
            if (idx < 0) return;
            goToSetIndex(idx);
        });
    }

    // -------------------------
    // Info panel: step-by-step (matches YOUR HTML)
    // -------------------------
    // Unsaved edits (web/editor.js) must not be lost: whatever would replace or
    // hide the text being edited asks first. Ends a clean edit, refuses a dirty
    // one. Without a name: any window.
    function leaveEditor(name) {
        return !window.PF_EDITOR || window.PF_EDITOR.tryLeave(name);
    }

    // Measurement (web/visits.js). Optional: without it — or while it is off —
    // nobody is asked and the story has no consent step.
    const visits = window.PF_VISITS && window.PF_VISITS.enabled ? window.PF_VISITS : null;
    const consentBanner = document.getElementById("consent-banner");
    if (!visits) {
        const step = document.getElementById("step-consent");
        if (step) step.remove();
    }
    function track(name, params, onceKey) {
        if (visits) visits.event(name, params, onceKey);
    }
    // The data-i18n key of a step: on the section itself, or on the text
    // inside it (the consent step, whose buttons are not part of the text).
    function stepKeyOf(el) {
        const holder = el && (el.hasAttribute("data-i18n") ? el : el.querySelector("[data-i18n]"));
        return holder ? holder.getAttribute("data-i18n") : undefined;
    }

    const infoSteps = infoContent ? Array.from(infoContent.querySelectorAll(".info-step")) : [];

    let infoStepIndex = (() => {
        const idx = infoSteps.findIndex((s) => s.classList.contains("active"));
        return idx >= 0 ? idx : 0;
    })();

    function showInfoStep(i) {
        const n = infoSteps.length || 1;
        if (i !== infoStepIndex && !leaveEditor("info")) return;
        infoStepIndex = Math.max(0, Math.min(n - 1, i));

        infoSteps.forEach((el, idx) => el.classList.toggle("active", idx === infoStepIndex));

        // ✅ Counter update (this is what was broken)
        // Your HTML uses "1/5" without spaces
        if (infoCounter) infoCounter.textContent = `${infoStepIndex + 1}/${n}`;

        if (infoPrev) infoPrev.disabled = infoStepIndex === 0;

        if (infoNext) {
            // last → closes
            infoNext.setAttribute(
                "aria-label",
                t("ui", infoStepIndex === n - 1 ? "navClose" : "navNext")
            );
        }

        if (infoContent) infoContent.scrollTop = 0;

        const key = stepKeyOf(infoSteps[infoStepIndex]);
        track("story_step", { step_key: key, step_number: infoStepIndex + 1 }, `story:${key}`);
    }

    // Thin aliases over the shared window controller (defined below).
    function openInfo() {
        infoWin.open();
    }

    function closeInfo() {
        infoWin.close();
    }

    function toggleInfo() {
        infoWin.toggle();
    }

    function nextInfoStep() {
        const n = infoSteps.length || 1;
        if (infoStepIndex >= n - 1) {
            closeInfo();
            return;
        }
        showInfoStep(infoStepIndex + 1);
    }

    function prevInfoStep() {
        showInfoStep(infoStepIndex - 1);
    }

    // Wire buttons (real <button> elements: Enter/Space handled natively).
    // Backdrop / close / min / max are wired inside the window controller.
    // "i" is about the view on screen; the PF story has its own launcher.
    if (btnInfo) btnInfo.addEventListener("click", () => viewWin.toggle());
    if (btnPf) btnPf.addEventListener("click", toggleInfo);
    // On mobile the portrait is the only launcher left on the left (styles
    // §16 hides pf and CZ/EN), so it opens the story; About is reached from
    // the story's last step. Same query as LAYOUT_MOBILE_MQ in widgets.js.
    const WIDGETS_MOBILE_MQ = window.matchMedia("(max-width: 720px), (max-height: 500px)");
    if (btnAbout) btnAbout.addEventListener("click", () => (WIDGETS_MOBILE_MQ.matches ? toggleInfo() : aboutWin.toggle()));

    // The signpost on the last story card: opens the About / view window — or
    // just raises it if it is already open, since open() bumps the panel's
    // z-index — or closes the story. Delegated on
    // the container because applyLanguage() replaces the step markup wholesale.
    if (infoContent) {
        infoContent.addEventListener("click", (e) => {
            if (e.target.closest("[data-open-about]")) aboutWin.open();
            else if (e.target.closest("[data-open-view]")) viewWin.open();
            else if (e.target.closest("[data-close-info]")) closeInfo();
        });
    }

    // Swipe left/right pages the story (touch only; vertical scrolling of a
    // long step is left alone). No closing on the last step — only the
    // button does that, a stray swipe shouldn't throw the text away.
    if (infoContent) {
        let sx = null;
        let sy = 0;
        let st = 0;
        // A swipe that starts in something scrolling sideways (a wide KaTeX
        // formula) or in text being edited belongs to that element.
        const ownsHorizontal = (el) => {
            for (let n = el; n && n !== infoContent; n = n.parentElement) {
                if (n.isContentEditable) return true;
                if (n.scrollWidth > n.clientWidth + 1 && /(auto|scroll)/.test(getComputedStyle(n).overflowX)) return true;
            }
            return false;
        };
        infoContent.addEventListener(
            "touchstart",
            (e) => {
                sx = null;
                if (e.touches.length !== 1 || ownsHorizontal(e.target)) return;
                sx = e.touches[0].clientX;
                sy = e.touches[0].clientY;
                st = performance.now();
            },
            { passive: true }
        );
        infoContent.addEventListener(
            "touchend",
            (e) => {
                if (sx === null) return;
                const touch = e.changedTouches && e.changedTouches[0];
                const x0 = sx;
                sx = null;
                if (!touch) return;
                const dx = touch.clientX - x0;
                const dy = touch.clientY - sy;
                if (Math.abs(dx) < 50 || Math.abs(dx) < 1.5 * Math.abs(dy) || performance.now() - st > 700) return;
                if (dx < 0) {
                    if (infoStepIndex < infoSteps.length - 1) showInfoStep(infoStepIndex + 1);
                } else prevInfoStep();
            },
            { passive: true }
        );
        infoContent.addEventListener("touchcancel", () => (sx = null), { passive: true });
    }

    // The consent banner: closing it decides nothing (nothing is measured);
    // on desktop it drags by its title bar like the windows, kept on screen.
    // Not persisted — it is gone once the visitor has chosen.
    if (consentBanner) {
        const closeBtn = document.getElementById("consent-close");
        if (closeBtn) closeBtn.addEventListener("click", () => (consentBanner.hidden = true));
        const header = document.getElementById("consent-header");
        let drag = null;
        if (header) {
            header.addEventListener("pointerdown", (e) => {
                if (WIDGETS_MOBILE_MQ.matches || e.target.closest("button")) return;
                if (e.pointerType === "mouse" && e.button !== 0) return;
                const r = consentBanner.getBoundingClientRect();
                // From the CSS centring to explicit px, once.
                consentBanner.style.left = `${r.left}px`;
                consentBanner.style.top = `${r.top}px`;
                consentBanner.style.bottom = "auto";
                consentBanner.style.transform = "none";
                drag = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width, h: r.height };
                header.setPointerCapture(e.pointerId);
                consentBanner.classList.add("dragging");
                e.preventDefault();
            });
            header.addEventListener("pointermove", (e) => {
                if (!drag || e.pointerId !== drag.id) return;
                const x = Math.min(Math.max(0, e.clientX - drag.dx), window.innerWidth - drag.w);
                const y = Math.min(Math.max(0, e.clientY - drag.dy), window.innerHeight - drag.h);
                consentBanner.style.left = `${x}px`;
                consentBanner.style.top = `${y}px`;
            });
            const end = (e) => {
                if (!drag || e.pointerId !== drag.id) return;
                drag = null;
                consentBanner.classList.remove("dragging");
            };
            header.addEventListener("pointerup", end);
            header.addEventListener("pointercancel", end);
        }
        // Into the mobile layout: back to the CSS placement.
        WIDGETS_MOBILE_MQ.addEventListener("change", () => {
            ["left", "top", "bottom", "transform"].forEach((p) => consentBanner.style.removeProperty(p));
        });
    }

    // Consent buttons (story step and banner).
    function syncConsent() {
        document.querySelectorAll("[data-consent]").forEach((b) => {
            b.textContent = t("ui", b.dataset.consent === "granted" ? "consentGrant" : "consentDeny");
            b.setAttribute("aria-pressed", String(!!visits && visits.choice() === b.dataset.consent));
        });
        if (consentBanner) consentBanner.setAttribute("aria-label", t("ui", "consentLabel"));
        const consentTitle = document.getElementById("consent-title-text");
        if (consentTitle) consentTitle.textContent = t("ui", "consentLabel");
    }
    if (visits) {
        document.addEventListener("click", (e) => {
            // The banner's link to where the choice lives; the step asks from there on.
            if (e.target.closest("[data-open-consent]")) {
                consentBanner.hidden = true;
                openInfo();
                showInfoStep(infoSteps.findIndex((el) => el.id === "step-consent"));
                return;
            }
            const btn = e.target.closest("[data-consent]");
            if (!btn) return;
            visits.decide(btn.dataset.consent, consentBanner && consentBanner.contains(btn) ? "banner" : "story");
        });
        window.addEventListener("pf-consent", (e) => {
            syncConsent();
            if (consentBanner) consentBanner.hidden = true;
            // The first answer in the story carries on with it; a later change
            // stays put, so that it can be seen.
            if (e.detail.first && e.detail.source === "story") nextInfoStep();
        });
    }

    if (infoPrev) infoPrev.addEventListener("click", prevInfoStep);
    if (infoNext) infoNext.addEventListener("click", nextInfoStep);

    // -------------------------
    // Window manager: OS-like drag / resize / minimize / maximize, shared by
    // the info and about windows. Desktop only — on mobile each panel is a
    // fixed sheet (see styles §14). Geometry set here lives in inline styles,
    // so it survives close/reopen.
    //
    // Minimize hides the panel (geometry untouched) and adds an item to the
    // #dock-menu widget — a regular [data-widget] pill, so it is movable and
    // persisted by widgets.js like every other control. The dock is hidden
    // while empty.
    // -------------------------
    let topZ = 60; // matches the .win-panel base z-index in styles.css

    // Raise a window above its siblings (last interaction wins).
    function raise(win) {
        if (win && win.panel) win.panel.style.zIndex = String(++topZ);
    }

    // Topmost open, non-minimized window (Escape target).
    function topOpenWindow() {
        const open = windows.filter((w) => w.isActive());
        if (!open.length) return null;
        const z = (w) => Number(w.panel.style.zIndex || 60);
        return open.reduce((a, b) => (z(b) >= z(a) ? b : a));
    }

    const dockMenu = document.getElementById("dock-menu");
    // Minimized windows in docking order (left → right).
    let dockOrder = [];

    function layoutDock() {
        dockOrder = dockOrder.filter((w) => w.isOpen() && w.isMinimized());
        if (!dockMenu) return;
        dockMenu.replaceChildren(...dockOrder.map((w) => w.dockItem));
        dockMenu.hidden = dockOrder.length === 0;
        // Its width just changed: re-place it from its saved anchor.
        if (window.PF_WIDGETS) window.PF_WIDGETS.relayout();
    }

    function createWindowController({ name, panel, backdrop, card, header, btnMin, btnMax, btnClose, resizeGrip, onOpen }) {
        let dragState = null;
        let resizeState = null;

        // Dock entry shown while minimized: accent dot + the window's title.
        const titleEl = card && card.querySelector(".win-title");
        const dockItem = document.createElement("button");
        dockItem.type = "button";
        dockItem.className = "dock-item";
        const dockDot = document.createElement("span");
        dockDot.className = "dot";
        dockDot.setAttribute("aria-hidden", "true");
        const dockLabel = document.createElement("span");
        dockItem.append(dockDot, dockLabel);
        dockItem.addEventListener("click", () => {
            restore();
            raise(api);
        });

        function isOpen() {
            return !!(panel && panel.classList.contains("open"));
        }
        function isMinimized() {
            return !!(panel && panel.classList.contains("minimized"));
        }
        // Open and not docked — what input gating and Escape care about.
        function isActive() {
            return isOpen() && !isMinimized();
        }
        function isMaximized() {
            return !!(card && card.classList.contains("maximized"));
        }

        function open() {
            if (!panel) return;
            if (isMinimized()) restore();
            if (!isOpen() && name !== "gen") track("window_open", { window_name: name });
            panel.classList.add("open");
            panel.setAttribute("aria-hidden", "false");
            if (onOpen) onOpen();
            raise(api);
        }

        function close() {
            if (!panel) return;
            if (isOpen() && !leaveEditor(name)) return;
            // Reopening should show the full window, not the dock strip.
            if (isMinimized()) restore();
            panel.classList.remove("open");
            panel.setAttribute("aria-hidden", "true");
        }

        // A docked window comes back on toggle rather than closing.
        function toggle() {
            if (isMinimized()) {
                restore();
                raise(api);
                return;
            }
            isOpen() ? close() : open();
        }

        function syncDockItem() {
            dockLabel.textContent = titleEl ? titleEl.textContent.trim() : "";
            dockItem.title = `${t("ui", "restore")}: ${dockLabel.textContent}`;
        }

        // The panel is hidden, not reshaped: inline geometry and the
        // maximized state survive untouched and come back on restore.
        function minimize() {
            if (!panel || !isOpen() || isMinimized() || isMobileLayout()) return;
            if (dragState) card.classList.remove("dragging");
            dragState = resizeState = null;
            panel.classList.add("minimized");
            panel.setAttribute("aria-hidden", "true");
            syncDockItem();
            dockOrder.push(api);
            layoutDock();
        }

        function restore() {
            if (!panel || !isMinimized()) return;
            panel.classList.remove("minimized");
            if (isOpen()) panel.setAttribute("aria-hidden", "false");
            layoutDock();
            clamp();
        }

        function toggleMinimize() {
            isMinimized() ? restore() : minimize();
        }

        // Convert the CSS-centered card (left:50% + translate) to explicit px
        // geometry so dragging/resizing doesn't fight the centering transform.
        function ensureFreeGeometry() {
            if (!card || card.style.left) return;
            const r = card.getBoundingClientRect();
            card.style.left = `${Math.round(r.left)}px`;
            card.style.top = `${Math.round(r.top)}px`;
            card.style.width = `${Math.round(r.width)}px`;
            card.style.height = `${Math.round(r.height)}px`;
            card.style.maxHeight = "none";
            card.style.right = "auto";
            card.style.bottom = "auto";
            card.style.transform = "none";
        }

        // Keep a free-floating window inside the viewport (called on resize).
        function clamp() {
            if (!card || !card.style.left) return;
            if (isMinimized() || isMaximized() || isMobileLayout()) return;
            const r = card.getBoundingClientRect();
            const w = Math.min(r.width, window.innerWidth - 16);
            const h = Math.min(r.height, window.innerHeight - 16);
            card.style.width = `${Math.round(w)}px`;
            card.style.height = `${Math.round(h)}px`;
            card.style.left = `${Math.round(Math.min(Math.max(8, r.left), window.innerWidth - w - 8))}px`;
            card.style.top = `${Math.round(Math.min(Math.max(8, r.top), window.innerHeight - h - 8))}px`;
        }

        function toggleMaximize() {
            if (!card || isMobileLayout() || isMinimized()) return;
            ensureFreeGeometry(); // remember pre-maximize geometry in inline styles
            const maxed = card.classList.toggle("maximized");
            if (btnMax) {
                btnMax.textContent = maxed ? "❐" : "□";
                btnMax.title = t("ui", maxed ? "restoreSize" : "maximize");
                btnMax.setAttribute("aria-label", btnMax.title);
            }
        }

        // Language-dependent chrome strings, respecting current window state.
        function applyChromeStrings() {
            if (btnClose) {
                btnClose.title = t("ui", "close");
                btnClose.setAttribute("aria-label", t("ui", "closeLabel"));
            }
            if (btnMin) {
                btnMin.title = t("ui", "minimize");
                btnMin.setAttribute("aria-label", t("ui", "minimize"));
            }
            syncDockItem();
            if (btnMax) {
                const k = isMaximized() ? "restoreSize" : "maximize";
                btnMax.title = t("ui", k);
                btnMax.setAttribute("aria-label", t("ui", k));
            }
        }

        if (backdrop) backdrop.addEventListener("click", close);
        if (btnClose) btnClose.addEventListener("click", close);
        if (btnMin) btnMin.addEventListener("click", toggleMinimize);
        if (btnMax) btnMax.addEventListener("click", toggleMaximize);

        // Any interaction with the card raises this window above the others.
        if (card) {
            card.addEventListener("pointerdown", () => raise(api), { capture: true });
        }

        // Drag by the title bar
        if (header && card) {
            header.addEventListener("pointerdown", (e) => {
                if (isMobileLayout() || isMinimized() || isMaximized()) return;
                if (e.target.closest("button")) return;
                ensureFreeGeometry();
                const r = card.getBoundingClientRect();
                dragState = { id: e.pointerId, dx: e.clientX - r.left, dy: e.clientY - r.top };
                card.classList.add("dragging");
                header.setPointerCapture(e.pointerId);
            });

            header.addEventListener("pointermove", (e) => {
                if (!dragState || e.pointerId !== dragState.id) return;
                const w = card.offsetWidth;
                const maxX = Math.max(8, window.innerWidth - w - 8);
                const maxY = Math.max(8, window.innerHeight - 48); // keep title bar reachable
                card.style.left = `${Math.round(Math.min(Math.max(8, e.clientX - dragState.dx), maxX))}px`;
                card.style.top = `${Math.round(Math.min(Math.max(8, e.clientY - dragState.dy), maxY))}px`;
            });

            const endDrag = (e) => {
                if (!dragState || e.pointerId !== dragState.id) return;
                dragState = null;
                card.classList.remove("dragging");
            };
            header.addEventListener("pointerup", endDrag);
            header.addEventListener("pointercancel", endDrag);

            // OS convention: double-click title bar maximizes.
            header.addEventListener("dblclick", (e) => {
                if (e.target.closest("button")) return;
                toggleMaximize();
            });
        }

        // Resize by the corner grip
        if (resizeGrip && card) {
            resizeGrip.addEventListener("pointerdown", (e) => {
                if (isMobileLayout() || isMinimized() || isMaximized()) return;
                e.preventDefault();
                ensureFreeGeometry();
                const r = card.getBoundingClientRect();
                resizeState = { id: e.pointerId, w: r.width, h: r.height, x: e.clientX, y: e.clientY, left: r.left, top: r.top };
                resizeGrip.setPointerCapture(e.pointerId);
            });

            resizeGrip.addEventListener("pointermove", (e) => {
                if (!resizeState || e.pointerId !== resizeState.id) return;
                const maxW = window.innerWidth - resizeState.left - 8;
                const maxH = window.innerHeight - resizeState.top - 8;
                const w = Math.min(Math.max(340, resizeState.w + (e.clientX - resizeState.x)), maxW);
                const h = Math.min(Math.max(260, resizeState.h + (e.clientY - resizeState.y)), maxH);
                card.style.width = `${Math.round(w)}px`;
                card.style.height = `${Math.round(h)}px`;
            });

            const endResize = (e) => {
                if (!resizeState || e.pointerId !== resizeState.id) return;
                resizeState = null;
            };
            resizeGrip.addEventListener("pointerup", endResize);
            resizeGrip.addEventListener("pointercancel", endResize);
        }

        const api = {
            panel,
            card,
            dockItem,
            isOpen,
            isActive,
            isMinimized,
            isMaximized,
            open,
            close,
            toggle,
            restore,
            clamp,
            applyChromeStrings,
        };
        return api;
    }

    const infoWin = createWindowController({
        name: "info",
        panel: infoPanel,
        backdrop: infoBackdrop,
        card: infoCard,
        header: infoHeader,
        btnMin: infoMin,
        btnMax: infoMax,
        btnClose: infoClose,
        resizeGrip: infoResize,
        onOpen: () => {
            // The story asks for consent itself; the banner would only show
            // through the sheet (and closing undecided brings no banner back).
            if (consentBanner) consentBanner.hidden = true;
            showInfoStep(infoStepIndex);
        },
    });

    const aboutWin = createWindowController({
        name: "about",
        panel: aboutPanel,
        backdrop: aboutBackdrop,
        card: aboutCard,
        header: aboutHeader,
        btnMin: aboutMin,
        btnMax: aboutMax,
        btnClose: aboutClose,
        resizeGrip: aboutResize,
    });

    const genWin = createWindowController({
        name: "gen",
        panel: genPanel,
        backdrop: genBackdrop,
        card: genCard,
        header: genHeader,
        btnMin: genMin,
        btnMax: genMax,
        btnClose: genClose,
        resizeGrip: genResize,
    });

    const viewWin = createWindowController({
        name: "view",
        panel: viewPanel,
        backdrop: viewBackdrop,
        card: viewCard,
        header: viewHeader,
        btnMin: viewMin,
        btnMax: viewMax,
        btnClose: viewClose,
        resizeGrip: viewResize,
        onOpen: () => renderViewInfo(),
    });

    const windows = [infoWin, aboutWin, genWin, viewWin];

    // -------------------------
    // View window: name, centre and a paragraph or two about the set on
    // screen. Texts: VIEW_TEXT (cs) / PF_I18N.en.views (en), keyed by set id —
    // a set without one shows a placeholder. Rebuilt on set and language
    // switches. The notes are inline HTML from our own files; the title comes
    // from the manifest, so it stays textContent.
    // -------------------------
    function viewParagraphs(id) {
        const en = lang === "en" && window.PF_I18N && window.PF_I18N.en && window.PF_I18N.en.views;
        const list = (en && en[id]) || VIEW_TEXT[id];
        return Array.isArray(list) && list.length ? list : [t("ui", "viewPlaceholder")];
    }

    function renderViewInfo() {
        if (!viewBody) return;
        if (window.PF_EDITOR && window.PF_EDITOR.editing("view")) return;
        const id = state.setName;
        const set = id && SETS[id];
        if (!set) return;
        const h = document.createElement("h2");
        h.textContent = set.title;
        const nodes = [h];

        if (set.center) {
            const dl = document.createElement("dl");
            dl.className = "view-coords";
            dl.setAttribute("aria-label", t("ui", "viewCenter"));
            [["Re", set.center.cx], ["Im", set.center.cy]].forEach(([k, v]) => {
                const dt = document.createElement("dt");
                dt.textContent = k;
                const dd = document.createElement("dd");
                dd.textContent = v;
                dl.append(dt, dd);
            });
            const cap = document.createElement("p");
            cap.className = "view-coords-cap muted";
            cap.textContent = t("ui", "viewCenter");
            nodes.push(cap, dl);
        }

        const placeholder = !VIEW_TEXT[id] && !(lang === "en" && window.PF_I18N?.en?.views?.[id]);
        viewParagraphs(id).forEach((text) => {
            const p = document.createElement("p");
            p.innerHTML = text;
            p.className = placeholder ? "view-text muted" : "view-text";
            nodes.push(p);
        });
        viewBody.replaceChildren(...nodes);
        if (lang === "cs") applyCzechTypography(viewBody);
        if (viewContent) viewContent.scrollTop = 0;
    }

    // -------------------------
    // Auth → UI (state comes from auth.js via window.PF_AUTH / "pf-auth").
    // Cosmetic gate only: the generator backend must verify the token itself.
    // -------------------------
    function authState() {
        return window.PF_AUTH || { available: false, user: null, advanced: false };
    }

    function renderAuth() {
        const a = authState();
        const approved = !!(a.available && a.user && a.advanced);

        if (btnGen && btnGen.hidden === approved) {
            btnGen.hidden = !approved;
            // The zoom widget changed size: re-place it from its anchor.
            if (window.PF_WIDGETS) window.PF_WIDGETS.relayout();
        }
        if (!approved && genWin.isOpen()) genWin.close();

        if (!accountBar) return;
        accountBar.hidden = !a.available;
        if (!a.available) return;

        // Built with textContent — the e-mail is user data, never markup.
        const parts = [];
        if (a.user) {
            const who = document.createElement("span");
            who.className = "account-who";
            who.append(`${t("ui", "signedInAs")} `);
            const b = document.createElement("strong");
            b.textContent = a.user.email || a.user.name;
            who.append(b);
            parts.push(who);
            if (!a.advanced) {
                const note = document.createElement("span");
                note.className = "account-note";
                note.textContent = t("ui", "notApproved");
                parts.push(note);
            }
        }
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "link-inline";
        btn.dataset.authAction = a.user ? "sign-out" : "sign-in";
        btn.textContent = t("ui", a.user ? "signOut" : "signIn");
        parts.push(btn);
        accountBar.replaceChildren(...parts);
    }

    if (accountBar) {
        accountBar.addEventListener("click", (e) => {
            const btn = e.target.closest("[data-auth-action]");
            const a = window.PF_AUTH;
            if (!btn || !a) return;
            btn.dataset.authAction === "sign-out" ? a.signOut() : a.signIn();
        });
    }
    if (btnGen) btnGen.addEventListener("click", () => genWin.toggle());
    window.addEventListener("pf-auth", renderAuth);

    // Mobile sheets can't be minimized: shrinking the viewport under 720px
    // brings docked windows back as sheets.
    MOBILE_LAYOUT_MQ.addEventListener("change", (e) => {
        if (e.matches) windows.forEach((w) => w.restore());
    });

    // Auto-open once per tab
    function autoOpenInfoOnce() {
        try {
            const key = "pf2026_info_opened_once";
            if (sessionStorage.getItem(key) === "1") return;
            sessionStorage.setItem(key, "1");
            infoStepIndex = 0;
            openInfo();
        } catch (_) {
            infoStepIndex = 0;
            openInfo();
        }
    }

    // Start-up windows from ?pf= / ?open= (see "Shareable links"). Returns
    // the windows to open once the starting set is known (the view window
    // would otherwise flash the default set's text first).
    function startupWindows() {
        const { pf, open } = URL_PARAMS;
        let explicit = false;
        let story = false;
        const later = [];

        if (pf !== null) {
            if (pf === PF_YEAR) {
                explicit = true;
                story = true;
            } else {
                console.warn(`[PF2027] ignoring ?pf=${pf} (expected ${PF_YEAR})`);
            }
        }
        if (open !== null) {
            open.split(",").map((s) => s.trim()).filter(Boolean).forEach((name) => {
                if (name === "none") explicit = true;
                else if (name === "view") {
                    explicit = true;
                    later.push(viewWin);
                } else console.warn(`[PF2027] ignoring unknown window in ?open=: ${name}`);
            });
        }
        stripUrlParams("pf", "open");

        if (!explicit) {
            autoOpenInfoOnce();
            return [];
        }
        // The link decided: don't auto-open the story later in this tab either.
        try {
            sessionStorage.setItem("pf2026_info_opened_once", "1");
        } catch (_) {}
        if (story) {
            infoStepIndex = 0;
            openInfo();
        }
        return later;
    }

    // -------------------------
    // Inputs
    // -------------------------

    // Set switching (only when no window is open — except the view window,
    // which follows the switch, so ←/→ can page through the views' notes)
    window.addEventListener("keydown", (e) => {
        if (windows.some((w) => w !== viewWin && w.isActive())) return;

        const t = e.target;
        const typing =
            t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
        if (typing) return;

        if (e.code === "ArrowLeft") {
            e.preventDefault();
            goPrevSet();
        } else if (e.code === "ArrowRight") {
            e.preventDefault();
            goNextSet();
        }
    });

    // Window keys (info toggle, Escape, step navigation)
    window.addEventListener("keydown", (e) => {
        // Toggles: I = the view window, P = the PF story. Not while typing
        // (the studio has text fields) or with a modifier (browser shortcuts).
        const tg = e.target;
        const typing = tg && (tg.tagName === "INPUT" || tg.tagName === "TEXTAREA" || tg.isContentEditable);
        if (!typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if (e.key === "i" || e.key === "I") {
                e.preventDefault();
                viewWin.toggle();
                return;
            }
            if (e.key === "p" || e.key === "P") {
                e.preventDefault();
                toggleInfo();
                return;
            }
        }

        const top = topOpenWindow();
        if (!top) return;

        if (e.key === "Escape") {
            e.preventDefault();
            top.close();
            return;
        }

        // Step navigation is info-only (and not while it's docked).
        if (!infoWin.isActive()) return;

        if (e.key === "ArrowLeft") {
            e.preventDefault();
            prevInfoStep();
            return;
        }
        if (e.key === "ArrowRight") {
            e.preventDefault();
            nextInfoStep();
            return;
        }
    });

    // Wheel zoom (desktop)
    let wheelDelta = 0;
    let wheelRaf = false;

    window.addEventListener(
        "wheel",
        (e) => {
            if (anyWindowOpen()) {
                // Over a window: let its content scroll normally.
                if (e.target && e.target.closest && e.target.closest(".win-card")) return;
                // Mobile sheets are modal; floating windows are not.
                if (isMobileLayout()) return;
            }

            e.preventDefault();
            onUserZoomIntent();

            wheelDelta += e.deltaY;

            if (!wheelRaf) {
                wheelRaf = true;
                requestAnimationFrame(() => {
                    wheelRaf = false;
                    const sensitivity = 0.0015;
                    state.virtualPos += wheelDelta * sensitivity;
                    wheelDelta = 0;
                    updateView();
                });
            }
        },
        { passive: false }
    );

    // Up/Down hold zoom
    let keyDir = 0;
    let keyRaf = null;

    function keyLoop() {
        if (keyDir === 0) {
            keyRaf = null;
            return;
        }
        const speed = 0.02;
        state.virtualPos += keyDir * speed;
        updateView();
        keyRaf = requestAnimationFrame(keyLoop);
    }

    window.addEventListener("keydown", (e) => {
        if (anyModalWindowOpen()) return;

        if (e.code === "ArrowUp") {
            onUserZoomIntent();
            keyDir = +1;
            if (!keyRaf) keyLoop();
        } else if (e.code === "ArrowDown") {
            onUserZoomIntent();
            keyDir = -1;
            if (!keyRaf) keyLoop();
        }

        // Optional: keyboard + / -
        if (e.key === "+" || e.key === "=") {
            onUserZoomIntent();
            state.virtualPos += 0.35;
            updateView();
        } else if (e.key === "-" || e.key === "_") {
            onUserZoomIntent();
            state.virtualPos -= 0.35;
            updateView();
        }
    });

    window.addEventListener("keyup", (e) => {
        if (e.code === "ArrowUp" && keyDir === +1) keyDir = 0;
        if (e.code === "ArrowDown" && keyDir === -1) keyDir = 0;
    });

    function bindHold(button, dir) {
        if (!button) return;

        let pressed = false;

        const start = () => {
            if (anyModalWindowOpen()) return;
            onUserZoomIntent();
            pressed = true;
            keyDir = dir;
            if (!keyRaf) keyLoop();
        };

        const stop = () => {
            pressed = false;
            if (keyDir === dir) keyDir = 0;
        };

        button.addEventListener("mousedown", start);
        window.addEventListener("mouseup", stop);

        button.addEventListener(
            "touchstart",
            (e) => {
                e.preventDefault();
                start();
            },
            { passive: false }
        );

        window.addEventListener("touchend", stop, { passive: true });
        window.addEventListener("touchcancel", stop, { passive: true });

        button.addEventListener("mouseleave", () => {
            if (pressed) stop();
        });

        // The press turned into moving the zoom widget (widgets.js).
        window.addEventListener("pf-widget-lift", () => {
            if (pressed) stop();
        });

        // Click = nudge
        button.addEventListener("click", () => {
            if (anyModalWindowOpen()) return;
            onUserZoomIntent();
            state.virtualPos += dir * 0.35;
            updateView();
        });
    }

    bindHold(btnIn, +1);
    bindHold(btnOut, -1);

    // Pinch zoom
    let pinchStartDist = null;
    function dist(t1, t2) {
        const dx = t1.clientX - t2.clientX;
        const dy = t1.clientY - t2.clientY;
        return Math.hypot(dx, dy);
    }

    window.addEventListener(
        "touchstart",
        (e) => {
            if (anyModalWindowOpen()) return;
            if (e.touches.length === 2) pinchStartDist = dist(e.touches[0], e.touches[1]);
        },
        { passive: true }
    );

    window.addEventListener(
        "touchmove",
        (e) => {
            if (anyModalWindowOpen()) return;
            if (e.touches.length === 2 && pinchStartDist) {
                onUserZoomIntent();
                const d = dist(e.touches[0], e.touches[1]);
                const ratio = d / pinchStartDist;
                const dz = Math.log2(ratio);
                state.virtualPos += dz;
                pinchStartDist = d;
                updateView();
            }
        },
        { passive: true }
    );

    window.addEventListener("touchend", () => (pinchStartDist = null), { passive: true });
    window.addEventListener("touchcancel", () => (pinchStartDist = null), { passive: true });

    // Swipe left/right to switch sets (portrait, single finger)
    let swipeStartX = null;
    let swipeStartY = null;
    let swipeStartT = 0;

    if (stage) {
        stage.addEventListener(
            "touchstart",
            (e) => {
                if (anyWindowOpen()) return;
                if (orientationFromViewport() !== "portrait") return;

                if (e.touches.length !== 1) {
                    swipeStartX = swipeStartY = null;
                    return;
                }

                swipeStartX = e.touches[0].clientX;
                swipeStartY = e.touches[0].clientY;
                swipeStartT = performance.now();
            },
            { passive: true }
        );

        stage.addEventListener(
            "touchend",
            (e) => {
                if (swipeStartX === null) return;

                if (anyWindowOpen()) {
                    swipeStartX = swipeStartY = null;
                    return;
                }
                if (orientationFromViewport() !== "portrait") {
                    swipeStartX = swipeStartY = null;
                    return;
                }

                const touch = e.changedTouches && e.changedTouches[0];
                if (!touch) {
                    swipeStartX = swipeStartY = null;
                    return;
                }

                const dt = performance.now() - swipeStartT;
                const dx = touch.clientX - swipeStartX;
                const dy = touch.clientY - swipeStartY;

                swipeStartX = swipeStartY = null;

                const MIN_DX = 60;
                const MAX_DY = 80;
                const MAX_DT = 600;

                if (Math.abs(dx) < MIN_DX) return;
                if (Math.abs(dy) > MAX_DY) return;
                if (dt > MAX_DT) return;

                if (dx < 0) goNextSet();
                else goPrevSet();
            },
            { passive: true }
        );

        stage.addEventListener("touchcancel", () => {
            swipeStartX = swipeStartY = null;
        });
    }

    // -------------------------
    // Czech typesetting: bind single-letter prepositions/conjunctions
    // (k, s, v, z, o, u, a, i) to the following word with a no-break space,
    // so lines never end with them (ČSN 01 6910).
    // -------------------------
    function applyCzechTypography(root) {
        if (!root) return;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
            acceptNode(node) {
                const p = node.parentElement;
                if (!p) return NodeFilter.FILTER_REJECT;
                if (p.closest("code, kbd, pre, script, style, .katex")) {
                    return NodeFilter.FILTER_REJECT;
                }
                // Leave raw TeX alone (KaTeX may not have run yet).
                if (node.nodeValue.includes("$")) return NodeFilter.FILTER_REJECT;
                return NodeFilter.FILTER_ACCEPT;
            },
        });

        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);

        for (const n of nodes) {
            n.nodeValue = n.nodeValue.replace(
                /([\s(„]|^)([KSVZOUAIksvzouai])[ \t]+(?=\S)/g,
                "$1$2 "
            );
        }
    }

    // -------------------------
    // Language switching (structure only — EN strings live in i18n.js;
    // untranslated keys fall back to the Czech source below).
    // -------------------------
    const LANGS = ["cs", "en"];
    const LANG_KEY = "pf2026_lang";

    const langMenu = document.getElementById("lang-menu");
    const langItems = langMenu ? Array.from(langMenu.querySelectorAll(".lang-item")) : [];

    // Czech is the source language and lives in index.html. Snapshot the raw
    // markup before KaTeX rewrites it, so switching back restores clean TeX
    // for a re-render.
    const i18nSections = Array.from(document.querySelectorAll("[data-i18n]"));
    const csStepHtml = new Map(
        i18nSections.map((el) => [el.getAttribute("data-i18n"), el.innerHTML])
    );

    // Czech originals for strings app.js sets at runtime (titles/aria).
    const CS_UI = {
        minimize: "Minimalizovat",
        restore: "Obnovit",
        maximize: "Maximalizovat",
        restoreSize: "Obnovit velikost",
        close: "Zavřít (Esc)",
        langToggle: "Switch to English",
        closeLabel: "Zavřít",
        zoomIn: "Zoom in (ArrowUp)",
        zoomOut: "Zoom out (ArrowDown)",
        infoBtn: "O pohledu (I)",
        pfBtn: "PF 2027 (P)",
        viewTitle: "Pohled",
        viewCenter: "Střed záběru",
        viewPlaceholder: "Popis tohoto pohledu teprve doplním.",
        navPrev: "Previous",
        navNext: "Next",
        locPrev: "Předchozí pohled",
        locNext: "Další pohled",
        navClose: "Close",
        aboutBtn: "O mně",
        aboutTitle: "O mně",
        genBtn: "Generátor",
        genTitle: "Generátor",
        signIn: "Přihlásit se",
        signOut: "Odhlásit",
        signedInAs: "Přihlášen(a) jako",
        notApproved: "Pokročilé funkce nejsou pro tento účet povolené.",
        studioOffline: "Studio server neběží — spusť: node studio/server.js",
        studioAuth: "Studio odmítlo přihlášení — přihlas se znovu.",
        studioCx: "Střed — reálná část",
        studioCy: "Střed — imaginární část",
        studioVariants: "Varianty",
        studioPreviewHint: "Začni náhledem 1280×720; k zařazení do menu je potřeba všech 5 variant.",
        studioGenerate: "Generovat",
        studioJobs: "Rozpracované pohledy",
        studioNoJobs: "Zatím žádné.",
        studioInvalidCenter: "Zadej střed jako desetinná čísla, např. -0.7746806106269039.",
        studioNoVariant: "Vyber aspoň jednu variantu.",
        studioStop: "Zastavit",
        studioFrame: "Snímek",
        studioEta: "zbývá ~{t}",
        studioRenderRest: "Dogenerovat zbylé varianty",
        studioRenderOne: "Dogenerovat jen",
        studioPauseOne: "Pozastavit (rozpracovaný snímek se zahodí):",
        studioDequeueOne: "Vyřadit z fronty:",
        studioDelete: "Smazat",
        studioDeleteConfirm: "Opravdu smazat?",
        studioName: "Název v menu",
        studioPublish: "Nahrát a zařadit",
        studioPublishing: "Nahrávám…",
        studioPublished: "Zařazeno jako",
        studioReload: "Obnovit stránku",
        regenTitle: "Hluboké snímky v menu",
        regenHint: "Snímky {range} měly kvůli chybě v generátoru špatné měřítko, takže přiblížení poskakovalo. Nové se ukládají vedle původních; na webu je nahradí až po nahrání.",
        regenAll: "Přegenerovat vše",
        regenPublish: "Nahrát hotové",
        regenOne: "Přegenerovat:",
        regenStopOne: "Zastavit (hotové snímky zůstanou):",
        regenUnavailable: "Nepodařilo se načíst seznam pohledů:",
        stateRunning: "generuje se",
        stateQueued: "ve frontě",
        stateDone: "hotovo",
        statePartial: "rozpracováno",
        statePublishing: "nahrává se",
        statePublished: "zařazeno",
        portraitAlt: "Michal Filípek",
        consentGrant: "Souhlasím",
        consentDeny: "Nesouhlasím",
        consentLabel: "Měření návštěvnosti",
        loaderLoading: "Načítám snímky…",
        // Text editor (editor.js) — Czech only: it edits the Czech source.
        editText: "Upravit text",
        editBold: "Tučně (Ctrl+B)",
        editItalic: "Kurzíva (Ctrl+I)",
        editLink: "Odkaz (Ctrl+K)",
        editLinkUrl: "Adresa odkazu (prázdná = zrušit odkaz)",
        editLinkOk: "Použít",
        editSave: "Uložit",
        editCancel: "Zrušit",
        editDiscard: "Opravdu zahodit?",
        editDirty: "Máš neuložené změny. Nejdřív je ulož, nebo zruš.",
        editSaving: "Ukládám…",
        editSaved: "Uloženo do zdrojových souborů.",
        editConflict: "Text se mezitím změnil v souboru. Zkopíruj si úpravy, zruš editaci a otevři ji znovu.",
        editOffline: "Studio server neběží. Text zůstává otevřený, spusť scripts/dev.sh a ulož znovu.",
        editFailed: "Nepodařilo se:",
        editSelect: "Nejdřív označ text, ze kterého má být odkaz.",
        editBadUrl: "Adresa musí začínat https://, http:// nebo mailto:",
    };

    let lang = (() => {
        try {
            const stored = localStorage.getItem(LANG_KEY);
            if (LANGS.includes(stored)) return stored;
        } catch (_) {}
        return "cs";
    })();

    function t(group, key) {
        if (lang !== "cs") {
            const dict = window.PF_I18N && window.PF_I18N[lang];
            const v = dict && dict[group] ? dict[group][key] : null;
            if (v != null) return v;
        }
        return group === "ui" ? CS_UI[key] : csStepHtml.get(key);
    }

    // KaTeX auto-render (same config as the inline onload in index.html) —
    // needed again after an innerHTML swap replaces rendered math with raw TeX.
    function renderInfoMath() {
        if (!infoContent || typeof window.renderMathInElement !== "function") return;
        window.renderMathInElement(infoContent, {
            delimiters: [
                { left: "$$", right: "$$", display: true },
                { left: "\\(", right: "\\)", display: false },
                { left: "\\[", right: "\\]", display: true },
            ],
            throwOnError: false,
        });
    }

    function applyLanguage(next) {
        lang = next;
        try {
            localStorage.setItem(LANG_KEY, lang);
        } catch (_) {}

        // Drives `hyphens: auto` and assistive tech.
        document.documentElement.lang = lang;

        // The small CZ/EN in the text windows' title bars (mobile) names the
        // language it switches to, in that language.
        document.querySelectorAll("[data-lang-toggle]").forEach((b) => {
            const other = lang === "cs" ? "en" : "cs";
            b.textContent = other === "cs" ? "CZ" : "EN";
            b.lang = other;
            b.setAttribute("aria-label", t("ui", "langToggle"));
            b.title = t("ui", "langToggle");
        });

        langItems.forEach((b) => {
            const active = b.getAttribute("data-lang") === lang;
            b.classList.toggle("active", active);
            b.setAttribute("aria-pressed", String(active));
        });

        i18nSections.forEach((el) => {
            el.innerHTML = t("steps", el.getAttribute("data-i18n"));
        });
        if (lang === "cs") {
            applyCzechTypography(infoContent);
            if (aboutContent) applyCzechTypography(aboutContent);
            if (consentBanner) applyCzechTypography(consentBanner);
            const genContent = document.getElementById("gen-content");
            if (genContent) applyCzechTypography(genContent);
        }
        syncConsent();
        // Only the info window carries TeX; the about window needs no KaTeX pass.
        renderInfoMath();

        // Title first: applyChromeStrings copies window titles into the dock.
        if (aboutTitleText) aboutTitleText.textContent = t("ui", "aboutTitle");
        if (genTitleText) genTitleText.textContent = t("ui", "genTitle");
        if (genCard) genCard.setAttribute("aria-label", t("ui", "genTitle"));
        if (viewTitleText) viewTitleText.textContent = t("ui", "viewTitle");
        if (viewCard) viewCard.setAttribute("aria-label", t("ui", "viewTitle"));
        if (btnGen) btnGen.title = t("ui", "genBtn");
        renderAuth();
        // Runtime-managed chrome strings, respecting current window state.
        windows.forEach((w) => w.applyChromeStrings());
        if (window.PF_WIDGETS) window.PF_WIDGETS.relayout(); // dock labels may change width
        window.dispatchEvent(new CustomEvent("pf-lang", { detail: { lang } }));
        if (btnAbout) {
            btnAbout.title = t("ui", "aboutBtn");
            const label = btnAbout.querySelector(".about-label");
            if (label) label.textContent = t("ui", "portraitAlt");
            const img = btnAbout.querySelector("img");
            if (img) img.alt = t("ui", "portraitAlt");
        }
        if (aboutCard) aboutCard.setAttribute("aria-label", t("ui", "aboutTitle"));
        if (btnIn) btnIn.title = t("ui", "zoomIn");
        if (btnOut) btnOut.title = t("ui", "zoomOut");
        if (btnInfo) btnInfo.title = t("ui", "infoBtn");
        if (btnPf) btnPf.title = t("ui", "pfBtn");
        renderViewInfo();
        if (menu) {
            menu.querySelectorAll(".loc-nav").forEach((b) => {
                const k = b.dataset.dir === "-1" ? "locPrev" : "locNext";
                b.title = t("ui", k);
                b.setAttribute("aria-label", t("ui", k));
            });
        }
        if (infoPrev) infoPrev.setAttribute("aria-label", t("ui", "navPrev"));
        if (infoNext) {
            const n = infoSteps.length || 1;
            infoNext.setAttribute(
                "aria-label",
                t("ui", infoStepIndex === n - 1 ? "navClose" : "navNext")
            );
        }

        // Loader / prefetch chip texts (no-op before the first configureSet).
        updateLoadingUi();

        // The About markup was just replaced — re-sync the reset-layout button.
        if (window.PF_WIDGETS) window.PF_WIDGETS.refreshResetButton();
    }

    function switchLanguage(next) {
        if (!next || next === lang || !leaveEditor()) return;
        applyLanguage(next);
        track("language_change", { ui_language: next });
    }
    langItems.forEach((item) => {
        item.addEventListener("click", () => switchLanguage(item.getAttribute("data-lang")));
    });
    document.addEventListener("click", (e) => {
        if (e.target.closest("[data-lang-toggle]")) switchLanguage(lang === "cs" ? "en" : "cs");
    });

    // -------------------------
    // INIT
    // -------------------------
    setMenuActive(DEFAULT_SET);
    // For web/studio.js (the generator UI) and web/editor.js (texts).
    window.PF_APP = {
        t: (group, key) => t(group, key),
        lang: () => lang,
        genWindow: genWin,
        windows: { info: infoWin, about: aboutWin, view: viewWin },
        // For web/editor.js: what each window shows, and the saved text back.
        stepKey: () => stepKeyOf(infoSteps[infoStepIndex]),
        setId: () => state.setName,
        setSectionText(key, html) {
            csStepHtml.set(key, html);
            applyLanguage(lang);
        },
        setViewText(id, paragraphs) {
            if (paragraphs.length) VIEW_TEXT[id] = paragraphs;
            else delete VIEW_TEXT[id];
            renderViewInfo();
        },
    };

    applyLanguage(lang);

    // Ensure counter is correct even before opening (optional but nice)
    if (infoSteps.length && infoCounter) {
        infoCounter.textContent = `${infoStepIndex + 1}/${infoSteps.length}`;
    }

    const startupLater = startupWindows();
    // Not greeted by the story, which asks by itself: ask here.
    if (visits && consentBanner && visits.choice() === null && !infoWin.isOpen()) consentBanner.hidden = false;

    Promise.all([resolveFrameBase(), loadManifest()]).then(([base]) => {
        FRAME_BASE = base;
        USING_LOCAL = base === LOCAL_BASE;

        console.info(
            `[PF2027] frames: ${USING_LOCAL ? `local (${LOCAL_BASE}/)` : "remote (GCS)"}`
        );

        if (!SETS[DEFAULT_SET]) DEFAULT_SET = SET_ORDER[0];

        let start = DEFAULT_SET;
        if (linkedView !== null) {
            if (SET_ID_RE.test(linkedView) && Object.hasOwn(SETS, linkedView)) start = linkedView;
            else console.warn(`[PF2027] unknown ?view=${linkedView}, showing the default set`);
        }
        state.setName = start;
        renderLocationMenu();
        configureSet(start, { preservePos: false }); // strips an invalid ?view=
        startupLater.forEach((w) => w.open());
        // ?pf=2027&open=view: the story is the greeting, keep it on top.
        if (startupLater.length && infoWin.isActive()) infoWin.open();
    });
})();
