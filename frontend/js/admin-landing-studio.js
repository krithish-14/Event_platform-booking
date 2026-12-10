(function (global) {
	"use strict";

	var TABS = {
		overview: "sectionOverview",
		manage: "sectionManage",
		design: "sectionDesign",
		registrations: "sectionRegistrations",
	};

	var STUDIO_TABS = ["overview", "manage", "design", "registrations"];
	var state = {
		slug: "action-360",
		publicSlug: "",
		eventId: "",
		pageUrl: "/action-360-conference.html",
		registerUrl: "/action-360-register.html",
		draft: null,
		published: null,
		publishedAt: null,
		updatedAt: null,
		saving: false,
		status: "Loading website…",
		previewPage: "conference",
		previewDevice: "desktop",
		previewTimer: null,
		autosaveTimer: null,
		pendingSave: null,
		lastSavedJson: "",
		ready: false,
		refreshing: false,
	};

	var PREVIEW_DEVICES = {
		desktop: { width: 1280, height: 800, label: "Desktop" },
		tablet: { width: 768, height: 1024, label: "Tablet" },
		mobile: { width: 390, height: 844, label: "Mobile" }
	};

	function isSiteSlug(value) {
		return /^site-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(value || "").trim().toLowerCase());
	}

	function studioSlugFromEmail(email, superAdmin) {
		if (superAdmin) return "action-360";
		var cleaned = String(email || "").trim().toLowerCase();
		if (!cleaned) return "action-360";
		var local = cleaned.split("@")[0].replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
		return local ? "site-" + local : "action-360";
	}

	function resolveStudioSlug() {
		var me = global.__adminMe || {};
		if (me.website_studio_slug) return String(me.website_studio_slug).trim().toLowerCase();
		if (global.__jodWebsiteStudioSlug) return String(global.__jodWebsiteStudioSlug).trim().toLowerCase();
		return studioSlugFromEmail(me.email, Boolean(global.__jodIsSuperAdmin || me.is_super_admin));
	}

	function isA360() {
		return state.slug === "action-360";
	}

	function normalizePathSlug(value) {
		var path = String(value || "").trim();
		if (!path) return "";
		if (path.indexOf("http") === 0) {
			try { path = new URL(path).pathname; } catch (_) {}
		}
		return path.replace(/^\/+|\/+$/g, "").toLowerCase();
	}

	function conferencePage() {
		if (isA360()) return "/action-360-conference.html";
		// Prefer the published event-title slug — never keep the internal site-* path once public_slug exists.
		var publicSlug = normalizePathSlug(state.publicSlug);
		if (publicSlug && !isSiteSlug(publicSlug)) return "/" + publicSlug;
		var fromApi = normalizePathSlug(state.pageUrl);
		if (fromApi && !isSiteSlug(fromApi) && fromApi !== "action-360-conference.html") {
			return "/" + fromApi;
		}
		var site = normalizePathSlug(state.slug) || "site-admin";
		return "/" + site;
	}

	function registerPage() {
		if (isA360()) return "/action-360-register.html";
		return conferencePage().replace(/\/+$/, "") + "/register";
	}

	function syncLiveLinks() {
		state.pageUrl = conferencePage();
		state.registerUrl = registerPage();
		document.querySelectorAll("a[data-a360-live-link]").forEach(function (a) {
			a.setAttribute("href", state.pageUrl);
		});
		document.querySelectorAll("[data-a360-live-url]").forEach(function (el) {
			el.textContent = "jodevents.com" + state.pageUrl;
			el.setAttribute("href", state.pageUrl);
		});
	}

	function esc(value) {
		return String(value == null ? "" : value)
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	}

	function apiOrigin() {
		var fromConfig =
			(global.JodConfig && global.JodConfig.getApiOrigin && global.JodConfig.getApiOrigin()) ||
			(global.JodAuth && global.JodAuth.API_BASE) ||
			"";
		return String(fromConfig || "https://api.jodevents.com").replace(/\/$/, "");
	}

	function authHeaders(extra) {
		var headers = extra ? Object.assign({}, extra) : {};
		var token = global.JodAuth && global.JodAuth.getToken && global.JodAuth.getToken();
		if (token) headers.Authorization = "Bearer " + token;
		return headers;
	}

	function apiError(data, fallback) {
		var detail = data && data.detail;
		if (typeof detail === "string" && detail) return detail;
		if (Array.isArray(detail) && detail.length) {
			var first = detail[0];
			if (typeof first === "string") return first;
			if (first && first.msg) return String(first.msg);
		}
		return fallback || "Request failed.";
	}

	function adminFetch(path, options) {
		var opts = options || {};
		return fetch(apiOrigin() + path, Object.assign({ credentials: "include" }, opts, {
			headers: authHeaders(opts.headers),
		}));
	}

	function mediaUrl(path) {
		if (global.JodAction360Landing && global.JodAction360Landing.mediaUrl) {
			return global.JodAction360Landing.mediaUrl(path);
		}
		if (!path) return "";
		var trimmed = String(path).trim();
		if (/^https?:\/\//i.test(trimmed)) return trimmed;
		if (trimmed.indexOf("/api/media") === 0) return apiOrigin() + trimmed;
		if (trimmed.indexOf("api/media") === 0) return apiOrigin() + "/" + trimmed;
		trimmed = trimmed.replace(/^\.\//, "");
		if (trimmed.charAt(0) !== "/") trimmed = "/" + trimmed;
		return trimmed;
	}

	function clone(obj) {
		return JSON.parse(JSON.stringify(obj || {}));
	}

	function getPath(obj, path) {
		return String(path).split(".").reduce(function (acc, key) {
			if (acc == null) return undefined;
			return acc[key];
		}, obj);
	}

	function setPath(obj, path, value) {
		var parts = String(path).split(".");
		var cur = obj;
		for (var i = 0; i < parts.length - 1; i += 1) {
			var key = parts[i];
			if (!cur[key] || typeof cur[key] !== "object") cur[key] = {};
			cur = cur[key];
		}
		cur[parts[parts.length - 1]] = value;
	}

	function isStudioVisible(root) {
		if (!root) return false;
		var node = root;
		while (node && node !== document.documentElement) {
			if (node.hidden) return false;
			if (node.getAttribute && node.getAttribute("hidden") != null) return false;
			try {
				if (node.style && node.style.display === "none") return false;
			} catch (_) {}
			if (node.classList && node.classList.contains("active-tab")) return true;
			node = node.parentElement;
		}
		try {
			return !!(root.offsetWidth || root.offsetHeight || root.getClientRects().length);
		} catch (_) {
			return true;
		}
	}

	function sessionPark() {
		var park = document.getElementById("evsessPark");
		if (park) return park;
		park = document.createElement("div");
		park.id = "evsessPark";
		park.hidden = true;
		document.body.appendChild(park);
		return park;
	}

	function parkSessionBuilder() {
		var builder = document.getElementById("evsessBuilder");
		var intro = document.querySelector(".evsess-manage-intro");
		var park = sessionPark();
		if (intro) park.appendChild(intro);
		if (builder) park.appendChild(builder);
	}

	function placeSessionBuilder() {
		var mount = document.getElementById("a360EvsessMount");
		var builder = document.getElementById("evsessBuilder");
		var intro = document.querySelector(".evsess-manage-intro");
		if (!builder) return;
		if (mount) {
			if (intro) mount.appendChild(intro);
			mount.appendChild(builder);
			builder.hidden = false;
			if (intro) intro.hidden = false;
			return;
		}
		var section = document.getElementById("sectionManage");
		if (!section) return;
		if (intro) section.insertBefore(intro, section.firstChild);
		section.insertBefore(builder, intro ? intro.nextSibling : section.firstChild);
	}

	function wrapSection(section) {
		if (!section) return null;
		if (section.dataset.a360Studio === "1") return section.querySelector(".a360-studio");
		parkSessionBuilder();
		var wrap = document.createElement("div");
		wrap.className = "host-classic-flow";
		wrap.hidden = true;
		wrap.setAttribute("aria-hidden", "true");
		while (section.firstChild) wrap.appendChild(section.firstChild);
		section.appendChild(wrap);
		var studio = document.createElement("div");
		studio.className = "a360-studio";
		studio.id = "a360Studio-" + section.id;
		section.appendChild(studio);
		section.dataset.a360Studio = "1";
		return studio;
	}

	function field(label, path, multiline, extraClass) {
		var value = getPath(state.draft, path);
		var cls = "a360-field" + (extraClass ? " " + extraClass : "");
		if (multiline) {
			return (
				'<label class="' + cls + '"><span>' + esc(label) + "</span>" +
				'<textarea data-path="' + esc(path) + '">' + esc(value || "") + "</textarea></label>"
			);
		}
		return (
			'<label class="' + cls + '"><span>' + esc(label) + "</span>" +
			'<input data-path="' + esc(path) + '" value="' + esc(value || "") + '" /></label>'
		);
	}

	function numberField(label, path) {
		var value = getPath(state.draft, path);
		return (
			'<label class="a360-field"><span>' + esc(label) + "</span>" +
			'<input type="number" min="0" step="1" data-path="' + esc(path) + '" data-kind="number" value="' +
			esc(value == null ? "" : value) + '" /></label>'
		);
	}

	function selectField(label, path, options) {
		var current = getPath(state.draft, path) || "";
		var opts = (options || []).map(function (opt) {
			return (
				'<option value="' + esc(opt.value) + '"' +
				(String(current) === String(opt.value) ? " selected" : "") +
				">" + esc(opt.label) + "</option>"
			);
		}).join("");
		return (
			'<label class="a360-field"><span>' + esc(label) + "</span>" +
			'<select data-path="' + esc(path) + '">' + opts + "</select></label>"
		);
	}

	function colorField(label, path) {
		var value = getPath(state.draft, path) || "#0A1E49";
		return (
			'<label class="a360-field"><span>' + esc(label) + "</span>" +
			'<input type="color" data-path="' + esc(path) + '" value="' + esc(value) + '" /></label>'
		);
	}

	var UPLOAD_NOTES = {
		hero: "File size: maximum 5 MB (500 KB–2 MB is enough). Image size: 1920 × 820 px. JPG, PNG, or WEBP. Wide landscape — the banner crops to fill, so keep the main subject in the centre.",
		video: "File size: maximum 40 MB. Video size: 1920 × 820 px, landscape. MP4, WEBM, or MOV. Keep it under 20 seconds. It loops with no sound.",
		logo: "File size: maximum 5 MB (under 200 KB is best). The live header resizes every logo into a 96 × 48 px slot (smaller on tablet and mobile). PNG or WEBP with a transparent background.",
		heroLogo: "File size: maximum 5 MB (under 300 KB is best). Displayed up to 420 × 140 px and scaled down on tablet and mobile. PNG or WEBP with a transparent background.",
		about: "File size: maximum 5 MB. Image size: 1440 × 990 px (3:2 landscape). JPG, PNG, or WEBP. The photo fills a 720 × 495 card and crops from the centre.",
		venue: "File size: maximum 5 MB. Image size: 1920 × 1080 px (16:9 landscape). JPG, PNG, or WEBP. Photos crop to fill the venue strip.",
		gallery: "File size: maximum 5 MB. Image size: 1200 × 800 px (3:2 landscape). JPG, PNG, or WEBP."
	};
	var MAX_IMAGE_BYTES = 5 * 1024 * 1024;
	var MAX_VIDEO_BYTES = 40 * 1024 * 1024;

	function uploadNote(kind) {
		var text = UPLOAD_NOTES[kind];
		return text ? '<p class="a360-upload-note">' + esc(text) + "</p>" : "";
	}

	function videoField(label, path, kind) {
		var url = getPath(state.draft, path) || "";
		return (
			'<div class="a360-image" data-video-path="' + esc(path) + '">' +
			"<span>" + esc(label) + "</span>" +
			uploadNote(kind || "video") +
			'<div class="a360-image-row">' +
			(url ? '<a class="a360-btn ghost" href="' + esc(mediaUrl(url)) + '" target="_blank" rel="noopener">Open video</a>' : "") +
			'<input type="file" accept="video/mp4,video/webm,video/quicktime,.mp4,.webm,.mov" />' +
			'<button type="button" class="a360-btn ghost" data-clear-video>Remove</button>' +
			"</div></div>"
		);
	}

	function imageField(label, path, extraClass, kind) {
		var url = getPath(state.draft, path) || "";
		var thumbClass = "a360-thumb" + (extraClass ? " " + extraClass : "");
		return (
			'<div class="a360-image" data-image-path="' + esc(path) + '">' +
			"<span>" + esc(label) + "</span>" +
			uploadNote(kind || "gallery") +
			'<div class="a360-image-row">' +
			'<img class="' + thumbClass + '" alt="" src="' + esc(mediaUrl(url)) + '" ' + (url ? "" : "hidden") + " />" +
			'<input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" />' +
			'<button type="button" class="a360-btn ghost" data-clear-image>Remove</button>' +
			"</div></div>"
		);
	}

	function assertImageFile(file) {
		if (!file) throw new Error("Choose an image file.");
		if (file.size > MAX_IMAGE_BYTES) {
			throw new Error("This image is larger than 5 MB. Compress it or pick a smaller file.");
		}
	}

	function assertVideoFile(file) {
		if (!file) throw new Error("Choose a video file.");
		if (file.size > MAX_VIDEO_BYTES) {
			throw new Error("This video is larger than 40 MB. Use a shorter or more compressed file.");
		}
	}

	var MAX_LOGOS = 8;
	var MAX_ABOUT = 12;
	var MAX_VENUE = 8;

	function ensureDraftLists() {
		if (!state.draft) return;
		if (!state.draft.header || typeof state.draft.header !== "object") state.draft.header = {};
		if (!Array.isArray(state.draft.header.logos)) state.draft.header.logos = [];
		state.draft.header.logos = state.draft.header.logos.slice(0, MAX_LOGOS).map(function (item, index) {
			var row = item && typeof item === "object" ? item : {};
			return { src: row.src || "", alt: row.alt || ("Logo " + (index + 1)) };
		});
		if (!state.draft.hero || typeof state.draft.hero !== "object") state.draft.hero = {};
		if (!state.draft.about || typeof state.draft.about !== "object") state.draft.about = {};
		if (!Array.isArray(state.draft.about.slides)) state.draft.about.slides = [];
		if (!state.draft.venue || typeof state.draft.venue !== "object") state.draft.venue = {};
		if (!Array.isArray(state.draft.venue.slides)) state.draft.venue.slides = [];
		if (!state.draft.gallery || typeof state.draft.gallery !== "object") state.draft.gallery = { images: [] };
		if (!Array.isArray(state.draft.gallery.images)) state.draft.gallery.images = [];
		if (!state.draft.registration || typeof state.draft.registration !== "object") state.draft.registration = {};
		if (!state.draft.registration.price_label) {
			state.draft.registration.price_label = isA360() ? "Main conference Price" : "Ticket price";
		}
		if (!state.draft.registration.register_cta) {
			state.draft.registration.register_cta = "Register Now";
		}
		ensureRegistrationFlexible();
		if (!state.draft.footer || typeof state.draft.footer !== "object") state.draft.footer = {};
		if (!state.draft.footer.giant) {
			state.draft.footer.giant = isA360() ? "ACTION 360" : "";
		}
	}

	function slugId(value, fallback) {
		var text = String(value || "")
			.trim()
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "");
		return (text || fallback || "item").slice(0, 40);
	}

	function ensureRegistrationFlexible() {
		var reg = state.draft.registration;
		if (!Array.isArray(reg.categories) || !reg.categories.length) {
			var fromPositions = Array.isArray(reg.positions) ? reg.positions : [];
			if (fromPositions.length) {
				reg.categories = fromPositions.map(function (label) {
					var text = String(label || "").trim();
					var id = slugId(text, "category");
					var mode = "text";
					if (/^rotarian$/i.test(text)) mode = "dropdown";
					else if (/^(ann|guest)$/i.test(text)) mode = "none";
					return { id: id, label: text, club_mode: mode };
				});
			} else if (isA360()) {
				reg.categories = [
					{ id: "rotarian", label: "Rotarian", club_mode: "dropdown" },
					{ id: "ann", label: "ANN", club_mode: "none" },
					{ id: "annette", label: "Annette", club_mode: "text" },
					{ id: "rotaractor", label: "Rotaractor", club_mode: "text" },
					{ id: "guest", label: "Guest", club_mode: "none" }
				];
			} else {
				reg.categories = [];
			}
		}
		reg.categories = reg.categories.map(function (item) {
			var row = item && typeof item === "object" ? item : { label: item };
			var label = String(row.label || "").trim();
			var mode = String(row.club_mode || "text").toLowerCase();
			if (mode !== "dropdown" && mode !== "text" && mode !== "none") mode = "text";
			return { id: slugId(row.id || label, "category"), label: label, club_mode: mode };
		}).filter(function (row) { return row.label; });
		reg.positions = reg.categories.map(function (row) { return row.label; });

		if (!Array.isArray(reg.food_options) || !reg.food_options.length) {
			reg.food_options = isA360()
				? [{ id: "veg", label: "Vegetarian" }, { id: "nonveg", label: "Non-vegetarian" }]
				: [];
		}
		reg.food_options = reg.food_options.map(function (item) {
			var row = item && typeof item === "object" ? item : { label: item };
			var label = String(row.label || "").trim();
			return { id: slugId(row.id || label, "food"), label: label };
		}).filter(function (row) { return row.label; });

		if (!Array.isArray(reg.addons) || !reg.addons.length) {
			reg.addons = [
				{
					id: "youth",
					label: reg.youth_label || (isA360() ? "Youth conference" : "Add-on 1"),
					price: Number(reg.youth_price || 0) || 0,
					ticket_type: "youth"
				},
				{
					id: "pre",
					label: reg.pre_label || (isA360() ? "Pre-conference" : "Add-on 2"),
					price: Number(reg.pre_price || 0) || 0,
					ticket_type: "pre"
				}
			];
		}
		reg.addons = reg.addons.map(function (item) {
			var row = item && typeof item === "object" ? item : {};
			var label = String(row.label || "").trim();
			var ticketType = slugId(row.ticket_type || row.id || label, "addon");
			return {
				id: slugId(row.id || ticketType, "addon"),
				label: label,
				price: Number(row.price || 0) || 0,
				ticket_type: ticketType
			};
		}).filter(function (row) { return row.label; });
		syncLegacyAddonFields();
	}

	function syncLegacyAddonFields() {
		var reg = state.draft && state.draft.registration;
		if (!reg || !Array.isArray(reg.addons)) return;
		reg.addons.forEach(function (addon) {
			var tid = String((addon && (addon.ticket_type || addon.id)) || "");
			if (tid === "youth") {
				reg.youth_label = addon.label || reg.youth_label;
				reg.youth_price = Number(addon.price || 0) || 0;
			} else if (tid === "pre") {
				reg.pre_label = addon.label || reg.pre_label;
				reg.pre_price = Number(addon.price || 0) || 0;
			}
		});
		if (Array.isArray(reg.categories)) {
			reg.positions = reg.categories.map(function (row) { return row.label; }).filter(Boolean);
		}
	}

	function cardTop(title) {
		return '<div class="a360-card-top"><h3>' + esc(title) + "</h3>";
	}

	function heroCard() {
		return (
			'<div class="a360-card">' +
			cardTop("Hero") + "</div>" +
			'<p class="a360-empty" style="padding:0 0 0.85rem">This is the top banner. Upload an image or video, or pick a colour. Each upload shows the file size and image size. Changes auto-save; Publish when the live page should update.</p>' +
			'<div class="a360-grid">' +
			field("Eyebrow", "hero.eyebrow") +
			field("Lead line", "hero.lead") +
			field("Register button", "hero.cta_label") +
			field("Browser tab title", "page_title") +
			selectField("Background type", "hero.banner_mode", [
				{ value: "default", label: "Default / none" },
				{ value: "color", label: "Solid colour" },
				{ value: "image", label: "Uploaded image" },
				{ value: "video", label: "Uploaded video" },
			]) +
			colorField("Hero colour", "hero.bg_color") +
			"</div>" +
			imageField("Hero image", "hero.banner_url", "", "hero") +
			videoField("Hero video", "hero.banner_url", "video") +
			"</div>"
		);
	}

	function headerLogoCard() {
		var logos = (state.draft.header && state.draft.header.logos) || [];
		var html =
			'<div class="a360-card">' +
			cardTop("Header logos") + "</div>" +
			'<p class="a360-empty" style="padding:0 0 0.85rem">Add or remove logos. They appear in the top-left of the website. Each logo upload shows the file size and image size.</p>';
		logos.forEach(function (_logo, i) {
			html +=
				'<div class="a360-repeat" data-logo-index="' + i + '">' +
				'<div class="a360-repeat-head"><strong>Logo ' + (i + 1) + '</strong>' +
				'<button type="button" class="a360-btn ghost" data-remove-logo>Remove</button></div>' +
				imageField("Image", "header.logos." + i + ".src", "is-logo", "logo") +
				field("Alt text", "header.logos." + i + ".alt") +
				"</div>";
		});
		if (!logos.length) html += '<p class="a360-empty">No header logos yet.</p>';
		if (logos.length < MAX_LOGOS) {
			html += '<button type="button" class="a360-btn ghost" data-add-logo>+ Add header logo</button>';
		}
		html += "</div>";
		return html;
	}

	function aboutCards() {
		var slides = ((state.draft.about && state.draft.about.slides) || []);
		var html = slides.map(function (_slide, i) {
			return (
				'<div class="a360-card" data-about-index="' + i + '">' +
				cardTop("About slide " + (i + 1)) +
				'<button type="button" class="a360-btn ghost" data-remove-about>Remove</button></div>' +
				imageField("Slide image", "about.slides." + i + ".src", "", "about") +
				'<div class="a360-grid">' +
				field("Title", "about.slides." + i + ".title") +
				field("Meta line", "about.slides." + i + ".meta") +
				field("Description", "about.slides." + i + ".desc", true, "is-wide") +
				field("Visual label", "about.slides." + i + ".label") +
				field("Button label", "about.slides." + i + ".cta") +
				field("Maps link", "about.slides." + i + ".maps_url") +
				"</div></div>"
			);
		}).join("");
		html +=
			'<div class="a360-card a360-card-add">' +
			(slides.length ? "" : '<p class="a360-empty">No about slides yet.</p>') +
			(slides.length < MAX_ABOUT
				? '<button type="button" class="a360-btn ghost" data-add-about>+ Add about slide</button>'
				: "") +
			"</div>";
		return html;
	}

	function venueCards() {
		var slides = ((state.draft.venue && state.draft.venue.slides) || []);
		var html =
			'<div class="a360-card">' +
			cardTop("Venue") + "</div>" +
			'<div class="a360-grid">' +
			field("Section eyebrow", "venue.eyebrow") +
			field("Maps link", "venue.maps_url") +
			"</div></div>";
		html += slides.map(function (_slide, i) {
			return (
				'<div class="a360-card" data-venue-index="' + i + '">' +
				cardTop("Venue slide " + (i + 1)) +
				'<button type="button" class="a360-btn ghost" data-remove-venue>Remove</button></div>' +
				imageField("Photo", "venue.slides." + i + ".src", "", "venue") +
				'<div class="a360-grid" style="margin-top:0.8rem">' +
				field("Title", "venue.slides." + i + ".title") +
				field("Caption", "venue.slides." + i + ".lead", true) +
				field("Alt text", "venue.slides." + i + ".alt") +
				"</div></div>"
			);
		}).join("");
		html +=
			'<div class="a360-card a360-card-add">' +
			(slides.length ? "" : '<p class="a360-empty">No venue photos yet.</p>') +
			(slides.length < MAX_VENUE
				? '<button type="button" class="a360-btn ghost" data-add-venue>+ Add venue slide</button>'
				: "") +
			"</div>";
		return html;
	}

	function barHtml() {
		var liveHref = conferencePage();
		return (
			'<div class="a360-bar">' +
			'<div class="a360-bar-status" data-a360-status>' + esc(state.status) + "</div>" +
			'<button type="button" class="a360-btn ghost" data-a360-save>Save now</button>' +
			'<button type="button" class="a360-btn gold" data-a360-publish>Publish to live page</button>' +
			'<a class="a360-btn ghost" data-a360-live-link href="' + esc(liveHref) + '" target="_blank" rel="noopener">Open live page</a>' +
			"</div>"
		);
	}

	function headHtml(title, copy) {
		var liveHref = conferencePage();
		var chips = '<div class="a360-chip-row">';
		chips += '<span class="a360-chip">' + (isA360() ? "Action 360" : "Your website") + "</span>";
		chips += state.publishedAt
			? '<span class="a360-chip is-live">Live</span>'
			: '<span class="a360-chip is-draft">Not published yet</span>';
		if (!isA360() && state.publishedAt) {
			chips +=
				'<a class="a360-chip" data-a360-live-url href="' +
				esc(liveHref) +
				'" target="_blank" rel="noopener" title="Open live page">jodevents.com' +
				esc(liveHref) +
				"</a>";
		}
		chips += "</div>";
		return (
			'<div class="a360-studio-head"><div><h2>' +
			esc(title) +
			"</h2><p>" +
			esc(copy) +
			"</p></div>" +
			chips +
			"</div>"
		);
	}

	function previewToolbarHtml() {
		var conferenceOn = state.previewPage !== "register";
		var devices = ["desktop", "tablet", "mobile"];
		var deviceBtns = devices.map(function (id) {
			var spec = PREVIEW_DEVICES[id];
			return (
				'<button type="button" class="a360-btn ghost' +
				(state.previewDevice === id ? " is-active" : "") +
				'" data-preview-device="' + id + '">' +
				esc(spec.label) +
				"</button>"
			);
		}).join("");
		return (
			'<div class="a360-preview-tools">' +
			'<div class="a360-preview-switch">' +
			'<button type="button" class="a360-btn ghost' + (conferenceOn ? " is-active" : "") + '" data-preview-page="conference">Conference</button>' +
			'<button type="button" class="a360-btn ghost' + (conferenceOn ? "" : " is-active") + '" data-preview-page="register">Register</button>' +
			'<button type="button" class="a360-btn gold" data-a360-refresh>Refresh</button>' +
			"</div>" +
			'<div class="a360-device-switch" role="group" aria-label="Preview screen size">' +
			deviceBtns +
			"</div></div>"
		);
	}

	function previewStageHtml(frameId) {
		return (
			'<div class="a360-device-stage" data-device-stage data-device="' +
			esc(state.previewDevice) +
			'">' +
			'<div class="a360-device-fit">' +
			'<div class="a360-device-frame">' +
			'<iframe class="a360-preview-frame" id="' +
			esc(frameId) +
			'" title="Website preview" src="' +
			previewSrc(true) +
			'"></iframe>' +
			"</div></div></div>"
		);
	}

	function applyPreviewDevice() {
		if (state._applyingDevice) return;
		state._applyingDevice = true;
		var spec = PREVIEW_DEVICES[state.previewDevice] || PREVIEW_DEVICES.desktop;
		document.querySelectorAll("[data-device-stage]").forEach(function (stage) {
			stage.setAttribute("data-device", state.previewDevice);
			stage.style.setProperty("--device-w", spec.width + "px");
			stage.style.setProperty("--device-h", spec.height + "px");
			var pad = 16;
			var availW = Math.max(180, (stage.clientWidth || spec.width) - pad);
			var availH = Math.max(220, (stage.clientHeight || spec.height) - pad);
			var scale = Math.min(1, availW / spec.width, availH / spec.height);
			if (!isFinite(scale) || scale <= 0) scale = 1;
			stage.style.setProperty("--device-scale", String(scale));
			if (!stage._jodDeviceWatched && window.ResizeObserver) {
				stage._jodDeviceWatched = true;
				if (!window.__jodA360DeviceRO) {
					window.__jodA360DeviceRO = new ResizeObserver(function () {
						applyPreviewDevice();
					});
				}
				window.__jodA360DeviceRO.observe(stage);
			}
		});
		state._applyingDevice = false;
	}

	function setPreviewDevice(device) {
		var next = PREVIEW_DEVICES[device] ? device : "desktop";
		state.previewDevice = next;
		syncPreviewButtons();
		applyPreviewDevice();
	}

	function renderOverview(root) {
		if (root.querySelector("#a360PreviewCard")) return;
		root.innerHTML =
			headHtml(
				isA360() ? "Action 360 live page" : "Your live website",
				"This Live preview is your website. Change text, prices, or images in Manage, Design, or Registrations and this preview updates. Use Refresh if it looks stale. Publish when the public page should match."
			) +
			barHtml() +
			'<div class="a360-card a360-preview-card" id="a360PreviewCard">' +
			'<div class="a360-preview-toolbar-light">' +
			"<h3>Live preview</h3>" +
			previewToolbarHtml() +
			"</div>" +
			previewStageHtml("a360OverviewPreview") +
			'<p class="a360-preview-card-note">Desktop, tablet, and mobile previews of your current edits. The public site changes only after Publish to live page.</p>' +
			"</div>";
		var frame = root.querySelector("#a360OverviewPreview");
		if (frame) frame.addEventListener("load", pushPreview);
		setTimeout(applyPreviewDevice, 0);
	}

	function previewSrc(bust) {
		var page = state.previewPage === "register"
			? "/action-360-register.html"
			: "/action-360-conference.html";
		var url = page + "?jodPreview=1";
		if (state.slug && state.slug !== "action-360") {
			url += "&site=" + encodeURIComponent(state.slug);
		}
		if (bust) url += "&r=" + Date.now();
		return url;
	}

	function currentStudioTab() {
		try {
			return new URLSearchParams(window.location.search).get("tab") || "overview";
		} catch (_) {
			return "overview";
		}
	}

	function previewFrames() {
		return Array.prototype.slice.call(document.querySelectorAll(".a360-preview-frame"));
	}

	function pushPreview() {
		if (!state.draft) return;
		collectAll();
		var payload = { type: "jod-a360-preview", content: state.draft };
		previewFrames().forEach(function (frame) {
			if (!frame.contentWindow) return;
			try {
				frame.contentWindow.postMessage(payload, window.location.origin);
			} catch (_) {}
		});
		if (state.refreshing) {
			state.refreshing = false;
			setStatus("Preview updated.");
		}
	}

	function refreshPreview() {
		if (!state.draft) return;
		collectAll();
		state.refreshing = true;
		setStatus("Refreshing preview…");
		var src = previewSrc(true);
		previewFrames().forEach(function (frame) {
			frame.src = src;
		});
	}

	function setPreviewPage(page) {
		var next = page === "register" ? "register" : "conference";
		state.previewPage = next;
		syncPreviewButtons();
		var src = previewSrc(true);
		previewFrames().forEach(function (frame) {
			frame.src = src;
		});
	}

	function syncPreviewButtons() {
		document.querySelectorAll("[data-preview-page]").forEach(function (btn) {
			btn.classList.toggle("is-active", btn.getAttribute("data-preview-page") === state.previewPage);
		});
		document.querySelectorAll("[data-preview-device]").forEach(function (btn) {
			btn.classList.toggle("is-active", btn.getAttribute("data-preview-device") === state.previewDevice);
		});
	}

	function schedulePreview() {
		if (state.previewTimer) clearTimeout(state.previewTimer);
		state.previewTimer = setTimeout(pushPreview, 160);
		scheduleAutosave();
	}

	function draftFingerprint() {
		try {
			return JSON.stringify(state.draft || {});
		} catch (_) {
			return "";
		}
	}

	function scheduleAutosave() {
		if (!state.ready || !state.draft) return;
		if (state.autosaveTimer) clearTimeout(state.autosaveTimer);
		state.autosaveTimer = setTimeout(function () {
			saveDraft(false, "auto");
		}, 1400);
	}

	function applyPreviewShell() {
		var content = document.querySelector(".dash-content");
		if (!content) return;
		if (!document.documentElement.classList.contains("a360-preview-open")) {
			content.style.removeProperty("display");
			content.style.removeProperty("grid-template-columns");
			return;
		}
		content.style.setProperty("display", "grid", "important");
		content.style.setProperty("grid-template-columns", "minmax(0, 1fr) minmax(380px, 54%)", "important");
		content.style.setProperty("grid-template-rows", "minmax(0, 1fr)", "important");
		content.style.setProperty("overflow", "hidden", "important");
	}

	function syncPreviewVisibility() {
		var tab = currentStudioTab();
		var on = STUDIO_TABS.indexOf(tab) !== -1;
		var dockOn = on && tab !== "overview";
		document.documentElement.classList.toggle("a360-preview-open", dockOn);
		if (document.body) document.body.classList.toggle("a360-preview-open", dockOn);
		var want = tab === "registrations" ? "register" : "conference";
		if (on && want !== state.previewPage) {
			state.previewPage = want;
			var src = previewSrc(true);
			previewFrames().forEach(function (frame) {
				frame.src = src;
			});
		}
		syncPreviewButtons();
		applyPreviewShell();
		setTimeout(applyPreviewDevice, 0);
		if (on) schedulePreview();
	}

	function ensurePreviewDock() {
		var content = document.querySelector(".dash-content");
		if (!content) return;
		var dock = document.getElementById("a360PreviewDock");
		if (dock) return dock;
		dock = document.createElement("aside");
		dock.id = "a360PreviewDock";
		dock.className = "a360-preview-dock";
		dock.innerHTML =
			'<div class="a360-preview-toolbar">' +
			"<strong>Live preview</strong>" +
			previewToolbarHtml() +
			"</div>" +
			previewStageHtml("a360PreviewFrame") +
			'<p class="a360-preview-note">Desktop, tablet, and mobile. Use Refresh if it looks stale. Publish to update the public site.</p>';
		content.appendChild(dock);
		var frame = document.getElementById("a360PreviewFrame");
		if (frame) {
			frame.addEventListener("load", function () {
				pushPreview();
			});
		}
		dock.addEventListener("click", function (event) {
			if (event.target.closest("[data-a360-refresh]")) {
				event.preventDefault();
				refreshPreview();
				return;
			}
			var deviceBtn = event.target.closest("[data-preview-device]");
			if (deviceBtn) {
				event.preventDefault();
				setPreviewDevice(deviceBtn.getAttribute("data-preview-device") || "desktop");
				return;
			}
			var btn = event.target.closest("[data-preview-page]");
			if (!btn) return;
			event.preventDefault();
			setPreviewPage(btn.getAttribute("data-preview-page") || "conference");
		});
		if (!window.__jodA360PreviewMsg) {
			window.__jodA360PreviewMsg = true;
			window.addEventListener("message", function (event) {
				if (event.origin !== window.location.origin) return;
				if (event.data && event.data.type === "jod-a360-preview-ready") pushPreview();
			});
		}
		return dock;
	}

	function hookTabs() {
		["switchTab", "dashSwitchTab"].forEach(function (name) {
			var fn = window[name];
			if (typeof fn !== "function" || fn.__a360Preview) return;
			var wrapped = function () {
				collectAll();
				var result = fn.apply(this, arguments);
				if (state.draft && STUDIO_TABS.indexOf(currentStudioTab()) !== -1) renderAll();
				syncPreviewVisibility();
				return result;
			};
			wrapped.__a360Preview = true;
			window[name] = wrapped;
		});
		var origLayout = window.__jodLayoutAdminEmbed;
		if (typeof origLayout === "function" && !origLayout.__a360Preview) {
			var wrappedLayout = function () {
				origLayout();
				applyPreviewShell();
				setTimeout(applyPreviewDevice, 0);
			};
			wrappedLayout.__a360Preview = true;
			window.__jodLayoutAdminEmbed = wrappedLayout;
		}
	}

	function renderManage(root) {
		parkSessionBuilder();
		var points = ((state.draft.registration && state.draft.registration.points) || []).join("\n");
		var sessionsCard = isA360()
			? '<div class="a360-card" id="a360EvsessCard">' +
				"<h3>Event Day sessions</h3>" +
				'<p class="a360-empty" style="padding:0 0 0.85rem">Add each session with a name, date, start time and end time, then click Save sessions. Event Day lists them so you can scan that session.</p>' +
				'<div id="a360EvsessMount"></div></div>'
			: "";
		root.innerHTML =
			headHtml(
				"Page content",
				"Build the website in blocks. Add or remove logos, about slides, and venue photos the same way. Uploads and text auto-save. Publish when the live page should update."
			) +
			barHtml() +
			sessionsCard +
			heroCard() +
			headerLogoCard() +
			aboutCards() +
			venueCards() +
			'<div class="a360-card"><h3>Registration card (on the one-pager)</h3><div class="a360-grid">' +
			field("Section eyebrow", "registration.eyebrow") +
			field("Section title", "registration.section_title") +
			field("Date line", "registration.date_line") +
			field("Ticket name", "registration.ticket_title") +
			field("Category", "registration.category") +
			field("Price row label", "registration.price_label") +
			numberField("Ticket price (INR, GST included)", "registration.conference_price") +
			field("Register button text", "registration.register_cta") +
			'<label class="a360-field is-wide"><span>Included points (one per line)</span>' +
			'<textarea data-points="registration.points">' + esc(points) + "</textarea></label>" +
			field("Price note", "registration.price_note", true, "is-wide") +
			(isA360()
				? '<p class="a360-empty is-wide">Checkout still charges ₹4,999 / ₹1,999 / ₹1,499. The label, GST split, and button text above are what visitors see on this card.</p>'
				: '<p class="a360-empty is-wide">The GST 18% split and total on the card follow this ticket price. This is display on your website — it does not change Action 360 Razorpay checkout.</p>') +
			"</div></div>" +
			'<div class="a360-card"><h3>Schedule & footer</h3><div class="a360-grid">' +
			field("Schedule title", "schedule.title") +
			field("Schedule body", "schedule.body", true, "is-wide") +
			field("Footer title", "footer.title") +
			field("Footer copy", "footer.copy", true, "is-wide") +
			field("Large footer wordmark", "footer.giant", false, "is-wide") +
			'<p class="a360-empty is-wide">This is the big centred gradient title at the bottom of the page (currently “ACTION 360” on Action 360). Keep it short.</p>' +
			field("Phone", "footer.phone") +
			field("Email", "footer.email") +
			"</div></div>";
	}

	function renderDesign(root) {
		var gallery = ((state.draft.gallery && state.draft.gallery.images) || []);
		var galleryHtml = gallery.length
			? '<div class="a360-gallery-list">' +
				gallery.map(function (img, i) {
					return (
						'<div class="a360-gallery-item" data-gallery-index="' + i + '">' +
						'<img src="' + esc(mediaUrl(img.url || img.src)) + '" alt="" />' +
						'<button type="button" class="a360-btn ghost" data-remove-gallery>Remove</button></div>'
					);
				}).join("") +
				"</div>"
			: '<p class="a360-empty">No gallery photos yet. The live page keeps the “coming soon” note until you add images.</p>';
		root.innerHTML =
			headHtml("Images", "Same add/remove blocks as Page content, plus gallery photos. Each upload shows the file size and image size for that slot.") +
			barHtml() +
			heroCard() +
			'<div class="a360-card"><h3>Hero logo</h3>' +
			imageField(isA360() ? "Action 360 mark" : "Hero logo", "hero.logo_url", "is-logo", "heroLogo") +
			"</div>" +
			headerLogoCard() +
			aboutCards() +
			venueCards() +
			'<div class="a360-card"><h3>Gallery</h3>' +
			field("Gallery title", "gallery.title") +
			field("Empty-state text", "gallery.body", true) +
			galleryHtml +
			'<div class="a360-image" style="margin-top:0.8rem">' +
			"<span>Add gallery photo</span>" +
			uploadNote("gallery") +
			'<div class="a360-image-row">' +
			'<input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" data-gallery-upload />' +
			"</div></div></div>";
	}

	function renderRegistrations(root) {
		ensureRegistrationFlexible();
		var reg = state.draft.registration || {};
		var clubs = reg.clubs || [];
		var categories = reg.categories || [];
		var foods = reg.food_options || [];
		var addons = reg.addons || [];
		var clubPreviewOptions = clubs
			.map(function (club) {
				return '<option value="' + esc(club.name || "") + '">' + esc(club.name || "") + "</option>";
			})
			.join("");
		var clubHtml = clubs.map(function (club, i) {
			var members = Array.isArray(club.members) ? club.members : [];
			var chips = members
				.map(function (name, mi) {
					return (
						'<span class="a360-member-chip" data-member-index="' +
						mi +
						'">' +
						esc(name) +
						'<button type="button" class="a360-member-chip-x" data-remove-member aria-label="Remove member">&times;</button></span>'
					);
				})
				.join("");
			return (
				'<article class="a360-club" data-club-index="' + i + '">' +
				'<div class="a360-club-top">' +
				'<label class="a360-field" style="flex:1"><span>Club name</span>' +
				'<input data-club-name list="a360ClubNameHints" autocomplete="off" placeholder="Type or pick a club" value="' +
				esc(club.name || "") +
				'" /></label>' +
				'<button type="button" class="a360-btn ghost" data-remove-club>Remove</button></div>' +
				'<div class="a360-field"><span>Members <em style="font-weight:500;color:#64748b">(smart search — type and press Enter or pick)</em></span>' +
				'<div class="a360-member-smart" data-member-smart>' +
				'<div class="a360-member-chips" data-member-chips>' +
				(chips || '<span class="a360-empty" style="padding:0">No members yet.</span>') +
				"</div>" +
				'<div class="a360-member-add-row">' +
				'<input type="text" data-member-search autocomplete="off" placeholder="Search or add member name" />' +
				'<button type="button" class="a360-btn ghost" data-add-member>Add</button></div>' +
				'<div class="a360-member-suggest" data-member-suggest hidden></div>' +
				'<input type="hidden" data-club-members value="' +
				esc(members.join("\n")) +
				'" />' +
				"</div></div></article>"
			);
		}).join("");
		var clubSmartPanel =
			'<div class="a360-club-smart">' +
			'<p class="a360-empty" style="padding:0 0 0.75rem">Works like organizer Excel dropdowns: <strong>Club</strong> filters <strong>Member</strong> on the register form. Import a roster, upload a Club/Member sheet, or edit with smart search.</p>' +
			'<div class="a360-club-smart-actions">' +
			'<button type="button" class="a360-btn ghost" data-import-district-roster>Import District 3234 roster</button>' +
			'<label class="a360-btn ghost a360-file-btn">Upload Excel / CSV' +
			'<input type="file" accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel" data-club-roster-upload hidden /></label>' +
			'<button type="button" class="a360-btn ghost" data-add-club>Add club</button></div>' +
			'<p class="a360-empty" data-club-import-status style="padding:0.35rem 0 0.75rem"></p>' +
			'<div class="a360-club-preview">' +
			'<div class="a360-club-preview-title">Live dropdown preview</div>' +
			'<div class="a360-grid">' +
			'<label class="a360-field"><span>1. Club</span>' +
			'<select data-club-preview-club><option value="">Select club…</option>' +
			clubPreviewOptions +
			"</select></label>" +
			'<label class="a360-field"><span>2. Member (filtered by club)</span>' +
			'<select data-club-preview-member disabled><option value="">Select club first</option></select></label>' +
			"</div></div>" +
			'<datalist id="a360ClubNameHints">' +
			clubs
				.map(function (c) {
					return '<option value="' + esc(c.name || "") + '"></option>';
				})
				.join("") +
			"</datalist>" +
			"</div>";
		var categoryHtml = categories.map(function (cat, i) {
			var mode = cat.club_mode || "text";
			return (
				'<article class="a360-club" data-category-index="' + i + '">' +
				'<div class="a360-club-top">' +
				'<label class="a360-field" style="flex:1"><span>Category label</span>' +
				'<input data-category-label value="' + esc(cat.label || "") + '" /></label>' +
				'<label class="a360-field" style="min-width:10rem"><span>Club fields</span>' +
				'<select data-category-club-mode>' +
				'<option value="dropdown"' + (mode === "dropdown" ? " selected" : "") + ">Club dropdown + member list</option>" +
				'<option value="text"' + (mode === "text" ? " selected" : "") + ">Free-text club + name</option>" +
				'<option value="none"' + (mode === "none" ? " selected" : "") + ">No club fields</option>" +
				"</select></label>" +
				'<button type="button" class="a360-btn ghost" data-remove-category>Remove</button></div>' +
				'<input type="hidden" data-category-id value="' + esc(cat.id || "") + '" />' +
				"</article>"
			);
		}).join("");
		var foodHtml = foods.map(function (food, i) {
			return (
				'<article class="a360-club" data-food-index="' + i + '">' +
				'<div class="a360-club-top">' +
				'<label class="a360-field" style="flex:1"><span>Food option</span>' +
				'<input data-food-label value="' + esc(food.label || "") + '" /></label>' +
				'<button type="button" class="a360-btn ghost" data-remove-food>Remove</button></div>' +
				'<input type="hidden" data-food-id value="' + esc(food.id || "") + '" />' +
				"</article>"
			);
		}).join("");
		var addonHtml = addons.map(function (addon, i) {
			var ticketType = addon.ticket_type || addon.id || "addon";
			return (
				'<article class="a360-club" data-addon-index="' + i + '">' +
				'<div class="a360-grid">' +
				'<label class="a360-field is-wide"><span>Additional ticket label</span>' +
				'<input data-addon-label value="' + esc(addon.label || "") + '" /></label>' +
				'<label class="a360-field"><span>Price (INR, GST-inclusive)</span>' +
				'<input type="number" min="0" step="1" data-addon-price value="' + esc(String(addon.price != null ? addon.price : 0)) + '" /></label>' +
				'<label class="a360-field"><span>Checkout key</span>' +
				'<select data-addon-ticket-type>' +
				'<option value="youth"' + (ticketType === "youth" ? " selected" : "") + ">youth (Youth Conference)</option>" +
				'<option value="pre"' + (ticketType === "pre" ? " selected" : "") + ">pre (Pre-conference)</option>" +
				'<option value="custom"' + (ticketType !== "youth" && ticketType !== "pre" ? " selected" : "") + ">custom</option>" +
				"</select></label>" +
				(ticketType !== "youth" && ticketType !== "pre"
					? '<label class="a360-field"><span>Custom key</span><input data-addon-custom-key value="' + esc(ticketType) + '" /></label>'
					: '<input type="hidden" data-addon-custom-key value="' + esc(ticketType) + '" />') +
				"</div>" +
				'<div class="a360-club-top" style="margin-top:0.6rem">' +
				'<input type="hidden" data-addon-id value="' + esc(addon.id || "") + '" />' +
				'<button type="button" class="a360-btn ghost" data-remove-addon>Remove add-on</button></div>' +
				"</article>"
			);
		}).join("");
		root.innerHTML =
			headHtml(
				"Registration details",
				isA360()
					? "Edit every registration section shown on the live form: categories, food preference, additional ticket fields, clubs, and prices. Ticket prices are GST-inclusive totals; public pages show the 18% GST breakdown."
					: "These sections drive your website register page. They do not change Action 360 tickets or Razorpay checkout."
			) +
			barHtml() +
			'<div class="a360-card"><h3>Prices (INR, GST-inclusive totals)</h3><div class="a360-grid">' +
			field("Price row label on conference page", "registration.price_label") +
			numberField("Conference ticket", "registration.conference_price") +
			field("Register button text", "registration.register_cta") +
			field("Ticket date on register form", "registration.ticket_date") +
			"</div>" +
			'<p class="a360-empty" style="padding-top:0.6rem">Youth / Pre-conference prices and labels are edited under Additional ticket fields below.</p></div>' +
			'<div class="a360-card"><h3>Categories (Select your category)</h3>' +
			'<p class="a360-empty" style="padding-bottom:0.6rem">These become the category pills on attendee details. Club fields control whether Rotarian-style dropdown, free text, or no club is shown.</p>' +
			(categoryHtml || '<p class="a360-empty">No categories yet.</p>') +
			'<button type="button" class="a360-btn ghost" data-add-category>Add category</button></div>' +
			'<div class="a360-card"><h3>Food preference options</h3>' +
			(foodHtml || '<p class="a360-empty">No food options yet.</p>') +
			'<button type="button" class="a360-btn ghost" data-add-food>Add food option</button></div>' +
			'<div class="a360-card"><h3>Additional ticket fields</h3>' +
			'<p class="a360-empty" style="padding-bottom:0.6rem">Yes/No add-ons on the registration form (e.g. Youth conference). Use checkout keys <strong>youth</strong> and <strong>pre</strong> for Action 360 Razorpay tickets; custom keys create extra paid ticket lines.</p>' +
			(addonHtml || '<p class="a360-empty">No additional ticket fields yet.</p>') +
			'<button type="button" class="a360-btn ghost" data-add-addon>Add ticket field</button></div>' +
			'<div class="a360-card"><h3>Register page copy</h3><div class="a360-grid">' +
			field("Brand line", "registration.register_brand") +
			field("Date line", "registration.register_meta") +
			field("Chip", "registration.register_chip") +
			field("Help phone", "registration.help_phone") +
			"</div></div>" +
			'<div class="a360-card"><h3>Clubs & members</h3>' +
			clubSmartPanel +
			(clubHtml || '<p class="a360-empty">No clubs yet — import a roster or add a club.</p>') +
			"</div>";
	}

	function renderAll() {
		if (!state.draft) return;
		ensureDraftLists();
		var overview = document.getElementById("a360Studio-sectionOverview");
		var manage = document.getElementById("a360Studio-sectionManage");
		var design = document.getElementById("a360Studio-sectionDesign");
		var regs = document.getElementById("a360Studio-sectionRegistrations");
		if (overview) renderOverview(overview);
		if (manage) renderManage(manage);
		if (design) renderDesign(design);
		if (regs) renderRegistrations(regs);
		if (isA360()) placeSessionBuilder();
		schedulePreview();
	}

	function setStatus(text) {
		state.status = text;
		document.querySelectorAll("[data-a360-status]").forEach(function (el) {
			el.textContent = text;
		});
	}

	function collectFrom(root, seen) {
		if (!root || !state.draft) return;
		seen = seen || {};
		root.querySelectorAll("[data-path]").forEach(function (input) {
			var path = input.getAttribute("data-path");
			if (!path || seen[path]) return;
			seen[path] = true;
			var value = input.value;
			if (input.getAttribute("data-kind") === "number") value = Number(value || 0);
			setPath(state.draft, path, value);
		});
		var points = root.querySelector("[data-points]");
		if (points && !seen["registration.points"]) {
			seen["registration.points"] = true;
			state.draft.registration.points = points.value.split(/\n+/).map(function (s) { return s.trim(); }).filter(Boolean);
		}
		if (!state.draft.registration.categories) state.draft.registration.categories = [];
		if (!state.draft.registration.food_options) state.draft.registration.food_options = [];
		if (!state.draft.registration.addons) state.draft.registration.addons = [];
		if (!state.draft.registration.clubs) state.draft.registration.clubs = [];
		root.querySelectorAll("[data-category-index]").forEach(function (card) {
			var index = Number(card.getAttribute("data-category-index"));
			var key = "registration.categories." + index;
			if (seen[key]) return;
			seen[key] = true;
			var labelInput = card.querySelector("[data-category-label]");
			var modeInput = card.querySelector("[data-category-club-mode]");
			var idInput = card.querySelector("[data-category-id]");
			var label = labelInput ? labelInput.value.trim() : "";
			var mode = modeInput ? modeInput.value : "text";
			if (mode !== "dropdown" && mode !== "text" && mode !== "none") mode = "text";
			state.draft.registration.categories[index] = {
				id: slugId((idInput && idInput.value) || label, "category"),
				label: label,
				club_mode: mode
			};
		});
		root.querySelectorAll("[data-food-index]").forEach(function (card) {
			var index = Number(card.getAttribute("data-food-index"));
			var key = "registration.food_options." + index;
			if (seen[key]) return;
			seen[key] = true;
			var labelInput = card.querySelector("[data-food-label]");
			var idInput = card.querySelector("[data-food-id]");
			var label = labelInput ? labelInput.value.trim() : "";
			state.draft.registration.food_options[index] = {
				id: slugId((idInput && idInput.value) || label, "food"),
				label: label
			};
		});
		root.querySelectorAll("[data-addon-index]").forEach(function (card) {
			var index = Number(card.getAttribute("data-addon-index"));
			var key = "registration.addons." + index;
			if (seen[key]) return;
			seen[key] = true;
			var labelInput = card.querySelector("[data-addon-label]");
			var priceInput = card.querySelector("[data-addon-price]");
			var typeInput = card.querySelector("[data-addon-ticket-type]");
			var customInput = card.querySelector("[data-addon-custom-key]");
			var idInput = card.querySelector("[data-addon-id]");
			var label = labelInput ? labelInput.value.trim() : "";
			var typeSel = typeInput ? typeInput.value : "custom";
			var ticketType = typeSel === "youth" || typeSel === "pre"
				? typeSel
				: slugId((customInput && customInput.value) || (idInput && idInput.value) || label, "addon");
			state.draft.registration.addons[index] = {
				id: slugId((idInput && idInput.value) || ticketType || label, "addon"),
				label: label,
				price: Number(priceInput && priceInput.value ? priceInput.value : 0) || 0,
				ticket_type: ticketType
			};
		});
		syncLegacyAddonFields();
		root.querySelectorAll("[data-club-index]").forEach(function (card) {
			var index = Number(card.getAttribute("data-club-index"));
			var clubKey = "registration.clubs." + index;
			if (!state.draft.registration.clubs[index] || seen[clubKey]) return;
			seen[clubKey] = true;
			var nameInput = card.querySelector("[data-club-name]");
			var membersInput = card.querySelector("[data-club-members]");
			var chipNames = Array.prototype.map
				.call(card.querySelectorAll("[data-member-chips] .a360-member-chip"), function (chip) {
					return String(chip.childNodes[0] && chip.childNodes[0].textContent || "").trim();
				})
				.filter(Boolean);
			state.draft.registration.clubs[index].name = nameInput ? nameInput.value.trim() : "";
			if (chipNames.length) {
				state.draft.registration.clubs[index].members = chipNames;
			} else if (membersInput) {
				state.draft.registration.clubs[index].members = membersInput.value
					.split(/\n+/)
					.map(function (s) { return s.trim(); })
					.filter(Boolean);
			} else {
				state.draft.registration.clubs[index].members = [];
			}
		});
	}

	function setClubImportStatus(text) {
		document.querySelectorAll("[data-club-import-status]").forEach(function (el) {
			el.textContent = text || "";
		});
	}

	function syncClubMembersHidden(card) {
		if (!card) return;
		var names = Array.prototype.map
			.call(card.querySelectorAll("[data-member-chips] .a360-member-chip"), function (chip) {
				return String(chip.childNodes[0] && chip.childNodes[0].textContent || "").trim();
			})
			.filter(Boolean);
		var hidden = card.querySelector("[data-club-members]");
		if (hidden) hidden.value = names.join("\n");
		var index = Number(card.getAttribute("data-club-index"));
		if (!Number.isNaN(index) && state.draft.registration.clubs[index]) {
			state.draft.registration.clubs[index].members = names;
		}
	}

	function addMemberToClubCard(card, name) {
		var cleaned = String(name || "").trim();
		if (!cleaned || !card) return;
		var chips = card.querySelector("[data-member-chips]");
		if (!chips) return;
		var existing = Array.prototype.map
			.call(chips.querySelectorAll(".a360-member-chip"), function (chip) {
				return String(chip.childNodes[0] && chip.childNodes[0].textContent || "").trim().toLowerCase();
			});
		if (existing.indexOf(cleaned.toLowerCase()) >= 0) return;
		if (chips.querySelector(".a360-empty")) chips.innerHTML = "";
		var chip = document.createElement("span");
		chip.className = "a360-member-chip";
		chip.setAttribute("data-member-index", String(existing.length));
		chip.appendChild(document.createTextNode(cleaned));
		var btn = document.createElement("button");
		btn.type = "button";
		btn.className = "a360-member-chip-x";
		btn.setAttribute("data-remove-member", "");
		btn.setAttribute("aria-label", "Remove member");
		btn.innerHTML = "&times;";
		chip.appendChild(btn);
		chips.appendChild(chip);
		syncClubMembersHidden(card);
		var search = card.querySelector("[data-member-search]");
		if (search) search.value = "";
		var suggest = card.querySelector("[data-member-suggest]");
		if (suggest) {
			suggest.hidden = true;
			suggest.innerHTML = "";
		}
	}

	function memberSuggestionsFor(card, query) {
		var q = String(query || "").trim().toLowerCase();
		if (!q || q.length < 1) return [];
		var pool = {};
		(state.draft.registration.clubs || []).forEach(function (club) {
			(club.members || []).forEach(function (name) {
				pool[String(name)] = true;
			});
		});
		var roster = global.JodAction360DistrictRoster;
		if (roster && roster.members) {
			Object.keys(roster.members).forEach(function (clubName) {
				(roster.members[clubName] || []).forEach(function (name) {
					pool[String(name)] = true;
				});
			});
		}
		var existing = {};
		card.querySelectorAll("[data-member-chips] .a360-member-chip").forEach(function (chip) {
			existing[String(chip.childNodes[0] && chip.childNodes[0].textContent || "").trim().toLowerCase()] = true;
		});
		return Object.keys(pool)
			.filter(function (name) {
				return name.toLowerCase().indexOf(q) >= 0 && !existing[name.toLowerCase()];
			})
			.sort(function (a, b) {
				return a.localeCompare(b);
			})
			.slice(0, 12);
	}

	function renderMemberSuggestions(card, query) {
		var box = card.querySelector("[data-member-suggest]");
		if (!box) return;
		var hits = memberSuggestionsFor(card, query);
		if (!hits.length) {
			box.hidden = true;
			box.innerHTML = "";
			return;
		}
		box.hidden = false;
		box.innerHTML = hits
			.map(function (name) {
				return '<button type="button" class="a360-member-suggest-item" data-pick-member="' + esc(name) + '">' + esc(name) + "</button>";
			})
			.join("");
	}

	function refreshClubPreview(root) {
		var scope = root || document;
		var clubSelect = scope.querySelector("[data-club-preview-club]");
		var memberSelect = scope.querySelector("[data-club-preview-member]");
		if (!clubSelect || !memberSelect) return;
		var clubs = (state.draft.registration && state.draft.registration.clubs) || [];
		var selected = clubSelect.value;
		clubSelect.innerHTML =
			'<option value="">Select club…</option>' +
			clubs
				.map(function (club) {
					return (
						'<option value="' +
						esc(club.name || "") +
						'"' +
						(club.name === selected ? " selected" : "") +
						">" +
						esc(club.name || "") +
						"</option>"
					);
				})
				.join("");
		fillClubPreviewMembers(clubSelect, memberSelect);
	}

	function fillClubPreviewMembers(clubSelect, memberSelect) {
		if (!clubSelect || !memberSelect) return;
		var clubName = clubSelect.value;
		var clubs = (state.draft.registration && state.draft.registration.clubs) || [];
		var match = clubs.find(function (club) {
			return club.name === clubName;
		});
		var members = match && Array.isArray(match.members) ? match.members : [];
		if (!clubName) {
			memberSelect.innerHTML = '<option value="">Select club first</option>';
			memberSelect.disabled = true;
			return;
		}
		memberSelect.disabled = false;
		memberSelect.innerHTML =
			'<option value="">Select member…</option>' +
			members
				.map(function (name) {
					return '<option value="' + esc(name) + '">' + esc(name) + "</option>";
				})
				.join("");
	}

	function loadScriptOnce(src) {
		return new Promise(function (resolve, reject) {
			var existing = document.querySelector('script[data-a360-src="' + src + '"]');
			if (existing) {
				resolve();
				return;
			}
			var script = document.createElement("script");
			script.src = src;
			script.async = true;
			script.setAttribute("data-a360-src", src);
			script.onload = function () {
				resolve();
			};
			script.onerror = function () {
				reject(new Error("Could not load " + src));
			};
			document.head.appendChild(script);
		});
	}

	async function ensureDistrictRoster() {
		if (global.JodAction360DistrictRoster && Array.isArray(global.JodAction360DistrictRoster.clubs)) {
			return global.JodAction360DistrictRoster;
		}
		await loadScriptOnce("/js/action-360-district-3234.js?v=1");
		if (!global.JodAction360DistrictRoster) throw new Error("District roster failed to load.");
		return global.JodAction360DistrictRoster;
	}

	function clubsFromRoster(roster) {
		var clubs = [];
		(roster.clubs || []).forEach(function (name) {
			var key = String(name || "").trim();
			if (!key) return;
			clubs.push({
				name: key,
				members: Array.isArray(roster.members && roster.members[key])
					? roster.members[key].slice()
					: [],
			});
		});
		return clubs;
	}

	function parseDelimitedRows(text) {
		var lines = String(text || "")
			.replace(/^\uFEFF/, "")
			.split(/\r?\n/)
			.map(function (line) {
				return line.trim();
			})
			.filter(Boolean);
		if (!lines.length) return [];
		function splitLine(line) {
			var out = [];
			var cur = "";
			var inQuotes = false;
			for (var i = 0; i < line.length; i++) {
				var ch = line[i];
				if (ch === '"') {
					if (inQuotes && line[i + 1] === '"') {
						cur += '"';
						i++;
					} else {
						inQuotes = !inQuotes;
					}
				} else if ((ch === "," || ch === "\t" || ch === ";") && !inQuotes) {
					out.push(cur.trim());
					cur = "";
				} else {
					cur += ch;
				}
			}
			out.push(cur.trim());
			return out;
		}
		return lines.map(splitLine);
	}

	function clubsFromTableRows(rows) {
		if (!rows || rows.length < 2) throw new Error("Sheet needs a header row plus data.");
		var headers = rows[0].map(function (h) {
			return String(h || "").trim().toLowerCase();
		});
		var clubIdx = headers.findIndex(function (h) {
			return /^(club|club name|rotary club|club_name)$/.test(h) || h.indexOf("club") >= 0;
		});
		var memberIdx = headers.findIndex(function (h) {
			return /^(member|member name|full name|name|member_name)$/.test(h) || h.indexOf("member") >= 0;
		});
		if (clubIdx < 0) clubIdx = 0;
		if (memberIdx < 0) memberIdx = headers.length > 1 ? 1 : -1;
		if (memberIdx < 0) throw new Error("Could not find a Member column. Use headers like Club, Member.");
		var map = {};
		var order = [];
		for (var r = 1; r < rows.length; r++) {
			var row = rows[r] || [];
			var club = String(row[clubIdx] || "").trim();
			var member = String(row[memberIdx] || "").trim();
			if (!club) continue;
			if (!map[club]) {
				map[club] = [];
				order.push(club);
			}
			if (member && map[club].indexOf(member) < 0) map[club].push(member);
		}
		return order.map(function (name) {
			return { name: name, members: map[name] };
		});
	}

	async function parseClubRosterFile(file) {
		var name = String(file && file.name || "").toLowerCase();
		if (name.endsWith(".csv") || (file.type || "").indexOf("csv") >= 0) {
			return clubsFromTableRows(parseDelimitedRows(await file.text()));
		}
		await loadScriptOnce("https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js");
		if (!global.XLSX) throw new Error("Excel parser failed to load.");
		var buffer = await file.arrayBuffer();
		var workbook = global.XLSX.read(buffer, { type: "array" });
		var sheetName = workbook.SheetNames[0];
		if (!sheetName) throw new Error("Workbook has no sheets.");
		var sheet = workbook.Sheets[sheetName];
		var rows = global.XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: "" });
		return clubsFromTableRows(rows);
	}

	function collectAll() {
		var seen = {};
		var studios = Array.prototype.slice.call(document.querySelectorAll(".a360-studio"));
		studios.sort(function (a, b) {
			return (isStudioVisible(b) ? 1 : 0) - (isStudioVisible(a) ? 1 : 0);
		});
		studios.forEach(function (root) {
			collectFrom(root, seen);
		});
	}

	async function saveDraft(publish, source) {
		if (!state.draft) return;
		if (state.saving) {
			state.pendingSave = state.pendingSave === true || publish ? true : false;
			return;
		}
		collectAll();
		var snap = draftFingerprint();
		if (!publish && snap && snap === state.lastSavedJson) return;
		state.saving = true;
		setStatus(publish ? "Publishing…" : (source === "auto" ? "Auto-saving…" : "Saving draft…"));
		try {
			var res = await adminFetch("/api/admin/landing/" + encodeURIComponent(state.slug), {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ content: state.draft, publish: Boolean(publish) }),
			});
			var data = await res.json().catch(function () { return {}; });
			if (!res.ok) throw new Error(apiError(data, "Save failed."));
			if (data.content) state.draft = data.content;
			state.published = data.published_content || state.published;
			state.publishedAt = data.published_at;
			state.updatedAt = data.updated_at;
			if (data.public_slug) state.publicSlug = data.public_slug;
			if (data.event_id) state.eventId = data.event_id;
			if (data.page_url) state.pageUrl = data.page_url;
			if (data.register_url) state.registerUrl = data.register_url;
			syncLiveLinks();
			if (publish) renderAll();
			state.lastSavedJson = draftFingerprint();
			setStatus(
				publish
					? "Published to your live website."
					: (source === "auto" ? "Auto-saved. Publish when the live page should update." : "Draft saved.")
			);
			pushPreview();
		} catch (err) {
			setStatus((err && err.message) || "Could not save.");
		} finally {
			state.saving = false;
			if (state.pendingSave !== null) {
				var nextPublish = state.pendingSave;
				state.pendingSave = null;
				saveDraft(nextPublish, source === "auto" && !nextPublish ? "auto" : source);
			}
		}
	}

	async function uploadImage(file) {
		var body = new FormData();
		body.append("file", file);
		var res = await adminFetch("/api/admin/landing/" + encodeURIComponent(state.slug) + "/image", {
			method: "POST",
			body: body,
		});
		var data = await res.json().catch(function () { return {}; });
		if (!res.ok) throw new Error(apiError(data, "Upload failed."));
		return data.file_url;
	}

	async function uploadMedia(file) {
		var body = new FormData();
		body.append("file", file);
		var res = await adminFetch("/api/admin/landing/" + encodeURIComponent(state.slug) + "/media", {
			method: "POST",
			body: body,
		});
		var data = await res.json().catch(function () { return {}; });
		if (!res.ok) throw new Error(apiError(data, "Upload failed."));
		return data;
	}

	function bindRoot(root) {
		if (!root || root.dataset.bound === "1") return;
		root.dataset.bound = "1";
		root.addEventListener("click", function (event) {
			if (event.target.closest("[data-a360-refresh]")) {
				event.preventDefault();
				refreshPreview();
				return;
			}
			var pageBtn = event.target.closest("[data-preview-page]");
			if (pageBtn) {
				event.preventDefault();
				setPreviewPage(pageBtn.getAttribute("data-preview-page") || "conference");
				return;
			}
			var deviceBtn = event.target.closest("[data-preview-device]");
			if (deviceBtn) {
				event.preventDefault();
				setPreviewDevice(deviceBtn.getAttribute("data-preview-device") || "desktop");
				return;
			}
			if (event.target.closest("[data-a360-save]")) {
				event.preventDefault();
				saveDraft(false);
			}
			if (event.target.closest("[data-a360-publish]")) {
				event.preventDefault();
				saveDraft(true);
			}
			var clearBtn = event.target.closest("[data-clear-image]");
			if (clearBtn) {
				var box = clearBtn.closest("[data-image-path]");
				if (!box) return;
				setPath(state.draft, box.getAttribute("data-image-path"), "");
				var thumb = box.querySelector(".a360-thumb");
				if (thumb) {
					thumb.removeAttribute("src");
					thumb.hidden = true;
				}
				if (box.getAttribute("data-image-path") === "hero.banner_url" && state.draft.hero) {
					state.draft.hero.banner_mode = "default";
				}
				renderAll();
			}
			var clearVideo = event.target.closest("[data-clear-video]");
			if (clearVideo) {
				var vbox = clearVideo.closest("[data-video-path]");
				if (!vbox) return;
				setPath(state.draft, vbox.getAttribute("data-video-path"), "");
				if (state.draft.hero) state.draft.hero.banner_mode = "default";
				renderAll();
			}
			if (event.target.closest("[data-add-club]")) {
				collectAll();
				state.draft.registration.clubs = state.draft.registration.clubs || [];
				state.draft.registration.clubs.push({ name: "New club", members: [] });
				renderAll();
				return;
			}
			var removeClub = event.target.closest("[data-remove-club]");
			if (removeClub) {
				var card = removeClub.closest("[data-club-index]");
				var index = Number(card && card.getAttribute("data-club-index"));
				collectAll();
				if (!Number.isNaN(index)) state.draft.registration.clubs.splice(index, 1);
				renderAll();
				return;
			}
			var removeMember = event.target.closest("[data-remove-member]");
			if (removeMember) {
				var memberCard = removeMember.closest("[data-club-index]");
				var chip = removeMember.closest(".a360-member-chip");
				if (chip) chip.remove();
				if (memberCard) {
					var chipsWrap = memberCard.querySelector("[data-member-chips]");
					if (chipsWrap && !chipsWrap.querySelector(".a360-member-chip")) {
						chipsWrap.innerHTML = '<span class="a360-empty" style="padding:0">No members yet.</span>';
					}
					syncClubMembersHidden(memberCard);
					collectAll();
					refreshClubPreview(memberCard.closest(".a360-studio") || document);
					schedulePreview();
					scheduleAutosave();
				}
				return;
			}
			var pickMember = event.target.closest("[data-pick-member]");
			if (pickMember) {
				var pickCard = pickMember.closest("[data-club-index]");
				addMemberToClubCard(pickCard, pickMember.getAttribute("data-pick-member"));
				collectAll();
				refreshClubPreview(pickCard && pickCard.closest(".a360-studio"));
				schedulePreview();
				scheduleAutosave();
				return;
			}
			var addMemberBtn = event.target.closest("[data-add-member]");
			if (addMemberBtn) {
				var addCard = addMemberBtn.closest("[data-club-index]");
				var addInput = addCard && addCard.querySelector("[data-member-search]");
				addMemberToClubCard(addCard, addInput && addInput.value);
				collectAll();
				refreshClubPreview(addCard && addCard.closest(".a360-studio"));
				schedulePreview();
				scheduleAutosave();
				return;
			}
			if (event.target.closest("[data-import-district-roster]")) {
				(async function () {
					try {
						setClubImportStatus("Loading District 3234 roster…");
						var roster = await ensureDistrictRoster();
						collectAll();
						state.draft.registration.clubs = clubsFromRoster(roster);
						setStatus("Imported " + state.draft.registration.clubs.length + " clubs from District 3234.");
						renderAll();
						scheduleAutosave();
					} catch (err) {
						setClubImportStatus(err && err.message ? err.message : "Could not import district roster.");
					}
				})();
				return;
			}
			if (event.target.closest("[data-add-category]")) {
				collectAll();
				ensureRegistrationFlexible();
				state.draft.registration.categories.push({
					id: "category-" + (state.draft.registration.categories.length + 1),
					label: "New category",
					club_mode: "text"
				});
				renderAll();
				return;
			}
			var removeCategory = event.target.closest("[data-remove-category]");
			if (removeCategory) {
				var catCard = removeCategory.closest("[data-category-index]");
				var catIndex = Number(catCard && catCard.getAttribute("data-category-index"));
				collectAll();
				if (!Number.isNaN(catIndex)) state.draft.registration.categories.splice(catIndex, 1);
				syncLegacyAddonFields();
				renderAll();
				return;
			}
			if (event.target.closest("[data-add-food]")) {
				collectAll();
				ensureRegistrationFlexible();
				state.draft.registration.food_options.push({
					id: "food-" + (state.draft.registration.food_options.length + 1),
					label: "New option"
				});
				renderAll();
				return;
			}
			var removeFood = event.target.closest("[data-remove-food]");
			if (removeFood) {
				var foodCard = removeFood.closest("[data-food-index]");
				var foodIndex = Number(foodCard && foodCard.getAttribute("data-food-index"));
				collectAll();
				if (!Number.isNaN(foodIndex)) state.draft.registration.food_options.splice(foodIndex, 1);
				renderAll();
				return;
			}
			if (event.target.closest("[data-add-addon]")) {
				collectAll();
				ensureRegistrationFlexible();
				var nextAddonId = "addon-" + (state.draft.registration.addons.length + 1);
				state.draft.registration.addons.push({
					id: nextAddonId,
					label: "New additional ticket",
					price: 0,
					ticket_type: nextAddonId
				});
				renderAll();
				return;
			}
			var removeAddon = event.target.closest("[data-remove-addon]");
			if (removeAddon) {
				var addonCard = removeAddon.closest("[data-addon-index]");
				var addonIndex = Number(addonCard && addonCard.getAttribute("data-addon-index"));
				collectAll();
				if (!Number.isNaN(addonIndex)) state.draft.registration.addons.splice(addonIndex, 1);
				syncLegacyAddonFields();
				renderAll();
				return;
			}
			var removeGallery = event.target.closest("[data-remove-gallery]");
			if (removeGallery) {
				var item = removeGallery.closest("[data-gallery-index]");
				var gIndex = Number(item && item.getAttribute("data-gallery-index"));
				collectAll();
				if (!Number.isNaN(gIndex)) state.draft.gallery.images.splice(gIndex, 1);
				renderAll();
				return;
			}
			if (event.target.closest("[data-add-logo]")) {
				collectAll();
				ensureDraftLists();
				if (state.draft.header.logos.length < MAX_LOGOS) {
					state.draft.header.logos.push({ src: "", alt: "Logo " + (state.draft.header.logos.length + 1) });
				}
				renderAll();
				return;
			}
			var removeLogo = event.target.closest("[data-remove-logo]");
			if (removeLogo) {
				var logoCard = removeLogo.closest("[data-logo-index]");
				var logoIndex = Number(logoCard && logoCard.getAttribute("data-logo-index"));
				collectAll();
				ensureDraftLists();
				if (!Number.isNaN(logoIndex)) state.draft.header.logos.splice(logoIndex, 1);
				renderAll();
				return;
			}
			if (event.target.closest("[data-add-about]")) {
				collectAll();
				ensureDraftLists();
				if (state.draft.about.slides.length < MAX_ABOUT) {
					state.draft.about.slides.push({
						title: "New section",
						meta: "",
						desc: "",
						label: "New section",
						src: "",
						alt: "",
						cta: "Register Now",
						cta_href: isA360() ? "action-360-register.html" : "",
						maps_url: ""
					});
				}
				renderAll();
				return;
			}
			var removeAbout = event.target.closest("[data-remove-about]");
			if (removeAbout) {
				var aboutCard = removeAbout.closest("[data-about-index]");
				var aboutIndex = Number(aboutCard && aboutCard.getAttribute("data-about-index"));
				collectAll();
				ensureDraftLists();
				if (!Number.isNaN(aboutIndex)) state.draft.about.slides.splice(aboutIndex, 1);
				renderAll();
				return;
			}
			if (event.target.closest("[data-add-venue]")) {
				collectAll();
				ensureDraftLists();
				if (state.draft.venue.slides.length < MAX_VENUE) {
					state.draft.venue.slides.push({ src: "", alt: "", title: "Venue", lead: "" });
				}
				renderAll();
				return;
			}
			var removeVenue = event.target.closest("[data-remove-venue]");
			if (removeVenue) {
				var venueCard = removeVenue.closest("[data-venue-index]");
				var venueIndex = Number(venueCard && venueCard.getAttribute("data-venue-index"));
				collectAll();
				ensureDraftLists();
				if (!Number.isNaN(venueIndex)) state.draft.venue.slides.splice(venueIndex, 1);
				renderAll();
			}
		});
		root.addEventListener("change", async function (event) {
			if (event.target && event.target.matches("[data-addon-ticket-type]")) {
				collectAll();
				renderAll();
				return;
			}
			if (event.target && event.target.matches("[data-club-preview-club]")) {
				fillClubPreviewMembers(
					event.target,
					root.querySelector("[data-club-preview-member]")
				);
				return;
			}
			if (event.target && event.target.matches("[data-club-roster-upload]")) {
				var rosterFile = event.target.files && event.target.files[0];
				event.target.value = "";
				if (!rosterFile) return;
				try {
					setClubImportStatus("Reading " + rosterFile.name + "…");
					var imported = await parseClubRosterFile(rosterFile);
					if (!imported.length) throw new Error("No clubs found in that file.");
					collectAll();
					state.draft.registration.clubs = imported;
					setStatus("Imported " + imported.length + " clubs from " + rosterFile.name + ".");
					setClubImportStatus("Ready — Club filters Member in the preview below.");
					renderAll();
					scheduleAutosave();
				} catch (err) {
					setClubImportStatus((err && err.message) || "Could not import that file.");
				}
				return;
			}
			if (event.target && event.target.getAttribute("data-path") === "hero.banner_mode") {
				collectAll();
				renderAll();
				return;
			}
			if (event.target && event.target.getAttribute("data-path") === "hero.bg_color") {
				collectAll();
				var currentMode = (state.draft.hero && state.draft.hero.banner_mode) || "default";
				if (currentMode === "default" || currentMode === "color") {
					if (state.draft.hero) state.draft.hero.banner_mode = "color";
					var modeSelect = root.querySelector('select[data-path="hero.banner_mode"]');
					if (modeSelect) modeSelect.value = "color";
				}
				pushPreview();
			}
			var galleryInput = event.target.closest("[data-gallery-upload]");
			if (galleryInput && galleryInput.files && galleryInput.files[0]) {
				try {
					assertImageFile(galleryInput.files[0]);
					setStatus("Uploading gallery image…");
					var url = await uploadImage(galleryInput.files[0]);
					state.draft.gallery.images = state.draft.gallery.images || [];
					state.draft.gallery.images.push({ url: url, alt: "" });
					setStatus("Gallery image added. It is in the preview now. Publish to show it live.");
					renderAll();
				} catch (err) {
					setStatus((err && err.message) || "Upload failed.");
				}
				return;
			}
			var videoInput = event.target.closest("[data-video-path] input[type=file]");
			if (videoInput && videoInput.files && videoInput.files[0]) {
				try {
					assertVideoFile(videoInput.files[0]);
					setStatus("Uploading video…");
					var media = await uploadMedia(videoInput.files[0]);
					var videoUrl = media.file_url;
					setPath(state.draft, videoInput.closest("[data-video-path]").getAttribute("data-video-path"), videoUrl);
					if (state.draft.hero) state.draft.hero.banner_mode = "video";
					setStatus("Video uploaded. It is in the preview now. Publish to show it live.");
					renderAll();
				} catch (err) {
					setStatus((err && err.message) || "Upload failed.");
				}
				return;
			}
			var fileInput = event.target.closest("[data-image-path] input[type=file]");
			if (fileInput && fileInput.files && fileInput.files[0]) {
				var box = fileInput.closest("[data-image-path]");
				try {
					assertImageFile(fileInput.files[0]);
					setStatus("Uploading image…");
					var fileUrl = await uploadImage(fileInput.files[0]);
					setPath(state.draft, box.getAttribute("data-image-path"), fileUrl);
					var thumb = box.querySelector(".a360-thumb");
					if (thumb) {
						thumb.src = mediaUrl(fileUrl);
						thumb.hidden = false;
					}
					if (box.getAttribute("data-image-path") === "hero.banner_url" && state.draft.hero) {
						state.draft.hero.banner_mode = "image";
					}
					setStatus("Image uploaded. It is in the preview now. Publish to show it live.");
					renderAll();
				} catch (err) {
					setStatus((err && err.message) || "Upload failed.");
				}
			}
		});
		root.addEventListener("input", function (event) {
			if (event.target && event.target.matches("[data-member-search]")) {
				var searchCard = event.target.closest("[data-club-index]");
				if (searchCard) renderMemberSuggestions(searchCard, event.target.value);
			}
			if (event.target && event.target.matches("[data-club-name]")) {
				collectAll();
				refreshClubPreview(root);
			}
			schedulePreview();
			scheduleAutosave();
		});
		root.addEventListener("keydown", function (event) {
			if (!event.target || !event.target.matches("[data-member-search]")) return;
			if (event.key !== "Enter") return;
			event.preventDefault();
			var keyCard = event.target.closest("[data-club-index]");
			addMemberToClubCard(keyCard, event.target.value);
			collectAll();
			refreshClubPreview(root);
			schedulePreview();
			scheduleAutosave();
		});
		root.addEventListener("change", schedulePreview);
	}

	function looksLikeAction360(content) {
		try {
			var blob = JSON.stringify(content || "").toLowerCase();
			return blob.indexOf("images/action-360") !== -1 || blob.indexOf("action 360") !== -1;
		} catch (_) {
			return false;
		}
	}

	function hasCustomMedia(content) {
		try {
			var blob = JSON.stringify(content || "").toLowerCase();
			return blob.indexOf("/api/media/") !== -1 ||
				blob.indexOf("images/uploads/") !== -1 ||
				blob.indexOf("assets.jodevents.com") !== -1 ||
				blob.indexOf(".r2.dev/") !== -1;
		} catch (_) {
			return false;
		}
	}

	function blankWebsiteContent() {
		return {
			page_title: "Your event",
			header: {
				cta_label: "Register Now",
				logos: [
					{ src: "", alt: "Logo 1" },
					{ src: "", alt: "Logo 2" },
					{ src: "", alt: "Logo 3" }
				]
			},
			hero: {
				eyebrow: "Your organisation",
				lead: "Your event title",
				cta_label: "Register Now",
				logo_url: "",
				logo_alt: "Event logo",
				banner_mode: "color",
				banner_url: "",
				bg_color: "#0f172a"
			},
			about: {
				slides: [
					{ title: "About the event", meta: "", desc: "Add your event description here.", label: "About", src: "", alt: "", cta: "Register Now", cta_href: "" },
					{ title: "Venue", meta: "", desc: "Add venue details here.", label: "Venue", src: "", alt: "", cta: "Register Now", cta_href: "" },
					{ title: "Programme", meta: "", desc: "Add programme details here.", label: "Programme", src: "", alt: "", cta: "Register Now", cta_href: "" },
					{ title: "More details", meta: "", desc: "Add extra details here.", label: "Details", src: "", alt: "", cta: "Register Now", cta_href: "" }
				]
			},
			venue: {
				eyebrow: "The Venue",
				maps_url: "",
				slides: [
					{ src: "", alt: "", title: "Venue", lead: "Add venue details." },
					{ src: "", alt: "", title: "", lead: "" },
					{ src: "", alt: "", title: "", lead: "" },
					{ src: "", alt: "", title: "", lead: "" }
				]
			},
			registration: {
				eyebrow: "Registration",
				section_title: "Event Registration Details",
				date_line: "",
				ticket_title: "Your event",
				points: ["Add what the ticket includes."],
				category: "Delegate",
				price_note: "",
				conference_price: 0,
				youth_price: 0,
				pre_price: 0,
				youth_label: "Add-on 1",
				pre_label: "Add-on 2",
				ticket_date: "",
				register_brand: "Your event",
				register_meta: "",
				register_chip: "",
				help_phone: "",
				positions: [],
				categories: [],
				food_options: [],
				addons: [],
				clubs: []
			},
			schedule: { title: "Schedule", body: "Content coming soon." },
			gallery: { title: "Gallery", body: "Content coming soon.", images: [] },
			footer: { title: "Contact", copy: "", phone: "", email: "", giant: "" }
		};
	}

	async function load() {
		var res = await adminFetch("/api/admin/landing/" + encodeURIComponent(state.slug));
		var data = await res.json().catch(function () { return {}; });
		if (!res.ok) throw new Error(apiError(data, "Could not load landing content."));
		state.draft = clone(data.content);
		if (!isA360() && looksLikeAction360(state.draft) && !hasCustomMedia(state.draft)) {
			state.draft = blankWebsiteContent();
		}
		state.published = data.published_content ? clone(data.published_content) : null;
		state.publishedAt = data.published_at;
		state.updatedAt = data.updated_at;
		if (data.public_slug) state.publicSlug = data.public_slug;
		if (data.event_id) state.eventId = data.event_id;
		if (data.page_url) state.pageUrl = data.page_url;
		if (data.register_url) state.registerUrl = data.register_url;
		syncLiveLinks();
		state.lastSavedJson = draftFingerprint();
		state.status = data.published_at
			? "Loaded. Edits auto-save. Publish when the live page should update."
			: "Loaded defaults. Edits auto-save. Publish when the live page should use them.";
	}

	async function mount() {
		if (global.__jodA360StudioMounted) return;
		state.slug = resolveStudioSlug();
		state.publicSlug = "";
		state.pageUrl = "";
		state.registerUrl = "";
		Object.keys(TABS).forEach(function (tab) {
			var studio = wrapSection(document.getElementById(TABS[tab]));
			if (studio) bindRoot(studio);
		});
		global.__jodA360StudioActive = true;
		global.__jodA360StudioMounted = true;
		ensurePreviewDock();
		hookTabs();
		setTimeout(hookTabs, 0);
		setTimeout(hookTabs, 400);
		syncPreviewVisibility();
		window.addEventListener("resize", applyPreviewDevice);
		document.addEventListener("visibilitychange", function () {
			if (document.visibilityState === "hidden") saveDraft(false, "auto");
		});
		try {
			await load();
			syncLiveLinks();
			renderAll();
			syncLiveLinks();
			syncPreviewVisibility();
			pushPreview();
			setTimeout(applyPreviewDevice, 40);
			state.ready = true;
		} catch (err) {
			setStatus((err && err.message) || "Could not load website studio.");
			document.querySelectorAll(".a360-studio").forEach(function (root) {
				root.innerHTML = '<div class="a360-card"><p>' + esc(state.status) + "</p></div>";
			});
		}
		if (isA360()) placeSessionBuilder();
	}

	global.JodAdminLandingStudio = { mount: mount };
})(window);
