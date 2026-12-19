/* ==========================================================================
   PF 2027 — studio server (LOCAL ONLY)

   Backend of the generator window (web/studio.js). Two steps:
     1. render — runs the Rust generator for a center (cx, cy) into
        output/sets/_studio/<job>/<variant>/  (reachable by the dev site as
        frames/_studio/… through the web/frames symlink, for previews)
     2. publish — uploads all variants to gs://<bucket>/sets/<id>/ of both
        frame buckets (see BUCKET) and adds the set to the manifest
        gs://<bucket>/sets/index.json, which is what the viewer's location
        menu is built from.

   Plus a batch for sets that are already published: re-render only the deep
   frames (REGEN below) into output/sets/<id>/r<N>/<variant>/ and upload them
   next to the originals. Published frames are cached as immutable, so they
   are never overwritten; the manifest entry gets a `patch` that tells the
   viewer to take frames from..to from r<N>/ instead.

   And the texts of the story, About and view windows (web/editor.js): read
   and saved straight to web/index.html and web/views.js — see texts.js.

   Security: binds 127.0.0.1 only; CORS limited to the local dev origins;
   every /api call except /api/health needs a Firebase ID token carrying the
   custom claim `advanced: true` (verified here with the Admin SDK — the
   page-side gate in auth.js is only cosmetic). Inputs are validated and the
   generator / gcloud are spawned with argument arrays, never a shell.

   Uploads run gcloud with the dedicated configuration (default "fractals"),
   i.e. the personal account that owns the bucket's project.

   Run:  node studio/server.js     (Auth emulator must be running for dev)
   ========================================================================== */
import http from "node:http";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { createTexts } from "./texts.js";

// -------------------------
// Config
// -------------------------
const PORT = Number(process.env.STUDIO_PORT || 8787);
const HOST = "127.0.0.1";
const ALLOWED_ORIGINS = (process.env.STUDIO_ORIGINS ||
    "http://localhost:8080,http://127.0.0.1:8080").split(",");
// Two buckets with the same frames (web/app.js frameUrl): the start one in
// europe-west1 (the first frames, fast from Czechia; also holds the manifest)
// and the bulk one in us-central1 (the rest, free egress up to 100 GB/month).
// Setting only STUDIO_BUCKET (a throwaway one, for tests) uses it for both.
const BUCKET = process.env.STUDIO_BUCKET || "fractals-516614-frames";
const BULK_BUCKET = process.env.STUDIO_BUCKET_BULK ||
    (process.env.STUDIO_BUCKET ? BUCKET : "fractals-516614-frames-us");
const FRAME_BUCKETS = [...new Set([BULK_BUCKET, BUCKET])];
const GCLOUD_CONFIG = process.env.STUDIO_GCLOUD_CONFIG || "fractals";

// Auth: the local emulator by default (project "demo-fractals", like
// web/auth.js). STUDIO_AUTH=prod verifies real tokens of PROJECT_ID instead.
const AUTH_MODE = process.env.STUDIO_AUTH || "emulator";
const PROJECT_ID = AUTH_MODE === "emulator" ? "demo-fractals" : process.env.STUDIO_PROJECT || "fractals-516614";
if (AUTH_MODE === "emulator") process.env.FIREBASE_AUTH_EMULATOR_HOST ||= "127.0.0.1:9099";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GEN_DIR = path.join(REPO, "generator");
const GEN_BIN = path.join(GEN_DIR, "target", "release", "mandelbrot_generator");
const SETS_DIR = path.join(REPO, "output", "sets");
const JOBS_DIR = path.join(SETS_DIR, "_studio");
const texts = createTexts(path.join(REPO, "web"));

// Must match generator/src/config.rs (VARIANTS) and the viewer (app.js).
const VARIANTS = ["l_1280x720", "l_1920x1080", "l_2560x1440", "p_720x1280", "p_1080x1920"];
const FRAMES = 57; // 0..45 main + 46..55 prelude + 56 seam

