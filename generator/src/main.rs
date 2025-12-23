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

// Maximum zoom exponent (2^50)
const MAX_ZOOM: u32 = 50;

// Output folder
const OUT_DIR: &str = "../tiles_2560x1440";

// Seahorse Valley center (high precision for deep zoom)
const CX_STR: &str = "-0.743643887037151";
const CY_STR: &str = "0.13182590420533";

// ENGINE SWITCH THRESHOLD
// We switch to DBig at z=28.
// Why? f64 has ~15 decimal digits of precision.
// At z=28, we use about 9 digits just for coordinates, leaving only 6 for the math.
// Going much further causes the "black screen" or "blocky pixel" errors you saw.
const F64_MAX_ZOOM: u32 = 37;

// Filename settings
const FILE_PREFIX: &str = "frame_";
const FILE_DIGITS: usize = 5;
const FILE_EXT: &str = ".png";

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
    // We increase iterations deeper in the set to resolve finer details.
    // Formula: Base 450 + 50 per zoom level
    450 + (z as usize) * 50
}

fn prec_digits_for(z: u32) -> usize {
    // OPTIMIZATION: Tightly calculated precision.
    // We don't just guess "50". We calculate exactly what's needed.
    // Log10(2) is approx 0.301.
    // digits_needed = (zoom_level * 0.301) + (log10(screen_width)) + buffer

    // At z=30: 9 + 3.4 + 12 = ~25 digits
    // At z=50: 15 + 3.4 + 12 = ~31 digits
    // This keeps the numbers "small" in memory, making DBig faster.

    let digits = (z as f64 * 0.30103).ceil() as usize;
    let screen_dims = 4; // log10(2560) is approx 3.4, round up to 4
    let buffer = 12;     // Extra padding to avoid noise

    (digits + screen_dims + buffer).max(20)
}

// =====================
// MAIN
// =====================

fn main() {
    fs::create_dir_all(OUT_DIR).unwrap();

    println!("🚀 Starting render: {} frames, {}x{}", MAX_ZOOM + 1, WIDTH, HEIGHT);
    println!("⚙️  Hybrid Engine: f64 (z=0..{}), DBig (z={}..{})", F64_MAX_ZOOM, F64_MAX_ZOOM+1, MAX_ZOOM);

    for z in 0..=MAX_ZOOM {
        let filename = format!("{FILE_PREFIX}{:0width$}{FILE_EXT}", z, width = FILE_DIGITS);
        let path = format!("{OUT_DIR}/{filename}");

        if Path::new(&path).exists() {
            println!("⏭️  Skipping existing {path}");
            continue;
        }

        let max_iter = max_iter_for(z);

        let t0 = Instant::now();
        let engine_label;

        let img = if z <= F64_MAX_ZOOM {
            engine_label = "f64";
            render_f64(z, max_iter)
        } else {
            let prec = prec_digits_for(z);
            engine_label = "DBig";
            // We print precision so you can see it growing slowly
            print!("[prec: {}] ", prec);
            render_dbig(z, max_iter, prec)
        };

        let duration = t0.elapsed();
        println!(
            "📸 z={:<2} | iter={:<4} | {} | {:.2?}",
            z, max_iter, engine_label, duration
        );

        img.save(&path).unwrap();
    }

    println!("✅ Done! Tiles generated in {OUT_DIR}");
}

// =====================
// FAST PATH (f64)
// =====================

