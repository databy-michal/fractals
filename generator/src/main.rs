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

// This is your "frame index" (0..=MAX_ZOOM). With STEPS_PER_OCTAVE=1 in index.html,
// MAX_ZOOM is also your maximum 2^z zoom exponent.
const MAX_ZOOM: u32 = 50;

// Output folder
const OUT_DIR: &str = "../tiles_2560x1440";

// Seahorse Valley center (more digits than your original)
const CX_STR: &str = "-0.743643887037151";
const CY_STR: &str = "0.13182590420533";

// Switch to DBig when f64 resolution gets risky.
// With 2560px width, f64 is often ok until ~z 42-43; use 40 as conservative.
const F64_MAX_ZOOM: u32 = 40;

// Filename format (matches your index.html frame_00000.png)
const FILE_PREFIX: &str = "frame_";
const FILE_DIGITS: usize = 5;
const FILE_EXT: &str = ".png";

// =====================
// COLOR PALETTE
// =====================
// Non-looping palette (your scheme)
// We also FIX the mapping so it does NOT clamp to last color at deep zooms.
const PALETTE_NONLOOP: [[u8; 3]; 5] = [
    [0x1c, 0x00, 0x19], // #1c0019 (near-black purple)
    [0x7c, 0x67, 0x99], // #7c6799 (medium purple)
    [0xf2, 0x8c, 0x1f], // #f28c1f (dark orange)
    [0xfe, 0xe4, 0x17], // #fee417 (gold)
    [0x79, 0x68, 0x77], // #796877 (dim grey)
];

// =====================
// HEURISTICS
// =====================

fn max_iter_for(z: u32) -> usize {
    // Increase iterations with zoom so details don't “wash out”.
    450usize + (z as usize) * 28usize
}

fn prec_digits_for(z: u32) -> usize {
    // Only used in DBig path.
    // Need grows ~ 0.301*z decimal digits (log10(2) per zoom), plus headroom.
    let need = (0.30103_f64 * (z as f64)).ceil() as usize + 35usize;
    need.max(50usize)
}

// =====================
// MAIN
// =====================

fn main() {
    fs::create_dir_all(OUT_DIR).unwrap();

    for z in 0..=MAX_ZOOM {
        let filename = format!(
            "{FILE_PREFIX}{:0width$}{FILE_EXT}",
            z,
            width = FILE_DIGITS
        );
        let path = format!("{OUT_DIR}/{filename}");

        if Path::new(&path).exists() {
            println!("⏭️  Skipping existing {path}");
            continue;
        }

        let max_iter = max_iter_for(z);

        println!("📸 Rendering z={z} ({WIDTH}x{HEIGHT}, max_iter={max_iter}) …");
        let t0 = Instant::now();

        let img = if z <= F64_MAX_ZOOM {
            render_f64(z, max_iter)
        } else {
            render_dbig(z, max_iter)
        };

        println!("⏱️  z={z} rendered in {:.2?}", t0.elapsed());
        img.save(&path).unwrap();
        println!("✅ Saved {path}");
    }

    println!("✅ Done! Tiles generated in {OUT_DIR}");
}

// =====================
// FAST PATH (f64)
// =====================

fn render_f64(z: u32, max_iter: usize) -> RgbImage {
    let cx: f64 = CX_STR.parse().unwrap();
    let cy: f64 = CY_STR.parse().unwrap();

    let zoom: f64 = 2.0_f64.powi(z as i32);
    let view_w: f64 = 4.0_f64 / zoom;

    // Keep aspect ratio correct
    let aspect: f64 = (HEIGHT as f64) / (WIDTH as f64);
    let view_h: f64 = view_w * aspect;

    let dx: f64 = view_w / (WIDTH as f64);
    let dy: f64 = view_h / (HEIGHT as f64);

    let start_x: f64 = cx - view_w * 0.5_f64;
    let start_y: f64 = cy - view_h * 0.5_f64;

    let row_stride = (WIDTH as usize) * 3usize;
    let mut buf = vec![0u8; row_stride * (HEIGHT as usize)];

    buf.par_chunks_mut(row_stride)
        .enumerate()
        .for_each(|(py, row)| {
            let y: f64 = start_y + (py as f64) * dy;
            let mut x: f64 = start_x;

            for px in 0..(WIDTH as usize) {
                let it: f64 = mandelbrot_iter_f64(x, y, max_iter);
                let rgb = get_color(it, max_iter).0;

                let col = px * 3usize;
                row[col] = rgb[0];
                row[col + 1] = rgb[1];
                row[col + 2] = rgb[2];

                x += dx;
            }
        });

    RgbImage::from_raw(WIDTH, HEIGHT, buf).unwrap()
}

fn mandelbrot_iter_f64(cx: f64, cy: f64, max_iter: usize) -> f64 {
    let mut zx: f64 = 0.0_f64;
    let mut zy: f64 = 0.0_f64;

    for i in 0..max_iter {
        let zx2: f64 = zx * zx;
        let zy2: f64 = zy * zy;
        let mag2: f64 = zx2 + zy2;

        if mag2 > 4.0_f64 {
            // Smooth coloring
            let log_zn: f64 = mag2.ln() / 2.0_f64;
            let nu: f64 = (log_zn / std::f64::consts::LN_2).ln() / std::f64::consts::LN_2;
            return (i as f64) + 1.0_f64 - nu;
        }

        let two_zx_zy: f64 = 2.0_f64 * zx * zy;
        zx = zx2 - zy2 + cx;
        zy = two_zx_zy + cy;
    }

    max_iter as f64
}

