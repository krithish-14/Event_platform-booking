/* Movie / theatre product is built but not launched yet.
 * Keep pages in the repo; hide them from the live site and from search.
 * Flip LIVE to true (and set CINEMA_LIVE=1 on the API) when booking goes live.
 * Localhost still works for development. Add ?cinema_preview=1 to preview on a deployed URL. */
(function (global) {
	"use strict";

	var LIVE = false;
	var PAGE_RE = /^(movies|movie|movie-ticket|seat-booking|theatre-dashboard|theatre-setup|theatre-status)(\.html)?$/i;

	function pathBase() {
		var path = String((global.location && global.location.pathname) || "/").replace(/\/+$/, "") || "/";
		return path.split("/").pop() || "";
	}

	function isCinemaPath() {
		return PAGE_RE.test(pathBase());
	}

	function isLocalHost() {
		var host = String((global.location && global.location.hostname) || "").toLowerCase();
		return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
	}

	function previewRequested() {
		try {
			return new URLSearchParams(global.location.search || "").get("cinema_preview") === "1";
		} catch (_) {
			return false;
		}
	}

	function allowed() {
		return LIVE || isLocalHost() || previewRequested();
	}

	function ensureNoIndex() {
		if (!global.document || !document.head) return;
		if (document.querySelector('meta[name="robots"]')) return;
		var meta = document.createElement("meta");
		meta.name = "robots";
		meta.content = "noindex, nofollow";
		document.head.appendChild(meta);
	}

	function paintPaused() {
		if (!global.document) return;
		ensureNoIndex();
		document.title = "Movies coming soon | JOD Events";
		var shell = document.querySelector(".site-shell") || document.body;
		if (!shell) return;
		shell.innerHTML =
			'<main style="min-height:70vh;display:flex;align-items:center;justify-content:center;padding:2rem 1.25rem;text-align:center;font-family:system-ui,sans-serif;color:#25211c">' +
			'<div style="max-width:28rem">' +
			'<p style="margin:0 0 .5rem;font-size:.72rem;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:#c2560a">Coming soon</p>' +
			"<h1 style=\"margin:0 0 .75rem;font-size:1.75rem;line-height:1.2\">Movie ticket booking isn\u2019t open yet</h1>" +
			"<p style=\"margin:0 0 1.4rem;line-height:1.55;color:rgba(37,33,28,.7)\">We\u2019re still preparing theatre partners and showtimes. Event tickets on JOD Events remain available as usual.</p>" +
			'<a href="/" style="display:inline-block;padding:.7rem 1.15rem;border-radius:.7rem;background:#ff7508;color:#fff;font-weight:700;text-decoration:none">Back to JOD Events</a>' +
			"</div></main>";
	}

	function enforce() {
		if (!isCinemaPath() || allowed()) return false;
		if (document.readyState === "loading") {
			document.addEventListener("DOMContentLoaded", paintPaused, { once: true });
		} else {
			paintPaused();
		}
		return true;
	}

	global.JodCinemaGate = {
		live: LIVE,
		allowed: allowed,
		isCinemaPath: isCinemaPath,
		enforce: enforce
	};
	enforce();
})(typeof window !== "undefined" ? window : globalThis);