// Generator revision: bump it when a generator fix makes published deep frames
// stale. A manifest entry with a lower `gen` (missing = 1) is offered for
// re-rendering; the new frames live in sets/<id>/r<GEN_REV>/.
//   2 — DBig frames (z > F64_MAX_ZOOM) were off scale by up to ~13 %
const GEN_REV = 2;
const REGEN = { dir: `r${GEN_REV}`, from: 38, to: 45 }; // F64_MAX_ZOOM + 1 .. MAIN_MAX_ZOOM
const REGEN_FRAMES = REGEN.to - REGEN.from + 1;

// Centres of the sets whose manifest entry has none (same as in web/app.js).
const BUILTIN_CENTERS = {
    seahorse_valley: { cx: "-0.743643887037151", cy: "0.13182590420533" },
    tante_renate: { cx: "-0.7746806106269039", cy: "-0.1374168856037867" },
    deep: { cx: "-1.999999117587405", cy: "0" },
};

// The sets that predate the manifest — seeds it the first time.
const BUILTIN_SETS = [
    { id: "seahorse_valley", label: "Seahorse", title: "Seahorse Valley" },
    { id: "tante_renate", label: "Tante Renate", title: "Tante Renate" },
    { id: "deep", label: "Deep", title: "Deep" },
];

const JOB_ID_RE = /^[0-9]{8}-[0-9]{6}-[0-9a-f]{4}$/;
const DECIMAL_RE = /^-?\d+(\.\d+)?$/;
const SET_ID_RE = /^[a-z0-9_]{1,48}$/;

// -------------------------
// Firebase Admin (token verification)
// -------------------------
initializeApp({ projectId: PROJECT_ID });
const adminAuth = getAuth();

async function requireApproved(req) {
    const m = /^Bearer (.+)$/.exec(req.headers.authorization || "");
    if (!m) throw httpError(401, "missing token");
    let claims;
    try {
        claims = await adminAuth.verifyIdToken(m[1]);
    } catch (_) {
        throw httpError(401, "invalid token");
    }
    if (claims.advanced !== true) throw httpError(403, "not approved");
    return claims;
}

// -------------------------
// Helpers
// -------------------------
function httpError(status, message) {
    return Object.assign(new Error(message), { status });
}

function run(cmd, args, { input, cwd } = {}) {
    return new Promise((resolve) => {
        const child = spawn(cmd, args, { cwd, stdio: ["pipe", "pipe", "pipe"] });
        let out = "";
        let err = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (err += d));
        child.on("error", (e) => resolve({ code: -1, out, err: String(e) }));
        child.on("close", (code) => resolve({ code, out, err }));
        if (input != null) child.stdin.end(input);
        else child.stdin.end();
    });
}

const gcloud = (args, opts) => run("gcloud", [...args, `--configuration=${GCLOUD_CONFIG}`], opts);

function newJobId() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, "0");
    return (
        `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-` +
        `${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-` +
        randomBytes(2).toString("hex")
    );
}