fn render_f64(z: u32, max_iter: usize) -> RgbImage {
    let cx: f64 = CX_STR.parse().unwrap();
    let cy: f64 = CY_STR.parse().unwrap();

    let zoom = 2.0_f64.powi(z as i32);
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
        // Fix: Explicitly declare this sum as f64 so .ln() works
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
// DEEP PATH (DBig)
// =====================

fn render_dbig(z: u32, max_iter: usize, prec: usize) -> RgbImage {
    // Parse coordinates with exact needed precision
    let cx = DBig::from_str(CX_STR).unwrap().with_precision(prec).value();
    let cy = DBig::from_str(CY_STR).unwrap().with_precision(prec).value();

    let two = DBig::from(2);
    let four = DBig::from(4);

    // zoom = 2^z
    let zoom = two.powi(IBig::from(z)).with_precision(prec).value();

    // view_w = 4 / zoom
    let view_w = (&four / &zoom).with_precision(prec).value();

    // aspect ratio
    let aspect = (DBig::from(HEIGHT) / DBig::from(WIDTH))
        .with_precision(prec)
        .value();
    let view_h = (&view_w * &aspect).with_precision(prec).value();

    let dx = (&view_w / DBig::from(WIDTH)).with_precision(prec).value();
    let dy = (&view_h / DBig::from(HEIGHT)).with_precision(prec).value();

    let start_x = (&cx - (&view_w / &two)).with_precision(prec).value();
    let start_y = (&cy - (&view_h / &two)).with_precision(prec).value();

    // -------------------------
    // Progress bar (cheap)
    // -------------------------
    let pb = ProgressBar::new(HEIGHT as u64);
    pb.set_style(
        ProgressStyle::with_template(
            "{msg} {bar:40} {pos:>4}/{len:4}  ETA {eta}  ({per_sec})",
        )
            .unwrap()
            .progress_chars("=>-"),
    );
    pb.set_message(format!("DBig z={z}"));

    let done_rows = Arc::new(AtomicUsize::new(0));
    let stop_flag = Arc::new(AtomicBool::new(false));

    // UI updater thread: reads atomics, updates bar occasionally
    let pb_ui = pb.clone();
    let done_ui = done_rows.clone();
    let stop_ui = stop_flag.clone();

    let ui_handle = thread::spawn(move || {
        while !stop_ui.load(Ordering::Relaxed) {
            let d = done_ui.load(Ordering::Relaxed) as u64;
            pb_ui.set_position(d);
            thread::sleep(Duration::from_millis(120)); // ~8 updates/sec
        }
        // final update
        let d = done_ui.load(Ordering::Relaxed) as u64;
        pb_ui.set_position(d);
        pb_ui.finish_and_clear();
    });

    // -------------------------
    // Render
    // -------------------------
    let row_stride = (WIDTH as usize) * 3;
    let mut buf = vec![0u8; row_stride * (HEIGHT as usize)];

    buf.par_chunks_mut(row_stride)
        .enumerate()
        .for_each(|(py, row)| {
            // y = start_y + py * dy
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

            // One cheap atomic increment per completed row
            done_rows.fetch_add(1, Ordering::Relaxed);
        });

    // Stop UI thread + join
    stop_flag.store(true, Ordering::Relaxed);
    let _ = ui_handle.join();

    RgbImage::from_raw(WIDTH, HEIGHT, buf).unwrap()
}


fn mandelbrot_iter_dbig(cx: &DBig, cy: &DBig, max_iter: usize) -> f64 {
    let mut zx = DBig::ZERO;
    let mut zy = DBig::ZERO;
    let two = DBig::from(2);
    let four = DBig::from(4);

    // Optimization: Pre-allocate zx2/zy2 to avoid re-allocating inside loop?
    // Dashu handles this reasonably well, but we use value() to strip precision context overhead.
    let mut zx2 = DBig::ZERO;
    let mut zy2 = DBig::ZERO;

    for i in 0..max_iter {
        let mag2 = &zx2 + &zy2;

        if mag2 > four {
            // Only convert to f64 at the very end for smoothing
            let norm = mag2.to_f64().value();
            let log_zn = norm.ln() / 2.0;
            let nu = (log_zn / std::f64::consts::LN_2).ln() / std::f64::consts::LN_2;
            return i as f64 + 1.0 - nu;
        }

        // z = z^2 + c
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

fn get_cyclic_color(iter: f64, max_iter: usize) -> image::Rgb<u8> {
    // 1. Interior is black
    if iter >= max_iter as f64 {
        return image::Rgb(PALETTE[0]);
    }

    // 2. Cyclic Logic
    // This effectively says: "Cycle through the palette every 250 iterations"
    // Adjust 'scale' to make bands tighter (lower) or wider (higher).
    let scale = 25.0;
    let smoothed = iter / scale;

    // Modulo arithmetic to loop the palette
    let len = PALETTE.len() as f64;

    // We want a smooth gradient.
    // 't' is the position in the palette (e.g., 3.45 means color 3, 45% towards color 4)
    let t = smoothed % len;

    let i1 = t.floor() as usize;
    let i2 = (i1 + 1) % PALETTE.len(); // Wrap around to 0
    let f = t - t.floor();             // Fractional part for interpolation

    let c1 = PALETTE[i1];
    let c2 = PALETTE[i2];

    let r = (c1[0] as f64 * (1.0 - f) + c2[0] as f64 * f) as u8;
    let g = (c1[1] as f64 * (1.0 - f) + c2[1] as f64 * f) as u8;
    let b = (c1[2] as f64 * (1.0 - f) + c2[2] as f64 * f) as u8;

    image::Rgb([r, g, b])
}