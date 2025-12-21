use dashu::float::DBig;
use dashu::integer::IBig;
use image::RgbImage;
use rayon::prelude::*;
use std::fs;
use std::path::Path;
use std::str::FromStr;
use std::time::Instant;

// ------------------------------
// OUTPUT / RENDER SETTINGS
// ------------------------------
const OUT_DIR: &str = "../tiles_2560x1440";

// 2560×1440
const WIDTH: u32 = 2560;
const HEIGHT: u32 = 1440;

// Seahorse valley center
const CX_STR: &str = "-0.74364386269";
const CY_STR: &str = "0.13182590271";

// integer octaves (2^z) from 0..MAX_ZOOM_EXP when FRAMES_PER_OCTAVE=1
const MAX_ZOOM_EXP: u32 = 50;

// More frames per octave => smoother transitions.
// NOTE: for *mathematically exact* deep-zoom stepping, keep this = 1.
// For animation smoothness (at shallow zooms), 4 or 8 looks nice.
const FRAMES_PER_OCTAVE: u32 = 1;

// Antialiasing: 1 = off, 2 = 2×2 supersampling (4 samples/pixel)
const AA: u32 = 1;

// Palette travel speed (iterations per palette segment)
const SEGMENT_LEN: f64 = 30.0;

// ------------------------------
// HYBRID ENGINE SWITCH
// ------------------------------
// Use f64 for zoom_factor < 2^40  (i.e. depth_log2 < 40).
// This matches the review suggestion and is conservative for 2560-wide images.
const F64_FASTPATH_MAX_LOG2: f64 = 40.0;

// ------------------------------
// HEURISTICS
// ------------------------------
fn max_iter_for_depth(depth_log2: f64) -> usize {
    // Scales with zoom depth. Tune if you want more/less detail.
    let base = 420.0;
    let per_octave = 90.0;
    (base + per_octave * depth_log2.max(0.0)).round() as usize
}

fn prec_digits_for_dbig(depth_log2: f64, max_dim: u32) -> usize {
    // Precision needed is driven by pixel_step ~ 4 / (zoom * max_dim).
    // digits ~ log10(zoom*max_dim) + safety_margin
    // zoom = 2^depth -> log10(zoom) = depth*log10(2)
    let safety_margin = 20.0;
    let need = depth_log2.max(0.0) * std::f64::consts::LOG10_2 + (max_dim as f64).log10() + 2.0;
    (safety_margin + need).ceil().max(30.0) as usize // floor at ~30 digits
}

// ------------------------------
// MAIN
// ------------------------------
fn main() {
    fs::create_dir_all(OUT_DIR).unwrap();

    let total_frames: u32 = MAX_ZOOM_EXP * FRAMES_PER_OCTAVE;

    println!(
        "🧩 Rendering {} frames at {}×{} into {} (AA={}, frames/octave={})",
        total_frames + 1,
        WIDTH,
        HEIGHT,
        OUT_DIR,
        AA,
        FRAMES_PER_OCTAVE
    );
    println!(
        "⚡ Hybrid mode: f64 for depth_log2 < {:.1}, DBig afterwards.",
        F64_FASTPATH_MAX_LOG2
    );

    for frame in 0..=total_frames {
        let depth_log2 = frame as f64 / FRAMES_PER_OCTAVE as f64;
        let max_iter = max_iter_for_depth(depth_log2);

        let path = format!("{}/frame_{:05}.png", OUT_DIR, frame);
        if Path::new(&path).exists() {
            println!("⏭️  Skipping existing {}", path);
            continue;
        }

        let t0 = Instant::now();

        let img = if depth_log2 < F64_FASTPATH_MAX_LOG2 {
            println!(
                "📸 frame={} depth=2^{:.3} max_iter={}  => FAST f64",
                frame, depth_log2, max_iter
            );
            render_f64(depth_log2, WIDTH, HEIGHT, max_iter, CX_STR, CY_STR)
        } else {
            let prec = prec_digits_for_dbig(depth_log2, WIDTH.max(HEIGHT));
            println!(
                "📸 frame={} depth=2^{:.3} max_iter={}  => DEEP DBig (prec={} digits)",
                frame, depth_log2, max_iter, prec
            );
            render_dbig(frame, depth_log2, WIDTH, HEIGHT, max_iter, prec, CX_STR, CY_STR)
        };

        println!("⏱️  frame={} rendered in {:.2?}", frame, t0.elapsed());
        img.save(&path).unwrap();
        println!("✅ Saved {}", path);
    }

    println!("✅ Done!");
}

