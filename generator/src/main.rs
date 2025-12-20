use dashu::float::DBig;
use dashu::integer::IBig;
use image::{Rgb, RgbImage};
use rayon::prelude::*;
use std::fs;
use std::path::Path;
use std::str::FromStr;
use std::time::Instant;

fn prec_digits_for(z: u32, size: u32) -> usize {
    // Heuristic: increase precision with zoom depth so pixel_step doesn't collapse.
    let base = 70usize;
    let extra = (z as usize) * 2;
    let extra_size = (size as usize).ilog2() as usize;
    base + extra + extra_size
}

fn main() {
    // --- TROUBLESHOOT SETTINGS (FAST) ---
    let max_zoom: u32 = 10;     // was 50
    let img_size: u32 = 512;    // was 2048
    let max_iter: usize = 200;  // was 1400

    // Seahorse valley center (fixed target)
    let cx_str = "-0.74364386269";
    let cy_str = "0.13182590271";

    fs::create_dir_all("../tiles").unwrap();

    for z in 0..=max_zoom {
        let path = format!("../tiles/{}.png", z);
        if Path::new(&path).exists() {
            println!("⏭️  Skipping existing {}", path);
            continue;
        }

        println!("📸 Rendering z={} ...", z);
        let t0 = Instant::now();

        let img = render_centered_image(z, img_size, max_iter, cx_str, cy_str);

        let elapsed = t0.elapsed();
        println!("⏱️  z={} rendered in {:.2?}", z, elapsed);

        img.save(&path).unwrap();
        println!("✅ Saved {}", path);
    }

    println!("✅ Done! Troubleshoot image stack generated.");
}

fn render_centered_image(
    z: u32,
    size: u32,
    max_iter: usize,
    cx_str: &str,
    cy_str: &str,
) -> RgbImage {
    let prec = prec_digits_for(z, size);

    // NOTE: with_precision(..) returns an Approximation wrapper; .value() unwraps to DBig.
    let cx: DBig = DBig::from_str(cx_str).unwrap().with_precision(prec).value();
    let cy: DBig = DBig::from_str(cy_str).unwrap().with_precision(prec).value();

    let two: DBig = DBig::from(2);
    let four: DBig = DBig::from(4);

    let zoom_factor: DBig = two.powi(IBig::from(z)).with_precision(prec).value();
    let view_width: DBig = (four / &zoom_factor).with_precision(prec).value();
    let pixel_step: DBig = (&view_width / DBig::from(size)).with_precision(prec).value();

    let half_width: DBig = (&view_width / &two).with_precision(prec).value();
    let start_x: DBig = (&cx - &half_width).with_precision(prec).value();
    let start_y: DBig = (&cy - &half_width).with_precision(prec).value();

    // Parallelize by rows safely using par_chunks_mut
    let row_stride = (size as usize) * 3;
    let mut buf = vec![0u8; (size as usize) * row_stride];

    buf.par_chunks_mut(row_stride)
        .enumerate()
        .for_each(|(py_usize, row)| {
            let py = py_usize as u32;

            let y: DBig = (&start_y + (&pixel_step * DBig::from(py)))
                .with_precision(prec)
                .value();

            let mut x = start_x.clone();

            for px in 0..size {
                let it = mandelbrot_iter(&x, &y, max_iter);
                let c = get_color(it, max_iter);

                let col = (px as usize) * 3;
                row[col] = c[0];
                row[col + 1] = c[1];
                row[col + 2] = c[2];

                x += &pixel_step; // incremental stepping
            }
        });

    RgbImage::from_raw(size, size, buf).unwrap()
}