// =====================
// DEEP PATH (DBig)
// =====================

fn render_dbig(z: u32, max_iter: usize) -> RgbImage {
    let prec: usize = prec_digits_for(z);

    let cx: DBig = DBig::from_str(CX_STR).unwrap().with_precision(prec).value();
    let cy: DBig = DBig::from_str(CY_STR).unwrap().with_precision(prec).value();

    let two: DBig = DBig::from(2);
    let four: DBig = DBig::from(4);

    // FIX #2: powi expects IBig, not i64
    let zoom: DBig = two
        .powi(IBig::from(z))
        .with_precision(prec)
        .value();

    let view_w: DBig = (&four / &zoom).with_precision(prec).value();

    // aspect = HEIGHT / WIDTH (as DBig)
    let aspect: DBig = (DBig::from(HEIGHT) / DBig::from(WIDTH))
        .with_precision(prec)
        .value();
    let view_h: DBig = (&view_w * &aspect).with_precision(prec).value();

    let dx: DBig = (&view_w / DBig::from(WIDTH)).with_precision(prec).value();
    let dy: DBig = (&view_h / DBig::from(HEIGHT)).with_precision(prec).value();

    let half_w: DBig = (&view_w / &two).with_precision(prec).value();
    let half_h: DBig = (&view_h / &two).with_precision(prec).value();

    let start_x: DBig = (&cx - &half_w).with_precision(prec).value();
    let start_y: DBig = (&cy - &half_h).with_precision(prec).value();

    let row_stride = (WIDTH as usize) * 3usize;
    let mut buf = vec![0u8; row_stride * (HEIGHT as usize)];

    buf.par_chunks_mut(row_stride)
        .enumerate()
        .for_each(|(py, row)| {
            let y: DBig = (&start_y + (&dy * DBig::from(py as u32)))
                .with_precision(prec)
                .value();

            let mut x: DBig = start_x.clone();

            for px in 0..(WIDTH as usize) {
                let it: f64 = mandelbrot_iter_dbig(&x, &y, max_iter);
                let rgb = get_color(it, max_iter).0;

                let col = px * 3usize;
                row[col] = rgb[0];
                row[col + 1] = rgb[1];
                row[col + 2] = rgb[2];

                x += &dx;
            }
        });

    RgbImage::from_raw(WIDTH, HEIGHT, buf).unwrap()
}

fn mandelbrot_iter_dbig(cx: &DBig, cy: &DBig, max_iter: usize) -> f64 {
    let mut zx: DBig = DBig::ZERO;
    let mut zy: DBig = DBig::ZERO;

    let two: DBig = DBig::from(2);
    let four: DBig = DBig::from(4);

    for i in 0..max_iter {
        let zx2: DBig = &zx * &zx;
        let zy2: DBig = &zy * &zy;
        let mag2: DBig = &zx2 + &zy2;

        if mag2 > four {
            // Smooth coloring: convert only the magnitude to f64
            let norm: f64 = mag2.to_f64().value();
            let log_zn: f64 = norm.ln() / 2.0_f64;
            let nu: f64 = (log_zn / std::f64::consts::LN_2).ln() / std::f64::consts::LN_2;
            return (i as f64) + 1.0_f64 - nu;
        }

        // z = z^2 + c
        let zx_new: DBig = &zx2 - &zy2 + cx;
        zy = (&zx * &zy * &two) + cy;
        zx = zx_new;
    }

    max_iter as f64
}

// =====================
// COLOR MAPPING (IMPORTANT)
// =====================

fn get_color(iter: f64, max_iter: usize) -> image::Rgb<u8> {
    // Interior: near-black purple
    if iter >= max_iter as f64 {
        return image::Rgb(PALETTE_NONLOOP[0]);
    }

    // Normalize iteration into [0..1] relative to max_iter
    let mut t: f64 = (iter / (max_iter as f64)).clamp(0.0_f64, 1.0_f64);

    // Contrast curve: <1 pushes more colors into mid-range iterations
    t = t.powf(0.70_f64);

    let last: f64 = (PALETTE_NONLOOP.len() - 1) as f64;
    let pos: f64 = t * last;

    let i1: usize = pos.floor() as usize;
    let i2: usize = (i1 + 1).min(PALETTE_NONLOOP.len() - 1);
    let lerp: f64 = pos - (i1 as f64);

    let c1 = PALETTE_NONLOOP[i1];
    let c2 = PALETTE_NONLOOP[i2];

    let r: u8 = (c1[0] as f64 * (1.0_f64 - lerp) + c2[0] as f64 * lerp).round() as u8;
    let g: u8 = (c1[1] as f64 * (1.0_f64 - lerp) + c2[1] as f64 * lerp).round() as u8;
    let b: u8 = (c1[2] as f64 * (1.0_f64 - lerp) + c2[2] as f64 * lerp).round() as u8;

    image::Rgb([r, g, b])
}
