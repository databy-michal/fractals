/* ==========================================================================
   PF 2026 — i18n.js

   English translation dictionary. Czech is the source language and lives
   directly in index.html (info steps) and app.js (CS_UI runtime strings) —
   it is never duplicated here.

   HOW TO TRANSLATE
   - `steps.*`: replace `null` with the translated innerHTML of the matching
     <section data-i18n="..."> in index.html. Keep the markup — <h2>/<h3>,
     <p>, <ul>/<li>, <kbd>, <a> and $$…$$ math all keep working (KaTeX
     re-renders after every language switch). Backslashes in TeX must be
     escaped in JS strings: `\qquad` → `\\qquad`.
   - `ui.*`: replace `null` with plain text; the original is in the comment
     next to each key.
   - Any key left `null` (or missing) falls back to Czech, so the site keeps
     working while only partially translated.
   ========================================================================== */
window.PF_I18N = {
    en: {
        // innerHTML per info step — keys match data-i18n in index.html.
        steps: {
            "step-pf": null,          // <h2>Pour féliciter 2026</h2> + intro
            "step-controls": null,    // "Ovládání" — controls cheat-sheet
            "step-fractals": null,    // "O fraktálech"
            "step-mandelbrot": null,  // "O Mandelbrotově množině" (contains TeX)
            "step-about": null,       // "O mně"

            // About window (portrait + bio). Keep the <img> markup — the
            // portrait travels inside this section's innerHTML.
            "about-window": null,
        },

        // Plain-text strings set from app.js (button titles / aria-labels).
        ui: {
            maximize: null,     // cs: "Maximalizovat"
            restoreSize: null,  // cs: "Obnovit velikost"
            close: null,        // cs: "Zavřít (Esc)"
            closeLabel: null,   // cs: "Zavřít"
            zoomIn: null,       // cs: "Zoom in (ArrowUp)"
            zoomOut: null,      // cs: "Zoom out (ArrowDown)"
            infoBtn: null,      // cs: "Info (I)"
            navPrev: null,      // cs: "Previous"
            navNext: null,      // cs: "Next"
            navClose: null,     // cs: "Close"
            aboutBtn: null,     // cs: "O mně"
            aboutTitle: null,   // cs: "O mně"
            portraitAlt: null,  // cs: "Michal Filípek" (proper name — same in EN)
            loaderLoading: null, // cs: "Načítám snímky…" (frame preload overlay/chip; "n/57" is appended)
        },
    },
};
