/* ==========================================================================
   PF 2026 — auth.js  (ES module)
   Sign-in for approved users → advanced features (the generator, TBD).

   Identity: Firebase Auth, Google provider. "Approved" = the custom claim
   `advanced: true` on the user's ID token — set by an admin, never by the
   client (scripts/grant-advanced.sh). No e-mail allowlist lives in this
   (public) repo.

   ⚠ The gate here is cosmetic: it only decides what UI to show. Anything
   that does real work (the generator backend) must verify the ID token and
   the claim server-side.

   Environments:
   - local dev host → Firebase Auth *emulator* on :9099, project
     "demo-fractals" (the demo- prefix guarantees no real project is touched)
   - anywhere else → PROD_CONFIG; while that is null, auth is unavailable
     and no login UI is shown at all.

   Talks to app.js only through window.PF_AUTH and the "pf-auth" event:
     PF_AUTH = { available, user: {email, name} | null, advanced,
                 signIn(), signOut(), getIdToken() → Promise<string|null> }
   getIdToken() is what web/studio.js sends to the studio server, which
   verifies it (and the claim) itself.
   ========================================================================== */
import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";
import {
    getAuth,
    connectAuthEmulator,
    GoogleAuthProvider,
    signInWithPopup,
    signOut as fbSignOut,
    onIdTokenChanged,
    setPersistence,
    browserSessionPersistence,
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";

// Web app config of the real Firebase project (fractals-516614) — not a
// secret, but not created yet. Until it is, production shows no login.
const PROD_CONFIG = null;

const EMULATOR_PROJECT = "demo-fractals";
// 127.0.0.1, not "localhost": the emulator binds IPv4 and localhost may resolve to ::1.
const EMULATOR_URL = "http://127.0.0.1:9099";

const host = location.hostname;
const isLocalDev =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "[::1]" ||
    host.endsWith(".localhost");

const state = {
    available: false,
    user: null,
    advanced: false,
    signIn,
    signOut,
    getIdToken,
};
window.PF_AUTH = state;

function emit() {
    window.dispatchEvent(new CustomEvent("pf-auth", { detail: state }));
}

let auth = null;

async function signIn() {
    if (!auth) return;
    try {
        await signInWithPopup(auth, new GoogleAuthProvider());
    } catch (err) {
        // Popup closed / blocked, emulator not running, …: stay signed out.
        console.warn("[auth] sign-in failed:", err && err.code ? err.code : err);
    }
}

// Fresh-enough ID token (the SDK refreshes it when close to expiry).
async function getIdToken() {
    return auth && auth.currentUser ? auth.currentUser.getIdToken() : null;
}

async function signOut() {
    if (!auth) return;
    await fbSignOut(auth);
}

function init() {
    const config = isLocalDev
        ? { apiKey: "demo-key", authDomain: `${EMULATOR_PROJECT}.firebaseapp.com`, projectId: EMULATOR_PROJECT }
        : PROD_CONFIG;
    if (!config) {
        console.info("[auth] not configured for this host — login hidden");
        return;
    }

    auth = getAuth(initializeApp(config));
    if (isLocalDev) {
        connectAuthEmulator(auth, EMULATOR_URL, { disableWarnings: true });
        console.info(`[auth] using emulator ${EMULATOR_URL} (project ${EMULATOR_PROJECT})`);
    }
    // Tab-scoped session (sessionStorage), not a long-lived local token.
    setPersistence(auth, browserSessionPersistence).catch(() => {});

    state.available = true;
    emit();

    // Fires on sign-in/out and on token refresh — a newly granted claim
    // shows up after the next refresh (or a fresh sign-in).
    onIdTokenChanged(auth, async (user) => {
        let advanced = false;
        if (user) {
            try {
                const res = await user.getIdTokenResult();
                advanced = res.claims.advanced === true;
            } catch (_) {}
        }
        state.user = user ? { email: user.email || "", name: user.displayName || "" } : null;
        state.advanced = advanced;
        emit();
    });
}

init();
