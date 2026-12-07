// src/config.rs

pub const SET_NAME: &str = "tante_renate";

// Local output root:
// ../output/sets/elephant_valley/<variant>/frame_00000.webp
pub const OUT_ROOT: &str = "../output/sets/tante_renate";

// Center (The Courtesy of tante Renate) — high precision (period-doubling sequence anchor)
// Source: Claude Heiland-Allen locations list (via Wikibooks).
pub const CX_STR: &str = "-0.7746806106269039";
pub const CY_STR: &str = "-0.1374168856037867";



// Runtime override of the center (`--cx/--cy`, used by the studio server).
// Strings, not f64: the DBig path parses them at full precision.
static CENTER: std::sync::OnceLock<(String, String)> = std::sync::OnceLock::new();

pub fn set_center(cx: String, cy: String) {
    let _ = CENTER.set((cx, cy));
}

pub fn cx_str() -> &'static str {
    CENTER.get().map(|c| c.0.as_str()).unwrap_or(CX_STR)
}

pub fn cy_str() -> &'static str {
    CENTER.get().map(|c| c.1.as_str()).unwrap_or(CY_STR)
}

// “barrier” / last main frame you keep
pub const MAIN_MAX_ZOOM: u32 = 45;

// Switch to DBig for main frames
pub const F64_MAX_ZOOM: u32 = 37;

// Filenames
pub const FILE_PREFIX: &str = "frame_";
pub const FILE_DIGITS: usize = 5;
pub const FILE_EXT: &str = ".webp";

// Prelude tail
pub const PRELUDE_MIN_EXP: i32 = -10;
pub const PRELUDE_MAX_EXP: i32 = -1;
pub const PRELUDE_MAX_ITER: usize = 320;

pub const GLOBAL_CX: f64 = -0.5;
pub const GLOBAL_CY: f64 = 0.0;

pub const PRELUDE_BLACK_ESCAPE_CUTOFF: f64 = 6.0;

#[derive(Clone, Copy)]
pub struct VariantSpec {
    pub key: &'static str,
    pub width: u32,
    pub height: u32,
}

pub const VARIANTS: &[VariantSpec] = &[
    VariantSpec { key: "l_1280x720",  width: 1280, height: 720  },
    VariantSpec { key: "l_1920x1080", width: 1920, height: 1080 },
    VariantSpec { key: "l_2560x1440", width: 2560, height: 1440 },
    VariantSpec { key: "p_720x1280",  width: 720,  height: 1280 },
    VariantSpec { key: "p_1080x1920", width: 1080, height: 1920 },
];

pub const DEFAULT_VARIANT: &str = "l_2560x1440";

pub fn find_variant(key: &str) -> Option<VariantSpec> {
    VARIANTS.iter().copied().find(|v| v.key == key)
}

/*
Optional alternative Elephant-valley-ish anchors from the same sequence (if you want to try different “feel”):

period 32:
  CX_STR = "0.2602618199285006706"
  CY_STR = "0.001667791320926506355"

period 64:
  CX_STR = "0.2524934589775105209"
  CY_STR = "0.0001971526796077277316"
*/
