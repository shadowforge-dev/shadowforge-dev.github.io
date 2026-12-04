/**
 * shadowforge.dev on Cloudflare Pages: static files plus the Hearth feedback proxy.
 *
 * The hub's version badges ([ v1.1.6 ]) come from the App Store, not from the HTML: on the
 * home page this worker asks Apple's public lookup which version is live and writes it into
 * each tile. Cloudflare keeps Apple's answer for an hour. If the lookup fails, the page keeps
 * the number written in index.html, so nothing breaks. There is nothing to update on release.
 *
 * POST /api/feedback forwards a message to Hearth (api.shadowforge.dev) with the app
 * token, which only this worker holds. Same shape as the worker on psydex.cards,
 * quiverbooks.app and oldgold.shadowforge.dev, except that this site serves four
 * apps, so the form says which one it's about (checked against APPS).
 *
 * Environment (Cloudflare Pages → shadowforge → Settings → Variables and Secrets):
 *   HEARTH_APP_TOKEN — the X-App-Token for the Hearth API
 */
const APPS = ["psydex", "quiverbooks", "oldgold", "tallystick"];
const CATEGORIES = ["general", "bug", "feature"];

// Hub tile (class="app-widget <name>") → App Store id (asc_app_id in Foundry/projects.yaml).
const APP_STORE_IDS = { psydex: "6761543630", quiverbooks: "6761543405", oldgold: "6761543424", tallystick: "6800026140" };

// Repository files that were never meant to be pages.
const HIDDEN = /^\/(\.github\/|\.gitignore$|README\.md$|package(-lock)?\.json$|script\.test\.js$|_worker\.js$|CNAME$)/;

export default {
    async fetch(request, env) {
        const url = new URL(request.url);
        if (url.pathname === "/api/feedback") {
            if (request.method !== "POST") return json({ error: "POST only" }, 405);
            return handleFeedback(request, env);
        }
        if (HIDDEN.test(url.pathname)) return new Response("Not found", { status: 404 });
        const page = await env.ASSETS.fetch(request);
        if (url.pathname === "/" || url.pathname === "/index.html") return withLiveVersions(page);
        return page;
    },
};

// The version each app has live on the App Store, or nothing if Apple doesn't answer.
async function liveVersion(id) {
    try {
        const res = await fetch(`https://itunes.apple.com/lookup?id=${id}`, { cf: { cacheTtl: 3600, cacheEverything: true } });
        const version = (await res.json()).results?.[0]?.version;
        return /^\d+(\.\d+)*$/.test(version || "") ? version : null;
    } catch {
        return null;
    }
}

async function withLiveVersions(page) {
    if (!page.ok || !(page.headers.get("content-type") || "").includes("text/html")) return page;
    const names = Object.keys(APP_STORE_IDS);
    const found = await Promise.all(names.map((n) => liveVersion(APP_STORE_IDS[n])));
    const versions = Object.fromEntries(names.map((n, i) => [n, found[i]]));
    let tile = null;   // the tile being read; HTMLRewriter walks the page in order
    return new HTMLRewriter()
        .on("a.app-widget", { element(el) { tile = (el.getAttribute("class") || "").split(/\s+/).find((c) => c in versions); } })
        .on("span.app-version", { element(el) { if (tile && versions[tile]) el.setInnerContent(`[ v${versions[tile]} ]`); } })
        .transform(page);
}

async function handleFeedback(request, env) {
    let body;
    try {
        body = await request.json();
    } catch {
        return json({ error: "Invalid JSON" }, 400);
    }
    const { app, category, message, contactEmail } = body || {};
    if (!APPS.includes(app)) return json({ error: "Pick which app this is about" }, 400);
    if (!CATEGORIES.includes(category) || typeof message !== "string" || !message.trim()) {
        return json({ error: "Category and message are required" }, 400);
    }
    if (message.length > 2000) return json({ error: "Message is over 2000 characters" }, 400);

    const payload = {
        appId: app,
        category,
        message,
        device: {
            model: "Web",
            osVersion: request.headers.get("user-agent") || "Unknown",
            appVersion: "web-1.0",
            appBuild: "1",
            locale: request.headers.get("accept-language") || "en",
        },
    };
    if (typeof contactEmail === "string" && contactEmail.trim()) payload.contactEmail = contactEmail.trim();

    try {
        const res = await fetch("https://api.shadowforge.dev/forge/feedback", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                Accept: "application/json",
                "X-App-Token": env.HEARTH_APP_TOKEN || "",
            },
            body: JSON.stringify(payload),
        });
        return new Response(await res.text(), { status: res.status, headers: { "Content-Type": "application/json" } });
    } catch {
        return json({ error: "Upstream error" }, 502);
    }
}

function json(data, status = 200) {
    return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
}