// "Údolí mořských koníků" → "udoli_morskych_koniku"
function slugify(label) {
    return (
        label
            .normalize("NFD")
            .replace(/[̀-ͯ]/g, "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_+|_+$/g, "")
            .slice(0, 40) || "set"
    );
}

async function countFrames(dir) {
    try {
        const names = await fs.readdir(dir);
        return names.filter((n) => /^frame_\d{5}\.webp$/.test(n)).length;
    } catch (_) {
        return 0;
    }
}

// -------------------------
// Jobs (meta.json per job dir; runtime state in memory)
// -------------------------
const jobs = new Map(); // id → meta {id, cx, cy, createdAt, published, error}
// jobId is a job's id, or "set:<id>" for re-rendering a published set.
const queue = []; // [{ jobId, variant }]
let current = null; // { jobId, variant, child, lastFrame, cancelled }
const publishing = new Map(); // jobId → { step, variant }

const jobDir = (id) => path.join(JOBS_DIR, id);

async function saveMeta(meta) {
    await fs.writeFile(path.join(jobDir(meta.id), "meta.json"), JSON.stringify(meta, null, 2));
}

async function loadJobs() {
    await fs.mkdir(JOBS_DIR, { recursive: true });
    for (const id of await fs.readdir(JOBS_DIR)) {
        if (!JOB_ID_RE.test(id)) continue;
        try {
            const meta = JSON.parse(await fs.readFile(path.join(jobDir(id), "meta.json"), "utf8"));
            if (meta && meta.id === id) jobs.set(id, meta);
        } catch (_) {}
    }
}

async function jobView(meta) {
    return { ...meta, ...(await renderView(meta.id, jobDir(meta.id), FRAMES)) };
}

// Render state of one queue target (a job, or "set:<id>") with its frames in dir.
async function renderView(key, dir, total) {
    const variants = {};
    let complete = true;
    for (const v of VARIANTS) {
        const done = await countFrames(path.join(dir, v));
        let state = done >= total ? "done" : done > 0 ? "partial" : "none";
        if (current && current.jobId === key && current.variant === v) state = "running";
        else if (queue.some((q) => q.jobId === key && q.variant === v)) state = "queued";
        if (done < total) complete = false;
        variants[v] = { done, total, state };
    }
    return {
        variants,
        complete,
        busy: !!(current && current.jobId === key) || queue.some((q) => q.jobId === key),
        publishing: publishing.get(key) || null,
        lastFrame: current && current.jobId === key ? current.lastFrame : null,
        // The frame in progress: rows done of total, ms spent on it so far.
        frame: current && current.jobId === key && current.frame
            ? {
                variant: current.variant,
                index: current.frame.index,
                rows: current.frame.rows,
                total: current.frame.total,
                elapsedMs: Date.now() - current.frame.startedAt,
            }
            : null,
    };
}

function renderTarget(key) {
    if (key.startsWith("set:")) {
        const id = key.slice(4);
        const center = regenCenter((manifestSets || []).find((s) => s.id === id));
        if (!center) return null;
        return {
            ...center,
            out: regenDir(id),
            args: ["--from", String(REGEN.from), "--to", String(REGEN.to), "--main-only"],
            fail: async (msg) => regenErrors.set(id, msg),
        };
    }
    const meta = jobs.get(key);
    if (!meta) return null;
    return {
        cx: meta.cx,
        cy: meta.cy,
        out: jobDir(key),
        args: [],
        fail: async (msg) => {
            meta.error = msg;
            await saveMeta(meta).catch(() => {});
        },
    };
}

function dequeue(key) {
    for (let i = queue.length - 1; i >= 0; i--) if (queue[i].jobId === key) queue.splice(i, 1);
}

// Stop a target: out of the queue, and kill it if it's the one rendering.
function cancel(key) {
    dequeue(key);
    if (current && current.jobId === key) {
        current.cancelled = true;
        current.child.kill("SIGTERM");
    }
}

function pump() {
    if (current || !queue.length) return;
    const { jobId, variant } = queue.shift();
    const target = renderTarget(jobId);
    if (!target) return pump();

    const args = [variant, "--cx", target.cx, "--cy", target.cy, "--out", target.out, ...target.args];
    // PF_PROGRESS: the generator reports rows of the frame in progress.
    const child = spawn(GEN_BIN, args, {
        cwd: GEN_DIR,
        stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, PF_PROGRESS: "1" },
    });
    // frame: { index, rows, total, startedAt } — the frame being rendered.
    current = { jobId, variant, child, lastFrame: null, frame: null, cancelled: false };
    let errTail = "";

    let buf = "";
    child.stdout.on("data", (d) => {
        buf += d;
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl);
            buf = buf.slice(nl + 1);
            const m = /Saved .*frame_(\d{5})\.webp/.exec(line);
            if (m && current) {
                current.lastFrame = { variant, index: Number(m[1]) };
                current.frame = null;
            }
            // Not anchored: a DBig frame's "[prec: N] " precedes it on the line.
            const p = /⏳ frame=(\d+) rows=(\d+)\/(\d+)/.exec(line);
            if (p && current) {
                const index = Number(p[1]);
                const startedAt = current.frame && current.frame.index === index ? current.frame.startedAt : Date.now();
                current.frame = { index, rows: Number(p[2]), total: Number(p[3]), startedAt };
            }
        }
    });
    child.stderr.on("data", (d) => (errTail = (errTail + d).slice(-2000)));

    const finish = async (code) => {
        const cancelled = current && current.cancelled;
        current = null;
        if (code !== 0 && !cancelled) {
            // Drop the rest of this job's queue — it would likely fail too.
            dequeue(jobId);
            await target.fail(`generator ${variant} exited with ${code}: ${errTail.trim().slice(-400)}`);
        }
        pump();
    };
    child.on("error", (e) => {
        errTail += String(e);
        finish(-1);
    });
    child.on("close", finish);
}