fn mandelbrot_iter(cx: &DBig, cy: &DBig, max_iter: usize) -> f64 {
    let mut zx = DBig::ZERO;
    let mut zy = DBig::ZERO;
    let mut zx2 = DBig::ZERO;
    let mut zy2 = DBig::ZERO;

    let four = DBig::from(4);
    let two = DBig::from(2);

    for i in 0..max_iter {
        let mag2 = &zx2 + &zy2;
        if mag2 > four {
            // Smooth-ish coloring
            let norm_sqr = mag2.to_f64().value();
            let log_zn = norm_sqr.ln() / 2.0;
            let nu = (log_zn / 2.0_f64.ln()).ln() / 2.0_f64.ln();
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

// -----------------------------------------------------------------------------
// PALETTE (taken directly from your CSS :root variables)
//
// From the CSS you pasted:
//   --black:         #1c0019
//   --dim-grey:      #796877
//   --dark-orange:   #f28c1f
//   --medium-purple: #7c6799
//   --gold:          #fee417
//
// Hex -> RGB conversion reminder:
//   #RRGGBB means:
//     R = 0xRR (0..255), G = 0xGG (0..255), B = 0xBB (0..255)
//
// So e.g. #1c0019 -> (0x1c, 0x00, 0x19) -> (28, 0, 25)
// -----------------------------------------------------------------------------

const CSS_BLACK: [u8; 3]      = [0x1c, 0x00, 0x19]; // #1c0019  (28, 0, 25)
const CSS_DIM_GREY: [u8; 3]   = [0x79, 0x68, 0x77]; // #796877  (121, 104, 119)
const CSS_ORANGE: [u8; 3]     = [0xf2, 0x8c, 0x1f]; // #f28c1f  (242, 140, 31)
const CSS_PURPLE: [u8; 3]     = [0x7c, 0x67, 0x99]; // #7c6799  (124, 103, 153)
const CSS_GOLD: [u8; 3]       = [0xfe, 0xe4, 0x17]; // #fee417  (254, 228, 23)

// We want emphasis on dark/black, then purple, then orange.
// "Gold" is a nice highlight, dim-grey is a calmer bridge.
// We repeat black at the end so the gradient can "return to dark" smoothly.
//
// IMPORTANT: the palette is *cyclic* (wraps around), so last->first also blends.
const PALETTE: [[u8; 3]; 6] = [
    CSS_BLACK,    // index 0  -> --black         (#1c0019)
    CSS_PURPLE,   // index 1  -> --medium-purple (#7c6799)
    CSS_ORANGE,   // index 2  -> --dark-orange   (#f28c1f)
    CSS_GOLD,     // index 3  -> --gold          (#fee417)
    CSS_DIM_GREY, // index 4  -> --dim-grey      (#796877)
    CSS_BLACK,    // index 5  -> --black         (#1c0019)  (repeat for smoother loop)
];

// -----------------------------------------------------------------------------
// COLORING EXPLANATION (how pixels get their RGB)
//
// 1) mandelbrot_iter(..) returns "iter" as an f64.
//    - If a point is *inside* the Mandelbrot set, we return iter = max_iter.
//      => we color it black (solid interior).
//    - If it escapes, we return a *smooth* (fractional) iteration count,
//      like 42.37 instead of exactly 42.
//      This fractional part is what removes harsh "bands" and gives gradients.
//
// 2) get_color(iter, max_iter) maps that smooth number to a position in a
//    looping palette.
//
//    Think of the palette as stops on a circular gradient:
//      [0] black -> [1] purple -> [2] orange -> [3] gold -> [4] dim-grey -> [5] black -> back to [0] black ...
//
// 3) We choose a "cycle length" that controls how fast colors change:
//      t = iter / CYCLE_LEN
//
//    - CYCLE_LEN = 30.0 means: ~30 iterations to move by *one* palette step.
//      Smaller (e.g. 10) => faster color changes (more stripes).
//      Bigger  (e.g. 80) => slower color changes (broad smooth areas).
//
// 4) We split t into:
//      base = floor(t)        -> which palette segment we are in
//      lerp = fractional(t)   -> how far we are between two colors (0..1)
//
//    Example:
//      t = 2.25
//        base = 2    => we are between PALETTE[2] and PALETTE[3]
//        lerp = 0.25 => 25% of the way from color[2] toward color[3]
//
// 5) We linearly interpolate (LERP) each RGB channel independently:
//      channel = c1*(1-lerp) + c2*lerp
//
//    This is a simple, very tweakable approach.
//    (Later we can switch to HSV/HSL interpolation if you want different vibes.)
// -----------------------------------------------------------------------------

fn get_color(iter: f64, max_iter: usize) -> image::Rgb<u8> {
    // --- 0) Interior of the set ---
    // Points that never escaped (iter == max_iter) are considered "inside".
    // We render the interior as pure black/dark:
    if iter >= max_iter as f64 {
        return image::Rgb(CSS_BLACK);
    }

    // --- 1) Control how quickly colors cycle ---
    // This constant is *the* main knob for "how stripy vs how smooth".
    // Try values like: 10.0 (more stripes), 30.0 (balanced), 80.0 (very smooth).
    const CYCLE_LEN: f64 = 30.0;

    // t grows with iter. Every +1.0 in t moves to the next palette index.
    let t = iter / CYCLE_LEN;

    // --- 2) Convert t into palette indices + interpolation weight ---
    // base_index chooses the "left" color stop.
    let base_index = t.floor() as usize;

    // We wrap around using modulo to keep it cyclic.
    let i1 = base_index % PALETTE.len();
    let i2 = (i1 + 1) % PALETTE.len();

    // lerp ∈ [0, 1). 0 => exactly color i1, close to 1 => almost color i2.
    let lerp = t.fract();

    // --- 3) LERP in RGB space ---
    // This blends each channel independently.
    // Note: .round() reduces tiny banding vs truncation.
    let c1 = PALETTE[i1];
    let c2 = PALETTE[i2];

    let r = (c1[0] as f64 * (1.0 - lerp) + c2[0] as f64 * lerp).round() as u8;
    let g = (c1[1] as f64 * (1.0 - lerp) + c2[1] as f64 * lerp).round() as u8;
    let b = (c1[2] as f64 * (1.0 - lerp) + c2[2] as f64 * lerp).round() as u8;

    image::Rgb([r, g, b])
}

