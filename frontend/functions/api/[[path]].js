/**
 * Same-origin reverse proxy for /api/* → https://api.jodevents.com/api/*
 * Needed because Cloudflare Pages `_redirects` 200 proxies only support GET/HEAD.
 * Browser checkout can then call https://jodevents.com/api/... without cross-origin fetch failures.
 */
const API_ORIGIN = "https://api.jodevents.com";

const HOP_BY_HOP = new Set([
	"connection",
	"keep-alive",
	"proxy-authenticate",
	"proxy-authorization",
	"te",
	"trailers",
	"transfer-encoding",
	"upgrade",
	"host",
	"cf-connecting-ip",
	"cf-ipcountry",
	"cf-ray",
	"cf-visitor",
	"x-forwarded-proto",
	"x-forwarded-for",
	"x-real-ip",
	"content-length",
]);

function filterHeaders(source) {
	const out = new Headers();
	source.forEach((value, key) => {
		if (HOP_BY_HOP.has(String(key).toLowerCase())) return;
		out.set(key, value);
	});
	return out;
}

export async function onRequest(context) {
	const incoming = context.request;
	const url = new URL(incoming.url);
	const target = API_ORIGIN + url.pathname + url.search;

	if (incoming.method.toUpperCase() === "OPTIONS") {
		const origin = incoming.headers.get("Origin") || "*";
		return new Response(null, {
			status: 204,
			headers: {
				"Access-Control-Allow-Origin": origin,
				"Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
				"Access-Control-Allow-Headers":
					"Accept, Authorization, Content-Type, X-CSRF-Token, X-Request-ID",
				"Access-Control-Allow-Credentials": "true",
				"Access-Control-Max-Age": "600",
				Vary: "Origin",
			},
		});
	}

	const headers = filterHeaders(incoming.headers);
	const init = {
		method: incoming.method,
		headers,
		redirect: "manual",
	};
	if (incoming.method.toUpperCase() !== "GET" && incoming.method.toUpperCase() !== "HEAD") {
		init.body = incoming.body;
		// @ts-ignore - Cloudflare Workers streaming body
		init.duplex = "half";
	}

	let upstream;
	try {
		upstream = await fetch(target, init);
	} catch (err) {
		return new Response(
			JSON.stringify({
				detail: "Payment server is unreachable. Please try again in a moment.",
				error: String((err && err.message) || err || "fetch failed"),
			}),
			{
				status: 502,
				headers: { "Content-Type": "application/json; charset=utf-8" },
			}
		);
	}

	const responseHeaders = filterHeaders(upstream.headers);
	const reqOrigin = incoming.headers.get("Origin");
	if (reqOrigin) {
		responseHeaders.set("Access-Control-Allow-Origin", reqOrigin);
		responseHeaders.set("Access-Control-Allow-Credentials", "true");
		responseHeaders.set("Vary", "Origin");
	}

	return new Response(upstream.body, {
		status: upstream.status,
		statusText: upstream.statusText,
		headers: responseHeaders,
	});
}