// -------------------------
// Manifest (gs://<bucket>/sets/index.json)
// -------------------------
const MANIFEST = `gs://${BUCKET}/sets/index.json`;
let manifestSets = null; // entries as last read or written; null = not read yet

async function readManifest() {
    const desc = await gcloud(["storage", "objects", "describe", MANIFEST, "--format=value(generation)"]);
    let manifest = { version: 1, sets: BUILTIN_SETS.map((s) => ({ ...s })) };
    let generation = "0"; // "must not exist yet"
    if (desc.code === 0) {
        generation = desc.out.trim();
        const cat = await gcloud(["storage", "cat", MANIFEST]);
        if (cat.code !== 0) throw new Error(`reading manifest: ${cat.err.trim()}`);
        manifest = JSON.parse(cat.out);
    } else if (!/not found|404|matched no objects/i.test(desc.err)) {
        // Offline or signed out is not "there is no manifest".
        throw new Error(`reading manifest: ${desc.err.trim().slice(-300)}`);
    }
    manifestSets = manifest.sets;
    return { manifest, generation };
}

// Conditional on the generation we read: no lost update if two writes race.
// no-cache: viewers revalidate.
async function writeManifest(manifest, generation) {
    const tmp = path.join(os.tmpdir(), `pf-manifest-${randomBytes(4).toString("hex")}.json`);
    await fs.writeFile(tmp, JSON.stringify(manifest, null, 2));
    const w = await gcloud([
        "storage", "cp", tmp, MANIFEST,
        `--if-generation-match=${generation}`,
        "--cache-control=no-cache, max-age=0",
        "--content-type=application/json",
    ]);
    await fs.rm(tmp, { force: true });
    if (w.code !== 0) throw new Error(`writing manifest: ${w.err.trim().slice(-300)}`);
    manifestSets = manifest.sets;
}

// Frames are immutable, so the viewer's disk cache can keep them. "private"
// keeps them out of Google's edge cache, which would go on serving (and
// billing) them after the budget cap blocks public access. Into every frame
// bucket, before the manifest is written, so no viewer sees a half-uploaded set.
async function uploadVariant(localDir, remotePath) {
    for (const bucket of FRAME_BUCKETS) {
        const r = await gcloud([
            "storage", "rsync", "-r",
            localDir,
            `gs://${bucket}/sets/${remotePath}`,
            "--cache-control=private, max-age=31536000, immutable",
            "--content-type=image/webp",
        ]);
        if (r.code !== 0) throw new Error(`upload ${remotePath} to ${bucket}: ${r.err.trim().slice(-300)}`);
    }
}

// One publish at a time: each reads the manifest, uploads, then writes it.
let publishChain = Promise.resolve();
const serially = (fn) => (publishChain = publishChain.then(fn, fn));

// -------------------------
// Re-rendering the deep frames of published sets
// -------------------------
const regenErrors = new Map(); // set id → message
const regenKey = (id) => `set:${id}`;
const regenDir = (id) => path.join(SETS_DIR, id, REGEN.dir);
const isStale = (entry) => (entry.gen || 1) < GEN_REV;

function regenCenter(entry) {
    if (!entry || !SET_ID_RE.test(entry.id)) return null;
    if (DECIMAL_RE.test(entry.cx || "") && DECIMAL_RE.test(entry.cy || "")) return { cx: entry.cx, cy: entry.cy };
    return BUILTIN_CENTERS[entry.id] || null;
}

async function regenView(entry) {
    return {
        id: entry.id,
        label: entry.label,
        dir: REGEN.dir,
        fixed: !isStale(entry),
        error: regenErrors.get(entry.id) || null,
        ...(await renderView(regenKey(entry.id), regenDir(entry.id), REGEN_FRAMES)),
    };
}

