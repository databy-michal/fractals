use indicatif::{ProgressBar, ProgressStyle};
use std::sync::{
    atomic::{AtomicBool, AtomicUsize, Ordering},
    Arc,
};
use std::thread;
use std::time::Duration;

use dashu::float::DBig;
use dashu::integer::IBig;
use image::RgbImage;
use rayon::prelude::*;
use std::fs;
use std::path::Path;
use std::str::FromStr;
use std::time::Instant;

// =====================
// CONFIG
// =====================
const WIDTH: u32 = 2560;
const HEIGHT: u32 = 1440;

// Your “barrier” / last main frame you keep
const MAIN_MAX_ZOOM: u32 = 45;

// Output folder
const OUT_DIR: &str = "../tiles_2560x1440";

// Target deep center (your Seahorse valley)
const CX_STR: &str = "-0.743643887037151";
const CY_STR: &str = "0.13182590420533";

// Switch to DBig for main frames (kept here for future reuse)
const F64_MAX_ZOOM: u32 = 37;

// Filenames
const FILE_PREFIX: &str = "frame_";
const FILE_DIGITS: usize = 5;
const FILE_EXT: &str = ".png";

// =====================
// PRELUDE (APPENDED AFTER MAIN_MAX_ZOOM)
// =====================
//
// You said: keep frame_00045.png as black.
// So: NO extra black frames. Prelude starts immediately after 45.
//
// Prelude shows: tiny Mandelbrot (centered globally) growing while drifting toward your target.
// The last appended prelude frame is a COPY of frame_00000.png so the loop seam is perfect.
//
const PRELUDE_MIN_EXP: i32 = -10; // very zoomed-out (tiny set)
const PRELUDE_MAX_EXP: i32 = -1;  // one step before exp=0
const PRELUDE_MAX_ITER: usize = 320;

// “global” Mandelbrot center (so the tiny set is actually centered at the beginning)
const GLOBAL_CX: f64 = -0.5;
const GLOBAL_CY: f64 = 0.0;

// Prelude-only coloring tweak:
// anything that escapes too fast becomes black → prevents purple/grey background
const PRELUDE_BLACK_ESCAPE_CUTOFF: f64 = 6.0;

// =====================
// COLOR PALETTE
// =====================
const PALETTE: [[u8; 3]; 5] = [
    [0x1c, 0x00, 0x19], // deep purple/near-black
    [0x7c, 0x67, 0x99], // lavender
    [0xf2, 0x8c, 0x1f], // orange
    [0xfe, 0xe4, 0x17], // gold
    [0x79, 0x68, 0x77], // grey-pink
];

// =====================
// HEURISTICS
// =====================
fn max_iter_for(z: u32) -> usize {
    450 + (z as usize) * 50
}

fn prec_digits_for(z: u32) -> usize {
    let digits = (z as f64 * 0.30103).ceil() as usize;
    let screen_dims = 4; // ~log10(2560) rounded up
    let buffer = 12;
    (digits + screen_dims + buffer).max(20)
}

// =====================
// PATH HELPERS
// =====================
fn frame_filename(i: u32) -> String {
    format!("{FILE_PREFIX}{:0width$}{FILE_EXT}", i, width = FILE_DIGITS)
}
fn frame_path(i: u32) -> String {
    format!("{OUT_DIR}/{}", frame_filename(i))
}
fn exists_frame(i: u32) -> bool {
    Path::new(&frame_path(i)).exists()
}

// Save only (caller decides to render or skip)
fn save_frame(i: u32, img: &RgbImage) {
    let path = frame_path(i);
    img.save(&path).unwrap();
    println!("✅ Saved {path}");
}

