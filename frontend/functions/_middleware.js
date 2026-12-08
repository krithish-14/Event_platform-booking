import { onRequest as onEventDetailsRequest } from "./event-details.js";

const API_ORIGIN = "https://api.jodevents.com";

async function proxyPayment(context, apiPath) {
	const incoming = context.request;
	const target = API_ORIGIN + apiPath;

	if (incoming.method.toUpperCase() === "OPTIONS") {
		const origin = incoming.headers.get("Origin") || "*";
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

	if (incoming.method.toUpperCase() !== "POST") {
		return new Response(JSON.stringify({ detail: "Method not allowed." }), {
			status: 405,
			headers: {
				"Content-Type": "application/json; charset=utf-8",
				Allow: "POST, OPTIONS",
			},
		});
	}

	const headers = new Headers(incoming.headers);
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
	].forEach(function (name) {
		headers.delete(name);
	});
	headers.set("Accept", "application/json");

	let upstream;
	try {
		upstream = await fetch(target, {
			method: "POST",
			headers,
			body: await incoming.arrayBuffer(),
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
	if (path === "/a360-pay/create-order") {
		return proxyPayment(context, "/api/landing/action-360/create-order");
	}
	if (path === "/a360-pay/verify-payment") {
		return proxyPayment(context, "/api/landing/action-360/verify-payment");
	}
	if (path.startsWith("/api/")) {
		return context.next();
	}
	const clean = path.replace(/\/+$/, "") || "/";
	if (
		clean === "/event-details" ||
		clean === "/event-details.html" ||
		clean.startsWith("/event-details/") ||
		clean.startsWith("/e/")
	) {
		return onEventDetailsRequest(context);
	}
	return context.next();
}
