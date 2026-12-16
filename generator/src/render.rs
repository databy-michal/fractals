// src/render.rs

use dashu::float::DBig;
use image::{DynamicImage, ImageFormat, RgbImage};
use indicatif::{ProgressBar, ProgressStyle};
use rayon::prelude::*;
use std::fs;
use std::path::Path;
use std::str::FromStr;
use std::io::Write;
use std::sync::{
    atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering},
    Arc,
};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use crate::config::{
    cx_str, cy_str, FILE_DIGITS, FILE_EXT, FILE_PREFIX, GLOBAL_CX, GLOBAL_CY, PRELUDE_BLACK_ESCAPE_CUTOFF,
    PRELUDE_MAX_EXP, PRELUDE_MAX_ITER, PRELUDE_MIN_EXP,
};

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

#[derive(Clone, Copy)]
enum ColorMode {
    Normal { fade: f64 },
    Prelude { fade: f64 },
}

// =====================
// HEURISTICS
// =====================
pub fn max_iter_for(z: u32) -> usize {
    450 + (z as usize) * 50
}

pub fn prec_digits_for(z: u32, width: u32, height: u32) -> usize {
    // digits needed roughly grows with zoom
    let digits = (z as f64 * 0.30103).ceil() as usize; // log10(2^z)
    // add some headroom for pixel resolution & arithmetic
    let screen_dims = ((width.max(height)) as f64).log10().ceil() as usize;
    let buffer = 12;
    (digits + screen_dims + buffer).max(20)
}

// =====================
// PATH HELPERS
// =====================
pub fn frame_filename(i: u32) -> String {
    format!("{FILE_PREFIX}{:0width$}{FILE_EXT}", i, width = FILE_DIGITS)
}

pub fn frame_path(out_dir: &str, i: u32) -> String {
    format!("{out_dir}/{}", frame_filename(i))
}

pub fn exists_frame(out_dir: &str, i: u32) -> bool {
    Path::new(&frame_path(out_dir, i)).exists()
}

// =====================
// ROW PROGRESS (for the studio)
// =====================
// indicatif only draws on a TTY, and the studio reads our stdout through a
// pipe. With PF_PROGRESS set, every render prints machine-readable lines
//     ⏳ frame=<index> rows=<done>/<total>
// — one when it starts, then at most every 500 ms while rows complete.
static CURRENT_FRAME: AtomicU32 = AtomicU32::new(0);

/// Which output frame the next render belongs to (callers know, the
/// renderers don't).
pub fn set_current_frame(i: u32) {
    CURRENT_FRAME.store(i, Ordering::Relaxed);
}

struct RowProgress {
    done: Arc<AtomicUsize>,
    stop: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl RowProgress {
    fn start(total: u32) -> Self {
        let done = Arc::new(AtomicUsize::new(0));
        let stop = Arc::new(AtomicBool::new(false));
        let handle = std::env::var_os("PF_PROGRESS").map(|_| {
            let frame = CURRENT_FRAME.load(Ordering::Relaxed);
            let (done, stop) = (done.clone(), stop.clone());
            thread::spawn(move || {
                let emit = |n: usize| {
                    println!("⏳ frame={frame} rows={n}/{total}");
                    let _ = std::io::stdout().flush();
                };
                emit(0);
                let mut last = 0;
                'outer: loop {
                    for _ in 0..5 {
                        thread::sleep(Duration::from_millis(100));
                        if stop.load(Ordering::Relaxed) {
                            break 'outer;
                        }
                    }
                    let n = done.load(Ordering::Relaxed);
                    if n != last {
                        emit(n);
                        last = n;
                    }
                }
            })
        });
        RowProgress { done, stop, handle }
    }

    fn row_done(&self) {
        self.done.fetch_add(1, Ordering::Relaxed);
    }
}

impl Drop for RowProgress {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        if let Some(h) = self.handle.take() {
            let _ = h.join();
        }
    }
}

// Save as WEBP
pub fn save_frame(out_dir: &str, i: u32, img: &RgbImage) {
    let path = frame_path(out_dir, i);
    // Write to a temp name, then rename: a run killed mid-write (the studio's
    // "stop") must not leave a truncated frame that exists_frame() would
    // later skip as done.
    let tmp = format!("{path}.part");

    let dynimg = DynamicImage::ImageRgb8(img.clone());
    let mut file = std::fs::File::create(&tmp).unwrap();
    dynimg.write_to(&mut file, ImageFormat::WebP).unwrap();
    drop(file);
    fs::rename(&tmp, &path).unwrap();

    println!("✅ Saved {}", path);
}