// =====================
// MAIN
// =====================
fn main() {
    fs::create_dir_all(OUT_DIR).unwrap();

    println!(
        "🚀 Main frames: frame_00000..frame_{:05} ({}x{})",
        MAIN_MAX_ZOOM, WIDTH, HEIGHT
    );
    println!(
        "⚙️  Hybrid Engine (kept for future): f64 (z=0..{}), DBig (z={}..{})",
        F64_MAX_ZOOM,
        F64_MAX_ZOOM + 1,
        MAIN_MAX_ZOOM
    );

    // -------- (A) MAIN FRAMES (skip BEFORE rendering) --------
    for z in 0..=MAIN_MAX_ZOOM {
        if exists_frame(z) {
            // Critical fix: skip BEFORE rendering
            // (this is what prevents re-running DBig when files already exist)
            // println!("⏭️  Skipping existing {}", frame_filename(z));
            continue;
        }

        let max_iter = max_iter_for(z);
        let t0 = Instant::now();

        let (img, engine_label) = if z <= F64_MAX_ZOOM {
            (render_f64_main(z as i32, max_iter), "f64")
        } else {
            let prec = prec_digits_for(z);
            print!("[prec: {}] ", prec);
            (render_dbig(z, max_iter, prec), "DBig")
        };

        println!(
            "📸 z={:<2} | iter={:<4} | {} | {:.2?}",
            z,
            max_iter,
            engine_label,
            t0.elapsed()
        );
        save_frame(z, &img);
    }

    // -------- (B) APPENDED PRELUDE AFTER MAIN_MAX_ZOOM --------
    // You said you’ll delete newly generated tail and keep frame_00045.png as last (black).
    // So we generate a NEW tail starting at 46.
    let last = generate_prelude_tail(MAIN_MAX_ZOOM);

    println!("✅ Done! Tiles in {OUT_DIR}");
    println!("➡️  index.html: set MAX_FRAME = {}", last);
}

// =====================
// PRELUDE TAIL
// =====================
fn generate_prelude_tail(main_last: u32) -> u32 {
    let target_cx: f64 = CX_STR.parse().unwrap();
    let target_cy: f64 = CY_STR.parse().unwrap();

    let mut idx = main_last + 1;

    println!(
        "🌌 Prelude: exp {}..{} (fast f64) starting at frame_{:05}",
        PRELUDE_MIN_EXP, PRELUDE_MAX_EXP, idx
    );

    // Generate exp=-10..-1 frames
    for exp in PRELUDE_MIN_EXP..=PRELUDE_MAX_EXP {
        if exists_frame(idx) {
            idx += 1;
            continue;
        }

        // t goes 0..~1 as we approach exp=0
        let t = (exp - PRELUDE_MIN_EXP) as f64 / (0 - PRELUDE_MIN_EXP) as f64;
        let t = smoothstep(t);

        // center drifts from global (-0.5,0) toward your target center
        let cx = lerp(GLOBAL_CX, target_cx, t);
        let cy = lerp(GLOBAL_CY, target_cy, t);

        // fade-in so it emerges nicely from the black frame_00045
        let fade = smoothstep(t).powf(1.25);

        let img = render_f64_prelude(exp, PRELUDE_MAX_ITER, cx, cy, fade);
        save_frame(idx, &img);
        idx += 1;
    }

    // Final seam frame: make it IDENTICAL to frame_00000.png
    // so wrap-around is perfect (no size/center/color mismatch).
    let seam_index = idx;
    if !exists_frame(seam_index) {
        let src = frame_path(0);
        let dst = frame_path(seam_index);
        if Path::new(&src).exists() {
            fs::copy(&src, &dst).unwrap();
            println!("🔁 Seam: copied {} -> {}", frame_filename(0), frame_filename(seam_index));
        } else {
            // fallback: if frame_00000 doesn't exist (unlikely), render it
            let img0 = render_f64_main(0, max_iter_for(0));
            save_frame(seam_index, &img0);
        }
    }
    seam_index
}

// =====================
// FAST PATH (f64) — MAIN (uses your target center + normal colors)
// =====================
fn render_f64_main(exp: i32, max_iter: usize) -> RgbImage {
    let cx: f64 = CX_STR.parse().unwrap();
    let cy: f64 = CY_STR.parse().unwrap();
    render_f64_generic(exp, max_iter, cx, cy, ColorMode::Normal { fade: 1.0 })
}

// FAST PATH (f64) — PRELUDE (global->target drift + black background cutoff + fade)
fn render_f64_prelude(exp: i32, max_iter: usize, cx: f64, cy: f64, fade: f64) -> RgbImage {
    render_f64_generic(exp, max_iter, cx, cy, ColorMode::Prelude { fade })
}

