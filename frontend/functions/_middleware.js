import { onRequest as onEventDetailsRequest } from "./event-details.js";

/** Skip OG middleware for API proxy routes — those are handled by functions/api/[[path]].js */
export async function onRequest(context) {
	const path = new URL(context.request.url).pathname || "";
	if (path === "/api" || path.startsWith("/api/")) {
		return context.next();
	}
	return onEventDetailsRequest(context);
}
