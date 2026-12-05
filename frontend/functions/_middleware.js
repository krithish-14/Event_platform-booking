import { onRequest as onEventDetailsRequest } from "./event-details.js";

const API_ORIGIN = "https://api.jodevents.com";

async function proxyToApi(context) {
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

	const headers = new Headers(incoming.headers);
	headers.delete("host");
	headers.delete("content-length");
	headers.delete("cf-connecting-ip");
	headers.delete("cf-ray");
	headers.delete("cf-visitor");
	headers.delete("x-forwarded-for");
	headers.delete("x-forwarded-proto");

	const method = incoming.method.toUpperCase();
	const init = {
		method: incoming.method,
		headers,
		redirect: "manual",
	};
	if (method !== "GET" && method !== "HEAD") {
		init.body = await incoming.arrayBuffer();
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
			{ status: 502, headers: { "Content-Type": "application/json; charset=utf-8" } }
		);
	}

	const outHeaders = new Headers(upstream.headers);
	outHeaders.delete("content-encoding");
	outHeaders.delete("transfer-encoding");
	const reqOrigin = incoming.headers.get("Origin");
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

export async function onRequest(context) {
	const path = new URL(context.request.url).pathname || "";
	if (
		path === "/api/landing/action-360/create-order" ||
		path === "/api/landing/action-360/verify-payment" ||
		path.startsWith("/api/")
	) {
		return proxyToApi(context);
	}
	return onEventDetailsRequest(context);
}