#[derive(Clone, Copy)]
enum ColorMode {
    Normal { fade: f64 },
    Prelude { fade: f64 },
}

fn render_f64_generic(exp: i32, max_iter: usize, cx: f64, cy: f64, mode: ColorMode) -> RgbImage {
    let zoom = 2.0_f64.powi(exp);
    let view_w = 4.0 / zoom;
    let view_h = view_w * (HEIGHT as f64 / WIDTH as f64);

    let dx = view_w / WIDTH as f64;
    let dy = view_h / HEIGHT as f64;

    let start_x = cx - view_w / 2.0;
    let start_y = cy - view_h / 2.0;

    let row_stride = (WIDTH as usize) * 3;
    let mut buf = vec![0u8; row_stride * (HEIGHT as usize)];

    buf.par_chunks_mut(row_stride)
        .enumerate()
        .for_each(|(py, row)| {
            let y = start_y + (py as f64) * dy;
            let mut x = start_x;

            for px in 0..(WIDTH as usize) {
                let it = mandelbrot_iter_f64(x, y, max_iter);

                let rgb = match mode {
                    ColorMode::Normal { fade } => get_cyclic_color(it, max_iter, fade, false),
                    ColorMode::Prelude { fade } => get_cyclic_color(it, max_iter, fade, true),
                };

                let col = px * 3;
                row[col] = rgb[0];
                row[col + 1] = rgb[1];
                row[col + 2] = rgb[2];

                x += dx;
            }
        });

    RgbImage::from_raw(WIDTH, HEIGHT, buf).unwrap()
}

fn mandelbrot_iter_f64(cx: f64, cy: f64, max_iter: usize) -> f64 {
    let (mut zx, mut zy) = (0.0, 0.0);
    let (mut zx2, mut zy2) = (0.0, 0.0);

    for i in 0..max_iter {
        let mag2: f64 = zx2 + zy2;

        if mag2 > 4.0 {
            let log_zn = mag2.ln() / 2.0;
            let nu = (log_zn / std::f64::consts::LN_2).ln() / std::f64::consts::LN_2;
            return i as f64 + 1.0 - nu;
        }

        zy = 2.0 * zx * zy + cy;
        zx = zx2 - zy2 + cx;
        zx2 = zx * zx;
        zy2 = zy * zy;
    }
    max_iter as f64
}

// =====================
// DEEP PATH (DBig) — kept intact + progress bar
// =====================
fn render_dbig(z: u32, max_iter: usize, prec: usize) -> RgbImage {
    let cx = DBig::from_str(CX_STR).unwrap().with_precision(prec).value();
    let cy = DBig::from_str(CY_STR).unwrap().with_precision(prec).value();

    let two = DBig::from(2);
    let four = DBig::from(4);

    let zoom = two.powi(IBig::from(z)).with_precision(prec).value();
    let view_w = (&four / &zoom).with_precision(prec).value();

    let aspect = (DBig::from(HEIGHT) / DBig::from(WIDTH))
        .with_precision(prec)
        .value();
    let view_h = (&view_w * &aspect).with_precision(prec).value();

    let dx = (&view_w / DBig::from(WIDTH)).with_precision(prec).value();
    let dy = (&view_h / DBig::from(HEIGHT)).with_precision(prec).value();

    let start_x = (&cx - (&view_w / &two)).with_precision(prec).value();
    let start_y = (&cy - (&view_h / &two)).with_precision(prec).value();

    // progress bar (cheap)
    let pb = ProgressBar::new(HEIGHT as u64);
    pb.set_style(
        ProgressStyle::with_template("{msg} {bar:40} {pos:>4}/{len:4}  ETA {eta}  ({per_sec})")
            .unwrap()
            .progress_chars("=>-"),
    );
    pb.set_message(format!("DBig z={z}"));

    let done_rows = Arc::new(AtomicUsize::new(0));
    let stop_flag = Arc::new(AtomicBool::new(false));

    let pb_ui = pb.clone();
    let done_ui = done_rows.clone();
    let stop_ui = stop_flag.clone();

    let ui_handle = thread::spawn(move || {
        while !stop_ui.load(Ordering::Relaxed) {
            pb_ui.set_position(done_ui.load(Ordering::Relaxed) as u64);
            thread::sleep(Duration::from_millis(120));
        }
        pb_ui.set_position(done_ui.load(Ordering::Relaxed) as u64);
        pb_ui.finish_and_clear();
    });

    // render
    let row_stride = (WIDTH as usize) * 3;
    let mut buf = vec![0u8; row_stride * (HEIGHT as usize)];

    buf.par_chunks_mut(row_stride)
        .enumerate()
        .for_each(|(py, row)| {
            let y = (&start_y + (&dy * DBig::from(py as u32)))
                .with_precision(prec)
                .value();

            let mut x = start_x.clone();

            for px in 0..(WIDTH as usize) {
                let it = mandelbrot_iter_dbig(&x, &y, max_iter);
                let rgb = get_cyclic_color(it, max_iter, 1.0, false);

                let col = px * 3;
                row[col] = rgb[0];
                row[col + 1] = rgb[1];
                row[col + 2] = rgb[2];

                x += &dx;
            }

            done_rows.fetch_add(1, Ordering::Relaxed);
        });

    stop_flag.store(true, Ordering::Relaxed);
    let _ = ui_handle.join();

    RgbImage::from_raw(WIDTH, HEIGHT, buf).unwrap()
}

