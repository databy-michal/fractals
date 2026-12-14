/* ==========================================================================
   PF 2027 — i18n.js

   English translation dictionary. Czech is the source language and lives
   directly in index.html (info steps) and app.js (CS_UI runtime strings) —
   it is never duplicated here.

   HOW TO TRANSLATE
   - `steps.*`: replace `null` with the translated innerHTML of the matching
     <section data-i18n="..."> in index.html. Keep the markup — <h2>/<h3>,
     <p>, <ul>/<li>, <kbd>, <a> and $$…$$ math all keep working (KaTeX
     re-renders after every language switch). Backslashes in TeX must be
     escaped in JS strings: `\qquad` → `\\qquad` (template literals included).
   - `ui.*`: replace `null` with plain text; the original is in the comment
     next to each key.
   - Any key left `null` (or missing) falls back to Czech, so the site keeps
     working while only partially translated.
   ========================================================================== */
window.PF_I18N = {
    en: {
        // innerHTML per info step — keys match data-i18n in index.html.
        steps: {
            "step-pf": `
                <h2>Pour féliciter 2027</h2>

                <p>As my New Year’s card for this year I generated a few views into the fractal structure of the so-called Mandelbrot set.</p>

                <p>I wish you all the best, and not only in 2027. Be the best version of yourself and replace (at least for today) the noisy explosions of “fun” fireworks with the quiet calm of the endless variations of fractal geometry.</p>

                <p class="muted">Be the best version of yourself.</p>
                <p class="muted tip">
                    Tip: page through with the arrows below (<kbd>←</kbd>/<kbd>→</kbd>) or with the keys.
                </p>
            `,

            "step-controls": `
                <h3>Controls</h3>
                <ul>
                    <li><kbd>←</kbd> / <kbd>→</kbd> – Switch between the individual views of the Mandelbrot set fractal – with the arrow keys or a sideways swipe.</li>
                    <li><kbd>+</kbd> / <kbd>−</kbd> – Zoom the view in and keep zooming continuously. With the up and down keys, the wheel or a gesture.</li>
                    <li><kbd>i</kbd> – Show or hide information about the view on screen.</li>
                    <li><kbd>P</kbd> – Show or hide this panel with the PF and help.</li>
                    <li>You can move the controls – press and hold, then drag them anywhere.</li>
                    <li><kbd>Esc</kbd> – Hide this panel.</li>
                </ul>
                <p class="muted desktop-only">
                    The panel behaves like a window: drag it by the title bar, resize it with the grip
                    in the bottom-right corner, minimize it with the <kbd>–</kbd> button and maximize it with the
                    <kbd>□</kbd> button.
                </p>
            `,

            "step-fractals": `
                <h3>About fractals</h3>
                <p>
                    A fractal is a geometric shape that, despite its simple definition, shows an infinitely complex structure.
                    It is marked by self-similarity across scales and by a rich, intricate and seemingly natural build, written down in one brief mathematical formula.
                </p>
            `,

            "step-mandelbrot": `
                <h3>About the Mandelbrot set</h3>

                <p>The Mandelbrot set is defined by a sequence obtained by feeding a formula back into itself:</p>
                <p>
                    $$z_{0}=0,\\qquad z_{n+1}=z_{n}^{2}+c$$
                </p>

                <p>In short, it means that for every single complex number we can carry out this series of calculations:</p>
                <p>We start at zero, square it, and add our given number to it. The first step is behind us; we take that result as the base for the second step and square it in place of the zero. We add the result of this next squaring to our original number again, and we have a new base for the next step in the series.</p>
                <p>And we square again, and add again, and so on again and again — for all eternity, if we like.</p>
                <p>If we watch the current value of a particular calculation during that endless process, we can notice that for most numbers the value keeps close to the origin of the coordinate system for just a few iterations and then quickly shoots off to infinity.</p>
                <p>Some numbers, though, do not have this property. The value of their calculation stays within a bounded region for good.</p>
                <p>The set of these numbers is named after the mathematician Benoit Mandelbrot, who — by cleverly putting computers to work — managed to bring this, along with the other interesting implications that follow from it, into the public eye and into useful practice.</p>
            `,

            "step-about": `
                <h3>About me</h3>
                <p>
                    My name is <button type="button" class="link-inline" data-open-about
                        aria-haspopup="dialog">Michal Filípek</button>. I am chaotically good and my hands are dirty with data.
                    The last 5 years at <a
                        href="https://www.databy.io/?utm_source=social&utm_medium=social&utm_campaign=pf2027michal"
                        target="_blank" rel="noopener">databy.io</a>.
                </p>
            `,

            // About window (portrait + bio). Keep the <img> markup — the
            // portrait travels inside this section's innerHTML.
            // The body paragraphs are still lorem ipsum in both languages;
            // translate them once the real bio replaces the placeholder.
            "about-window": `
                <img class="about-portrait" src="databy_michal.jpg" alt="Michal Filípek"
                     width="1765" height="1765" loading="lazy" decoding="async">
                <h3>Michal Filípek</h3>

                <blockquote class="motto">Rather than dissolve entropically, I iterate
                   in infinite bifurcations, chaotically.</blockquote>

                <p>Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod
                   tempor incididunt ut labore et dolore magna aliqua. Ut enim ad minim
                   veniam, quis nostrud exercitation ullamco laboris nisi ut aliquip ex ea
                   commodo consequat.</p>

                <p>Duis aute irure dolor in reprehenderit in voluptate velit esse cillum
                   dolore eu fugiat nulla pariatur. Excepteur sint occaecat cupidatat non
                   proident, sunt in culpa qui officia deserunt mollit anim id est laborum.</p>

                <p class="muted">Sed ut perspiciatis unde omnis iste natus error sit
                   voluptatem accusantium doloremque laudantium, totam rem aperiam.</p>

                <ul class="about-links">
                    <li><a href="https://www.linkedin.com/in/michal-filipek/" target="_blank" rel="noopener">LinkedIn</a></li>
                    <li><a href="https://github.com/databy-michal" target="_blank" rel="noopener">GitHub</a></li>
                    <li><a href="https://www.databy.io/?utm_source=social&utm_medium=social&utm_campaign=pf2027michal" target="_blank" rel="noopener">databy.io</a></li>
                    <li hidden><button type="button" class="link-inline" data-reset-layout>Reset layout</button></li>
                </ul>
            `,
            "gen-window": `
                <h2>Generator</h2>
                <p>Enter the center of a new view. The frames are rendered locally first;
                   then you name the finished view, upload it to the bucket and add it to the menu.</p>
            `,
        },

        // View window notes, keyed by set id (cs: VIEW_TEXT in app.js).
        views: {
            seahorse_valley: [
                "Seahorse Valley is the notch between the main cardioid and the large period-2 disc, around −0.75 on the real axis. The boundary curls into double spirals with tails that look like seahorses — hence the name.",
                "The dive heads for one of the favourite targets of deep zooms. The spirals repeat at ever smaller scales, but never exactly: the Mandelbrot set is only approximately self-similar, every copy is a little different.",
            ],
            tante_renate: [
                "This spot comes from Paul Bourke's collection “The Mandelbrot at a Glance” (2002). Next to the picture Bourke gives only the coordinates and a short credit: the location was sent in by “Tante Renate”.",
                "The point lies in the lower half of Seahorse Valley — the set is symmetric about the real axis, so this is the mirror image of the region the first view dives into. Bourke shows it about 1.5·10⁻¹² across; our dive ends roughly one order of magnitude deeper.",
            ],
            elephant: [
                "Elephant Valley lies on the right side of the main cardioid, near its cusp at ¼. The outgrowths along the valley curl into trunks — rows of elephant heads that shrink towards the cusp.",
                "We computed the centre of this dive: it is the Misiurewicz point M(7,5), where the orbit of zero settles after seven steps onto a repelling cycle of length 5. Around it the set is asymptotically self-similar, so the zoom never ends in a black disc — roughly every four octaves the motif returns, rotated each time.",
            ],
            feigenbaum: [
                "The Feigenbaum point (−1.4011551890…) lies on the real axis where the period-doubling cascade ends: the discs of period 1, 2, 4, 8, 16… shrink by a factor of about 4.669 each time. That is Feigenbaum's constant δ, the same for a whole class of dynamical systems, from a dripping tap to population models.",
                "Diving into the point itself doesn't work: the iteration count there grows so fast with every zoom that the deep frames would turn black. So we aim at its neighbour three ten-thousandths to the left, the Misiurewicz point M(33,16): the orbit of zero settles after 33 steps onto a repelling cycle of length 16. Here 32 chaotic bands merge into 16, and these points approach the Feigenbaum point with the same ratio δ. Around it the set is asymptotically self-similar, so the dive never ends in a black disc.",
            ],
        },
        // Plain-text strings set from app.js (button titles / aria-labels).
        ui: {
            minimize: "Minimize",           // cs: "Minimalizovat"
            restore: "Restore",             // cs: "Obnovit"
            maximize: "Maximize",           // cs: "Maximalizovat"
            restoreSize: "Restore size",    // cs: "Obnovit velikost"
            close: "Close (Esc)",           // cs: "Zavřít (Esc)"
            closeLabel: "Close",            // cs: "Zavřít"
            zoomIn: "Zoom in (ArrowUp)",    // cs: "Zoom in (ArrowUp)"
            zoomOut: "Zoom out (ArrowDown)",// cs: "Zoom out (ArrowDown)"
            infoBtn: "About this view (I)",
            pfBtn: "PF 2027 (P)",
            viewTitle: "View",
            viewCenter: "Centre of the zoom",
            viewPlaceholder: "A description of this view is coming soon.",
            shareLink: "Copy link",          // cs: "Kopírovat odkaz"
            shareCopied: "Link copied",      // cs: "Odkaz zkopírován"
            shareFailed: "Couldn't copy the link", // cs: "Odkaz se nepodařilo zkopírovat"
            shareWithPf: "With the PF story",// cs: "S PF příběhem"
            navPrev: "Previous",            // cs: "Previous"
            locPrev: "Previous view",
            locNext: "Next view",
            navNext: "Next",                // cs: "Next"
            navClose: "Close",              // cs: "Close"
            aboutBtn: "About me",           // cs: "O mně"
            aboutTitle: "About me",         // cs: "O mně"
            portraitAlt: "Michal Filípek",  // cs: "Michal Filípek" (proper name — same in EN)
            genBtn: "Generator",            // cs: "Generátor"
            genTitle: "Generator",          // cs: "Generátor"
            signIn: "Sign in",              // cs: "Přihlásit se"
            signOut: "Sign out",            // cs: "Odhlásit"
            signedInAs: "Signed in as",     // cs: "Přihlášen(a) jako"
            notApproved: "Advanced features aren't enabled for this account.", // cs: "Pokročilé funkce nejsou pro tento účet povolené."
            studioOffline: "The studio server isn't running — start it: node studio/server.js",
            studioAuth: "The studio rejected the sign-in — sign in again.",
            studioCx: "Center — real part",
            studioCy: "Center — imaginary part",
            studioVariants: "Variants",
            studioPreviewHint: "Start with the 1280×720 preview; adding to the menu needs all 5 variants.",
            studioGenerate: "Generate",
            studioJobs: "Views in progress",
            studioNoJobs: "None yet.",
            studioInvalidCenter: "Enter the center as decimals, e.g. -0.7746806106269039.",
            studioNoVariant: "Pick at least one variant.",
            studioStop: "Stop",
            studioFrame: "Frame",
            studioEta: "~{t} left",
            studioRenderRest: "Render remaining variants",
            studioRenderOne: "Render only",
            studioPauseOne: "Pause (the frame in progress is discarded):",
            studioDequeueOne: "Remove from queue:",
            studioDelete: "Delete",
            studioDeleteConfirm: "Really delete?",
            studioName: "Menu label",
            studioPublish: "Upload & add",
            studioPublishing: "Uploading…",
            studioPublished: "Added as",
            studioReload: "Reload page",
            stateRunning: "rendering",
            stateQueued: "queued",
            stateDone: "done",
            statePartial: "partial",
            statePublishing: "uploading",
            statePublished: "published",
            loaderLoading: "Loading frames…", // cs: "Načítám snímky…" (frame preload overlay/chip; "n/57" is appended)
        },
    },
};
