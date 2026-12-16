// src/main.rs

mod config;
mod render;

use crate::config::{find_variant, set_center, DEFAULT_VARIANT, F64_MAX_ZOOM, MAIN_MAX_ZOOM, OUT_ROOT};
use crate::render::{
    exists_frame, generate_prelude_tail, set_current_frame, max_iter_for, prec_digits_for, render_dbig, render_dd, render_f64_main,
    save_frame,
};
use std::fs;
use std::time::Instant;

#[derive(Default)]
struct Args {
    variant: String,
    from: u32,
    to: u32,
    main_only: bool,
    prelude_only: bool,
    cx: Option<String>,
    cy: Option<String>,
    out: Option<String>,
    dbig: bool,
}

fn parse_args() -> Args {
    let mut out = Args {
        variant: DEFAULT_VARIANT.to_string(),
        from: 0,
        to: MAIN_MAX_ZOOM,
        main_only: false,
        prelude_only: false,
        cx: None,
        cy: None,
        out: None,
        dbig: false,
    };

    let mut it = std::env::args().skip(1).peekable();

    // Allow shorthand: `cargo run --release -- l_2560x1440`
    if let Some(first) = it.peek().cloned() {
        if !first.starts_with("--") {
            out.variant = first;
            it.next();
        }
    }

    while let Some(a) = it.next() {
        match a.as_str() {
            "--variant" => {
                if let Some(v) = it.next() {
                    out.variant = v;
                }
            }
            "--from" => {
                if let Some(v) = it.next() {
                    out.from = v.parse().unwrap_or(out.from);
                }
            }
            "--to" => {
                if let Some(v) = it.next() {
                    out.to = v.parse().unwrap_or(out.to);
                }
            }
            "--cx" => out.cx = it.next(),
            "--cy" => out.cy = it.next(),
            "--out" => out.out = it.next(),
            "--engine" => match it.next().as_deref() {
                Some("dd") => out.dbig = false,
                Some("dbig") => out.dbig = true,
                _ => {
                    eprintln!("--engine: dd or dbig");
                    std::process::exit(2);
                }
            },
            "--main-only" => out.main_only = true,
            "--prelude-only" => out.prelude_only = true,
            "--help" | "-h" => {
                print_help_and_exit();
            }
            _ => {
                eprintln!("Unknown arg: {a}");
                print_help_and_exit();
            }
        }
    }

    if out.main_only && out.prelude_only {
        eprintln!("Choose only one: --main-only OR --prelude-only (or neither for both).");
        std::process::exit(2);
    }

    if out.cx.is_some() != out.cy.is_some() {
        eprintln!("--cx and --cy go together.");
        std::process::exit(2);
    }
    for c in [&out.cx, &out.cy].into_iter().flatten() {
        if !is_decimal(c) {
            eprintln!("Invalid coordinate '{c}': expected a plain decimal like -0.7746806106269039");
            std::process::exit(2);
        }
    }

    if out.to > MAIN_MAX_ZOOM {
        out.to = MAIN_MAX_ZOOM;
    }
    if out.from > out.to {
        out.from = out.to;
    }

    out
}

// Plain decimal only ("-0.77468", "0.25") — what both f64 and DBig parse.
fn is_decimal(s: &str) -> bool {
    let body = s.strip_prefix('-').unwrap_or(s);
    let mut parts = body.splitn(2, '.');
    let int = parts.next().unwrap_or("");
    let frac = parts.next();
    !int.is_empty()
        && int.chars().all(|c| c.is_ascii_digit())
        && frac.map_or(true, |f| !f.is_empty() && f.chars().all(|c| c.is_ascii_digit()))
        && s.len() <= 64
}

fn print_help_and_exit() -> ! {
    eprintln!(
        r#"
Usage:
  cargo run --release -- <variant_key>
  cargo run --release -- --variant <variant_key> [--from N --to N] [--main-only|--prelude-only]
                         [--cx <decimal> --cy <decimal>] [--out <dir>]

  --cx/--cy  center (default: CX_STR/CY_STR in config.rs)
  --out      output root; frames go to <out>/<variant>/ (default: OUT_ROOT)
  --engine   deep frames (z > 37): dd (default) or dbig (slow reference)

Examples:
  cargo run --release -- l_2560x1440
  cargo run --release -- --variant l_1920x1080
  cargo run --release -- --variant p_1080x1920
  cargo run --release -- --variant l_1280x720 --from 0 --to 20 --main-only

Variants:
  l_1280x720
  l_1920x1080
  l_2560x1440
  p_720x1280
  p_1080x1920
"#
    );
    std::process::exit(0);
}

fn main() {
    let args = parse_args();

    let v = match find_variant(&args.variant) {
        Some(v) => v,
        None => {
            eprintln!("Unknown variant '{}'. Use --help.", args.variant);
            std::process::exit(2);
        }
    };

    if let (Some(cx), Some(cy)) = (args.cx.clone(), args.cy.clone()) {
        set_center(cx, cy);
    }
    let out_root = args.out.clone().unwrap_or_else(|| OUT_ROOT.to_string());
    let out_dir = format!("{}/{}", out_root, v.key);
    fs::create_dir_all(&out_dir).unwrap();

    println!("==============================");
    println!("📦 Variant: {} ({}x{})", v.key, v.width, v.height);
    println!("➡️  Out: {}", out_dir);
    println!("==============================");

    // -------- (A) MAIN FRAMES --------
    if !args.prelude_only {
        println!(
            "🚀 Main frames: frame_{:05}..frame_{:05} (max main {:05})",
            args.from, args.to, MAIN_MAX_ZOOM
        );

        for z in args.from..=args.to {
            if exists_frame(&out_dir, z) {
                continue;
            }

            let max_iter = max_iter_for(z);
            let t0 = Instant::now();
            set_current_frame(z);

            let (img, engine_label) = if z <= F64_MAX_ZOOM {
                (render_f64_main(v.width, v.height, z as i32, max_iter), "f64")
            } else if !args.dbig {
                (render_dd(v.width, v.height, z, max_iter), "dd")
            } else {
                let prec = prec_digits_for(z, v.width, v.height);
                print!("[prec: {}] ", prec);
                (render_dbig(v.width, v.height, z, max_iter, prec), "DBig")
            };

            println!(
                "📸 z={:<2} | iter={:<4} | {} | {:.2?}",
                z,
                max_iter,
                engine_label,
                t0.elapsed()
            );
            save_frame(&out_dir, z, &img);
        }
    }

    // -------- (B) PRELUDE TAIL --------
    // Note: tail always starts at MAIN_MAX_ZOOM + 1 (as you designed).
    if !args.main_only {
        let last = generate_prelude_tail(&out_dir, v.width, v.height, MAIN_MAX_ZOOM);
        println!("🌌 Prelude done. Last frame index: {}", last);
    }

    println!("✅ Done: {}", v.key);
}
