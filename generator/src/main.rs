use indicatif::{ProgressBar, ProgressStyle};
use std::sync::{
    Arc,
    atomic::{AtomicBool, AtomicUsize, Ordering},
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

// Deepest frame you want to generate right now (your “barrier”)
const MAIN_MAX_ZOOM: u32 = 45;

// Output folder
const OUT_DIR: &str = "../tiles_2560x1440";

// Center (keep as strings for DBig parsing)
const CX_STR: &str = "-0.743643887037151";
const CY_STR: &str = "0.13182590420533";

// Switch to DBig when needed for main zooms
const F64_MAX_ZOOM: u32 = 37;

// Filename settings
const FILE_PREFIX: &str = "frame_";
const FILE_DIGITS: usize = 5;
const FILE_EXT: &str = ".png";

// =====================
// LOOP PRELUDE (APPENDED TAIL)
// =====================

// How many pure-black frames after MAIN_MAX_ZOOM
const PRELUDE_BLACK_FRAMES: u32 = 6;

// Zoomed-out growth frames use exponent in base-2 zoom:
// exp=-7 is far zoomed-out (tiny set), exp=-1 is close-ish.
// Then wrap to exp=0 which is exactly your frame_00000.
const PRELUDE_MIN_EXP: i32 = -7;
const PRELUDE_MAX_EXP: i32 = -1;

// cheap iterations for zoomed-out prelude (fast)
const PRELUDE_MAX_ITER: usize = 260;

// =====================
// COLOR PALETTE
// =====================
const PALETTE: [[u8; 3]; 5] = [
    [0x1c, 0x00, 0x19], // #1c0019 (Deep Purple)
    [0x7c, 0x67, 0x99], // #7c6799 (Lavender)
    [0xf2, 0x8c, 0x1f], // #f28c1f (Orange)
    [0xfe, 0xe4, 0x17], // #fee417 (Gold)
    [0x79, 0x68, 0x77], // #796877 (Grey-Pink)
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
// MAIN
// =====================

fn main() {
    fs::create_dir_all(OUT_DIR).unwrap();

    println!(
        "🚀 Main: frame_00000..frame_{:05} ({}x{})",
        MAIN_MAX_ZOOM, WIDTH, HEIGHT
    );
    println!(
        "⚙️  Hybrid Engine: f64 (z=0..{}), DBig (z={}..{})",
        F64_MAX_ZOOM, F64_MAX_ZOOM + 1, MAIN_MAX_ZOOM
    );

    // ---- (A) MAIN FRAMES ----
    for z in 0..=MAIN_MAX_ZOOM {
        let max_iter = max_iter_for(z);

        let t0 = Instant::now();
        let engine_label;

        let img = if z <= F64_MAX_ZOOM {
            engine_label = "f64";
            render_f64_z(z, max_iter)
        } else {
            let prec = prec_digits_for(z);
            engine_label = "DBig";
            print!("[prec: {}] ", prec);
            render_dbig(z, max_iter, prec)
        };

        let duration = t0.elapsed();

        if save_frame(z, img) {
            println!(
                "📸 z={:<2} | iter={:<4} | {} | {:.2?}",
                z, max_iter, engine_label, duration
            );
        }
    }

    // ---- (B) APPENDED PRELUDE (black -> tiny set grows) ----
    let last = generate_appended_prelude(MAIN_MAX_ZOOM);

    println!("✅ Done! Tiles in {OUT_DIR}");
    println!("➡️  index.html: set MAX_FRAME = {}", last);
}

fn frame_filename(i: u32) -> String {
    format!("{FILE_PREFIX}{:0width$}{FILE_EXT}", i, width = FILE_DIGITS)
}

fn frame_path(i: u32) -> String {
    format!("{OUT_DIR}/{}", frame_filename(i))
}

fn save_frame(i: u32, img: RgbImage) -> bool {
    let path = frame_path(i);
    if Path::new(&path).exists() {
        // skip silently or log if you prefer
        // println!("⏭️  Skipping existing {path}");
        return false;
    }
    img.save(&path).unwrap();
    println!("✅ Saved {path}");
    true
}

// =====================
// APPENDED PRELUDE GENERATION
// =====================

fn generate_appended_prelude(main_last: u32) -> u32 {
    let mut idx = main_last + 1;

    println!(
        "🌑 Prelude: {} black frames starting at frame_{:05}",
        PRELUDE_BLACK_FRAMES, idx
    );

    // (1) pure black frames
    for _ in 0..PRELUDE_BLACK_FRAMES {
        let img = render_solid(PALETTE[0]);
        save_frame(idx, img);
        idx += 1;
    }

    // (2) zoomed-out growth frames (all f64, very fast)
    println!(
        "🌌 Prelude: zoomed-out growth exp={}..{} starting at frame_{:05}",
        PRELUDE_MIN_EXP, PRELUDE_MAX_EXP, idx
    );

    for exp in PRELUDE_MIN_EXP..=PRELUDE_MAX_EXP {
        let img = render_f64_exp(exp, PRELUDE_MAX_ITER);
        save_frame(idx, img);
        idx += 1;
    }

    // last valid frame index
    idx - 1
}

fn render_solid(rgb: [u8; 3]) -> RgbImage {
    let mut buf = vec![0u8; (WIDTH as usize) * (HEIGHT as usize) * 3];
    buf.par_chunks_mut(3).for_each(|px| px.copy_from_slice(&rgb));
    RgbImage::from_raw(WIDTH, HEIGHT, buf).unwrap()
}

// =====================
// FAST PATH (f64) — main zooms by integer z (exp=z)
// =====================

fn render_f64_z(z: u32, max_iter: usize) -> RgbImage {
    render_f64_exp(z as i32, max_iter)
}

// f64 renderer that supports negative exponents too (used by prelude)
fn render_f64_exp(exp: i32, max_iter: usize) -> RgbImage {
    let cx: f64 = CX_STR.parse().unwrap();
    let cy: f64 = CY_STR.parse().unwrap();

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
                let val = mandelbrot_iter_f64(x, y, max_iter);
                let rgb = get_cyclic_color(val, max_iter);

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
// DEEP PATH (DBig) — unchanged from your version, with progress bar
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

    // Progress bar (cheap)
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

    // Render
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
                let val = mandelbrot_iter_dbig(&x, &y, max_iter);
                let rgb = get_cyclic_color(val, max_iter);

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
// CYCLIC COLOR MAPPING
// =====================

fn get_cyclic_color(iter: f64, max_iter: usize) -> [u8; 3] {
    if iter >= max_iter as f64 {
        return PALETTE[0];
    }

    let scale = 25.0;
    let smoothed = iter / scale;

    let len = PALETTE.len() as f64;
    let t = smoothed % len;

    let i1 = t.floor() as usize;
    let i2 = (i1 + 1) % PALETTE.len();
    let f = t - t.floor();

    let c1 = PALETTE[i1];
    let c2 = PALETTE[i2];

    [
        (c1[0] as f64 * (1.0 - f) + c2[0] as f64 * f) as u8,
        (c1[1] as f64 * (1.0 - f) + c2[1] as f64 * f) as u8,
        (c1[2] as f64 * (1.0 - f) + c2[2] as f64 * f) as u8,
    ]
}