// ------------------------------
// FAST PATH (f64)
// ------------------------------
fn render_f64(
    depth_log2: f64,
    width: u32,
    height: u32,
    max_iter: usize,
    cx_str: &str,
    cy_str: &str,
) -> RgbImage {
    let cx: f64 = cx_str.parse().unwrap();
    let cy: f64 = cy_str.parse().unwrap();

    let zoom = 2.0_f64.powf(depth_log2);

    let view_w = 4.0 / zoom;
    let aspect = height as f64 / width as f64;
    let view_h = view_w * aspect;

    let step_x = view_w / width as f64;
    let step_y = view_h / height as f64;

    let start_x = cx - view_w / 2.0;
    let start_y = cy - view_h / 2.0;

    let row_stride = (width as usize) * 3;
    let mut buf = vec![0u8; (height as usize) * row_stride];

    buf.par_chunks_mut(row_stride)
        .enumerate()
        .for_each(|(py_usize, row)| {
            let py = py_usize as u32;

            // pixel center y
            let y_center = start_y + (py as f64 + 0.5) * step_y;

            for px in 0..width {
                let x_center = start_x + (px as f64 + 0.5) * step_x;

                let rgb = if AA == 2 {
                    // 2×2 supersampling around the pixel center
                    let ox = step_x * 0.25;
                    let oy = step_y * 0.25;

                    let c1 = get_color(mandelbrot_mu_f64(x_center - ox, y_center - oy, max_iter), max_iter);
                    let c2 = get_color(mandelbrot_mu_f64(x_center + ox, y_center - oy, max_iter), max_iter);
                    let c3 = get_color(mandelbrot_mu_f64(x_center - ox, y_center + oy, max_iter), max_iter);
                    let c4 = get_color(mandelbrot_mu_f64(x_center + ox, y_center + oy, max_iter), max_iter);

                    let r = ((c1[0] as u16 + c2[0] as u16 + c3[0] as u16 + c4[0] as u16) / 4) as u8;
                    let g = ((c1[1] as u16 + c2[1] as u16 + c3[1] as u16 + c4[1] as u16) / 4) as u8;
                    let b = ((c1[2] as u16 + c2[2] as u16 + c3[2] as u16 + c4[2] as u16) / 4) as u8;

                    image::Rgb([r, g, b])
                } else {
                    get_color(mandelbrot_mu_f64(x_center, y_center, max_iter), max_iter)
                };

                let col = (px as usize) * 3;
                row[col] = rgb[0];
                row[col + 1] = rgb[1];
                row[col + 2] = rgb[2];
            }
        });

    RgbImage::from_raw(width, height, buf).unwrap()
}

fn mandelbrot_mu_f64(cx: f64, cy: f64, max_iter: usize) -> f64 {
    let mut zx = 0.0_f64;
    let mut zy = 0.0_f64;

    for i in 0..max_iter {
        let zx2 = zx * zx;
        let zy2 = zy * zy;
        let mag2 = zx2 + zy2;

        if mag2 > 4.0 {
            // smooth coloring: mu = i + 1 - log2(log(|z|))
            let log_zn = mag2.ln() / 2.0; // ln(|z|)
            let nu = (log_zn / std::f64::consts::LN_2).ln() / std::f64::consts::LN_2;
            return i as f64 + 1.0 - nu;
        }

        let new_zx = zx2 - zy2 + cx;
        zy = 2.0 * zx * zy + cy;
        zx = new_zx;
    }

    max_iter as f64
}