async function regenList() {
    if (!manifestSets) await readManifest();
    // Sets rendered by the fixed generator from the start have nothing to fix.
    return manifestSets.filter((s) => regenCenter(s) && (isStale(s) || s.patch));
}

async function regenPick(ids) {
    const list = await regenList();
    const picked = list.filter((s) => Array.isArray(ids) && ids.includes(s.id) && isStale(s));
    if (!picked.length) throw httpError(400, "sets: one or more ids of sets that need it");
    return picked;
}

async function publishRegen(id) {
    const key = regenKey(id);
    try {
        for (const v of VARIANTS) {
            publishing.set(key, { step: "upload", variant: v });
            await uploadVariant(path.join(regenDir(id), v), `${id}/${REGEN.dir}/${v}`);
        }
        // Only now does the viewer switch to the new frames.
        publishing.set(key, { step: "manifest", variant: null });
        const { manifest, generation } = await readManifest();
        const entry = manifest.sets.find((s) => s.id === id);
        if (!entry) throw new Error("the set is no longer in the manifest");
        entry.gen = GEN_REV;
        entry.patch = { ...REGEN };
        await writeManifest(manifest, generation);
    } catch (e) {
        regenErrors.set(id, `publish: ${e.message}`);
        manifestSets = null; // may hold an entry that was never written
    } finally {
        publishing.delete(key);
    }
}

async function publish(meta, label, title) {
    const id = meta.id;
    const set = (step, variant = null) => publishing.set(id, { step, variant });
    try {
        // 1) Manifest (read first: the id must be unique in it).
        set("manifest");
        const { manifest, generation } = await readManifest();

        let setId = slugify(label);
        const taken = new Set(manifest.sets.map((s) => s.id));
        for (let n = 2; taken.has(setId) || existsSync(path.join(SETS_DIR, setId)); n++) {
            setId = `${slugify(label).slice(0, 36)}_${n}`;
        }
        if (!SET_ID_RE.test(setId)) throw new Error(`bad set id ${setId}`);

        // 2) Frames.
        for (const v of VARIANTS) {
            set("upload", v);
            await uploadVariant(path.join(jobDir(id), v), `${setId}/${v}`);
        }

        // 3) Manifest.
        set("manifest");
        manifest.sets.push({
            id: setId, label, title, cx: meta.cx, cy: meta.cy,
            gen: meta.gen || 1, // a job from before the fix may hold stale frames
            addedAt: new Date().toISOString(),
        });
        await writeManifest(manifest, generation);

        // 4) Local view of the published set (relative symlink into _studio).
        await fs.symlink(path.join("_studio", id), path.join(SETS_DIR, setId)).catch(() => {});

        meta.published = { id: setId, label, title, at: new Date().toISOString() };
        meta.error = null;
        await saveMeta(meta);
    } catch (e) {
        meta.error = `publish: ${e.message}`;
        manifestSets = null; // may hold an entry that was never written
        await saveMeta(meta).catch(() => {});
    } finally {
        publishing.delete(id);
    }
}

// -------------------------
// HTTP
// -------------------------
async function readJson(req) {
    let body = "";
    for await (const chunk of req) {
        body += chunk;
        if (body.length > 4096) throw httpError(413, "body too large");
    }
    try {
        return body ? JSON.parse(body) : {};
    } catch (_) {
        throw httpError(400, "invalid JSON");
    }
}

function getJob(id) {
    const meta = JOB_ID_RE.test(id) ? jobs.get(id) : null;
    if (!meta) throw httpError(404, "no such job");
    return meta;
}

