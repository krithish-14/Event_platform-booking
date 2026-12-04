(function (global) {
	"use strict";

	var SLUG = "action-360";
	var TABS = {
		overview: "sectionOverview",
		manage: "sectionManage",
		design: "sectionDesign",
		registrations: "sectionRegistrations",
	};

	var state = {
		draft: null,
		published: null,
		publishedAt: null,
		updatedAt: null,
		saving: false,
		status: "Loading Action 360…",
	};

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
		if (/^https?:\/\//i.test(path)) return path;
		if (String(path).indexOf("/api/media") === 0) return apiOrigin() + path;
		return path;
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

	function wrapSection(section) {
		if (!section) return null;
		if (section.dataset.a360Studio === "1") return section.querySelector(".a360-studio");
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

	function imageField(label, path) {
		var url = getPath(state.draft, path) || "";
		return (
			'<div class="a360-image" data-image-path="' + esc(path) + '">' +
			"<span>" + esc(label) + "</span>" +
			'<div class="a360-image-row">' +
			'<img class="a360-thumb" alt="" src="' + esc(mediaUrl(url)) + '" ' + (url ? "" : "hidden") + " />" +
			'<input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" />' +
			'<button type="button" class="a360-btn ghost" data-clear-image>Remove</button>' +
			"</div></div>"
		);
	}

	function barHtml() {
		return (
			'<div class="a360-bar">' +
			'<div class="a360-bar-status" data-a360-status>' + esc(state.status) + "</div>" +
			'<button type="button" class="a360-btn ghost" data-a360-save>Save draft</button>' +
			'<button type="button" class="a360-btn gold" data-a360-publish>Publish to live page</button>' +
			'<a class="a360-btn ghost" href="action-360-conference.html" target="_blank" rel="noopener">Open live page</a>' +
			"</div>"
		);
	}

	function headHtml(title, copy) {
		var chips = '<div class="a360-chip-row">';
		chips += '<span class="a360-chip">Action 360</span>';
		chips += state.publishedAt
			? '<span class="a360-chip is-live">Live</span>'
			: '<span class="a360-chip is-draft">Not published yet</span>';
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

	function renderOverview(root) {
		var bust = encodeURIComponent(state.publishedAt || String(Date.now()));
		root.innerHTML =
			headHtml(
				"Action 360 live page",
				"This Hosting workspace edits only the Action 360 conference site. Ticket canvas and later tabs stay as they are."
			) +
			barHtml() +
			'<div class="a360-card"><h3>Live preview</h3>' +
			'<iframe class="a360-preview" title="Action 360 preview" src="action-360-conference.html?preview=1&t=' +
			bust +
			'"></iframe></div>';
	}

	function renderManage(root) {
		var slides = ((state.draft.about && state.draft.about.slides) || []);
		var slideHtml = slides.map(function (slide, i) {
			return (
				'<div class="a360-card"><h3>About slide ' + (i + 1) + "</h3><div class=\"a360-grid\">" +
				field("Title", "about.slides." + i + ".title") +
				field("Meta line", "about.slides." + i + ".meta") +
				field("Description", "about.slides." + i + ".desc", true, "is-wide") +
				field("Visual label", "about.slides." + i + ".label") +
				field("Button label", "about.slides." + i + ".cta") +
				"</div></div>"
			);
		}).join("");
		var points = ((state.draft.registration && state.draft.registration.points) || []).join("\n");
		root.innerHTML =
			headHtml("Page content", "Update the words on the conference page. Save a draft, then publish when it should go live.") +
			barHtml() +
			'<div class="a360-card"><h3>Hero</h3><div class="a360-grid">' +
			field("Eyebrow", "hero.eyebrow") +
			field("Lead line", "hero.lead") +
			field("Register button", "hero.cta_label") +
			field("Browser tab title", "page_title") +
			"</div></div>" +
			slideHtml +
			'<div class="a360-card"><h3>Registration card (on the one-pager)</h3><div class="a360-grid">' +
			field("Section eyebrow", "registration.eyebrow") +
			field("Section title", "registration.section_title") +
			field("Date line", "registration.date_line") +
			field("Ticket name", "registration.ticket_title") +
			field("Category", "registration.category") +
			'<label class="a360-field is-wide"><span>Included points (one per line)</span>' +
			'<textarea data-points="registration.points">' + esc(points) + "</textarea></label>" +
			field("Price note", "registration.price_note", true, "is-wide") +
			"</div></div>" +
			'<div class="a360-card"><h3>Schedule & footer</h3><div class="a360-grid">' +
			field("Schedule title", "schedule.title") +
			field("Schedule body", "schedule.body", true, "is-wide") +
			field("Footer title", "footer.title") +
			field("Footer copy", "footer.copy", true, "is-wide") +
			field("Phone", "footer.phone") +
			field("Email", "footer.email") +
			"</div></div>";
	}

	function renderDesign(root) {
		var venueSlides = ((state.draft.venue && state.draft.venue.slides) || []);
		var venueHtml = venueSlides.map(function (_slide, i) {
			return (
				'<div class="a360-card"><h3>Venue slide ' + (i + 1) + "</h3>" +
				imageField("Photo", "venue.slides." + i + ".src") +
				'<div class="a360-grid" style="margin-top:0.8rem">' +
				field("Title", "venue.slides." + i + ".title") +
				field("Caption", "venue.slides." + i + ".lead", true) +
				field("Alt text", "venue.slides." + i + ".alt") +
				"</div></div>"
			);
		}).join("");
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
			headHtml("Images", "Upload header logos, the hero mark, venue photos, and gallery images. JPG, PNG, or WEBP up to 5 MB.") +
			barHtml() +
			'<div class="a360-card"><h3>Header logos</h3>' +
			imageField("Rotary logo", "header.logos.0.src") +
			imageField("DSJ logo", "header.logos.1.src") +
			imageField("Impact logo", "header.logos.2.src") +
			"</div>" +
			'<div class="a360-card"><h3>Hero logo</h3>' +
			imageField("Action 360 mark", "hero.logo_url") +
			"</div>" +
			venueHtml +
			'<div class="a360-card"><h3>Gallery</h3>' +
			field("Gallery title", "gallery.title") +
			field("Empty-state text", "gallery.body", true) +
			galleryHtml +
			'<div style="margin-top:0.8rem"><input type="file" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" data-gallery-upload />' +
			"</div></div>";
	}

	function renderRegistrations(root) {
		var clubs = ((state.draft.registration && state.draft.registration.clubs) || []);
		var positions = ((state.draft.registration && state.draft.registration.positions) || []).join("\n");
		var clubHtml = clubs.map(function (club, i) {
			return (
				'<article class="a360-club" data-club-index="' + i + '">' +
				'<div class="a360-club-top">' +
				'<label class="a360-field" style="flex:1"><span>Club name</span>' +
				'<input data-club-name value="' + esc(club.name || "") + '" /></label>' +
				'<button type="button" class="a360-btn ghost" data-remove-club>Remove</button></div>' +
				'<label class="a360-field"><span>Members (one name per line)</span>' +
				'<textarea data-club-members>' + esc((club.members || []).join("\n")) + "</textarea></label>" +
				"</article>"
			);
		}).join("");
		root.innerHTML =
			headHtml(
				"Registration details",
				"These clubs, member lists, positions, and prices drive action-360-register.html. Platform fee and GST stay as they are."
			) +
			barHtml() +
			'<div class="a360-card"><h3>Prices (INR, before platform fee)</h3><div class="a360-grid">' +
			numberField("Conference ticket", "registration.conference_price") +
			numberField("Youth conference add-on", "registration.youth_price") +
			numberField("Pre-conference add-on", "registration.pre_price") +
			field("Youth label", "registration.youth_label") +
			field("Pre-conference label", "registration.pre_label") +
			field("Ticket date on register form", "registration.ticket_date") +
			"</div></div>" +
			'<div class="a360-card"><h3>Register page copy</h3><div class="a360-grid">' +
			field("Brand line", "registration.register_brand") +
			field("Date line", "registration.register_meta") +
			field("Chip", "registration.register_chip") +
			field("Help phone", "registration.help_phone") +
			'<label class="a360-field is-wide"><span>Positions (one per line)</span>' +
			'<textarea data-positions>' + esc(positions) + "</textarea></label>" +
			"</div></div>" +
			'<div class="a360-card"><h3>Clubs & members</h3>' +
			(clubHtml || '<p class="a360-empty">No clubs yet.</p>') +
			'<button type="button" class="a360-btn ghost" data-add-club>Add club</button></div>';
	}

	function renderAll() {
		if (!state.draft) return;
		var overview = document.getElementById("a360Studio-sectionOverview");
		var manage = document.getElementById("a360Studio-sectionManage");
		var design = document.getElementById("a360Studio-sectionDesign");
		var regs = document.getElementById("a360Studio-sectionRegistrations");
		if (overview) renderOverview(overview);
		if (manage) renderManage(manage);
		if (design) renderDesign(design);
		if (regs) renderRegistrations(regs);
	}

	function setStatus(text) {
		state.status = text;
		document.querySelectorAll("[data-a360-status]").forEach(function (el) {
			el.textContent = text;
		});
	}

	function collectFrom(root) {
		if (!root || !state.draft) return;
		root.querySelectorAll("[data-path]").forEach(function (input) {
			var path = input.getAttribute("data-path");
			if (!path) return;
			var value = input.value;
			if (input.getAttribute("data-kind") === "number") value = Number(value || 0);
			setPath(state.draft, path, value);
		});
		var points = root.querySelector("[data-points]");
		if (points) {
			state.draft.registration.points = points.value.split(/\n+/).map(function (s) { return s.trim(); }).filter(Boolean);
		}
		var positions = root.querySelector("[data-positions]");
		if (positions) {
			state.draft.registration.positions = positions.value.split(/\n+/).map(function (s) { return s.trim(); }).filter(Boolean);
		}
		root.querySelectorAll("[data-club-index]").forEach(function (card) {
			var index = Number(card.getAttribute("data-club-index"));
			if (!state.draft.registration.clubs[index]) return;
			var nameInput = card.querySelector("[data-club-name]");
			var membersInput = card.querySelector("[data-club-members]");
			state.draft.registration.clubs[index].name = nameInput ? nameInput.value.trim() : "";
			state.draft.registration.clubs[index].members = membersInput
				? membersInput.value.split(/\n+/).map(function (s) { return s.trim(); }).filter(Boolean)
				: [];
		});
	}

	function collectAll() {
		document.querySelectorAll(".a360-studio").forEach(collectFrom);
	}

	async function saveDraft(publish) {
		if (!state.draft || state.saving) return;
		collectAll();
		state.saving = true;
		setStatus(publish ? "Publishing…" : "Saving draft…");
		try {
			var res = await adminFetch("/api/admin/landing/" + SLUG, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ content: state.draft, publish: Boolean(publish) }),
			});
			var data = await res.json().catch(function () { return {}; });
			if (!res.ok) throw new Error(apiError(data, "Save failed."));
			state.draft = data.content || state.draft;
			state.published = data.published_content || state.published;
			state.publishedAt = data.published_at;
			state.updatedAt = data.updated_at;
			setStatus(publish ? "Published to the live Action 360 page." : "Draft saved.");
			if (publish) {
				var frame = document.querySelector(".a360-preview");
				if (frame) frame.src = "action-360-conference.html?preview=1&t=" + encodeURIComponent(Date.now());
			}
		} catch (err) {
			setStatus((err && err.message) || "Could not save.");
		} finally {
			state.saving = false;
		}
	}

	async function uploadImage(file) {
		var body = new FormData();
		body.append("file", file);
		var res = await adminFetch("/api/admin/landing/" + SLUG + "/image", {
			method: "POST",
			body: body,
		});
		var data = await res.json().catch(function () { return {}; });
		if (!res.ok) throw new Error(apiError(data, "Upload failed."));
		return data.file_url;
	}

	function bindRoot(root) {
		if (!root || root.dataset.bound === "1") return;
		root.dataset.bound = "1";
		root.addEventListener("click", function (event) {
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
			}
			if (event.target.closest("[data-add-club]")) {
				collectAll();
				state.draft.registration.clubs = state.draft.registration.clubs || [];
				state.draft.registration.clubs.push({ name: "New club", members: [] });
				renderAll();
			}
			var removeClub = event.target.closest("[data-remove-club]");
			if (removeClub) {
				var card = removeClub.closest("[data-club-index]");
				var index = Number(card && card.getAttribute("data-club-index"));
				collectAll();
				if (!Number.isNaN(index)) state.draft.registration.clubs.splice(index, 1);
				renderAll();
			}
			var removeGallery = event.target.closest("[data-remove-gallery]");
			if (removeGallery) {
				var item = removeGallery.closest("[data-gallery-index]");
				var gIndex = Number(item && item.getAttribute("data-gallery-index"));
				collectAll();
				if (!Number.isNaN(gIndex)) state.draft.gallery.images.splice(gIndex, 1);
				renderAll();
			}
		});
		root.addEventListener("change", async function (event) {
			var galleryInput = event.target.closest("[data-gallery-upload]");
			if (galleryInput && galleryInput.files && galleryInput.files[0]) {
				try {
					setStatus("Uploading gallery image…");
					var url = await uploadImage(galleryInput.files[0]);
					state.draft.gallery.images = state.draft.gallery.images || [];
					state.draft.gallery.images.push({ url: url, alt: "" });
					setStatus("Gallery image added. Publish to show it live.");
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
					setStatus("Uploading image…");
					var fileUrl = await uploadImage(fileInput.files[0]);
					setPath(state.draft, box.getAttribute("data-image-path"), fileUrl);
					var thumb = box.querySelector(".a360-thumb");
					if (thumb) {
						thumb.src = mediaUrl(fileUrl);
						thumb.hidden = false;
					}
					setStatus("Image uploaded. Publish to show it live.");
				} catch (err) {
					setStatus((err && err.message) || "Upload failed.");
				}
			}
		});
	}

	async function load() {
		var res = await adminFetch("/api/admin/landing/" + SLUG);
		var data = await res.json().catch(function () { return {}; });
		if (!res.ok) throw new Error(apiError(data, "Could not load landing content."));
		state.draft = clone(data.content);
		state.published = data.published_content ? clone(data.published_content) : null;
		state.publishedAt = data.published_at;
		state.updatedAt = data.updated_at;
		state.status = data.published_at
			? "Loaded. Publish after you edit so the live page updates."
			: "Loaded defaults. Publish when the live page should use these edits.";
	}

	async function mount() {
		if (global.__jodA360StudioMounted) return;
		Object.keys(TABS).forEach(function (tab) {
			var studio = wrapSection(document.getElementById(TABS[tab]));
			if (studio) bindRoot(studio);
		});
		global.__jodA360StudioActive = true;
		global.__jodA360StudioMounted = true;
		try {
			await load();
			renderAll();
		} catch (err) {
			setStatus((err && err.message) || "Could not load Action 360 studio.");
			document.querySelectorAll(".a360-studio").forEach(function (root) {
				root.innerHTML = '<div class="a360-card"><p>' + esc(state.status) + "</p></div>";
			});
		}
	}

	global.JodAdminLandingStudio = { mount: mount };
})(window);
