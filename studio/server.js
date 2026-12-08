/* ==========================================================================
   PF 2027 — studio server (LOCAL ONLY)

   Backend of the generator window (web/studio.js). Two steps:
     1. render — runs the Rust generator for a center (cx, cy) into
        output/sets/_studio/<job>/<variant>/  (reachable by the dev site as
        frames/_studio/… through the web/frames symlink, for previews)
     2. publish — uploads all variants to gs://<bucket>/sets/<id>/ and adds
        the set to the manifest gs://<bucket>/sets/index.json, which is what
        the viewer's location menu is built from.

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

// -------------------------
// Config
// -------------------------
const PORT = Number(process.env.STUDIO_PORT || 8787);
const HOST = "127.0.0.1";
const ALLOWED_ORIGINS = (process.env.STUDIO_ORIGINS ||
    "http://localhost:8080,http://127.0.0.1:8080").split(",");
const BUCKET = process.env.STUDIO_BUCKET || "fractals-516614-frames";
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

// Must match generator/src/config.rs (VARIANTS) and the viewer (app.js).
const VARIANTS = ["l_1280x720", "l_1920x1080", "l_2560x1440", "p_720x1280", "p_1080x1920"];
const FRAMES = 57; // 0..45 main + 46..55 prelude + 56 seam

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
    const variants = {};
    let complete = true;
    for (const v of VARIANTS) {
        const done = await countFrames(path.join(jobDir(meta.id), v));
        let state = done >= FRAMES ? "done" : done > 0 ? "partial" : "none";
        if (current && current.jobId === meta.id && current.variant === v) state = "running";
        else if (queue.some((q) => q.jobId === meta.id && q.variant === v)) state = "queued";
        if (done < FRAMES) complete = false;
        variants[v] = { done, total: FRAMES, state };
    }
    return {
        ...meta,
        variants,
        complete,
        busy: !!(current && current.jobId === meta.id) || queue.some((q) => q.jobId === meta.id),
        publishing: publishing.get(meta.id) || null,
        lastFrame: current && current.jobId === meta.id ? current.lastFrame : null,
        // The frame in progress: rows done of total, ms spent on it so far.
        frame: current && current.jobId === meta.id && current.frame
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

function pump() {
    if (current || !queue.length) return;
    const { jobId, variant } = queue.shift();
    const meta = jobs.get(jobId);
    if (!meta) return pump();

    const args = [variant, "--cx", meta.cx, "--cy", meta.cy, "--out", jobDir(jobId)];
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
            meta.error = `generator ${variant} exited with ${code}: ${errTail.trim().slice(-400)}`;
            // Drop the rest of this job's queue — it would likely fail too.
            for (let i = queue.length - 1; i >= 0; i--) if (queue[i].jobId === jobId) queue.splice(i, 1);
            await saveMeta(meta).catch(() => {});
        }
        pump();
    };
    child.on("error", (e) => {
        errTail += String(e);
        finish(-1);
    });
    child.on("close", finish);
}

async function publish(meta, label, title) {
    const id = meta.id;
    const set = (step, variant = null) => publishing.set(id, { step, variant });
    try {
        // 1) Manifest (read first: the id must be unique in it).
        set("manifest");
        const MANIFEST = `gs://${BUCKET}/sets/index.json`;
        const desc = await gcloud(["storage", "objects", "describe", MANIFEST, "--format=value(generation)"]);
        let manifest = { version: 1, sets: BUILTIN_SETS };
        let generation = "0"; // "must not exist yet"
        if (desc.code === 0) {
            generation = desc.out.trim();
            const cat = await gcloud(["storage", "cat", MANIFEST]);
            if (cat.code !== 0) throw new Error(`reading manifest: ${cat.err.trim()}`);
            manifest = JSON.parse(cat.out);
        }

        let setId = slugify(label);
        const taken = new Set(manifest.sets.map((s) => s.id));
        for (let n = 2; taken.has(setId) || existsSync(path.join(SETS_DIR, setId)); n++) {
            setId = `${slugify(label).slice(0, 36)}_${n}`;
        }
        if (!SET_ID_RE.test(setId)) throw new Error(`bad set id ${setId}`);

        // 2) Frames — immutable, so the viewer's disk cache can keep them.
        for (const v of VARIANTS) {
            set("upload", v);
            const r = await gcloud([
                "storage", "rsync", "-r",
                path.join(jobDir(id), v),
                `gs://${BUCKET}/sets/${setId}/${v}`,
                "--cache-control=public, max-age=31536000, immutable",
                "--content-type=image/webp",
            ]);
            if (r.code !== 0) throw new Error(`upload ${v}: ${r.err.trim().slice(-300)}`);
        }

        // 3) Manifest write, conditional on the generation we read (no lost
        //    update if two publishes race). no-cache: viewers revalidate.
        set("manifest");
        manifest.sets.push({ id: setId, label, title, cx: meta.cx, cy: meta.cy, addedAt: new Date().toISOString() });
        const tmp = path.join(os.tmpdir(), `pf-manifest-${id}.json`);
        await fs.writeFile(tmp, JSON.stringify(manifest, null, 2));
        const w = await gcloud([
            "storage", "cp", tmp, MANIFEST,
            `--if-generation-match=${generation}`,
            "--cache-control=no-cache, max-age=0",
            "--content-type=application/json",
        ]);
        await fs.rm(tmp, { force: true });
        if (w.code !== 0) throw new Error(`writing manifest: ${w.err.trim().slice(-300)}`);

        // 4) Local view of the published set (relative symlink into _studio).
        await fs.symlink(path.join("_studio", id), path.join(SETS_DIR, setId)).catch(() => {});

        meta.published = { id: setId, label, title, at: new Date().toISOString() };
        meta.error = null;
        await saveMeta(meta);
    } catch (e) {
        meta.error = `publish: ${e.message}`;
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
    ["GET", /^\/api\/health$/, async () => ({ ok: true, bucket: BUCKET, auth: AUTH_MODE })],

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
        const meta = { id: newJobId(), cx, cy, createdAt: new Date().toISOString(), published: null, error: null };
        await fs.mkdir(jobDir(meta.id), { recursive: true });
        await saveMeta(meta);
        jobs.set(meta.id, meta);
        enqueue(meta, list);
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
        enqueue(meta, parseVariants(variants));
        return jobView(meta);
    }],

    ["POST", /^\/api\/jobs\/([^/]+)\/cancel$/, async (req, [id]) => {
        await requireApproved(req);
        const meta = getJob(id);
        for (let i = queue.length - 1; i >= 0; i--) if (queue[i].jobId === id) queue.splice(i, 1);
        if (current && current.jobId === id) {
            current.cancelled = true;
            current.child.kill("SIGTERM");
        }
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
        publish(meta, label, title); // runs on; the UI polls
        return jobView(meta);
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

function enqueue(meta, list) {
    for (const variant of list) {
        const dup = queue.some((q) => q.jobId === meta.id && q.variant === variant) ||
            (current && current.jobId === meta.id && current.variant === variant);
        if (!dup) queue.push({ jobId: meta.id, variant });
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
    console.log(`[studio] http://${HOST}:${PORT}  auth=${AUTH_MODE} (${PROJECT_ID})  bucket=${BUCKET}  gcloud=${GCLOUD_CONFIG}`);
    console.log(`[studio] jobs in ${path.relative(REPO, JOBS_DIR)}/ (${jobs.size} found)`);
});

// Don't leave an orphaned render behind.
for (const sig of ["SIGINT", "SIGTERM"]) {
    process.on(sig, () => {
        if (current) current.child.kill("SIGTERM");
        process.exit(0);
    });
}
