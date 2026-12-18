/* ==========================================================================
   PF 2027 — visits.js
   Visit measurement: consent + events for Google Analytics 4 through GTM.

   Nothing is loaded, stored by Google or sent before the visitor agrees.
   Events from before the consent are dropped, not queued. Where they are asked
   (app.js): in the PF story (#step-consent), or by #consent-banner when they
   arrived without the story. The story step also serves to change the choice.

   Events pushed to the dataLayer (GA4 tag in the GTM web container: trigger on
   these names, parameters as data layer variables):
     consent_granted  { consent_source: story | banner }
     story_step       { step_key, step_number }     once per step and page load
     view_select      { view_id }                   switched to another view
     zoom_depth       { view_id, percent }          25/50/75/100, once per view
     window_open      { window_name: info | about | view }
     language_change  { ui_language }
   Page views and outbound clicks are GA4's own (enhanced measurement).

   On a local dev host nothing is ever sent: events go to the console.
   Elsewhere, without GTM_ID the whole thing is off and nobody is asked.
   ========================================================================== */
(() => {
    "use strict";

    const GTM_ID = "GTM-K3DSFV2G"; // web container (its import file: gtm/web.json)
    const GA4_ID = "G-WXHLPKQPTG"; // to switch GA off when consent is withdrawn
    const GTM_ORIGIN = "https://www.googletagmanager.com"; // where gtm.js is loaded from
    // sGTM: where the event data goes instead of google-analytics.com.
    const SERVER_URL = "https://sgtm.michal.filipek.online";

    const KEY = "pf2026_consent_v1";
    const VALID_MS = 365 * 24 * 3600 * 1000; // then ask again

    const host = location.hostname;
    const isLocalDev =
        host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
    const enabled = isLocalDev || !!GTM_ID;

    let choice = readChoice(); // "granted" | "denied" | null (not asked yet)
    let loaded = false;
    const sentOnce = new Set();

    function readChoice() {
        try {
            const c = JSON.parse(localStorage.getItem(KEY));
            const fresh = c && Date.now() - c.at < VALID_MS;
            return fresh && (c.analytics === "granted" || c.analytics === "denied") ? c.analytics : null;
        } catch (_) {
            return null;
        }
    }

    const dataLayer = (window.dataLayer = window.dataLayer || []);
    // Consent commands must be pushed as an `arguments` object.
    function gtag() {
        dataLayer.push(arguments);
    }

    function start() {
        if (isLocalDev || !GTM_ID) return;
        if (GA4_ID) window[`ga-disable-${GA4_ID}`] = false;
        if (loaded) {
            gtag("consent", "update", { analytics_storage: "granted" });
            return;
        }
        loaded = true;
        gtag("consent", "default", {
            analytics_storage: "granted",
            ad_storage: "denied",
            ad_user_data: "denied",
            ad_personalization: "denied",
        });
        // Must come before GTM: this GA4 tag starts by itself as soon as it loads
        // and ignores the server_container_url of the Google tag in the container
        // (verified 2026-12-17), so hits would bypass sGTM.
        gtag("set", { server_container_url: SERVER_URL });
        dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
        const s = document.createElement("script");
        s.async = true;
        s.src = `${GTM_ORIGIN}/gtm.js?id=${GTM_ID}`;
        document.head.append(s);
    }

    function stop() {
        if (GA4_ID) window[`ga-disable-${GA4_ID}`] = true;
        if (loaded) gtag("consent", "update", { analytics_storage: "denied" });
        // GA sets its cookies on the widest domain it can; try them all.
        const parts = host.split(".");
        document.cookie.split(";").map((c) => c.split("=")[0].trim()).filter((n) => /^_ga(_|$)/.test(n)).forEach((n) => {
            document.cookie = `${n}=; path=/; max-age=0`;
            for (let i = 0; i < parts.length - 1; i++) {
                document.cookie = `${n}=; path=/; max-age=0; domain=.${parts.slice(i).join(".")}`;
            }
        });
    }

    // `onceKey`: send at most once per page load. Not used up without consent.
    function event(name, params = {}, onceKey = null) {
        if (!enabled || choice !== "granted") return;
        if (onceKey !== null) {
            if (sentOnce.has(onceKey)) return;
            sentOnce.add(onceKey);
        }
        if (isLocalDev) console.info(`[PF2027] event ${name}`, JSON.stringify(params));
        else dataLayer.push({ event: name, ...params });
    }

    function decide(analytics, source) {
        const first = choice === null;
        const changed = choice !== analytics;
        choice = analytics;
        try {
            localStorage.setItem(KEY, JSON.stringify({ analytics, at: Date.now() }));
        } catch (_) {}
        if (changed) {
            if (analytics === "granted") {
                start();
                event("consent_granted", { consent_source: source });
            } else stop();
        }
        window.dispatchEvent(new CustomEvent("pf-consent", { detail: { source, first } }));
    }

    window.PF_VISITS = { enabled, choice: () => choice, decide, event };
    if (enabled && choice === "granted") start();
})();