// =====================
// PRELUDE TAIL
// =====================
pub fn generate_prelude_tail(
    out_dir: &str,
    width: u32,
    height: u32,
    main_last: u32,
) -> u32 {
    let target_cx: f64 = cx_str().parse().unwrap();
    let target_cy: f64 = cy_str().parse().unwrap();

    let mut idx = main_last + 1;

    println!(
        "🌌 Prelude: exp {}..{} (fast f64) starting at {}",
        PRELUDE_MIN_EXP,
        PRELUDE_MAX_EXP,
        frame_filename(idx)
    );

    for exp in PRELUDE_MIN_EXP..=PRELUDE_MAX_EXP {
        if exists_frame(out_dir, idx) {
            idx += 1;
            continue;
        }

        // t goes 0..~1 as we approach exp=0
        let t = (exp - PRELUDE_MIN_EXP) as f64 / (0 - PRELUDE_MIN_EXP) as f64;
        let t = smoothstep(t);

        // drift from global to target
        let cx = lerp(GLOBAL_CX, target_cx, t);
        let cy = lerp(GLOBAL_CY, target_cy, t);

        // fade-in from black
        let fade = smoothstep(t).powf(1.25);

        set_current_frame(idx);
        let img = render_f64_prelude(width, height, exp, PRELUDE_MAX_ITER, cx, cy, fade);
        save_frame(out_dir, idx, &img);
        idx += 1;
    }

    // seam frame = copy frame_00000
    let seam_index = idx;
    if !exists_frame(out_dir, seam_index) {
        let src = frame_path(out_dir, 0);
        let dst = frame_path(out_dir, seam_index);
        if Path::new(&src).exists() {
            fs::copy(&src, &dst).unwrap();
            println!("🔁 Seam: copied {} -> {}", frame_filename(0), frame_filename(seam_index));
        } else {
            // fallback render
            let img0 = render_f64_main(width, height, 0, max_iter_for(0));
            save_frame(out_dir, seam_index, &img0);
        }
    }

    seam_index
}

// =====================
// FAST PATH (f64) — MAIN / PRELUDE
// =====================
pub fn render_f64_main(width: u32, height: u32, exp: i32, max_iter: usize) -> RgbImage {
    let cx: f64 = cx_str().parse().unwrap();
    let cy: f64 = cy_str().parse().unwrap();
    render_f64_generic(width, height, exp, max_iter, cx, cy, ColorMode::Normal { fade: 1.0 })
}

fn render_f64_prelude(
    width: u32,
    height: u32,
    exp: i32,
    max_iter: usize,
    cx: f64,
    cy: f64,
    fade: f64,
) -> RgbImage {
    render_f64_generic(width, height, exp, max_iter, cx, cy, ColorMode::Prelude { fade })
}

