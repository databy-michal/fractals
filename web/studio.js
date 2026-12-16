/* ==========================================================================
   PF 2027 — studio.js
   UI of the generator window (#gen-*). Talks to the LOCAL studio server
   (studio/server.js, 127.0.0.1:8787) with the user's Firebase ID token;
   the server re-verifies it and the `advanced` claim.

   Flow: enter a center → render (start with the 1280×720 preview) →
   render the remaining variants → name it → publish (upload + manifest).

   Above the jobs: the batch that re-renders the deep frames of sets already
   in the menu (/api/regen) — all or one by one, then upload.

   Job cards are built once and then *updated* on every poll, so typing in
   a card's name field survives the 1.5 s refresh.

   Depends on app.js (window.PF_APP: t, genWindow; "pf-lang" event) and
   auth.js (window.PF_AUTH; "pf-auth" event). Both may load later.
   ========================================================================== */
(() => {
    "use strict";

    const API = "http://127.0.0.1:8787/api";
    const POLL_MS = 1500;
    const VARIANTS = ["l_1280x720", "l_1920x1080", "l_2560x1440", "p_720x1280", "p_1080x1920"];
    const PREVIEW_VARIANT = "l_1280x720";
    const DECIMAL_RE = /^-?\d+(\.\d+)?$/;
    // Previews are read straight from the dev server: web/frames → output/sets.
    const SETS_ROOT = "frames";
    const FRAMES = `${SETS_ROOT}/_studio`;

    const root = document.getElementById("studio");
    if (!root) return;

    const t = (key) => (window.PF_APP ? window.PF_APP.t("ui", key) : key);

    // -------------------------
    // Markup (static parts) — strings filled by applyStrings()
    // -------------------------
    root.innerHTML = `
        <p class="studio-status" hidden></p>
        <form class="studio-form" novalidate>
            <div class="studio-row">
                <label><span data-s="studioCx"></span>
                    <input name="cx" inputmode="decimal" autocomplete="off" spellcheck="false"
                           placeholder="-0.7746806106269039"></label>
                <label><span data-s="studioCy"></span>
                    <input name="cy" inputmode="decimal" autocomplete="off" spellcheck="false"
                           placeholder="-0.1374168856037867"></label>
            </div>
            <fieldset class="studio-variants">
                <legend data-s="studioVariants"></legend>
                ${VARIANTS.map((v) => `
                    <label class="studio-check"><input type="checkbox" name="variant" value="${v}"
                        ${v === PREVIEW_VARIANT ? "checked" : ""}><span>${v.slice(2).replace("x", "×")}</span></label>`).join("")}
            </fieldset>
            <p class="studio-hint muted" data-s="studioPreviewHint"></p>
            <p class="studio-error" hidden></p>
            <button type="submit" class="studio-btn studio-primary" data-s="studioGenerate"></button>
        </form>
        <section class="studio-regen" hidden>
            <h3 data-s="regenTitle"></h3>
            <p class="studio-hint muted"></p>
            <img class="studio-thumb" alt="" decoding="async" hidden>
            <div class="studio-now" hidden>
                <div class="studio-now-head"><span></span><span class="studio-now-stat"></span></div>
                <span class="studio-bar"><span class="studio-bar-fill"></span></span>
            </div>
            <ul class="studio-progress studio-regen-list"></ul>
            <p class="studio-error" hidden></p>
            <div class="studio-actions">
                <button type="button" class="studio-btn studio-primary" data-regen="render"></button>
                <button type="button" class="studio-btn" data-regen="cancel"></button>
                <button type="button" class="studio-btn studio-primary" data-regen="publish"></button>
            </div>
        </section>
        <h3 data-s="studioJobs"></h3>
        <p class="studio-empty muted" data-s="studioNoJobs"></p>
        <div class="studio-jobs"></div>`;

    const statusEl = root.querySelector(".studio-status");
    const form = root.querySelector(".studio-form");
    const formError = root.querySelector(".studio-error");
    const jobsEl = root.querySelector(".studio-jobs");
    const emptyEl = root.querySelector(".studio-empty");
    const regenEl = root.querySelector(".studio-regen");
    let regenData = null; // last /api/regen response
    const cards = new Map(); // job id → { el, parts… }

    function applyStrings() {
        root.querySelectorAll("[data-s]").forEach((el) => (el.textContent = t(el.dataset.s)));
        cards.forEach((c) => c.applyStrings());
        if (regenData) renderRegen(regenData);
    }

    // -------------------------
    // API
    // -------------------------
    async function api(method, pathname, body) {
        const auth = window.PF_AUTH;
        const token = auth && auth.getIdToken ? await auth.getIdToken() : null;
        const res = await fetch(`${API}${pathname}`, {
            method,
            headers: {
                ...(token ? { Authorization: `Bearer ${token}` } : {}),
                ...(body ? { "Content-Type": "application/json" } : {}),
            },
            body: body ? JSON.stringify(body) : undefined,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
        return data;
    }

    function showStatus(key) {
        statusEl.hidden = !key;
        if (key) statusEl.textContent = t(key);
    }

    // -------------------------
    // Polling — only while the window is open and the user is approved
    // -------------------------
    let timer = null;
    let inFlight = false;

    function approved() {
        const a = window.PF_AUTH;
        return !!(a && a.available && a.user && a.advanced);
    }

    function windowOpen() {
        const w = window.PF_APP && window.PF_APP.genWindow;
        return !!(w && w.isOpen());
    }

    async function refresh() {
        if (inFlight || !approved()) return;
        inFlight = true;
        try {
            const { jobs } = await api("GET", "/jobs");
            showStatus(null);
            renderJobs(jobs);
            // Separate: it needs the manifest (network), the jobs don't.
            await api("GET", "/regen").then(renderRegen, (e) => {
                if (!e.status) throw e;
                regenEl.hidden = false;
                regenError(`${t("regenUnavailable")} ${e.message}`);
            });
        } catch (e) {
            showStatus(e.status === 401 || e.status === 403 ? "studioAuth" : "studioOffline");
        } finally {
            inFlight = false;
        }
    }

    function syncPolling() {
        const on = approved() && windowOpen();
        if (on && !timer) {
            refresh();
            timer = setInterval(refresh, POLL_MS);
        } else if (!on && timer) {
            clearInterval(timer);
            timer = null;
        }
    }

    // The window controller has no open/close event: watch its panel class.
    const panel = document.getElementById("gen-panel");
    if (panel) new MutationObserver(syncPolling).observe(panel, { attributes: true, attributeFilter: ["class"] });
    window.addEventListener("pf-auth", syncPolling);
    window.addEventListener("pf-lang", applyStrings);

    // -------------------------
    // New job
    // -------------------------
    form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const cx = form.cx.value.trim();
        const cy = form.cy.value.trim();
        const variants = [...form.querySelectorAll('input[name="variant"]:checked')].map((i) => i.value);
        const fail = (msg) => {
            formError.hidden = false;
            formError.textContent = msg;
        };
        formError.hidden = true;
        if (!DECIMAL_RE.test(cx) || !DECIMAL_RE.test(cy)) return fail(t("studioInvalidCenter"));
        if (!variants.length) return fail(t("studioNoVariant"));

        const submit = form.querySelector('button[type="submit"]');
        submit.disabled = true;
        try {
            await api("POST", "/jobs", { cx, cy, variants });
            refresh();
        } catch (err) {
            fail(err.status ? err.message : t("studioOffline"));
        } finally {
            submit.disabled = false;
        }
    });

    // -------------------------
    // Job cards
    // -------------------------
    function el(tag, cls, text) {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text != null) n.textContent = text;
        return n;
    }

    function frameUrl(id, variant, index) {
        return `${FRAMES}/${id}/${variant}/frame_${String(index).padStart(5, "0")}.webp`;
    }

    // Last finished frame of the preview variant (or whichever has frames).
    function previewSrc(job) {
        if (job.lastFrame) return frameUrl(job.id, job.lastFrame.variant, job.lastFrame.index);
        const v = [PREVIEW_VARIANT, ...VARIANTS].find((k) => job.variants[k].done > 0);
        if (!v) return null;
        // Frames 0..45 render in order; past them, show the deepest main one.
        return frameUrl(job.id, v, Math.min(job.variants[v].done - 1, 45));
    }

    function fmtDuration(ms) {
        const s = Math.max(1, Math.round(ms / 1000));
        if (s < 60) return `${s} s`;
        const m = Math.round(s / 60);
        if (m < 60) return `${m} min`;
        return `${Math.floor(m / 60)} h ${m % 60} min`;
    }

    // "Snímek 41 · 1920×1080 ……… 63 % · zbývá ~4 min" + its bar, for the frame
    // in progress of a job or of the re-render batch.
    function updateNow({ box, label, stat, fill }, f, prefix = "") {
        box.hidden = !f;
        if (!f) return;
        const pct = f.total ? f.rows / f.total : 0;
        label.textContent = `${prefix}${t("studioFrame")} ${f.index} · ${f.variant.slice(2).replace("x", "×")}`;
        // Rows finish out of order and unevenly, so this is a rough guess.
        const eta = f.rows > 0 && f.rows < f.total
            ? ` · ${t("studioEta").replace("{t}", fmtDuration((f.elapsedMs * (f.total - f.rows)) / f.rows))}`
            : "";
        stat.textContent = `${Math.floor(pct * 100)} %${eta}`;
        fill.style.width = `${(pct * 100).toFixed(1)}%`;
    }

    // -------------------------
    // Re-rendering the deep frames of published sets
    // -------------------------
    const regenRows = new Map(); // set id → { li, name, fill, count, go }
    const regenNow = {
        box: regenEl.querySelector(".studio-now"),
        label: regenEl.querySelector(".studio-now-head span"),
        stat: regenEl.querySelector(".studio-now-stat"),
        fill: regenEl.querySelector(".studio-bar-fill"),
    };
    const regenList = regenEl.querySelector(".studio-regen-list");
    const regenThumb = regenEl.querySelector(".studio-thumb");
    const regenErr = regenEl.querySelector(".studio-error");
    const regenBtn = (a) => regenEl.querySelector(`.studio-actions [data-regen="${a}"]`);

    function regenError(msg) {
        regenErr.hidden = !msg;
        regenErr.textContent = msg || "";
    }

    // What each action would apply to right now.
    const regenPick = {
        render: (s) => !s.fixed && !s.complete && !s.busy && !s.publishing,
        cancel: (s) => s.busy,
        publish: (s) => !s.fixed && s.complete && !s.busy && !s.publishing,
    };

    async function regenAct(action, ids) {
        try {
            await api("POST", `/regen/${action}`, { sets: ids });
        } catch (e) {
            regenError(e.message);
            return;
        }
        refresh();
    }
    regenEl.addEventListener("click", (e) => {
        const action = e.target.dataset && e.target.dataset.regen;
        if (!action || !regenData) return;
        const id = e.target.dataset.set;
        regenAct(action, id ? [id] : regenData.sets.filter(regenPick[action]).map((s) => s.id));
    });

    function regenRow(id) {
        const li = el("li");
        const name = el("span", "studio-v");
        const bar = el("span", "studio-bar");
        const fill = el("span", "studio-bar-fill");
        bar.append(fill);
        const count = el("span", "studio-count");
        const go = el("button", "studio-row-btn");
        go.type = "button";
        go.dataset.set = id;
        li.append(name, bar, count, go);
        regenList.append(li);
        return { li, name, fill, count, go };
    }

    function renderRegen(data) {
        regenData = data;
        const sets = data.sets;
        regenEl.hidden = !sets.length;
        regenEl.querySelector(".studio-hint").textContent =
            t("regenHint").replace("{range}", `${data.from}–${data.to}`);

        sets.forEach((s) => {
            if (!regenRows.has(s.id)) regenRows.set(s.id, regenRow(s.id));
            const r = regenRows.get(s.id);
            const vs = Object.values(s.variants);
            const done = vs.reduce((a, v) => a + v.done, 0);
            const total = vs.reduce((a, v) => a + v.total, 0);
            const running = vs.some((v) => v.state === "running");
            r.name.textContent = s.label;
            r.fill.style.width = s.fixed ? "100%" : `${Math.round((100 * done) / total)}%`;
            r.count.textContent = s.fixed ? t("statePublished")
                : s.publishing ? t("statePublishing")
                : s.busy && !running ? t("stateQueued")
                : s.complete ? t("stateDone") : `${done}/${total}`;
            r.li.dataset.state = running ? "running" : s.busy ? "queued" : s.complete || s.fixed ? "done" : done ? "partial" : "none";
            const action = s.busy ? "cancel" : "render";
            const can = regenPick[action](s);
            r.go.style.visibility = can ? "" : "hidden";
            r.go.disabled = !can;
            r.go.dataset.regen = action;
            r.go.dataset.action = s.busy ? "pause" : "render";
            r.go.textContent = s.busy ? "⏸" : "▶";
            r.go.title = `${t(s.busy ? "regenStopOne" : "regenOne")} ${s.label}`;
            r.go.setAttribute("aria-label", r.go.title);
        });
        regenRows.forEach((r, id) => {
            if (sets.some((s) => s.id === id)) return;
            r.li.remove();
            regenRows.delete(id);
        });

        const active = sets.find((s) => s.frame || s.lastFrame);
        updateNow(regenNow, active && active.frame, active ? `${active.label} · ` : "");
        const last = active && active.lastFrame;
        regenThumb.hidden = !last;
        if (last) {
            const src = `${SETS_ROOT}/${active.id}/${active.dir}/${last.variant}/frame_${String(last.index).padStart(5, "0")}.webp`;
            if (regenThumb.getAttribute("src") !== src) regenThumb.src = src;
        }

        [["render", "regenAll"], ["cancel", "studioStop"], ["publish", "regenPublish"]].forEach(([a, key]) => {
            const n = sets.filter(regenPick[a]).length;
            regenBtn(a).hidden = !n;
            regenBtn(a).textContent = a === "cancel" ? t(key) : `${t(key)} (${n})`;
        });
        regenError(sets.filter((s) => s.error).map((s) => `${s.label}: ${s.error}`).join(" · "));
    }

    function createCard(id) {
        const card = el("article", "studio-job");
        const head = el("header", "studio-job-head");
        const center = el("code", "studio-center");
        const badge = el("span", "studio-badge");
        head.append(center, badge);

        const thumb = el("img", "studio-thumb");
        thumb.alt = "";
        thumb.decoding = "async";

        // The frame in progress (under the thumbnail of the last finished one).
        const now = el("div", "studio-now");
        const nowHead = el("div", "studio-now-head");
        const nowLabel = el("span");
        const nowStat = el("span", "studio-now-stat");
        nowHead.append(nowLabel, nowStat);
        const nowBar = el("span", "studio-bar");
        const nowFill = el("span", "studio-bar-fill");
        nowBar.append(nowFill);
        now.append(nowHead, nowBar);

        const list = el("ul", "studio-progress");
        const rows = {};
        VARIANTS.forEach((v) => {
            const li = el("li");
            const name = el("span", "studio-v", v.slice(2).replace("x", "×"));
            const bar = el("span", "studio-bar");
            const fill = el("span", "studio-bar-fill");
            bar.append(fill);
            const count = el("span", "studio-count");
            // Queue just this variant (e.g. the one left half-done) instead of all.
            const go = el("button", "studio-row-btn", "▶");
            go.type = "button";
            // ▶ queues it; on a running/queued variant it turns into ⏸ (pause /
            // take out of the queue).
            go.addEventListener("click", () => {
                const st = job && job.variants[v].state;
                const pause = st === "running" || st === "queued";
                act(() => pause
                    ? api("POST", `/jobs/${id}/variants/${v}/pause`)
                    : api("POST", `/jobs/${id}/render`, { variants: [v] }));
            });
            li.append(name, bar, count, go);
            list.append(li);
            rows[v] = { li, fill, count, go };
        });

        const error = el("p", "studio-error");
        const actions = el("div", "studio-actions");
        const btnStop = el("button", "studio-btn");
        const btnRest = el("button", "studio-btn");
        const btnDel = el("button", "studio-btn studio-danger");
        [btnStop, btnRest, btnDel].forEach((b) => (b.type = "button"));
        actions.append(btnStop, btnRest, btnDel);

        const pub = el("form", "studio-publish");
        pub.noValidate = true;
        const nameInput = el("input");
        nameInput.name = "label";
        nameInput.maxLength = 40;
        nameInput.autocomplete = "off";
        const btnPub = el("button", "studio-btn studio-primary");
        btnPub.type = "submit";
        pub.append(nameInput, btnPub);

        const pubStatus = el("p", "studio-pubstatus muted");
        const published = el("p", "studio-published");

        card.append(head, thumb, now, list, error, actions, pub, pubStatus, published);

        let job = null;
        let confirmDelete = false;

        const act = async (fn) => {
            try {
                await fn();
            } catch (e) {
                error.hidden = false;
                error.textContent = e.message;
            }
            refresh();
        };
        btnStop.addEventListener("click", () => act(() => api("POST", `/jobs/${id}/cancel`)));
        btnRest.addEventListener("click", () =>
            act(() => api("POST", `/jobs/${id}/render`, {
                variants: VARIANTS.filter((v) => job.variants[v].done < job.variants[v].total),
            }))
        );
        // Two-step delete instead of confirm(): no blocking browser dialog.
        btnDel.addEventListener("click", () => {
            if (!confirmDelete) {
                confirmDelete = true;
                btnDel.textContent = t("studioDeleteConfirm");
                setTimeout(() => {
                    confirmDelete = false;
                    btnDel.textContent = t("studioDelete");
                }, 3000);
                return;
            }
            act(() => api("DELETE", `/jobs/${id}`));
        });
        pub.addEventListener("submit", (e) => {
            e.preventDefault();
            const label = nameInput.value.trim();
            if (!label) {
                nameInput.focus();
                return;
            }
            act(() => api("POST", `/jobs/${id}/publish`, { label }));
        });

        function applyStrings() {
            btnStop.textContent = t("studioStop");
            btnRest.textContent = t("studioRenderRest");
            btnDel.textContent = t(confirmDelete ? "studioDeleteConfirm" : "studioDelete");

            btnPub.textContent = t("studioPublish");
            nameInput.placeholder = t("studioName");
            if (job) update(job);
        }

        function update(j) {
            job = j;
            center.textContent = `${j.cx}, ${j.cy}`;

            const running = VARIANTS.some((v) => j.variants[v].state === "running");
            const stateKey = j.published ? "statePublished" : j.publishing ? "statePublishing"
                : running ? "stateRunning" : j.busy ? "stateQueued" : j.complete ? "stateDone" : "statePartial";
            badge.textContent = t(stateKey);
            badge.dataset.state = stateKey;

            const src = previewSrc(j);
            thumb.hidden = !src;
            if (src && thumb.getAttribute("src") !== src) thumb.src = src;

            updateNow({ box: now, label: nowLabel, stat: nowStat, fill: nowFill }, j.frame);

            VARIANTS.forEach((v) => {
                const s = j.variants[v];
                rows[v].fill.style.width = `${Math.round((100 * s.done) / s.total)}%`;
                rows[v].count.textContent = s.state === "queued" ? t("stateQueued") : `${s.done}/${s.total}`;
                rows[v].li.dataset.state = s.state;
                // Visibility (not display) keeps the row grid aligned.
                const go = rows[v].go;
                const canQueue = (s.state === "none" || s.state === "partial") && !j.publishing && !j.published;
                const canPause = s.state === "running" || s.state === "queued";
                go.style.visibility = canQueue || canPause ? "" : "hidden";
                go.disabled = !(canQueue || canPause);
                go.textContent = canPause ? "⏸" : "▶";
                go.dataset.action = canPause ? "pause" : "render";
                const label = `${t(s.state === "running" ? "studioPauseOne"
                    : s.state === "queued" ? "studioDequeueOne" : "studioRenderOne")} ${v.slice(2).replace("x", "×")}`;
                go.title = label;
                go.setAttribute("aria-label", label);
            });

            error.hidden = !j.error;
            if (j.error) error.textContent = j.error;

            const idle = !j.busy && !j.publishing;
            btnStop.hidden = !j.busy;
            btnRest.hidden = !idle || j.complete || !!j.published;
            btnDel.hidden = !idle || !!j.published;
            pub.hidden = !idle || !j.complete || !!j.published;

            pubStatus.hidden = !j.publishing;
            if (j.publishing) {
                const step = j.publishing.variant ? ` ${j.publishing.variant}` : "";
                pubStatus.textContent = `${t("studioPublishing")}${step}`;
            }

            published.hidden = !j.published;
            if (j.published) {
                published.replaceChildren(
                    `${t("studioPublished")} `,
                    el("strong", null, j.published.label),
                    ` (${j.published.id}) · `
                );
                const reload = el("button", "link-inline", t("studioReload"));
                reload.type = "button";
                reload.addEventListener("click", () => location.reload());
                published.append(reload);
            }
        }

        return { el: card, update, applyStrings };
    }

    function renderJobs(jobs) {
        emptyEl.hidden = jobs.length > 0;
        const seen = new Set();
        jobs.forEach((j, i) => {
            seen.add(j.id);
            let c = cards.get(j.id);
            if (!c) {
                c = createCard(j.id);
                cards.set(j.id, c);
                c.applyStrings();
            }
            c.update(j);
            // Keep server order (newest first) without re-inserting stable nodes.
            if (jobsEl.children[i] !== c.el) jobsEl.insertBefore(c.el, jobsEl.children[i] || null);
        });
        cards.forEach((c, id) => {
            if (!seen.has(id)) {
                c.el.remove();
                cards.delete(id);
            }
        });
    }

    applyStrings();
    syncPolling();
})();
