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

                <p>This year again, for my New Year’s greeting, I dived deep into the fractal structure of the Mandelbrot set.</p>

                <p>Instead of fireworks, I have been making fractals since 2018. Luckily, even with the headlong progress of technology in recent years, the nature of this exercise gives me no reason to think I could ever be done with it and have the subject exhausted.</p>

                <p>I wish you the same. All the best in the new year, and may your subjects, too, stay unexhausted in 2027.</p>

                <p class="muted tip desktop-only">
                    Tip: page through with the arrows below (<kbd>←</kbd>/<kbd>→</kbd>) or with the keys.
                </p>
                <p class="muted tip mobile-only">
                    Tip: page through with the arrows below or by swiping sideways.
                </p>
            `,

            "step-consent": `
                    <h3>I’ll ask, I have to</h3>
                    <p>May I measure your use of this website with Google Analytics, which stores cookies in your browser to do so?</p>
                    <p>Without your consent nothing is measured and everything here works just the same. You can change your decision at any time.</p>
                `,

            "consent-banner": `
        <h3>I’ll ask, I have to</h3>
        <p>May I measure your use of this website with Google Analytics, which stores cookies in your browser to do so?</p>
        <p>Without your consent nothing is measured and everything here works just the same. You can change your decision at any time <button type="button" class="link-inline" data-open-consent>here</button>.</p>
    `,

            "step-controls": `
                <h3>Controls</h3>
                <ul class="desktop-only">
                    <li><kbd>←</kbd> / <kbd>→</kbd> – Switch between the individual views of the Mandelbrot set fractal – with the arrow keys or a sideways swipe.</li>
                    <li><kbd>+</kbd> / <kbd>−</kbd> – Zoom the view in and keep zooming continuously. With the up and down keys, the wheel or a gesture.</li>
                    <li><kbd>i</kbd> – Show or hide information about the view on screen.</li>
                    <li><kbd>P</kbd> – Show or hide this panel with the PF and help.</li>
                    <li>You can move the controls – press and hold, then drag them anywhere.</li>
                    <li><kbd>Esc</kbd> – Hide this panel.</li>
                </ul>
                <ul class="mobile-only">
                    <li>Swipe sideways or use the <kbd>‹</kbd> / <kbd>›</kbd> arrows at the top to switch between the views of the Mandelbrot set fractal.</li>
                    <li>Spread or pinch two fingers, or hold <kbd>+</kbd> / <kbd>−</kbd>, to zoom the view in and out continuously.</li>
                    <li>Tap <kbd>i</kbd> to show information about the view on screen.</li>
                    <li>Tap my photo to come back to this story at any time.</li>
                    <li>Switch the language in the window’s title bar, next to the cross.</li>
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
                    The word fractal denotes a geometric shape that, despite its simple definition, shows an infinitely complex structure.
                    It is marked by self-similarity across scales and by a rich, intricate and seemingly natural build, written down in one brief mathematical formula.
                </p>
                <p>One of the most famous fractals is the boundary of the so-called Mandelbrot set. It is a set of complex numbers, that is, of points in a plane, that share a certain quality, and its rendering is what this website is about.</p>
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

            "step-next": `
                <h3>Where next</h3>
                <div class="next-list">
                    <button type="button" class="next-card" data-open-about aria-haspopup="dialog">
                        <span class="next-title">About me</span>
                        <span class="next-text">My name is Michal Filípek. I am chaotically good and my hands are dirty with data. More about me <u>here</u>.</span>
                    </button>
                    <!-- Not written yet: make it a <button> like its neighbours once the section exists. -->
                    <div class="next-card is-soon">
                        <span class="next-title">About the Mandelbrot set in general and about this site</span>
                        <span class="next-text">In the works.</span>
                    </div>
                    <button type="button" class="next-card" data-open-view aria-haspopup="dialog">
                        <span class="next-title">About the current view</span>
                        <span class="next-text">For details of the current view, press <kbd>i</kbd>.</span>
                    </button>
                </div>
                <button type="button" class="next-close" data-close-info>Close the window and explore the fractal</button>
            `,

            // About window (portrait + bio). Keep the <img> markup — the
            // portrait travels inside this section's innerHTML.
            "about-window": `
                <img class="about-portrait" src="databy_michal.jpg" alt="Michal Filípek"
                     width="1765" height="1765" loading="lazy" decoding="async">
                <h3>Me, Michal Filípek</h3>

                <blockquote class="motto">Rather than dissolve entropically, I try to iterate in infinite bifurcations, chaotically.</blockquote>

                <ul class="about-list">
                    <li>
                        <a class="about-item" href="https://www.databy.io/?utm_source=social&utm_medium=social&utm_campaign=pf2027michal" target="_blank" rel="noopener">databy.io</a>
                        <p>At databy.io I work as a Technical Product Owner and developer. I connect marketing, data and software.</p>
                        <p>I turn scattered data and manual work into reliable systems that save time and provide better input for decisions. I use AI where it truly helps. I build on Google Cloud Platform, on secure foundations that are sustainable in the long run.</p>
                    </li>
                    <li>
                        <a class="about-item" href="https://pythagorica.web.app/" target="_blank" rel="noopener">The Battle of Pythagorica</a>
                        <p>In the evenings I prompted together a mini-game to help with third-grade schoolwork, above all the times tables and, in the background, Czech spelling too.</p>
                    </li>
                    <li>
                        <a class="about-item" href="https://peknalednice.cz/" target="_blank" rel="noopener">peknalednice.cz</a>
                        <p>I want a nice life in a nice and healthy village, the one with the château and the park: Lednice in Moravia.</p>
                    </li>
                </ul>

                <ul class="about-links">
                    <li><a class="icon-link" href="https://www.linkedin.com/in/michal-filipek/" target="_blank" rel="noopener" aria-label="LinkedIn" title="LinkedIn"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 1 1 0-4.124 2.062 2.062 0 0 1 0 4.124zM7.119 20.452H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg></a></li>
                    <li><a class="icon-link" href="https://github.com/databy-michal" target="_blank" rel="noopener" aria-label="GitHub" title="GitHub"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"/></svg></a></li>
                    <li class="about-reset" hidden><button type="button" class="link-inline" data-reset-layout>Reset layout</button></li>
                </ul>
            `,
            "gen-window": `
                <h2>Generator</h2>
                <p>Enter the center of a new view. The frames are rendered locally first;
                   then you name the finished view, upload it to the bucket and add it to the menu.</p>
            `,
        },

        // View window notes, keyed by set id (cs: views.js).
        views: {
            seahorse_valley: [
                "Seahorse Valley is one of the favourite targets of deep zooms. The boundary of the set curls here into double spirals with tails that look like seahorses.",
                "The spirals repeat at ever smaller scales, but never exactly. The Mandelbrot set is only approximately self-similar, every copy is a little different.",
            ],
            tante_renate: [
                "This spot comes from Paul Bourke's collection “The Mandelbrot at a Glance” (2002). Next to the picture Bourke gives only the coordinates and a short credit: the location was sent in by “Tante Renate”.",
                "The point lies in the lower half of Seahorse Valley — the set is symmetric about the real axis, so this is the mirror image of the region the first view dives into. Bourke shows it about 1.5·10⁻¹² across; our dive ends roughly one order of magnitude deeper.",
            ],
            elephant: [
                "Elephant Valley lies on the right side of the main cardioid, near its cusp. The outgrowths along the valley curl into trunks, into shapes that look like rows of elephant heads shrinking towards the cusp.",
                "Around the centre of the dive the set is asymptotically self-similar, so the elephant-head motif returns roughly every nineteen-fold zoom, rotated each time. “Asymptotically self-similar” means that the deeper we go, the closer the likeness.",
            ],
            feigenbaum: [
                "The Feigenbaum point takes us into a spruce forest above a mountain lake. It lies on the real axis where the period-doubling cascade ends.",
                "A row of roundish parts attaches to the cardioid from the left, each to the one before it. They keep shrinking, and the ratio of their sizes approaches 4.669. That is Feigenbaum's constant δ, the same for a whole class of dynamical systems, from a dripping tap to population models.",
                "Diving into the point itself doesn't work: the iteration count there grows too fast with every zoom. So we aim at its neighbour three ten-thousandths to the left.",
            ],
            deep: [
                "A deep view towards the left edge of the set, a tiny bit away from its very end. For a very long time it looks as if there is not much there, an empty corridor, shadows of colonnades, until suddenly, almost at the end of our view, rays of light burst in all directions and all at once absolutely everything is there again.",
            ],
            star_islands: [
                "I found this spot while looking for a place where Julia sets, relatives of the Mandelbrot set, could be seen. I don't think they really show, but it is a lovely dive all the same.",
                "The slender filaments of the star-shaped outgrowths show nicely that peculiar quality of the whole boundary of the Mandelbrot set. Even though the picture is still and nothing really moves, the fineness and richness of the structure make the link between the human eye and the brain sense a kind of pulsing liveliness, not unlike the delicate tentacles of cnidarians, dandelion fluff in the wind or the throbbing web of capillaries under the skin.",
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
            navPrev: "Previous",            // cs: "Previous"
            locPrev: "Previous view",
            locNext: "Next view",
            navNext: "Next",                // cs: "Next"
            navClose: "Close",              // cs: "Close"
            langToggle: "Přepnout do češtiny", // cs: "Switch to English" (names the other language)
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
            regenTitle: "Deep frames in the menu",
            regenHint: "Because of a generator bug, frames {range} were off scale, so the zoom jumped. The new ones are stored next to the originals and replace them on the site only once uploaded.",
            regenAll: "Re-render all",
            regenPublish: "Upload finished",
            regenOne: "Re-render:",
            regenStopOne: "Stop (finished frames are kept):",
            regenUnavailable: "Couldn't load the list of views:",
            stateRunning: "rendering",
            stateQueued: "queued",
            stateDone: "done",
            statePartial: "partial",
            statePublishing: "uploading",
            statePublished: "published",
            consentGrant: "I agree",
            consentDeny: "I don’t agree",
            consentLabel: "Visit measurement",
            loaderLoading: "Loading frames…", // cs: "Načítám snímky…" (frame preload overlay/chip; "n/57" is appended)
        },
    },
};
