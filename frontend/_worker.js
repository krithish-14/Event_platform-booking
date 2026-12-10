/**
 * Cloudflare Pages worker.
 * Pretty event URLs (/event-title) still serve event-details.html.
 * Injects event title, description, and image into Open Graph tags.
 */
const API_ORIGIN = "https://api.jodevents.com";
const SITE_ORIGIN = "https://jodevents.com";
const FALLBACK_IMAGE = "https://assets.jodevents.com/images/hero-event.jpg";

function clipDescription(text, title) {
	const cleaned = String(text || "")
 .replace(/<\s*br\s*\/?\s*>/gi, " ")
 .replace(/<\s*\/\s*(p|div|h[1-6]|li|blockquote)\s*>/gi, " ")
 .replace(/<[^>]+>/g, " ")
 .replace(/&nbsp;/gi, " ")
 .replace(/&amp;/g, "&")
 .replace(/&lt;/g, "<")
 .replace(/&gt;/g, ">")
 .replace(/&quot;/g, '"')
 .replace(/\.([A-Za-z])/g, ". $1")
 .replace(/([A-Z]{2,})([A-Z][a-z])/g, "$1 $2")
 .replace(/\s+/g, " ")
 .trim();
	if (cleaned) return cleaned.slice(0, 220);
	return `Book tickets for ${title} on JOD Events.`;
}

