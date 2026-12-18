/* ==========================================================================
   PF 2027 — editor.js
   Minimal in-place text editor for the approved user, local only: a pencil in
   the title bar of the story, About and view windows makes the text on screen
   editable; saving writes it to the source files through the studio server
   (/api/texts, studio/texts.js). Czech only — it edits the source language.

   The text is always loaded from disk, never taken from the page: the page's
   copy carries rendered KaTeX and typographic no-break spaces.

   What can be edited is split into regions:
     rich — whole paragraphs, Enter makes a new one (story prose, notes on a
            view, the paragraphs of an About item)
     line — a single line or label (headings, signpost cards, item names)
   Everything else (portrait, icons, buttons' wiring) is left alone, and the
   server refuses a save that changes it. serialise() of an untouched text must
   return exactly what was loaded — both "is it dirty" and small git diffs
   depend on it.

   Depends on app.js (window.PF_APP; "pf-lang") and auth.js (window.PF_AUTH;
   "pf-auth"). app.js asks PF_EDITOR.tryLeave() before anything that would
   replace the text being edited (closing, paging, switching set or language).
   ========================================================================== */
(() => {
    "use strict";

    const API = "http://127.0.0.1:8787/api";
    const WINDOWS = ["info", "about", "view"];

    const t = (key) => window.PF_APP.t("ui", key);
    const el = (id) => document.getElementById(id);

    let studioUp = false;
    let starting = false;
    let session = null; // { name, key, rev, original, root, bar, busy, abort }

    const pencils = new Map(WINDOWS.map((name) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "win-edit";
        b.hidden = true;
        b.textContent = "✎";
        b.addEventListener("click", () => start(name));
        el(`${name}-card`).querySelector(".win-controls").prepend(b);
        return [name, b];
    }));

    // -------------------------
    // Availability
    // -------------------------
    function approved() {
        const a = window.PF_AUTH;
        return !!(a && a.available && a.user && a.advanced);
    }

    function syncPencils() {
        const on = approved() && studioUp && window.PF_APP.lang() === "cs";
        pencils.forEach((b, name) => {
            b.hidden = !on || !!(session && session.name === name);
            b.title = t("editText");
            b.setAttribute("aria-label", b.title);
        });
    }

    async function probe() {
        if (approved()) {
            studioUp = await fetch(`${API}/health`).then((r) => r.ok, () => false);
        }
        syncPencils();
    }

    async function api(method, key, body) {
        const token = await window.PF_AUTH.getIdToken();
        const res = await fetch(`${API}/texts/${key}`, {
            method,
            headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
            body: body ? JSON.stringify(body) : undefined,
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { status: res.status });
        return data;
    }

    function explain(e) {
        if (e.status === 409) return t("editConflict");
        if (e.status === 401) return t("studioAuth");
        if (!e.status) return t("editOffline");
        return `${t("editFailed")} ${e.message}`;
    }

    // -------------------------
    // Text → editable DOM
    // -------------------------
    function region(node, kind) {
        node.dataset.editRegion = kind;
        node.contentEditable = "true";
        node.spellcheck = true;
    }

    function currentKey(name) {
        if (name === "info") return window.PF_APP.stepKey();
        return name === "about" ? "about-window" : `view:${window.PF_APP.setId()}`;
    }

    function mount(name, key, data) {
        if (name === "view") {
            const root = el("view-body");
            root.querySelectorAll(".view-text").forEach((p) => p.remove());
            const box = document.createElement("div");
            (data.paragraphs.length ? data.paragraphs : ["<br>"]).forEach((html) => {
                const p = document.createElement("p");
                p.innerHTML = html;
                box.append(p);
            });
            region(box, "rich");
            root.append(box);
            return { root, swaps: [] };
        }

        const root = document.querySelector(`[data-i18n="${key}"]`);
        root.innerHTML = data.html;
        const swaps = [];
        if (key === "step-next") {
            // Text can't be edited comfortably inside a <button> (Space clicks).
            root.querySelectorAll("button").forEach((b) => {
                const div = document.createElement("div");
                div.className = b.className;
                div.dataset.editSwap = "";
                div.append(...b.childNodes);
                b.replaceWith(div);
                swaps.push(b);
            });
            root.querySelectorAll("h3, .next-title, .next-text, .next-close").forEach((n) => region(n, "line"));
        } else if (key === "about-window") {
            root.querySelectorAll("h3, .motto, .about-item").forEach((n) => region(n, "line"));
            root.querySelectorAll(".about-list li").forEach((li) => {
                const ps = li.querySelectorAll(":scope > p");
                if (!ps.length) return;
                const range = document.createRange();
                range.setStartBefore(ps[0]);
                range.setEndAfter(ps[ps.length - 1]);
                const box = document.createElement("div");
                box.dataset.editWrap = "";
                range.surroundContents(box);
                region(box, "rich");
            });
        } else {
            region(root, "rich");
        }
        return { root, swaps };
    }

    // -------------------------
    // Editable DOM → text
    // -------------------------
    const INLINE = new Set(["STRONG", "EM", "U", "A", "KBD", "CODE", "SUB", "SUP", "BR"]);
    const BLOCK = new Set(["H2", "H3", "P", "UL", "OL", "LI", "BLOCKQUOTE"]);
    const RENAME = { B: "strong", I: "em", DIV: "p" };
    const CLASSES = new Set(["muted", "tip", "desktop-only", "mobile-only", "about-item"]);

    function rename(node, tag) {
        const next = document.createElement(tag);
        next.append(...node.childNodes);
        node.replaceWith(next);
        return next;
    }

    // Drop whatever the browser or a paste brought in beyond plain markup.
    function cleanAttributes(node) {
        for (const { name } of [...node.attributes]) {
            const keep = name === "class" || (node.tagName === "A" && ["href", "target", "rel"].includes(name));
            if (!keep) node.removeAttribute(name);
        }
        if (node.hasAttribute("class") && ![...node.classList].every((c) => CLASSES.has(c))) {
            node.removeAttribute("class");
        }
        if (node.tagName === "A" && /^https?:/i.test(node.getAttribute("href") || "")) {
            node.setAttribute("target", "_blank");
            node.setAttribute("rel", "noopener");
        }
    }

    function cleanChildren(parent, blocks) {
        for (let node of [...parent.childNodes]) {
            if (node.nodeType === Node.TEXT_NODE) {
                // The browser types no-break spaces; the page adds its own
                // (applyCzechTypography). Keep only those inside numbers.
                node.nodeValue = node.nodeValue.replace(/(\d) (?=\d)| /g, (m, d) => (d ? m : " "));
                continue;
            }
            if (node.nodeType !== Node.ELEMENT_NODE) continue;
            if (RENAME[node.tagName]) node = rename(node, RENAME[node.tagName]);
            cleanChildren(node, blocks);
            const isBlock = BLOCK.has(node.tagName);
            const nested = node.tagName === "P" && node.querySelector("p, h2, h3, ul, ol, blockquote");
            if (!(INLINE.has(node.tagName) || (blocks && isBlock)) || nested) {
                node.replaceWith(...node.childNodes);
                continue;
            }
            cleanAttributes(node);
            if (isBlock) {
                // The <br> that keeps an empty or just-split line open.
                if (node.lastChild && node.lastChild.nodeName === "BR") node.lastChild.remove();
                const last = node.lastChild;
                if (last && last.nodeType === Node.TEXT_NODE) last.nodeValue = last.nodeValue.replace(/(\S) +$/, "$1");
            }
            if (node.tagName !== "BR" && !node.textContent.trim()) node.remove();
        }
        parent.normalize();
    }

    // Loose text → paragraphs, and every new block on its own line.
    function tidyBlocks(box, indent) {
        let p = null;
        for (const node of [...box.childNodes]) {
            const loose = node.nodeType === Node.TEXT_NODE ? node.nodeValue.trim() !== "" : INLINE.has(node.nodeName);
            if (loose || (p && node.nodeType === Node.TEXT_NODE)) {
                if (!p) {
                    p = document.createElement("p");
                    node.before(p);
                }
                p.append(node);
            } else p = null;
        }
        for (const node of [...box.children]) {
            if (node.previousElementSibling && node.previousSibling === node.previousElementSibling) {
                node.before(`\n${indent}`);
            }
        }
        // A removed block leaves its line break behind.
        box.normalize();
        for (const node of [...box.childNodes]) {
            if (node.nodeType === Node.TEXT_NODE) node.nodeValue = node.nodeValue.replace(/^(?:[ \t]*\n){3,}/, "\n\n");
        }
    }

    const lastLine = (s) => (/\n([ \t]*)[^\n]*$/.exec(s) || ["", ""])[1];

    function serialise(s) {
        const copy = s.root.cloneNode(true);
        const rich = [...(copy.matches("[data-edit-region=rich]") ? [copy] : []),
            ...copy.querySelectorAll("[data-edit-region=rich]")];
        copy.querySelectorAll("[data-edit-region=line]").forEach((n) => {
            // Deleting everything leaves a bare <br>.
            n.querySelectorAll("br").forEach((br) => br.replaceWith(" "));
            cleanChildren(n, false);
            ["contenteditable", "spellcheck", "data-edit-region"].forEach((a) => n.removeAttribute(a));
        });
        for (const box of rich) {
            cleanChildren(box, true);
            const before = box === copy ? /^\s*/.exec(s.original)[0] : (box.previousSibling && box.previousSibling.nodeValue) || "";
            tidyBlocks(box, lastLine(before));
        }

        if (s.name === "view") {
            const list = [];
            rich[0].querySelectorAll("p, h2, h3, li, blockquote").forEach((n) => list.push(n.innerHTML.trim()));
            return JSON.stringify(list);
        }

        copy.querySelectorAll("[data-edit-wrap]").forEach((n) => n.replaceWith(...n.childNodes));
        copy.querySelectorAll("[data-edit-swap]").forEach((n, i) => {
            const b = s.swaps[i].cloneNode(false);
            b.append(...n.childNodes);
            n.replaceWith(b);
        });
        // Our texts have no inline styles; the browser may leave some behind.
        copy.querySelectorAll("[style]").forEach((n) => n.removeAttribute("style"));
        // widgets.js shows this item when the layout is custom.
        copy.querySelectorAll(".about-reset").forEach((n) => n.setAttribute("hidden", ""));

        let html = copy.innerHTML.replace(/<[a-z][^<>]*>/g, (tag) => tag.replace(/ ([\w-]+)=""/g, " $1"));
        if (copy.matches("[data-edit-region=rich]")) {
            html = /^\s*/.exec(s.original)[0] + html.trim() + /\s*$/.exec(s.original)[0];
        }
        return html;
    }

    const isDirty = () => !!session && serialise(session) !== session.original;

    // -------------------------
    // Toolbar
    // -------------------------
    function buildBar() {
        const bar = document.createElement("div");
        bar.className = "edit-bar";
        bar.innerHTML = `
            <div class="edit-row" role="toolbar">
                <button type="button" data-cmd="bold"><strong>B</strong></button>
                <button type="button" data-cmd="italic"><em>I</em></button>
                <button type="button" data-cmd="link"><span aria-hidden="true">🔗︎</span></button>
                <span class="edit-gap"></span>
                <button type="button" class="edit-text" data-cmd="cancel"></button>
                <button type="button" class="edit-text edit-primary" data-cmd="save"></button>
            </div>
            <form class="edit-row edit-link" hidden>
                <input type="text" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://">
                <button type="submit" class="edit-text"></button>
            </form>
            <p class="edit-note" role="status" hidden></p>`;
        const label = (cmd, key) => {
            const b = bar.querySelector(`[data-cmd=${cmd}]`);
            b.title = t(key);
            b.setAttribute("aria-label", t(key));
        };
        label("bold", "editBold");
        label("italic", "editItalic");
        label("link", "editLink");
        bar.querySelector("[data-cmd=cancel]").textContent = t("editCancel");
        bar.querySelector("[data-cmd=save]").textContent = t("editSave");
        bar.querySelector(".edit-link button").textContent = t("editLinkOk");
        const input = bar.querySelector("input");
        input.title = t("editLinkUrl");
        input.setAttribute("aria-label", input.title);
        return bar;
    }

    function note(text, kind) {
        const n = session.bar.querySelector(".edit-note");
        n.hidden = !text;
        n.textContent = text || "";
        n.classList.toggle("is-error", kind === "error");
    }

    // Link: selected text, or the link the caret stands in.
    let link = null; // { range, anchor }
    function openLink() {
        const sel = getSelection();
        const at = sel.rangeCount && session.root.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : null;
        const host = at && (at.startContainer.nodeType === 1 ? at.startContainer : at.startContainer.parentElement);
        const anchor = host && host.closest("a");
        if (!at || !host.closest("[data-edit-region]") || (at.collapsed && !anchor)) {
            note(t("editSelect"), "error");
            return;
        }
        link = { range: at, anchor };
        const form = session.bar.querySelector(".edit-link");
        form.hidden = false;
        note(null);
        const input = form.querySelector("input");
        input.value = anchor ? anchor.getAttribute("href") : "";
        input.focus();
        input.select();
    }

    function closeLink() {
        session.bar.querySelector(".edit-link").hidden = true;
        if (!link) return;
        const { range } = link;
        link = null;
        const host = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
        const box = host.closest("[data-edit-region]");
        if (box) box.focus({ preventScroll: true });
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
    }

    function applyLink() {
        const url = session.bar.querySelector(".edit-link input").value.trim();
        if (url && !/^(https?:\/\/|mailto:)\S+$/i.test(url)) {
            note(t("editBadUrl"), "error");
            return;
        }
        const { anchor } = link;
        closeLink();
        note(null);
        if (anchor) {
            if (url) anchor.setAttribute("href", url);
            else if (!anchor.dataset.editRegion) anchor.replaceWith(...anchor.childNodes);
        } else if (url) document.execCommand("createLink", false, url);
    }

    // -------------------------
    // Session
    // -------------------------
    async function start(name) {
        if (starting || !tryLeave()) return;
        const key = currentKey(name);
        const button = pencils.get(name);
        starting = true;
        let data;
        try {
            data = await api("GET", key);
        } catch (e) {
            button.title = explain(e);
            button.classList.add("is-error");
            setTimeout(() => {
                button.classList.remove("is-error");
                probe();
            }, 2500);
            return;
        } finally {
            starting = false;
        }
        // Paged, closed or switched language while loading.
        if (currentKey(name) !== key || !el(`${name}-panel`).classList.contains("open") || window.PF_APP.lang() !== "cs") return;

        const card = el(`${name}-card`);
        card.querySelectorAll(".edit-bar").forEach((b) => b.remove());
        const bar = buildBar();
        const abort = new AbortController();
        session = {
            name, key, bar, abort, busy: false, rev: data.rev,
            original: name === "view" ? JSON.stringify(data.paragraphs) : data.html,
        };
        Object.assign(session, mount(name, key, data));
        card.classList.add("editing");
        card.querySelector(".win-header").after(bar);
        bind(card, bar, abort.signal);
        syncPencils();

        document.execCommand("defaultParagraphSeparator", false, "p");
        document.execCommand("styleWithCSS", false, false);
        const first = session.root.matches("[data-edit-region]") ? session.root : session.root.querySelector("[data-edit-region]");
        first.focus({ preventScroll: true });
    }

    function bind(card, bar, signal) {
        const on = (node, type, fn) => node.addEventListener(type, fn, { signal });
        const { root } = session;

        on(card, "keydown", (e) => {
            // The page's shortcuts (arrows, +, i, P, Esc) are off while editing.
            e.stopPropagation();
            const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
            const k = e.key.toLowerCase();
            if (mod && k === "k") {
                e.preventDefault();
                openLink();
            } else if (e.key === "Escape") {
                e.preventDefault();
                if (bar.querySelector(".edit-link").hidden) tryLeave();
                else closeLink();
            } else if (e.key === "Enter" && e.target.closest("[data-edit-region=line]")) {
                e.preventDefault();
            }
        });

        // Wherever the focus is, also after a click outside the window
        // (capture: the handler above stops propagation).
        window.addEventListener("keydown", (e) => {
            if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "s") return;
            e.preventDefault();
            save();
        }, { capture: true, signal });

        on(root, "input", () => note(null));
        on(root, "paste", (e) => {
            const box = e.target.closest && e.target.closest("[data-edit-region]");
            if (!box) return;
            e.preventDefault();
            const text = e.clipboardData.getData("text/plain");
            if (box.dataset.editRegion === "line") {
                document.execCommand("insertText", false, text.trim().replace(/\s+/g, " "));
                return;
            }
            text.split(/\s*\n\s*/).filter(Boolean).forEach((line, i) => {
                if (i) document.execCommand("insertParagraph");
                document.execCommand("insertText", false, line);
            });
        });
        // Dropping would bring foreign markup in.
        on(root, "dragover", (e) => e.preventDefault());
        on(root, "drop", (e) => e.preventDefault());

        // Keep the selection in the text when a toolbar button is pressed.
        on(bar, "mousedown", (e) => {
            if (e.target.closest("button")) e.preventDefault();
        });
        on(bar, "click", (e) => {
            const b = e.target.closest("[data-cmd]");
            if (!b) return;
            const { cmd } = b.dataset;
            if (cmd === "save") save();
            else if (cmd === "cancel") cancel(b);
            else if (cmd === "link") openLink();
            else document.execCommand(cmd);
        });
        on(bar.querySelector(".edit-link"), "submit", (e) => {
            e.preventDefault();
            applyLink();
        });
        on(window, "beforeunload", (e) => {
            if (isDirty()) e.preventDefault();
        });
    }

    // Leave editing and show `data` (the text as it is on disk).
    function finish(data, message) {
        const { name, key, bar, abort, root } = session;
        abort.abort();
        session = null;
        link = null;
        ["contenteditable", "spellcheck", "data-edit-region"].forEach((a) => root.removeAttribute(a));
        root.inert = false;
        el(`${name}-card`).classList.remove("editing");
        if (name === "view") window.PF_APP.setViewText(key.slice(5), data.paragraphs);
        else window.PF_APP.setSectionText(key, data.html);
        syncPencils();

        if (!message) return bar.remove();
        bar.innerHTML = '<p class="edit-note" role="status"></p>';
        bar.firstChild.textContent = message;
        setTimeout(() => bar.remove(), 2200);
    }

    const discard = () => finish(session.name === "view"
        ? { paragraphs: JSON.parse(session.original) }
        : { html: session.original });

    function cancel(button) {
        if (session.busy) return;
        if (isDirty() && !button.classList.contains("is-armed")) {
            // Two-step instead of confirm(), like the studio's delete.
            button.classList.add("is-armed");
            button.textContent = t("editDiscard");
            setTimeout(() => {
                button.classList.remove("is-armed");
                button.textContent = t("editCancel");
            }, 3000);
            return;
        }
        discard();
    }

    async function save() {
        const s = session;
        if (s.busy) return;
        const text = serialise(s);
        if (text === s.original) return discard();
        s.busy = true;
        s.root.inert = true;
        note(t("editSaving"));
        try {
            const data = await api("POST", s.key, s.name === "view"
                ? { rev: s.rev, paragraphs: JSON.parse(text) }
                : { rev: s.rev, html: text });
            finish(data, t("editSaved"));
        } catch (e) {
            s.busy = false;
            s.root.inert = false;
            note(explain(e), "error");
        }
    }

    // May the edited text be replaced or hidden? Ends a clean edit, refuses
    // (and says why) when there is something to lose.
    function tryLeave(name) {
        if (!session || (name && name !== session.name)) return true;
        if (session.busy) return false;
        if (!isDirty()) {
            discard();
            return true;
        }
        const w = window.PF_APP.windows[session.name];
        if (w.isMinimized()) w.open();
        note(t("editDirty"), "error");
        return false;
    }

    window.PF_EDITOR = { tryLeave, editing: (name) => !!session && session.name === name };

    window.addEventListener("pf-auth", probe);
    window.addEventListener("pf-lang", syncPencils);
    window.addEventListener("focus", probe);
    probe();
})();
