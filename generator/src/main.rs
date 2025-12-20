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

fn get_color(iter: f64, max_iter: usize) -> Rgb<u8> {
    if iter >= max_iter as f64 {
        return Rgb([0, 0, 0]);
    }

    // Databy palette
    let palette = [
        [12, 12, 12],
        [247, 148, 29],
        [239, 65, 54],
        [255, 255, 255],
        [12, 12, 12],
    ];

    let t = iter / 30.0;
    let i1 = (t.floor() as usize) % palette.len();
    let i2 = (i1 + 1) % palette.len();
    let lerp = t.fract();

    let r = (palette[i1][0] as f64 * (1.0 - lerp) + palette[i2][0] as f64 * lerp) as u8;
    let g = (palette[i1][1] as f64 * (1.0 - lerp) + palette[i2][1] as f64 * lerp) as u8;
    let b = (palette[i1][2] as f64 * (1.0 - lerp) + palette[i2][2] as f64 * lerp) as u8;

    Rgb([r, g, b])
}