function escapeAttr(value) {
	return String(value || "")
 .replace(/&/g, "&amp;")
 .replace(/"/g, "&quot;")
 .replace(/</g, "&lt;");
}

function absoluteMediaUrl(raw, apiOrigin, siteOrigin) {
	const text = String(raw || "").trim();
	if (!text) return FALLBACK_IMAGE;
	if (/^https?:\/\//i.test(text)) return text;
	if (text.startsWith("//")) return `https:${text}`;
	if (text.startsWith("/")) {
 if (text.startsWith("/uploads") || text.startsWith("/media") || text.startsWith("/api/")) {
 return `${apiOrigin}${text}`;
 }
 return `${siteOrigin}${text}`;
	}
	if (text.startsWith("images/")) return `https://assets.jodevents.com/${text}`;
	if (text.startsWith("uploads/")) return `${apiOrigin}/${text}`;
	return `${siteOrigin}/${text.replace(/^\.\//, "")}`;
}

function isEventDetailsPath(pathname) {
	const path = String(pathname || "").replace(/\/$/, "") || "/";
	return path === "/event-details" || path === "/event-details.html";
}

function eventKeyFromUrl(url) {
	const id = (url.searchParams.get("id") || "").trim();
	if (id) return id;
	const path = String(url.pathname || "").replace(/\/+$/, "") || "/";
	const parts = path.split("/").filter(Boolean);
	if ((parts[0] === "event-details" || parts[0] === "e") && parts[1]) {
		try {
			return decodeURIComponent(parts[1]);
		} catch (_) {
			return parts[1];
		}
	}
	if (parts.length === 1 && parts[0] !== "event-details") {
		try {
			return decodeURIComponent(parts[0]);
		} catch (_) {
			return parts[0];
		}
	}
	return "";
}

const SITE_PAGES = new Set([
	"404",
	"about",
	"account-setup",
	"action-360-conference",
	"action-360-register",
	"admin-invite",
	"admin-portal",
	"agenda",
	"category",
	"dashboard",
	"event-details",
	"forgot-password",
	"gallery",
	"help",
	"host-pending",
	"index",
	"login",
	"makeup-boutique-workshop",
	"movie",
	"movie-ticket",
	"movies",
	"notifications",
	"orders",
	"organizer-dashboard",
	"payment",
	"privacy-policy",
	"published-form",
	"published_form",
	"return-and-refund-policy",
	"scanner",
	"seat-booking",
	"services",
	"signup",
	"terms-and-conditions",
	"thank-you",
	"theatre-dashboard",
	"theatre-setup",
	"theatre-status",
	"ticket-details",
	"verify-email",
	"volunteer-invite",
	"volunteer-portal",
	"volunteer-scanner",
	"wishlist",
]);

function pageStem(value) {
	return String(value || "")
		.replace(/\.html$/i, "")
		.trim()
		.toLowerCase();
}

function isAdminSiteSlug(seg) {
	return /^site-[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(String(seg || ""));
}

function parseAdminSiteLanding(pathname) {
	const parts = String(pathname || "").replace(/\/+$/, "").split("/").filter(Boolean);
	if (!parts.length || !isAdminSiteSlug(parts[0])) return null;
	const slug = String(parts[0]).toLowerCase();
	if (parts.length === 1) return { slug, publicSlug: slug, asset: "/action-360-conference.html" };
	if (parts.length === 2 && pageStem(parts[1]) === "register") {
		return { slug, publicSlug: slug, asset: "/action-360-register.html" };
	}
	return null;
}

async function resolveAdminSiteLanding(pathname, apiOrigin) {
	const direct = parseAdminSiteLanding(pathname);
	if (direct) return direct;
	const parts = String(pathname || "").replace(/\/+$/, "").split("/").filter(Boolean);
	if (!parts.length || parts.length > 2) return null;
	if (parts.length === 2 && pageStem(parts[1]) !== "register") return null;
	const pathSlug = String(parts[0] || "").toLowerCase();
	if (!pathSlug || pathSlug.includes(".") || SITE_PAGES.has(pageStem(pathSlug))) return null;
	if (pathSlug === "action-360" || pathSlug === "event-details" || pathSlug === "e") return null;
	try {
		const res = await fetch(`${apiOrigin}/api/landing/resolve/${encodeURIComponent(pathSlug)}`, {
			headers: { Accept: "application/json", "User-Agent": "JOD-Events-Site/1.0" },
		});
		if (!res.ok) return null;
		const data = await res.json();
		const siteSlug = String((data && data.site_slug) || "").trim().toLowerCase();
		if (!isAdminSiteSlug(siteSlug)) return null;
		const publicSlug = String((data && data.public_slug) || pathSlug).trim().toLowerCase() || pathSlug;
		const asset = parts.length === 2
			? "/action-360-register.html"
			: "/action-360-conference.html";
		return { slug: siteSlug, publicSlug, asset };
	} catch (_) {
		return null;
	}
}

function rewriteAdminSiteHtml(html, siteSlug, publicSlug) {
	const pathSlug = publicSlug || siteSlug;
	const conference = `/${pathSlug}`;
	const register = `/${pathSlug}/register`;
	const boot =
		`<script>window.__jodLandingSite=${JSON.stringify(siteSlug)};` +
		`window.__jodLandingPublicSlug=${JSON.stringify(pathSlug)};</script>`;
	let out = String(html || "")
		.replace(/action-360-register\.html/g, register)
		.replace(/action-360-conference\.html/g, conference);
	// /youth-…/register is a nested path — relative js/css/images would 404 as
	// /youth-…/js/…. Force site-root assets so register.js actually loads.
	out = out
		.replace(/(\s(?:src|href)=["'])\.?\/?(js\/)/gi, "$1/$2")
		.replace(/(\s(?:src|href)=["'])\.?\/?(css\/)/gi, "$1/$2")
		.replace(/(\s(?:src|href)=["'])\.?\/?(images\/)/gi, "$1/$2");
	if (/<\/head>/i.test(out)) out = out.replace(/<\/head>/i, `${boot}</head>`);
	else out = boot + out;
	return out;
}

async function handleAdminSiteLanding(request, env, landing) {
	if (!env || !env.ASSETS || typeof env.ASSETS.fetch !== "function") {
		return new Response("Not found", { status: 404 });
	}
	const url = new URL(request.url);
	const assetUrl = new URL(landing.asset + url.search, url.origin).toString();
	let res;
	try {
		res = await env.ASSETS.fetch(new Request(assetUrl, { method: "GET" }));
	} catch (_) {
		return new Response("Not found", { status: 404 });
	}
	if (!res || !res.ok) return res || new Response("Not found", { status: 404 });
	const type = String(res.headers.get("content-type") || "");
	if (!type.includes("text/html")) return res;
	const html = rewriteAdminSiteHtml(
		await res.text(),
		landing.slug,
		landing.publicSlug || landing.slug
	);
	const headers = new Headers(res.headers);
	headers.set("Cache-Control", "no-store");
	return new Response(html, { status: 200, headers });
}

function isPrettyEventCandidate(pathname) {
	const path = String(pathname || "").replace(/\/+$/, "") || "/";
	const parts = path.split("/").filter(Boolean);
	if (parts.length === 2 && (parts[0] === "event-details" || parts[0] === "e")) return true;
	if (parts.length !== 1) return false;
	const seg = parts[0];
	if (!seg || seg.includes(".")) return false;
	if (SITE_PAGES.has(pageStem(seg))) return false;
	if (isAdminSiteSlug(seg)) return false;
	return true;
}

function staticAssetCandidates(url) {
	const origin = url.origin;
	const path = String(url.pathname || "").replace(/\/+$/, "") || "/";
	const parts = path.split("/").filter(Boolean);
	const query = url.search || "";
	const out = [];
	const add = (pathname) => {
		out.push(new URL(pathname + query, origin).toString());
	};
	if (path === "/") {
		add("/index.html");
		add("/");
		return out;
	}
	if (/\.html$/i.test(path)) add(path);
	else if (parts.length === 1 && !parts[0].includes(".")) {
		add(`/${parts[0]}.html`);
		add(`/${parts[0]}`);
	} else {
		add(path);
	}
	if (parts.length === 2 && SITE_PAGES.has(pageStem(parts[0]))) {
		const leaf = /\.html$/i.test(parts[1]) ? parts[1] : `${pageStem(parts[1])}.html`;
		add(`/${leaf}`);
	}
	return out;
}

async function fetchStaticPage(env, request) {
	if (!env || !env.ASSETS || typeof env.ASSETS.fetch !== "function") return null;
	const url = new URL(request.url);
	const seen = new Set();
	for (const href of staticAssetCandidates(url)) {
		if (seen.has(href)) continue;
		seen.add(href);
		try {
			const res = await env.ASSETS.fetch(new Request(href, { method: "GET" }));
			if (res && res.ok) return res;
		} catch (_) {
			/* try next candidate */
		}
	}
	return null;
}

function canonicalEventPageUrl(event, siteOrigin, access) {
	const slug = String((event && event.slug) || "").replace(/^\/+|\/+$/g, "");
	const id = String((event && (event.id || event.event_id)) || "").trim();
	let pageUrl = slug
		? `${siteOrigin}/${slug}`
		: id
			? `${siteOrigin}/event-details?id=${encodeURIComponent(id)}`
			: `${siteOrigin}/event-details`;
	if (access) pageUrl += `${pageUrl.includes("?") ? "&" : "?"}access=${encodeURIComponent(access)}`;
	return pageUrl;
}

function isLocalHost(hostname) {
	return hostname === "127.0.0.1" || hostname === "localhost";
}

async function fetchEvent(eventId, apiOrigin) {
	const urls = [
 `${apiOrigin}/api/events/public/${encodeURIComponent(eventId)}`,
 `${apiOrigin}/api/events/${encodeURIComponent(eventId)}`,
	];
	for (const endpoint of urls) {
 try {
 const res = await fetch(endpoint, {
 headers: { Accept: "application/json", "User-Agent": "JOD-Events-OG/1.0" },
 });
 if (!res.ok) continue;
 const data = await res.json();
 if (data && (data.title || data.image_url || data.description)) return data;
 } catch (_) {
 /* try next */
 }
	}
	return null;
}

function applyShareTags(html, event, pageUrl, apiOrigin, siteOrigin) {
	const title = String(event.title || "Event Details").trim() || "Event Details";
	return fillShareTags(html, {
 title,
 description: clipDescription(event.description, title),
 image: absoluteMediaUrl(event.image_url || event.card_image || "", apiOrigin, siteOrigin),
 imageAlt: title,
 pageUrl,
 docTitle: `${title} — JOD Events`,
 marker: "jod-og:event",
	});
}

/* Replaces the content of the page's existing meta tags; the page must ship default tags for each. */
function fillShareTags(html, tags) {
	const { title, description, image, imageAlt, pageUrl, docTitle, marker } = tags;
	const replacements = [
 ["name", "description", description],
 ["property", "og:title", title],
 ["property", "og:description", description],
 ["property", "og:url", pageUrl],
 ["property", "og:image", image],
 ["property", "og:image:alt", imageAlt || title],
 ["name", "twitter:title", title],
 ["name", "twitter:description", description],
 ["name", "twitter:image", image],
	];
	let out = String(html || "");
	for (const [attr, key, value] of replacements) {
 const escaped = escapeAttr(value);
 const re = new RegExp(
 `(<meta\\b[^>]*\\b${attr}=["']${key}["'][^>]*\\bcontent=["'])([^"']*)(["'])`,
 "i"
 );
 if (re.test(out)) out = out.replace(re, `$1${escaped}$3`);
	}
	out = out.replace(/<title>[^<]*<\/title>/i, `<title>${escapeAttr(docTitle)}</title>`);
	out = out.replace(
 /(<link\b[^>]*\brel=["']canonical["'][^>]*\bhref=["'])([^"']*)(["'])/i,
 `$1${escapeAttr(pageUrl)}$3`
	);
	if (marker && !out.includes(marker)) {
 out = out.replace(/<\/head>/i, `<!-- ${marker} -->\n</head>`);
	}
	return out;
}

/* Movie / theatre product is built but not launched on production yet. */
const CINEMA_PUBLIC = false;
const CINEMA_PATH_RE = /^\/(movies|movie|movie-ticket|seat-booking|theatre-dashboard|theatre-setup|theatre-status)(\.html)?$/i;

function isCinemaPausedPath(pathname) {
	const path = String(pathname || "").replace(/\/+$/, "") || "/";
	return CINEMA_PATH_RE.test(path);
}

function cinemaPreviewAllowed(url) {
	if (CINEMA_PUBLIC) return true;
	if (isLocalHost(url.hostname)) return true;
	return url.searchParams.get("cinema_preview") === "1";
}

function cinemaPausedResponse(request) {
	/* Hide movie/theatre pages entirely on live — send visitors home. */
	const home = new URL("/", request.url);
	return Response.redirect(home.toString(), 302);
}

/* ── /movie?m=<key>: poster, title and details for WhatsApp / social link previews ── */
function isMoviePath(pathname) {
	const path = String(pathname || "").replace(/\/$/, "") || "/";
	return path === "/movie" || path === "/movie.html";
}

function runtimeText(minutes) {
	const n = Number(minutes) || 0;
	return n ? `${Math.floor(n / 60)}h ${n % 60}m` : "";
}

async function fetchJson(url, timeoutMs) {
	const ctrl = new AbortController();
	const timer = setTimeout(() => ctrl.abort(), timeoutMs);
	try {
 const res = await fetch(url, {
 headers: { Accept: "application/json", "User-Agent": "JOD-Events-OG/1.0" },
 signal: ctrl.signal,
 cf: { cacheTtl: 300, cacheEverything: true },
 });
 return res.ok ? await res.json() : null;
	} catch (_) {
 return null;
	} finally {
 clearTimeout(timer);
	}
}

async function fetchMovie(key, apiOrigin) {
	const direct = await fetchJson(`${apiOrigin}/api/movies/by-key/${encodeURIComponent(key)}`, 3000);
	if (direct && direct.title) return direct;
	const listing = await fetchJson(`${apiOrigin}/api/movies/now-showing`, 3000);
	return (listing && Array.isArray(listing.movies) ? listing.movies : []).find((m) => m.key === key) || null;
}

function movieShareTags(movie, pageUrl, apiOrigin, siteOrigin) {
	const name = `${movie.title}${movie.language ? ` (${movie.language})` : ""}`;
	const facts = [movie.certificate, movie.language, runtimeText(movie.duration_min), movie.genres].filter(Boolean).join(" · ");
	const about = clipDescription(movie.description, movie.title);
	const full = `${facts ? `${facts}. ` : ""}${about}`;
	const description = full.length > 200 ? `${full.slice(0, 200).replace(/\s+\S*$/, "")}…` : full;
	return {
 title: `${name} — Book tickets on JOD Events`,
 description,
 image: movie.poster_url ? absoluteMediaUrl(movie.poster_url, apiOrigin, siteOrigin) : FALLBACK_IMAGE,
 imageAlt: `${movie.title} poster`,
 pageUrl,
 docTitle: `${name} — Book tickets | JOD Events`,
 marker: "jod-og:movie",
	};
}

async function handleMovie(request, env) {
	const url = new URL(request.url);
	const local = isLocalHost(url.hostname);
	const apiOrigin = local ? `${url.protocol}//127.0.0.1:8001` : API_ORIGIN;
	const siteOrigin = local ? url.origin : SITE_ORIGIN;
	const key = (url.searchParams.get("m") || "").trim().toLowerCase();
	let assetRes = null;
	for (const path of ["/movie", "/movie.html"]) {
 const res = await env.ASSETS.fetch(new URL(path, url.origin).toString(), { method: "GET" });
 if (res && res.ok) {
 assetRes = res;
 break;
 }
	}
	if (!assetRes) return env.ASSETS.fetch(request);
	if (!key) return assetRes;
	try {
 const movie = await fetchMovie(key, apiOrigin);
 if (!movie) return assetRes;
 const pageUrl = `${siteOrigin}/movie?m=${encodeURIComponent(key)}`;
 const html = fillShareTags(await assetRes.text(), movieShareTags(movie, pageUrl, apiOrigin, siteOrigin));
 return new Response(html, {
 status: 200,
 headers: {
 "content-type": "text/html; charset=utf-8",
 "cache-control": "public, max-age=60, must-revalidate",
 },
 });
	} catch (_) {
 return assetRes;
	}
}

async function loadEventDetailsHtml(env, origin) {
	if (!env || !env.ASSETS || typeof env.ASSETS.fetch !== "function") return null;
	const assetUrl = new URL("/event-details.html", origin).toString();
	const assetRes = await env.ASSETS.fetch(assetUrl, { method: "GET" });
	if (assetRes && assetRes.ok) return assetRes;
	return null;
}

async function loadNotFoundHtml(env, origin) {
	if (!env || !env.ASSETS || typeof env.ASSETS.fetch !== "function") return null;
	const assetRes = await env.ASSETS.fetch(new URL("/404.html", origin).toString(), { method: "GET" });
	if (assetRes && assetRes.ok) return assetRes;
	return null;
}

async function handleEventDetails(request, env) {
	const url = new URL(request.url);
	const local = isLocalHost(url.hostname);
	const apiOrigin = local ? `${url.protocol}//127.0.0.1:8001` : API_ORIGIN;
	const siteOrigin = local || String(url.hostname || "").endsWith(".pages.dev") ? url.origin : SITE_ORIGIN;
	const eventKey = eventKeyFromUrl(url);
	const access = (url.searchParams.get("access") || "").trim();

	const assetRes = await loadEventDetailsHtml(env, url.origin);
	if (!assetRes) {
 if (env && env.ASSETS && typeof env.ASSETS.fetch === "function") {
 return env.ASSETS.fetch(request);
 }
 return new Response("Event details unavailable.", { status: 503 });
	}

	if (!eventKey) return assetRes;

	try {
 const event = await fetchEvent(eventKey, apiOrigin);
 if (!event) {
 if (isEventDetailsPath(url.pathname)) return assetRes;
 const missing = await loadNotFoundHtml(env, url.origin);
 return missing || new Response("Event not found.", { status: 404 });
 }
 const pageUrl = canonicalEventPageUrl(event, siteOrigin, access);
 const prettyPath = new URL(pageUrl).pathname + new URL(pageUrl).search;
 const currentPath = url.pathname.replace(/\/+$/, "") + url.search;
 if (prettyPath && prettyPath !== currentPath && String(event.slug || "").trim()) {
 return Response.redirect(pageUrl, 302);
 }
 let html = applyShareTags(await assetRes.text(), event, pageUrl, apiOrigin, siteOrigin);
 const headers = {
 "content-type": "text/html; charset=utf-8",
 "cache-control": "public, max-age=60, must-revalidate",
 };
 if (event.is_private) {
 // Link-only events: link previews still work, but search engines must not list the page.
 html = html.replace(/<\/head>/i, '<meta name="robots" content="noindex, nofollow">\n</head>');
 headers["x-robots-tag"] = "noindex, nofollow";
 }
 return new Response(html, { status: 200, headers });
	} catch (_) {
 return assetRes;
	}
}

async function proxyAction360Payment(request, apiPath) {
	const target = API_ORIGIN + apiPath;
	const method = String(request.method || "GET").toUpperCase();

	if (method === "OPTIONS") {
		const origin = request.headers.get("Origin") || "*";
		return new Response(null, {
			status: 204,
			headers: {
				"Access-Control-Allow-Origin": origin,
				"Access-Control-Allow-Methods": "POST, OPTIONS",
				"Access-Control-Allow-Headers":
					"Accept, Authorization, Content-Type, X-CSRF-Token, X-Request-ID",
				"Access-Control-Allow-Credentials": "true",
				"Access-Control-Max-Age": "600",
				Vary: "Origin",
			},
		});
	}

	if (method !== "POST") {
		return new Response(JSON.stringify({ detail: "Method not allowed." }), {
			status: 405,
			headers: {
				"Content-Type": "application/json; charset=utf-8",
				Allow: "POST, OPTIONS",
			},
		});
	}

	const headers = new Headers(request.headers);
	[
		"host",
		"content-length",
		"cf-connecting-ip",
		"cf-ipcountry",
		"cf-ray",
		"cf-visitor",
		"x-forwarded-for",
		"x-forwarded-proto",
		"x-real-ip",
	].forEach((name) => headers.delete(name));
	headers.set("Accept", "application/json");

	let upstream;
	try {
		upstream = await fetch(target, {
			method: "POST",
			headers,
			body: await request.arrayBuffer(),
			redirect: "manual",
		});
	} catch (err) {
		return new Response(
			JSON.stringify({
				detail: "Payment server is unreachable. Please try again in a moment.",
				error: String((err && err.message) || err || "fetch failed"),
			}),
			{ status: 502, headers: { "Content-Type": "application/json; charset=utf-8" } }
		);
	}

	const outHeaders = new Headers(upstream.headers);
	outHeaders.delete("content-encoding");
	outHeaders.delete("transfer-encoding");
	const reqOrigin = request.headers.get("Origin");
	if (reqOrigin) {
		outHeaders.set("Access-Control-Allow-Origin", reqOrigin);
		outHeaders.set("Access-Control-Allow-Credentials", "true");
		outHeaders.set("Vary", "Origin");
	}
	return new Response(upstream.body, {
		status: upstream.status,
		statusText: upstream.statusText,
		headers: outHeaders,
	});
}

function isAction360PayPath(pathname) {
	const path = String(pathname || "").replace(/\/$/, "") || "/";
	return path === "/a360-pay/create-order" || path === "/a360-pay/verify-payment";
}

export default {
	async fetch(request, env) {
 const url = new URL(request.url);
 if (isAction360PayPath(url.pathname)) {
	const apiPath =
		url.pathname.replace(/\/$/, "").endsWith("/verify-payment")
			? "/api/landing/action-360/verify-payment"
			: "/api/landing/action-360/create-order";
	return proxyAction360Payment(request, apiPath);
 }
 if (isCinemaPausedPath(url.pathname) && !cinemaPreviewAllowed(url)) {
 return cinemaPausedResponse(request);
 }
 if (isEventDetailsPath(url.pathname) || url.pathname.replace(/\/+$/, "").startsWith("/event-details/")) {
 return handleEventDetails(request, env);
 }
 if (isMoviePath(url.pathname) && env && env.ASSETS && typeof env.ASSETS.fetch === "function") {
 return handleMovie(request, env);
 }
 const local = isLocalHost(url.hostname);
 const apiOrigin = local ? `${url.protocol}//127.0.0.1:8001` : API_ORIGIN;
 // Website-studio landings (action-360 / site-* / published public_slug) first.
 // Catalog event-details for the same slug is reached via /event-details?id=…
 // so normal hosted events never open another studio's register page.
 const siteLanding = await resolveAdminSiteLanding(url.pathname, apiOrigin);
 if (siteLanding) {
 return handleAdminSiteLanding(request, env, siteLanding);
 }
 const staticRes = await fetchStaticPage(env, request);
 if (staticRes) return staticRes;
 if (isPrettyEventCandidate(url.pathname)) {
 return handleEventDetails(request, env);
 }
 if (env && env.ASSETS && typeof env.ASSETS.fetch === "function") {
 return env.ASSETS.fetch(request);
 }
 return new Response("Not found", { status: 404 });
	},
};