// ------------------------------
// DEEP PATH (DBig)
// ------------------------------
fn render_dbig(
    frame: u32,
    depth_log2: f64,
    width: u32,
    height: u32,
    max_iter: usize,
    prec: usize,
    cx_str: &str,
    cy_str: &str,
) -> RgbImage {
    let cx: DBig = DBig::from_str(cx_str).unwrap().with_precision(prec).value();
    let cy: DBig = DBig::from_str(cy_str).unwrap().with_precision(prec).value();

    let two: DBig = DBig::from(2);
    let four: DBig = DBig::from(4);

    // zoom_factor
    let zoom_factor: DBig = if FRAMES_PER_OCTAVE == 1 {
        two.powi(IBig::from(frame)).with_precision(prec).value()
    } else {
        // Approximate 2^(1/F) using f64, then lift to DBig (sufficient for "switch to DBig only at deep zooms")
        let base_f64 = 2.0_f64.powf(1.0 / FRAMES_PER_OCTAVE as f64);
        let base_str = format!("{:.80}", base_f64);
        let base: DBig = DBig::from_str(&base_str).unwrap().with_precision(prec).value();
        base.powi(IBig::from(frame)).with_precision(prec).value()
    };

    // view_w = 4 / zoom
    let view_w: DBig = (&four / &zoom_factor).with_precision(prec).value();

    // view_h = view_w * aspect
    let aspect_str = format!("{:.40}", (height as f64) / (width as f64));
    let aspect: DBig = DBig::from_str(&aspect_str).unwrap().with_precision(prec).value();
    let view_h: DBig = (&view_w * &aspect).with_precision(prec).value();

    let step_x: DBig = (&view_w / DBig::from(width)).with_precision(prec).value();
    let step_y: DBig = (&view_h / DBig::from(height)).with_precision(prec).value();

    let half_w: DBig = (&view_w / &two).with_precision(prec).value();
    let half_h: DBig = (&view_h / &two).with_precision(prec).value();

    let start_x: DBig = (&cx - &half_w).with_precision(prec).value();
    let start_y: DBig = (&cy - &half_h).with_precision(prec).value();

    let half_step_x: DBig = (&step_x / &two).with_precision(prec).value();
    let half_step_y: DBig = (&step_y / &two).with_precision(prec).value();

    let quarter_step_x: DBig = (&step_x / DBig::from(4)).with_precision(prec).value();
    let quarter_step_y: DBig = (&step_y / DBig::from(4)).with_precision(prec).value();

    let row_stride = (width as usize) * 3;
    let mut buf = vec![0u8; (height as usize) * row_stride];

    buf.par_chunks_mut(row_stride)
        .enumerate()
        .for_each(|(py_usize, row)| {
            let py = py_usize as u32;

            let y_center: DBig = (&start_y + (&step_y * DBig::from(py)) + &half_step_y)
                .with_precision(prec)
                .value();

            let mut x_center: DBig = (&start_x + &half_step_x).with_precision(prec).value();

            for px in 0..width {
                let rgb = if AA == 2 {
                    let x_m = (&x_center - &quarter_step_x).with_precision(prec).value();
                    let x_p = (&x_center + &quarter_step_x).with_precision(prec).value();
                    let y_m = (&y_center - &quarter_step_y).with_precision(prec).value();
                    let y_p = (&y_center + &quarter_step_y).with_precision(prec).value();

                    let c1 = get_color(mandelbrot_mu_dbig(&x_m, &y_m, max_iter), max_iter);
                    let c2 = get_color(mandelbrot_mu_dbig(&x_p, &y_m, max_iter), max_iter);
                    let c3 = get_color(mandelbrot_mu_dbig(&x_m, &y_p, max_iter), max_iter);
                    let c4 = get_color(mandelbrot_mu_dbig(&x_p, &y_p, max_iter), max_iter);

                    let r = ((c1[0] as u16 + c2[0] as u16 + c3[0] as u16 + c4[0] as u16) / 4) as u8;
                    let g = ((c1[1] as u16 + c2[1] as u16 + c3[1] as u16 + c4[1] as u16) / 4) as u8;
                    let b = ((c1[2] as u16 + c2[2] as u16 + c3[2] as u16 + c4[2] as u16) / 4) as u8;
                    image::Rgb([r, g, b])
                } else {
                    get_color(mandelbrot_mu_dbig(&x_center, &y_center, max_iter), max_iter)
                };

                let col = (px as usize) * 3;
                row[col] = rgb[0];
                row[col + 1] = rgb[1];
                row[col + 2] = rgb[2];

                x_center += &step_x;
            }
        });

    RgbImage::from_raw(width, height, buf).unwrap()
}

fn mandelbrot_mu_dbig(cx: &DBig, cy: &DBig, max_iter: usize) -> f64 {
    let mut zx = DBig::ZERO;
    let mut zy = DBig::ZERO;
    let mut zx2 = DBig::ZERO;
    let mut zy2 = DBig::ZERO;

    let four = DBig::from(4);
    let two = DBig::from(2);

    for i in 0..max_iter {
        let mag2 = &zx2 + &zy2;
        if mag2 > four {
            // escape happens near ~4, so f64 conversion here is fine for smooth coloring
            let norm_sqr = mag2.to_f64().value();
            let log_zn = norm_sqr.ln() / 2.0;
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

// ------------------------------
// COLORING (unchanged palette idea)
// ------------------------------
const PALETTE_NONLOOP: [[u8; 3]; 5] = [
    [0x1c, 0x00, 0x19], // #1c0019
    [0x7c, 0x67, 0x99], // #7c6799
    [0xf2, 0x8c, 0x1f], // #f28c1f
    [0xfe, 0xe4, 0x17], // #fee417
    [0x79, 0x68, 0x77], // #796877
];

fn get_color(iter: f64, max_iter: usize) -> image::Rgb<u8> {
    if iter >= max_iter as f64 {
        return image::Rgb([0x1c, 0x00, 0x19]);
    }

    let pos = (iter / SEGMENT_LEN).clamp(0.0, (PALETTE_NONLOOP.len() - 1) as f64);

    let i1 = pos.floor() as usize;
    let i2 = (i1 + 1).min(PALETTE_NONLOOP.len() - 1);
    let t = pos - (i1 as f64);

    let c1 = PALETTE_NONLOOP[i1];
    let c2 = PALETTE_NONLOOP[i2];

    let r = (c1[0] as f64 * (1.0 - t) + c2[0] as f64 * t).round() as u8;
    let g = (c1[1] as f64 * (1.0 - t) + c2[1] as f64 * t).round() as u8;
    let b = (c1[2] as f64 * (1.0 - t) + c2[2] as f64 * t).round() as u8;

    image::Rgb([r, g, b])
}