const routes = [
    ["GET", /^\/api\/health$/, async () => ({ ok: true, bucket: BUCKET, buckets: FRAME_BUCKETS, auth: AUTH_MODE })],

    ["GET", /^\/api\/jobs$/, async (req) => {
        await requireApproved(req);
        const list = [...jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        return { jobs: await Promise.all(list.map(jobView)) };
    }],

    // { cx, cy, variants: [...] } → new job, variants queued
    ["POST", /^\/api\/jobs$/, async (req) => {
        await requireApproved(req);
        const { cx, cy, variants } = await readJson(req);
        for (const c of [cx, cy]) {
            if (typeof c !== "string" || c.length > 64 || !DECIMAL_RE.test(c)) {
                throw httpError(400, "cx/cy must be plain decimals, e.g. -0.7746806106269039");
            }
        }
        if (Math.hypot(Number(cx), Number(cy)) > 2) throw httpError(400, "center is outside |c| ≤ 2");
        const list = parseVariants(variants);
        const meta = { id: newJobId(), cx, cy, gen: GEN_REV, createdAt: new Date().toISOString(), published: null, error: null };
        await fs.mkdir(jobDir(meta.id), { recursive: true });
        await saveMeta(meta);
        jobs.set(meta.id, meta);
        enqueue(meta.id, list);
        return jobView(meta);
    }],

    // { variants: [...] } → (re)queue variants of an existing job
    ["POST", /^\/api\/jobs\/([^/]+)\/render$/, async (req, [id]) => {
        await requireApproved(req);
        const meta = getJob(id);
        if (meta.published) throw httpError(409, "already published");
        const { variants } = await readJson(req);
        meta.error = null;
        await saveMeta(meta);
        enqueue(meta.id, parseVariants(variants));
        return jobView(meta);
    }],

    ["POST", /^\/api\/jobs\/([^/]+)\/cancel$/, async (req, [id]) => {
        await requireApproved(req);
        const meta = getJob(id);
        cancel(id);
        return jobView(meta);
    }],

    // Pause one variant: drop it from the queue, or kill it if it's rendering.
    // The frame in progress is lost (only its .part); finished frames stay and
    // a later render resumes after them. The rest of the queue carries on.
    ["POST", /^\/api\/jobs\/([^/]+)\/variants\/([a-z0-9_]+)\/pause$/, async (req, [id, variant]) => {
        await requireApproved(req);
        const meta = getJob(id);
        if (!VARIANTS.includes(variant)) throw httpError(400, "unknown variant");
        for (let i = queue.length - 1; i >= 0; i--) {
            if (queue[i].jobId === id && queue[i].variant === variant) queue.splice(i, 1);
        }
        if (current && current.jobId === id && current.variant === variant) {
            current.cancelled = true;
            current.child.kill("SIGTERM");
        }
        return jobView(meta);
    }],

    // { label, title? } → upload + add to the manifest (async; poll the job)
    ["POST", /^\/api\/jobs\/([^/]+)\/publish$/, async (req, [id]) => {
        await requireApproved(req);
        const meta = getJob(id);
        const body = await readJson(req);
        const label = typeof body.label === "string" ? body.label.trim().replace(/\s+/g, " ") : "";
        const title = typeof body.title === "string" && body.title.trim() ? body.title.trim().slice(0, 80) : label;
        if (!label || label.length > 40) throw httpError(400, "label: 1–40 characters");
        if (meta.published) throw httpError(409, "already published");
        if (publishing.has(id)) throw httpError(409, "already publishing");
        const view = await jobView(meta);
        if (view.busy) throw httpError(409, "still rendering");
        if (!view.complete) throw httpError(409, `all ${VARIANTS.length} variants must be complete`);
        publishing.set(id, { step: "start", variant: null });
        serially(() => publish(meta, label, title)); // runs on; the UI polls
        return jobView(meta);
    }],

    // Deep frames of the published sets: state of every set that has them stale
    // or already replaced.
    ["GET", /^\/api\/regen$/, async (req) => {
        await requireApproved(req);
        return { from: REGEN.from, to: REGEN.to, sets: await Promise.all((await regenList()).map(regenView)) };
    }],

    // { sets: [ids] } → queue the missing deep frames, set by set
    ["POST", /^\/api\/regen\/render$/, async (req) => {
        await requireApproved(req);
        const picked = await regenPick((await readJson(req)).sets);
        for (const s of picked) {
            const view = await regenView(s);
            if (view.publishing) continue;
            regenErrors.delete(s.id);
            enqueue(regenKey(s.id), VARIANTS.filter((v) => view.variants[v].state !== "done"));
        }
        return { ok: true };
    }],

    ["POST", /^\/api\/regen\/cancel$/, async (req) => {
        await requireApproved(req);
        for (const s of await regenPick((await readJson(req)).sets)) cancel(regenKey(s.id));
        return { ok: true };
    }],

    // { sets: [ids] } → upload the complete ones and switch the manifest
    ["POST", /^\/api\/regen\/publish$/, async (req) => {
        await requireApproved(req);
        for (const s of await regenPick((await readJson(req)).sets)) {
            const view = await regenView(s);
            if (view.publishing || view.busy || !view.complete) continue;
            regenErrors.delete(s.id);
            publishing.set(regenKey(s.id), { step: "start", variant: null });
            serially(() => publishRegen(s.id));
        }
        return { ok: true };
    }],

    // Texts (studio/texts.js): key = step-* | about-window | view:<set id>
    ["GET", /^\/api\/texts\/([a-z0-9_:-]+)$/, async (req, [key]) => {
        await requireApproved(req);
        return texts.read(key);
    }],

    // { rev, html } or { rev, paragraphs } → write to the source file
    ["POST", /^\/api\/texts\/([a-z0-9_:-]+)$/, async (req, [key]) => {
        await requireApproved(req);
        return texts.save(key, await readJson(req));
    }],

    // Delete a local, unpublished job and its frames.
    ["DELETE", /^\/api\/jobs\/([^/]+)$/, async (req, [id]) => {
        await requireApproved(req);
        const meta = getJob(id);
        if (meta.published) throw httpError(409, "published sets are kept");
        const view = await jobView(meta);
        if (view.busy || view.publishing) throw httpError(409, "job is busy");
        await fs.rm(jobDir(id), { recursive: true, force: true });
        jobs.delete(id);
        return { deleted: id };
    }],
];

function parseVariants(v) {
    const list = Array.isArray(v) ? v.filter((k) => VARIANTS.includes(k)) : [];
    if (!list.length) throw httpError(400, `variants: one or more of ${VARIANTS.join(", ")}`);
    return [...new Set(list)];
}

function enqueue(key, list) {
    for (const variant of list) {
        const dup = queue.some((q) => q.jobId === key && q.variant === variant) ||
            (current && current.jobId === key && current.variant === variant);
        if (dup) continue;
        // A new view doesn't wait for the whole re-render batch.
        const batch = key.startsWith("set:") ? -1 : queue.findIndex((q) => q.jobId.startsWith("set:"));
        queue.splice(batch < 0 ? queue.length : batch, 0, { jobId: key, variant });
    }
    pump();
}

const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (origin && ALLOWED_ORIGINS.includes(origin)) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
        res.setHeader("Access-Control-Allow-Private-Network", "true");
    } else if (origin) {
        res.writeHead(403).end();
        return;
    }
    if (req.method === "OPTIONS") {
        res.writeHead(204).end();
        return;
    }

    const url = new URL(req.url, `http://${HOST}`);
    try {
        for (const [method, re, handler] of routes) {
            const m = re.exec(url.pathname);
            if (m && method === req.method) {
                const data = await handler(req, m.slice(1));
                res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
                res.end(JSON.stringify(data));
                return;
            }
        }
        throw httpError(404, "not found");
    } catch (e) {
        const status = e.status || 500;
        if (status === 500) console.error(e);
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: e.message }));
    }
});

// -------------------------
// Start
// -------------------------
async function ensureGenerator() {
    console.log("[studio] cargo build --release …");
    const r = await run("cargo", ["build", "--release"], { cwd: GEN_DIR });
    if (r.code !== 0) {
        console.error(r.err);
        process.exit(1);
    }
}

await ensureGenerator();
await loadJobs();
server.listen(PORT, HOST, () => {
    console.log(`[studio] http://${HOST}:${PORT}  auth=${AUTH_MODE} (${PROJECT_ID})  buckets=${FRAME_BUCKETS.join("+")}  gcloud=${GCLOUD_CONFIG}`);
    console.log(`[studio] jobs in ${path.relative(REPO, JOBS_DIR)}/ (${jobs.size} found)`);
});

// Don't leave an orphaned render behind.
for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
        if (current) current.child.kill("SIGTERM");
        process.exit(0);
    });
}
