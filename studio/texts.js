/* ==========================================================================
   PF 2027 — editable texts (used by studio/server.js)

   Reads and writes the Czech source texts in the repo's own files, so an edit
   made in the browser (web/editor.js) ends up as an ordinary git diff:

     step-*, about-window   innerHTML of <section data-i18n="…"> in web/index.html
     view:<set id>          list of paragraphs (inline HTML) in web/views.js

   Every read returns `rev`, a hash of the text as it is on disk; a write must
   send it back and is refused (409) when the file has changed meanwhile.
   Writes are atomic (temp file + rename) and run one at a time.

   views.js is served as immutable, so its ?v= in index.html is the hash of its
   content, rewritten here on every save.
   ========================================================================== */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const SECTIONS = ["step-pf", "step-consent", "step-controls", "step-fractals", "step-mandelbrot", "step-next", "about-window"];
const VIEW_KEY_RE = /^view:([a-z0-9_]{1,48})$/;
const MAX_LENGTH = 60_000;

const INLINE = ["strong", "em", "u", "a", "kbd", "code", "sub", "sup", "br"];
const BLOCK = ["h2", "h3", "p", "ul", "ol", "li", "blockquote", "div", "span", "button", "img", "svg", "path"];
const VOID = ["br", "img"];
const ATTRS = new Set(["class", "href", "target", "rel", "title", "type", "hidden", "src", "alt", "width",
    "height", "loading", "decoding", "viewBox", "d"]);
const HREF_RE = /^(https?:\/\/|mailto:)/i;

const fail = (status, message) => Object.assign(new Error(message), { status });
const hash = (s) => createHash("sha1").update(s).digest("hex");

const TAG_RE = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:\s+[^\s"'<>\/=]+(?:="[^"]*")?)*)\s*>/g;
const ATTR_RE = /([^\s"'<>\/=]+)(?:="([^"]*)")?/g;

// Parse to a flat tag list, refusing anything outside the allowlist. Input is
// the browser's own innerHTML serialisation, so a strict grammar is enough.
function parseTags(html, allowed) {
    const bare = html.replace(/<!--[\s\S]*?-->/g, "");
    if (bare.replace(TAG_RE, "").includes("<")) throw fail(400, "malformed markup");
    const tags = [];
    const stack = [];
    for (const [, close, name, rawAttrs] of bare.matchAll(TAG_RE)) {
        if (!allowed.includes(name)) throw fail(400, `tag <${name}> is not allowed`);
        if (close) {
            if (stack.pop() !== name) throw fail(400, `unbalanced </${name}>`);
            continue;
        }
        const attrs = [...rawAttrs.matchAll(ATTR_RE)].map((m) => [m[1], m[2] ?? ""]);
        for (const [k, v] of attrs) {
            if (!ATTRS.has(k) && !/^(data|aria)-[a-z0-9-]+$/.test(k)) throw fail(400, `attribute ${k} is not allowed`);
            if (k === "href" && !HREF_RE.test(v)) throw fail(400, "links must start with https://, http:// or mailto:");
        }
        tags.push({ name, attrs });
        if (!VOID.includes(name)) stack.push(name);
    }
    if (stack.length) throw fail(400, `unclosed <${stack.pop()}>`);
    return tags;
}

// Pictures, icons, buttons and data-* hooks: the page's scripts and layout
// depend on them, so an edit must keep them exactly as they were.
function lockedParts(tags) {
    return JSON.stringify(tags.filter(({ name, attrs }) =>
        ["img", "svg", "path", "button"].includes(name) || attrs.some(([k]) => k.startsWith("data-"))));
}

export function createTexts(webDir) {
    const INDEX = path.join(webDir, "index.html");
    const VIEWS = path.join(webDir, "views.js");
    const ALL = [...INLINE, ...BLOCK];

    const sectionRe = (key) =>
        new RegExp(`(<section\\b[^>]*\\sdata-i18n="${key}"[^>]*>)([\\s\\S]*?)(</section>)`);

    async function writeAtomic(file, content) {
        const tmp = path.join(path.dirname(file), `.${path.basename(file)}.part`);
        await fs.writeFile(tmp, content);
        await fs.rename(tmp, file);
    }

    function splitViews(src) {
        const m = /^([\s\S]*?window\.PF_VIEWS = )(\{[\s\S]*\})(;\s*)$/.exec(src);
        if (!m) throw fail(500, "web/views.js has an unexpected shape");
        return { head: m[1], data: JSON.parse(m[2]), tail: m[3] };
    }

    async function read(key) {
        const view = VIEW_KEY_RE.exec(key);
        if (view) {
            const { data } = splitViews(await fs.readFile(VIEWS, "utf8"));
            const paragraphs = Object.hasOwn(data, view[1]) ? data[view[1]] : [];
            return { key, paragraphs, rev: hash(JSON.stringify(paragraphs)) };
        }
        if (!SECTIONS.includes(key)) throw fail(404, "no such text");
        const m = sectionRe(key).exec(await fs.readFile(INDEX, "utf8"));
        if (!m) throw fail(500, `section ${key} not found in web/index.html`);
        return { key, html: m[2], rev: hash(m[2]) };
    }

    async function write(key, body) {
        const before = await read(key);
        if (body.rev !== before.rev) throw fail(409, "the text has changed on disk");
        const view = VIEW_KEY_RE.exec(key);

        if (view) {
            const list = body.paragraphs;
            if (!Array.isArray(list) || !list.every((p) => typeof p === "string" && p.trim())) {
                throw fail(400, "paragraphs: list of non-empty strings");
            }
            if (list.join("").length > MAX_LENGTH) throw fail(413, "text is too long");
            list.forEach((p) => parseTags(p, INLINE));

            const { head, data, tail } = splitViews(await fs.readFile(VIEWS, "utf8"));
            if (list.length) data[view[1]] = list;
            else delete data[view[1]];
            const src = `${head}${JSON.stringify(data, null, 4)}${tail}`;
            const page = await fs.readFile(INDEX, "utf8");
            if (!/views\.js\?v=\w+/.test(page)) throw fail(500, "views.js?v= not found in web/index.html");
            await writeAtomic(VIEWS, src);
            await writeAtomic(INDEX, page.replace(/views\.js\?v=\w+/, `views.js?v=${hash(src).slice(0, 8)}`));
            return read(key);
        }

        const { html } = body;
        if (typeof html !== "string" || !html.trim()) throw fail(400, "html: non-empty string");
        if (html.length > MAX_LENGTH) throw fail(413, "text is too long");
        if (lockedParts(parseTags(html, ALL)) !== lockedParts(parseTags(before.html, ALL))) {
            throw fail(400, "pictures, icons and buttons must stay as they are");
        }
        const page = await fs.readFile(INDEX, "utf8");
        // Replacement function: `$` in the text (TeX) must not be interpreted.
        await writeAtomic(INDEX, page.replace(sectionRe(key), (_, open, _old, close) => open + html + close));
        return read(key);
    }

    // One write at a time: both kinds rewrite index.html.
    let chain = Promise.resolve();
    function save(key, body) {
        const job = chain.then(() => write(key, body));
        chain = job.catch(() => {});
        return job;
    }

    return { read, save };
}
