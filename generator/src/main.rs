use num::Complex;
use image::{RgbImage, Rgb};
use rayon::prelude::*;
use std::fs;
use std::path::Path;

fn main() {
    let max_zoom = 6; // Increased to 8 to actually see the valley detail
    let tile_size = 256;
    let max_iter = 1000; // Increased iterations for better detail in the "valleys"

    // --- SEAHORSE VALLEY COORDINATES ---
    let center_x = -0.75;
    let center_y = 0.1;
    // ------------------------------------

    for z in 0..=max_zoom {
        let tiles_per_side = 2u32.pow(z);
        println!("🚀 Processing Zoom Level {}: {} tiles", z, tiles_per_side.pow(2));

        (0..tiles_per_side).into_par_iter().for_each(|tx| {
            for ty in 0..tiles_per_side {
                let dir = format!("../tiles/{}/{}", z, tx);
                fs::create_dir_all(&dir).expect("Failed to create directory");
                let path = format!("{}/{}.png", dir, ty);

                if !Path::new(&path).exists() {
                    let img = render_tile(tx, ty, z, tile_size, max_iter, center_x, center_y);
                    img.save(path).expect("Failed to save image");
                }
            }
        });
    }
    println!("✅ Done! All tiles generated in ../tiles/");
}

fn mandelbrot_smooth_iter(c: Complex<f64>, max_iter: usize) -> f64 {
    let mut z = Complex::new(0.0, 0.0);
    for i in 0..max_iter {
        let norm_sqr = z.norm_sqr();
        if norm_sqr > 4.0 {
            let log_zn = (norm_sqr as f64).ln() / 2.0;
            let nu = (log_zn / 2.0_f64.ln()).ln() / 2.0_f64.ln();
            return i as f64 + 1.0 - nu;
        }
        z = z * z + c;
    }
    max_iter as f64
}

fn get_color(iter: f64, max_iter: usize) -> Rgb<u8> {
    if iter >= max_iter as f64 {
        return Rgb([0, 0, 0]); // Pure Black (--cc-bg)
    }

    // Databy.io inspired palette
    let palette = [
        [12, 12, 12],    // Dark Gray (--cc-cookie-category-block-bg)
        [247, 148, 29],  // Orange (#f7941d)
        [239, 65, 54],   // Red (#ef4136)
        [255, 255, 255], // White (--cc-text)
        [12, 12, 12],    // Dark Gray wrap
    ];

    // Increased color frequency to 24.0 for a more "designed" look
    let t = iter / 24.0;
    let i1 = (t.floor() as usize) % palette.len();
    let i2 = (i1 + 1) % palette.len();
    let lerp_t = t.fract();

    let r = (palette[i1][0] as f64 * (1.0 - lerp_t) + palette[i2][0] as f64 * lerp_t) as u8;
    let g = (palette[i1][1] as f64 * (1.0 - lerp_t) + palette[i2][1] as f64 * lerp_t) as u8;
    let b = (palette[i1][2] as f64 * (1.0 - lerp_t) + palette[i2][2] as f64 * lerp_t) as u8;

    Rgb([r, g, b])
}

fn render_tile(tx: u32, ty: u32, z: u32, size: u32, max_iter: usize, cx: f64, cy: f64) -> RgbImage {
    let mut img = RgbImage::new(size, size);

    // The "View Range" decreases as zoom increases
    // At Zoom 0, we see a width of 4.0 units.
    let view_range = 4.0 / 2.0_f64.powi(z as i32);

    for py in 0..size {
        for px in 0..size {
            // Map pixel to a coordinate relative to the center (cx, cy)
            // We subtract 0.5 to center the tile grid on the coordinates
            let x = cx + ((tx as f64 + px as f64 / size as f64) / 2.0_f64.powi(z as i32) - 0.5) * 4.0;
            let y = cy + ((ty as f64 + py as f64 / size as f64) / 2.0_f64.powi(z as i32) - 0.5) * 4.0;

            let val = mandelbrot_smooth_iter(Complex::new(x, y), max_iter);
            img.put_pixel(px, py, get_color(val, max_iter));
        }
    }
    img
}