fn mandelbrot_iter_dbig(cx: &DBig, cy: &DBig, max_iter: usize) -> f64 {
    let mut zx = DBig::ZERO;
    let mut zy = DBig::ZERO;
    let two = DBig::from(2);
    let four = DBig::from(4);

    let mut zx2 = DBig::ZERO;
    let mut zy2 = DBig::ZERO;

    for i in 0..max_iter {
        let mag2 = &zx2 + &zy2;

        if mag2 > four {
            let norm = mag2.to_f64().value();
            let log_zn = norm.ln() / 2.0;
            let nu = (log_zn / std::f64::consts::LN_2).ln() / std::f64::consts::LN_2;
            return i as f64 + 1.0 - nu;
        }

        let zx_new = &zx2 - &zy2 + cx;
        zy = (&zx * &zy * &two) + cy;
        zx = zx_new;

        zx2 = &zx * &zx;
        zy2 = &zy * &zy;
    }

    max_iter as f64
}

// =====================
// COLORING
// =====================
//
// - Normal mode: your cyclic palette
// - Prelude mode: “black cutoff” for fast-escape pixels (removes grey/purple background)
// - fade: scales brightness for smooth emergence from black
//
fn get_cyclic_color(iter: f64, max_iter: usize, fade: f64, prelude_mode: bool) -> [u8; 3] {
    // interior
    if iter >= max_iter as f64 {
        return PALETTE[0];
    }

    // Prelude background fix: make very-fast escapes black (so background stays black)
    if prelude_mode && iter < PRELUDE_BLACK_ESCAPE_CUTOFF {
        return PALETTE[0];
    }

    let scale = 25.0;
    let t = (iter / scale) % (PALETTE.len() as f64);

    let i1 = t.floor() as usize;
    let i2 = (i1 + 1) % PALETTE.len();
    let f = t - t.floor();

    let c1 = PALETTE[i1];
    let c2 = PALETTE[i2];

    let r = (c1[0] as f64 * (1.0 - f) + c2[0] as f64 * f) * fade;
    let g = (c1[1] as f64 * (1.0 - f) + c2[1] as f64 * f) * fade;
    let b = (c1[2] as f64 * (1.0 - f) + c2[2] as f64 * f) * fade;

    [r.clamp(0.0, 255.0) as u8, g.clamp(0.0, 255.0) as u8, b.clamp(0.0, 255.0) as u8]
}

// =====================
// SMALL MATH HELPERS
// =====================
fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}
fn smoothstep(x: f64) -> f64 {
    let x = x.clamp(0.0, 1.0);
    x * x * (3.0 - 2.0 * x)
}
