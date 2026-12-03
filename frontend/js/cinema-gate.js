/* Movie / theatre product is built but not launched yet.
 * Keep pages in the repo; hide nav links and send visitors home on live.
 * Flip LIVE to true (and set CINEMA_LIVE=1 on the API) when booking goes live.
 * Localhost still works for development. Add ?cinema_preview=1 to preview on a deployed URL. */
(function (global) {
	"use strict";

	var LIVE = false;
	var PAGE_RE = /^(movies|movie|movie-ticket|seat-booking|theatre-dashboard|theatre-setup|theatre-status)(\.html)?$/i;
	var LINK_RE = /(?:^|\/)(movies|movie|movie-ticket|seat-booking|theatre-dashboard|theatre-setup|theatre-status)(?:\.html)?(?:[?#]|$)/i;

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

	function hideCinemaLinks(root) {
		if (!root || !root.querySelectorAll) return;
		root.querySelectorAll("a[href]").forEach(function (a) {
			var href = a.getAttribute("href") || "";
			if (!LINK_RE.test(href)) return;
			a.hidden = true;
			a.setAttribute("aria-hidden", "true");
			a.style.display = "none";
		});
	}

	function watchHeader() {
		if (!global.document) return;
		hideCinemaLinks(document);
		var header = document.getElementById("header");
		if (!header || typeof MutationObserver !== "function") return;
		var obs = new MutationObserver(function () { hideCinemaLinks(header); });
		obs.observe(header, { childList: true, subtree: true });
	}

	function hidePage() {
		if (!global.location) return;
		try {
			global.location.replace("/");
		} catch (_) {
			global.location.href = "/";
		}
	}

	function enforce() {
		if (allowed()) return false;
		if (document.readyState === "loading") {
			document.addEventListener("DOMContentLoaded", watchHeader, { once: true });
		} else {
			watchHeader();
		}
		if (!isCinemaPath()) return false;
		hidePage();
		return true;
	}

	global.JodCinemaGate = {
		live: LIVE,
		allowed: allowed,
		isCinemaPath: isCinemaPath,
		enforce: enforce,
		hideCinemaLinks: hideCinemaLinks
	};
	enforce();
})(typeof window !== "undefined" ? window : globalThis);