fn render_f64_generic(
    width: u32,
    height: u32,
    exp: i32,
    max_iter: usize,
    cx: f64,
    cy: f64,
    mode: ColorMode,
) -> RgbImage {
    let zoom = 2.0_f64.powi(exp);
    let view_w = 4.0 / zoom;
    let view_h = view_w * (height as f64 / width as f64);

    let dx = view_w / width as f64;
    let dy = view_h / height as f64;

    let start_x = cx - view_w / 2.0;
    let start_y = cy - view_h / 2.0;

    let row_stride = (width as usize) * 3;
    let mut buf = vec![0u8; row_stride * (height as usize)];
    let progress = RowProgress::start(height);

    buf.par_chunks_mut(row_stride)
        .enumerate()
        .for_each(|(py, row)| {
            let y = start_y + (py as f64) * dy;
            let mut x = start_x;

            for px in 0..(width as usize) {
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
            progress.row_done();
        });
    drop(progress);

    RgbImage::from_raw(width, height, buf).unwrap()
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
// DEEP PATH (double-double)
// =====================
// An unevaluated sum hi + lo of two f64: ~32 significant digits, plenty for
// MAIN_MAX_ZOOM (pixels of ~4e-17) and orders of magnitude faster than DBig,
// which stays as the reference (`--engine dbig`).
#[derive(Clone, Copy)]
struct Dd {
    hi: f64,
    lo: f64,
}

#[inline(always)]
fn quick_two_sum(a: f64, b: f64) -> Dd {
    let hi = a + b;
    Dd { hi, lo: b - (hi - a) }
}

#[inline(always)]
fn two_sum(a: f64, b: f64) -> Dd {
    let hi = a + b;
    let bb = hi - a;
    Dd { hi, lo: (a - (hi - bb)) + (b - bb) }
}

impl Dd {
    const ZERO: Dd = Dd { hi: 0.0, lo: 0.0 };

    #[inline(always)]
    fn add(self, o: Dd) -> Dd {
        let s = two_sum(self.hi, o.hi);
        let t = two_sum(self.lo, o.lo);
        let r = quick_two_sum(s.hi, s.lo + t.hi);
        quick_two_sum(r.hi, r.lo + t.lo)
    }

    #[inline(always)]
    fn neg(self) -> Dd {
        Dd { hi: -self.hi, lo: -self.lo }
    }

    #[inline(always)]
    fn mul(self, o: Dd) -> Dd {
        let p = self.hi * o.hi;
        let e = self.hi.mul_add(o.hi, -p) + (self.hi * o.lo + self.lo * o.hi);
        quick_two_sum(p, e)
    }

    #[inline(always)]
    fn double(self) -> Dd {
        Dd { hi: 2.0 * self.hi, lo: 2.0 * self.lo }
    }

    fn div_f64(self, d: f64) -> Dd {
        let q = self.hi / d;
        let r = (-q).mul_add(d, self.hi) + self.lo;
        quick_two_sum(q, r / d)
    }

    /// Plain decimal ("-0.7746…", validated by main.rs).
    fn parse(s: &str) -> Dd {
        let (neg, body) = match s.strip_prefix('-') {
            Some(b) => (true, b),
            None => (false, s),
        };
        let (int, frac) = body.split_once('.').unwrap_or((body, ""));
        let digit = |c: char| c.to_digit(10).expect("decimal digit") as f64;
        let mut f = Dd::ZERO;
        for c in frac.chars().rev() {
            f = f.add(Dd { hi: digit(c), lo: 0.0 }).div_f64(10.0);
        }
        let i = int.chars().fold(0.0, |a, c| a * 10.0 + digit(c));
        let v = f.add(Dd { hi: i, lo: 0.0 });
        if neg { v.neg() } else { v }
    }
}

#[inline(always)]
fn mandelbrot_iter_dd(cx: Dd, cy: Dd, max_iter: usize) -> f64 {
    let (mut zx, mut zy) = (Dd::ZERO, Dd::ZERO);
    let (mut zx2, mut zy2) = (Dd::ZERO, Dd::ZERO);

    for i in 0..max_iter {
        let mag2 = zx2.add(zy2);
        if mag2.hi > 4.0 || (mag2.hi == 4.0 && mag2.lo > 0.0) {
            let log_zn = mag2.hi.ln() / 2.0;
            let nu = (log_zn / std::f64::consts::LN_2).ln() / std::f64::consts::LN_2;
            return i as f64 + 1.0 - nu;
        }
        zy = zx.mul(zy).double().add(cy);
        zx = zx2.add(zy2.neg()).add(cx);
        zx2 = zx.mul(zx);
        zy2 = zy.mul(zy);
    }
    max_iter as f64
}

// Same code with hardware FMA: without it `mul_add` is a library call.
#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "fma")]
unsafe fn mandelbrot_iter_dd_fma(cx: Dd, cy: Dd, max_iter: usize) -> f64 {
    mandelbrot_iter_dd(cx, cy, max_iter)
}

pub fn render_dd(width: u32, height: u32, z: u32, max_iter: usize) -> RgbImage {
    let cx = Dd::parse(cx_str());
    let cy = Dd::parse(cy_str());
    // Pixels are square: view_h / height == view_w / width.
    let step = 4.0 / 2.0_f64.powi(z as i32) / width as f64;
    let at = |c: Dd, p: usize, size: u32| {
        c.add(Dd { hi: (p as f64 - size as f64 / 2.0) * step, lo: 0.0 })
    };

    #[cfg(target_arch = "x86_64")]
    let fma = std::is_x86_feature_detected!("fma");

    let row_stride = (width as usize) * 3;
    let mut buf = vec![0u8; row_stride * (height as usize)];
    let progress = RowProgress::start(height);

    buf.par_chunks_mut(row_stride).enumerate().for_each(|(py, row)| {
        let y = at(cy, py, height);
        for (px, out) in row.chunks_exact_mut(3).enumerate() {
            let x = at(cx, px, width);
            #[cfg(target_arch = "x86_64")]
            let it = if fma {
                // SAFETY: the CPU feature was checked above.
                unsafe { mandelbrot_iter_dd_fma(x, y, max_iter) }
            } else {
                mandelbrot_iter_dd(x, y, max_iter)
            };
            #[cfg(not(target_arch = "x86_64"))]
            let it = mandelbrot_iter_dd(x, y, max_iter);
            out.copy_from_slice(&get_cyclic_color(it, max_iter, 1.0, false));
        }
        progress.row_done();
    });
    drop(progress);

    RgbImage::from_raw(width, height, buf).unwrap()
}

// =====================
// REFERENCE PATH (DBig) — `--engine dbig`
// =====================
pub fn render_dbig(width: u32, height: u32, z: u32, max_iter: usize, prec: usize) -> RgbImage {
    let cx = DBig::from_str(cx_str()).unwrap().with_precision(prec).value();
    let cy = DBig::from_str(cy_str()).unwrap().with_precision(prec).value();

    let two = DBig::from(2);
    let four = DBig::from(4);

    // Convert the exact integer. `DBig::from(2).powi(z)` must not be used: a
    // DBig made from "2" carries one significant digit, so 2^39 came out as
    // 5e11 and the deep frames were up to ~13 % off scale.
    let zoom = DBig::from(1u64 << z).with_precision(prec).value();
    let view_w = (&four / &zoom).with_precision(prec).value();

    let aspect = (DBig::from(height) / DBig::from(width))
        .with_precision(prec)
        .value();
    let view_h = (&view_w * &aspect).with_precision(prec).value();

    let dx = (&view_w / DBig::from(width)).with_precision(prec).value();
    let dy = (&view_h / DBig::from(height)).with_precision(prec).value();

    let start_x = (&cx - (&view_w / &two)).with_precision(prec).value();
    let start_y = (&cy - (&view_h / &two)).with_precision(prec).value();

    // progress bar
    let pb = ProgressBar::new(height as u64);
    pb.set_style(
        ProgressStyle::with_template("{msg} {bar:40} {pos:>4}/{len:4}  ETA {eta}  ({per_sec})")
            .unwrap()
            .progress_chars("=>-"),
    );
    pb.set_message(format!("DBig z={z}"));

    let done_rows = Arc::new(AtomicUsize::new(0));
    let progress = RowProgress::start(height);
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
    let row_stride = (width as usize) * 3;
    let mut buf = vec![0u8; row_stride * (height as usize)];

    buf.par_chunks_mut(row_stride)
        .enumerate()
        .for_each(|(py, row)| {
            let y = (&start_y + (&dy * DBig::from(py as u32)))
                .with_precision(prec)
                .value();

            let mut x = start_x.clone();

            for px in 0..(width as usize) {
                let it = mandelbrot_iter_dbig(&x, &y, max_iter);
                let rgb = get_cyclic_color(it, max_iter, 1.0, false);

                let col = px * 3;
                row[col] = rgb[0];
                row[col + 1] = rgb[1];
                row[col + 2] = rgb[2];

                x += &dx;
            }

            done_rows.fetch_add(1, Ordering::Relaxed);
            progress.row_done();
        });
    drop(progress);

    stop_flag.store(true, Ordering::Relaxed);
    let _ = ui_handle.join();

    RgbImage::from_raw(width, height, buf).unwrap()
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
fn get_cyclic_color(iter: f64, max_iter: usize, fade: f64, prelude_mode: bool) -> [u8; 3] {
    if iter >= max_iter as f64 {
        return PALETTE[0];
    }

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

    [
        r.clamp(0.0, 255.0) as u8,
        g.clamp(0.0, 255.0) as u8,
        b.clamp(0.0, 255.0) as u8,
    ]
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
