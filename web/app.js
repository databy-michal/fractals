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
    const GCS_BASE = `https://storage.googleapis.com/${GCS_BUCKET}/sets`;

    const FILE_PREFIX = "frame_";
    const FILE_DIGITS = 5;
    const FILE_EXT = ".webp";

    const STEPS_PER_OCTAVE = 1;
    const RATIO_PER_STEP = Math.pow(2, 1 / STEPS_PER_OCTAVE);

    // Preload window
    const WARM_AHEAD = 10;
    const WARM_BEHIND = 2;

    // Keep cache bounded (decoded images can eat memory fast)
    const MAX_CACHE_ENTRIES = 90;

    // Reticle behavior
    const RETICLE_AUTOHIDE_MS = 2200;

    // Sets (frame counts can differ per set later)
    const SETS = {
        seahorse_valley: { label: "Seahorse", first: 0, last: 56 },
        tante_renate: { label: "Tante Renate", first: 0, last: 56 },
        deep: { label: "Deep", first: 0, last: 56 },
    };

    // Fixed order for cycling (don’t rely on object order)
    const SET_ORDER = ["seahorse_valley", "tante_renate", "deep"];

    // Variants (folder names in GCS)
    const VARIANTS = [
        { key: "l_1280x720", w: 1280, h: 720, o: "landscape" },
        { key: "l_1920x1080", w: 1920, h: 1080, o: "landscape" },
        { key: "l_2560x1440", w: 2560, h: 1440, o: "landscape" },
        { key: "p_720x1280", w: 720, h: 1280, o: "portrait" },
        { key: "p_1080x1920", w: 1080, h: 1920, o: "portrait" },
    ];

    const DEFAULT_SET = "seahorse_valley";

    // 1x1 transparent pixel avoids broken “image icon”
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

    // Action menu buttons (your new UI)
    const btnIn = document.getElementById("btn-in");     // "+"
    const btnOut = document.getElementById("btn-out");   // "−"
    const btnInfo = document.getElementById("btn-info"); // "i"

    const infoPanel = document.getElementById("info-panel");
    const infoBackdrop = document.getElementById("info-backdrop");
    const infoClose = document.getElementById("info-close");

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

    // Stage sizing based on chosen variant aspect.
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

    // Choose best variant:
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
        return `${GCS_BASE}/${setName}/${variantKey}`;
    }

    // -------------------------
    // Reticle logic
    // -------------------------
    let reticleTimer = null;
    let reticleArmed = false;

    function showReticle() {
        if (!reticle) return;
        reticle.classList.add("visible");
        reticleArmed = true;

        if (reticleTimer) clearTimeout(reticleTimer);
        reticleTimer = setTimeout(() => {
            hideReticle();
        }, RETICLE_AUTOHIDE_MS);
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
    // Set switching helpers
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

    function preload(url) {
        if (state.cache.has(url)) return state.cache.get(url);

        const p = new Promise((resolve, reject) => {
            const im = new Image();
            im.decoding = "async";
            im.onload = async () => {
                if (im.decode) {
                    try {
                        await im.decode();
                    } catch (_) {}
                }
                state.ready.add(url);
                resolve(url);
            };
            im.onerror = () => reject(new Error("Failed to load " + url));
            im.src = url;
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
        return state.ready.has(urlForPlayPos(baseInt)) && state.ready.has(urlForPlayPos(baseInt + 1));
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
    // Core render loop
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

        // Don’t outrun network: clamp if target base isn't ready yet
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

        // HUD: subtle progress bar only
        const pos = base + f;
        const progress = len <= 1 ? 1 : pos / (len - 1);
        const clamped = Math.max(0, Math.min(1, progress));
        const pct = Math.round(clamped * 100);

        if (hudFill) hudFill.style.width = `${pct}%`;
        if (hudProgress) hudProgress.setAttribute("aria-valuenow", String(pct));

        if (hudProgress) {
            hudProgress.classList.toggle("buffering", !isReadyForBase(base));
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
        setSourcesForBase(base).finally(() => updateView());
    }

    function configureSet(setName, { preservePos = false } = {}) {
        state.setName = setName;

        // Show reticle when we reset to the start (load / set switch)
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

    // Resize/orientation: maybe switch variant
    let resizeRaf = null;
    function onResize() {
        if (resizeRaf) return;
        resizeRaf = requestAnimationFrame(() => {
            resizeRaf = null;

            if (!state.variantKey) return;

            const desired = chooseVariantKey();
            if (desired !== state.variantKey) {
                applyVariant(desired, { preservePos: true });
            } else if (state.variant) {
                applyStageLayout(state.variant);
            }

            updateView();
        });
    }

    window.addEventListener("resize", onResize, { passive: true });
    window.addEventListener("orientationchange", onResize, { passive: true });

    // -------------------------
    // Location menu (click -> switch set)
    // -------------------------
    menuItems.forEach((item) => {
        item.addEventListener("click", () => {
            const setName = item.getAttribute("data-set");
            const idx = SET_ORDER.indexOf(setName);
            if (idx < 0) return;
            goToSetIndex(idx);
        });
    });

    // -------------------------
    // Info panel: step-by-step story
    // -------------------------
    const infoSteps = Array.from(document.querySelectorAll("#info-content .info-step"));
    const infoPrev = document.getElementById("info-prev");
    const infoNext = document.getElementById("info-next");
    const infoCounter = document.getElementById("info-step-counter");

    let infoStepIndex = 0;

    function showInfoStep(i) {
        const n = infoSteps.length || 1;
        infoStepIndex = Math.max(0, Math.min(n - 1, i));

        infoSteps.forEach((el, idx) => el.classList.toggle("active", idx === infoStepIndex));

        if (infoCounter) infoCounter.textContent = `${infoStepIndex + 1} / ${n}`;
        if (infoPrev) infoPrev.disabled = infoStepIndex === 0;

        if (infoNext) {
            infoNext.setAttribute("aria-label", infoStepIndex === n - 1 ? "Zavřít" : "Další");
        }

        const content = document.getElementById("info-content");
        if (content) content.scrollTop = 0;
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
        if (infoPanel.classList.contains("open")) closeInfo();
        else openInfo();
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

    // Auto-open info once per tab session (initial load only)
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

    // Action menu: "i"
    if (btnInfo) {
        btnInfo.addEventListener("click", toggleInfo);
        btnInfo.addEventListener("keydown", (e) => {
            if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                toggleInfo();
            }
        });
    }

    // Bottom story nav buttons
    if (infoPrev) infoPrev.addEventListener("click", prevInfoStep);
    if (infoNext) infoNext.addEventListener("click", nextInfoStep);

    // Backdrop/close
    if (infoBackdrop) infoBackdrop.addEventListener("click", closeInfo);
    if (infoClose) infoClose.addEventListener("click", closeInfo);

    // -------------------------
    // Inputs
    // -------------------------

    // ArrowLeft/ArrowRight switches sets (desktop / keyboard) — only when info is CLOSED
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

    // Info open: ArrowLeft/ArrowRight navigates story steps
    window.addEventListener("keydown", (e) => {
        if (!infoPanel || !infoPanel.classList.contains("open")) {
            if (e.key === "i" || e.key === "I") toggleInfo();
            return;
        }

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
        if (e.key === "i" || e.key === "I") {
            e.preventDefault();
            toggleInfo();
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

    // Up/Down hold zoom (keyboard)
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

        // Optional: keyboard + / - zoom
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

        // Mouse
        button.addEventListener("mousedown", start);
        window.addEventListener("mouseup", stop);

        // Touch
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

        // Click = small nudge (nice on mobile)
        button.addEventListener("click", () => {
            if (infoPanel && infoPanel.classList.contains("open")) return;
            onUserZoomIntent();
            state.virtualPos += dir * 0.35;
            updateView();
        });
    }

    bindHold(btnIn, +1);
    bindHold(btnOut, -1);

    // Pinch zoom (mobile)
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

                // pinch out (ratio > 1, dz > 0) => zoom in
                state.virtualPos += dz;

                pinchStartDist = d;
                updateView();
            }
        },
        { passive: true }
    );

    window.addEventListener(
        "touchend",
        () => {
            pinchStartDist = null;
        },
        { passive: true }
    );
    window.addEventListener(
        "touchcancel",
        () => {
            pinchStartDist = null;
        },
        { passive: true }
    );

    // Swipe left/right to switch sets (portrait only, single finger)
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

        stage.addEventListener(
            "touchcancel",
            () => {
                swipeStartX = swipeStartY = null;
            },
            { passive: true }
        );
    }

    // -------------------------
    // INIT
    // -------------------------
    setMenuActive(DEFAULT_SET);
    configureSet(DEFAULT_SET, { preservePos: false });

    // Open info panel once on initial load (not on set switches)
    autoOpenInfoOnce();
})();
