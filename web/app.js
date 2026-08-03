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
   ========================================================================== */

(() => {
    // -------------------------
    // CONFIG
    // -------------------------
    const GCS_BUCKET = "mandelbrot-set-by-michal-filipek";
    const REMOTE_BASE = `https://storage.googleapis.com/${GCS_BUCKET}/sets`;

    // web/frames is a symlink to ../output/sets, so locally generated frames are
    // reachable from a static server started inside web/.
    const LOCAL_BASE = "frames";

    // The live site — short-circuits the probe below so prod costs nothing.
    const PROD_HOST = "pf2026.databy.michal.filipek.online";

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
    const MAX_CACHE_ENTRIES = 90;

    const RETICLE_AUTOHIDE_MS = 2200;

    const SETS = {
        seahorse_valley: { label: "Seahorse", first: 0, last: 56 },
        tante_renate: { label: "Tante Renate", first: 0, last: 56 },
        deep: { label: "Deep", first: 0, last: 56 },
    };

    const SET_ORDER = ["seahorse_valley", "tante_renate", "deep"];

    const VARIANTS = [
        { key: "l_1280x720", w: 1280, h: 720, o: "landscape" },
        { key: "l_1920x1080", w: 1920, h: 1080, o: "landscape" },
        { key: "l_2560x1440", w: 2560, h: 1440, o: "landscape" },
        { key: "p_720x1280", w: 720, h: 1280, o: "portrait" },
        { key: "p_1080x1920", w: 1080, h: 1920, o: "portrait" },
    ];

    const DEFAULT_SET = "seahorse_valley";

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

    // Action menu
    const btnIn = document.getElementById("btn-in");
    const btnOut = document.getElementById("btn-out");
    const btnInfo = document.getElementById("btn-info");

    // Info panel
    const infoPanel = document.getElementById("info-panel");
    const infoBackdrop = document.getElementById("info-backdrop");
    const infoClose = document.getElementById("info-close");
    const infoContent = document.getElementById("info-content");

    // Bottom story nav
    const infoPrev = document.getElementById("info-prev");
    const infoNext = document.getElementById("info-next");
    // IMPORTANT: your HTML uses <span id="info-step">1/5</span>
    const infoCounter = document.getElementById("info-step");

    const reticle = document.getElementById("reticle");

    const menu = document.getElementById("location-menu");
    const menuItems = menu ? Array.from(menu.querySelectorAll(".loc-item")) : [];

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

    function tileBase(setName, variantKey) {
        return `${FRAME_BASE}/${setName}/${variantKey}`;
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

    function setMenuActive(setName) {
        if (!menuItems.length) return;
        menuItems.forEach((i) =>
            i.classList.toggle("active", i.getAttribute("data-set") === setName)
        );
    }

    function goToSetIndex(i) {
        const n = SET_ORDER.length;
        const idx = mod(i, n);
        const nextSet = SET_ORDER[idx];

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
            if (state.cache.size <= MAX_CACHE_ENTRIES) break;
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
                        `[PF2026] Missing local frame ${url} — falling back to GCS. ` +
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
            return loadedUrl;
        });

        state.cache.set(url, p);
        return p;
    }

    function urlForFrameIndex(frameIndexNumber) {
        return `${tileBase(state.setName, state.variantKey)}/${frameName(frameIndexNumber)}`;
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
            console.warn("[PF2026] Image load failed:", e);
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
        state.variantKey = variantKey;
        state.variant = VARIANTS.find((v) => v.key === variantKey) || null;

        resetCaches();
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

        const base = Math.floor(state.virtualPos);
        setSourcesForBase(base).finally(updateView);
    }

    function configureSet(setName, { preservePos = false } = {}) {
        state.setName = setName;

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

            updateView();
        });
    }

    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("orientationchange", onResize, { passive: true });

    // Location menu
    menuItems.forEach((item) => {
        item.addEventListener("click", () => {
            const setName = item.getAttribute("data-set");
            const idx = SET_ORDER.indexOf(setName);
            if (idx < 0) return;
            goToSetIndex(idx);
        });
    });

    // -------------------------
    // Info panel: step-by-step (matches YOUR HTML)
    // -------------------------
    const infoSteps = infoContent ? Array.from(infoContent.querySelectorAll(".info-step")) : [];

    let infoStepIndex = (() => {
        const idx = infoSteps.findIndex((s) => s.classList.contains("active"));
        return idx >= 0 ? idx : 0;
    })();

    function showInfoStep(i) {
        const n = infoSteps.length || 1;
        infoStepIndex = Math.max(0, Math.min(n - 1, i));

        infoSteps.forEach((el, idx) => el.classList.toggle("active", idx === infoStepIndex));

        // ✅ Counter update (this is what was broken)
        // Your HTML uses "1/5" without spaces
        if (infoCounter) infoCounter.textContent = `${infoStepIndex + 1}/${n}`;

        if (infoPrev) infoPrev.disabled = infoStepIndex === 0;

        if (infoNext) {
            // last → closes
            infoNext.setAttribute("aria-label", infoStepIndex === n - 1 ? "Close" : "Next");
        }

        if (infoContent) infoContent.scrollTop = 0;
    }

    function openInfo() {
        if (!infoPanel) return;
        infoPanel.classList.add("open");
        infoPanel.setAttribute("aria-hidden", "false");
        showInfoStep(infoStepIndex);
    }

    function closeInfo() {
        if (!infoPanel) return;
        infoPanel.classList.remove("open");
        infoPanel.setAttribute("aria-hidden", "true");
    }

    function toggleInfo() {
        if (!infoPanel) return;
        infoPanel.classList.contains("open") ? closeInfo() : openInfo();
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

    // Wire buttons
    if (btnInfo) {
        btnInfo.addEventListener("click", toggleInfo);
        btnInfo.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                toggleInfo();
            }
        });
    }

    if (infoPrev) infoPrev.addEventListener("click", prevInfoStep);
    if (infoNext) infoNext.addEventListener("click", nextInfoStep);

    if (infoBackdrop) infoBackdrop.addEventListener("click", closeInfo);
    if (infoClose) infoClose.addEventListener("click", closeInfo);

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

    // -------------------------
    // Inputs
    // -------------------------

    // Set switching (only when info closed)
    window.addEventListener("keydown", (e) => {
        if (infoPanel && infoPanel.classList.contains("open")) return;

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

    // Info navigation when open
    window.addEventListener("keydown", (e) => {
        // toggle any time
        if (e.key === "i" || e.key === "I") {
            e.preventDefault();
            toggleInfo();
            return;
        }

        if (!infoPanel || !infoPanel.classList.contains("open")) return;

        if (e.key === "Escape") {
            e.preventDefault();
            closeInfo();
            return;
        }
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
            if (infoPanel && infoPanel.classList.contains("open")) return;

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
        if (infoPanel && infoPanel.classList.contains("open")) return;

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
            if (infoPanel && infoPanel.classList.contains("open")) return;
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

        // Click = nudge
        button.addEventListener("click", () => {
            if (infoPanel && infoPanel.classList.contains("open")) return;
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
            if (infoPanel && infoPanel.classList.contains("open")) return;
            if (e.touches.length === 2) pinchStartDist = dist(e.touches[0], e.touches[1]);
        },
        { passive: true }
    );

    window.addEventListener(
        "touchmove",
        (e) => {
            if (infoPanel && infoPanel.classList.contains("open")) return;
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
                if (infoPanel && infoPanel.classList.contains("open")) return;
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

                if (infoPanel && infoPanel.classList.contains("open")) {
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
    // INIT
    // -------------------------
    setMenuActive(DEFAULT_SET);

    // Ensure counter is correct even before opening (optional but nice)
    if (infoSteps.length && infoCounter) {
        infoCounter.textContent = `${infoStepIndex + 1}/${infoSteps.length}`;
    }

    autoOpenInfoOnce();

    resolveFrameBase().then((base) => {
        FRAME_BASE = base;
        USING_LOCAL = base === LOCAL_BASE;

        console.info(
            `[PF2026] frames: ${USING_LOCAL ? `local (${LOCAL_BASE}/)` : "remote (GCS)"}`
        );

        configureSet(DEFAULT_SET, { preservePos: false });
    });
})();
