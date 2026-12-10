(function (global) {
	"use strict";

	function isSiteSlug(value) {
		return /^site-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(value || "").trim().toLowerCase());
	}

	function resolveLandingSlug() {
		try {
			if (global.__jodLandingSite) {
				var boot = String(global.__jodLandingSite || "").trim().toLowerCase();
				if (boot === "action-360" || isSiteSlug(boot)) return boot;
			}
			var params = new URLSearchParams(window.location.search);
			var fromQuery = String(params.get("site") || "").trim().toLowerCase();
			if (fromQuery === "action-360" || isSiteSlug(fromQuery)) return fromQuery;
			var parts = String(window.location.pathname || "").replace(/\/+$/, "").split("/").filter(Boolean);
			if (parts[0] && isSiteSlug(parts[0])) return parts[0];
		} catch (_) {}
		return "action-360";
	}

	function publicPathSlug() {
		try {
			if (global.__jodLandingPublicSlug) {
				return String(global.__jodLandingPublicSlug || "").trim().toLowerCase();
			}
			var parts = String(window.location.pathname || "").replace(/\/+$/, "").split("/").filter(Boolean);
			if (parts[0]) return String(parts[0]).toLowerCase();
		} catch (_) {}
		return resolveLandingSlug();
	}

	var SLUG = resolveLandingSlug();
	var PUBLIC_SLUG = publicPathSlug();

	function isA360Landing() {
		return SLUG === "action-360";
	}

	if (!isA360Landing()) {
		document.documentElement.classList.add("jod-site-landing");
		var hideA360 = document.createElement("style");
		hideA360.setAttribute("data-jod-site-hide", "1");
		hideA360.textContent =
			"html.jod-site-landing .hero-media-image," +
			"html.jod-site-landing .brand-logos img," +
			"html.jod-site-landing .footer-rotary-logo," +
			"html.jod-site-landing .hero-logo," +
			"html.jod-site-landing .about-visual-art img," +
			"html.jod-site-landing .venue-wipe-slide img," +
			"html.jod-site-landing .about-copy," +
			"html.jod-site-landing .ticket-card," +
			"html.jod-site-landing .footer-brand-name," +
			"html.jod-site-landing .footer-brand-copy," +
			"html.jod-site-landing .footer-giant{visibility:hidden!important}";
		document.documentElement.appendChild(hideA360);
	}

	function conferenceHref() {
		return SLUG === "action-360" ? "/action-360-conference.html" : "/" + (PUBLIC_SLUG || SLUG);
	}

	function registerHref() {
		return SLUG === "action-360" ? "/action-360-register.html" : "/" + (PUBLIC_SLUG || SLUG) + "/register";
	}

	function rewriteSiteLinks() {
		if (SLUG === "action-360") return;
		var conference = conferenceHref();
		var register = registerHref();
		document.querySelectorAll("a[href]").forEach(function (link) {
			var href = String(link.getAttribute("href") || "");
			if (/action-360-register(\.html)?(\?|#|$)/i.test(href)) {
				link.setAttribute("href", register);
			} else if (/action-360-conference(\.html)?(\?|#|$)/i.test(href)) {
				link.setAttribute("href", conference);
			}
		});
	}

	function apiOrigin() {
		var fromConfig =
			(global.JodConfig && global.JodConfig.getApiOrigin && global.JodConfig.getApiOrigin()) ||
			(global.JodHealth && global.JodHealth.getApiBaseUrl && global.JodHealth.getApiBaseUrl()) ||
			(global.JodAuth && global.JodAuth.API_BASE) ||
			global.JOD_API_BASE_OVERRIDE ||
			"";
		return String(fromConfig || "https://api.jodevents.com").replace(/\/$/, "");
	}

	function mediaUrl(path) {
		if (!path) return "";
		var trimmed = String(path).trim();
		if (!trimmed) return "";
		if (/^https?:\/\//i.test(trimmed)) return trimmed;
		if (trimmed.indexOf("/api/media") === 0 || trimmed.indexOf("api/media") === 0) {
			var rel = trimmed.charAt(0) === "/" ? trimmed : "/" + trimmed;
			return apiOrigin() + rel;
		}
		trimmed = trimmed.replace(/^\.\//, "");
		if (/images\/action-360\/about\/slide-[1-4]\.(png|jpg)/i.test(trimmed) && trimmed.indexOf("?") === -1) {
			trimmed = trimmed.replace(/\.png$/i, ".jpg") + "?v=98";
		}
		if (trimmed.charAt(0) !== "/") trimmed = "/" + trimmed;
		return trimmed;
	}

	function isA360AssetUrl(src) {
		return /action-360/i.test(String(src || ""));
	}

	var A360_HEADER_LOGOS = [
		"/images/action-360/header/logo-rotary-district-3234-clear.png",
		"/images/action-360/header/logo-dsj-tribe-clear.png",
		"/images/action-360/header/logo-create-lasting-impact-clear.png"
	];

	function contentImageSrc(src) {
		var url = mediaUrl(src || "");
		if (!url) return "";
		if (!isA360Landing() && isA360AssetUrl(url)) return "";
		return url;
	}

	function showImage(img, src, alt) {
		if (!img) return;
		if (src) {
			img.src = src;
			img.hidden = false;
			img.removeAttribute("hidden");
			img.style.removeProperty("display");
			img.style.visibility = "visible";
			if (alt) img.alt = alt;
			return;
		}
		img.removeAttribute("src");
		img.hidden = true;
		img.setAttribute("hidden", "");
		img.style.setProperty("display", "none", "important");
		img.style.visibility = "hidden";
	}

	var ABOUT_THEMES = ["cyan", "magenta", "gold", "violet"];

	function rememberTemplate(host, selector) {
		if (!host) return null;
		if (!host._jodTpl) {
			var first = host.querySelector(selector);
			if (first) host._jodTpl = first.cloneNode(true);
		}
		return host._jodTpl;
	}

	function rebuildItems(host, selector, count, afterClone, beforeEl) {
		if (!host) return [];
		var tpl = rememberTemplate(host, selector);
		if (!tpl) return [];
		Array.prototype.slice.call(host.querySelectorAll(selector)).forEach(function (el) {
			el.parentNode.removeChild(el);
		});
		var out = [];
		for (var i = 0; i < count; i += 1) {
			var clone = tpl.cloneNode(true);
			clone.classList.toggle("is-active", i === 0);
			clone.classList.remove("is-past", "is-leaving");
			clone.setAttribute("data-index", String(i));
			if (typeof afterClone === "function") afterClone(clone, i);
			if (beforeEl) host.insertBefore(clone, beforeEl);
			else host.appendChild(clone);
			out.push(clone);
		}
		return out;
	}

	function rebuildDots(wrap, count) {
		if (!wrap) return;
		var tpl = rememberTemplate(wrap, "button");
		wrap.innerHTML = "";
		if (!tpl || count < 1) return;
		for (var i = 0; i < count; i += 1) {
			var dot = tpl.cloneNode(true);
			dot.classList.toggle("is-active", i === 0);
			dot.setAttribute("data-index", String(i));
			dot.setAttribute("aria-label", "Slide " + (i + 1));
			dot.setAttribute("aria-selected", i === 0 ? "true" : "false");
			wrap.appendChild(dot);
		}
	}

	function padNum(n) {
		return n < 10 ? "0" + n : String(n);
	}

	function revealTarget(el) {
		if (!el) return el;
		return el.querySelector(".about-reveal-inner") || el;
	}

	function setText(el, value) {
		if (!el || value == null) return;
		revealTarget(el).textContent = String(value);
	}

	function mentionsGoa(value) {
		return /goa/i.test(String(value || ""));
	}

	function locationCopy(value, fallback) {
		if (value == null || value === "") return fallback;
		if (mentionsGoa(value)) return fallback;
		if (/december/i.test(String(value))) return fallback;
		var text = String(value);
		if (/ITC Hotel/i.test(text) && !/Grand Chola/i.test(text)) {
			return text.replace(/ITC Hotel/gi, "ITC Grand Chola");
		}
		return text;
	}

	function registerMetaCopy(value) {
		var fallback = "ITC Grand Chola · 7th March, 2027";
		var text = locationCopy(value, fallback);
		text = String(text || "").replace(/6th\s*[–-]\s*/i, "");
		if (!/7th March/i.test(text)) return fallback;
		return text;
	}

	function marchDateCopy(value, fallback) {
		var text = String(value == null ? "" : value).trim();
		if (!text || /december/i.test(text)) return fallback;
		if (/^6\s*&\s*7\b/i.test(text) && !/7th/i.test(text)) return fallback;
		return text;
	}

	function conferenceTitleCopy(value, fallback) {
		var text = String(value == null ? "" : value).trim();
		if (!text || /^conference$/i.test(text) || /^main conference$/i.test(text) || /december/i.test(text)) return fallback;
		return text;
	}

	function heroEyebrowCopy(value, fallback) {
		var text = String(value == null ? "" : value).trim();
		if (!text || mentionsGoa(text) || /action\s*360/i.test(text)) return fallback;
		return text;
	}

	function hostedCopy(value) {
		var fallback = "A gathering of Rotary leaders and change-makers at ITC Grand Chola, a Luxury Collection Hotel, Chennai — hosted with JOD Events.";
		if (!value || mentionsGoa(value)) return fallback;
		if (!/ITC/i.test(value) && /hosted with JOD Events/i.test(value)) return fallback;
		return value;
	}

	function footerDetailsCopy(value) {
		var fallback = "Action 360 Conference\nRotary International District 3234\n6 & 7th March 2027\nITC Grand Chola, Chennai";
		var text = String(value == null ? "" : value).trim();
		if (!text || mentionsGoa(text) || /hosted with JOD Events/i.test(text)) return fallback;
		if (/Leadership & Service/i.test(text)) return fallback;
		if (/\b6\s*&\s*7\b/.test(text) && !/7th/.test(text)) {
			text = text.replace(/\b6\s*&\s*7\b/, "6 & 7th");
		}
		return text;
	}

	function programmeHtml(text) {
		var blocks = [];
		var current = null;
		String(text || "").split(/\r?\n/).forEach(function (line) {
			var trimmed = line.trim();
			if (!trimmed) return;
			if (/^A Day of Inspiration/i.test(trimmed)) return;
			var bullet = trimmed.replace(/^[-•]\s*/, "");
			var isBullet = /^[-•]\s+/.test(trimmed);
			if (!isBullet && /session/i.test(trimmed) && trimmed.length < 40) {
				current = { title: trimmed.replace(/:$/, ""), items: [] };
				blocks.push(current);
				return;
			}
			if (!current) {
				current = { title: "", items: [] };
				blocks.push(current);
			}
			current.items.push(bullet);
		});
		return blocks.map(function (block) {
			var heading = block.title ? "<strong>" + escapeHtml(block.title) + "</strong>" : "";
			var list = block.items.length
				? "<ul>" + block.items.map(function (item) { return "<li>" + escapeHtml(item) + "</li>"; }).join("") + "</ul>"
				: "";
			return '<div class="about-prog-block">' + heading + list + "</div>";
		}).join("");
	}

	function renderAboutDesc(el, text) {
		if (!el) return;
		var raw = withGstFeeCopy(String(text == null ? "" : text));
		if (/^[-•]\s+/m.test(raw) || /Session:\s*$/m.test(raw) || (/Session/i.test(raw) && /[-•]/.test(raw))) {
			el.classList.add("about-programme");
			revealTarget(el).innerHTML = programmeHtml(raw);
			return;
		}
		if (!raw.trim()) {
			revealTarget(el).innerHTML = "";
			return;
		}
		var html = escapeHtml(raw).replace(/\n/g, "<br>");
		if (/^New Perspective/i.test(raw.trim())) {
			html = html.replace(/^([^<]+)/, "<strong>$1</strong>");
		}
		revealTarget(el).innerHTML = html;
	}

	function setMeta(attr, key, value) {
		if (!value) return;
		var el = document.querySelector("meta[" + attr + '="' + key + '"]');
		if (el) el.setAttribute("content", value);
	}

	function escapeHtml(value) {
		return String(value == null ? "" : value)
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	}

	function moneyInr(n) {
		var num = Number(n) || 0;
		return "₹" + Math.round(num).toLocaleString("en-IN") + "/-";
	}

	function conferencePriceValue(value) {
		var n = Number(value);
		if (!isA360Landing()) return Number.isFinite(n) && n > 0 ? n : 0;
		if (!Number.isFinite(n) || n <= 0 || n === 1) return 4999;
		return n;
	}

	function youthPriceValue(value) {
		var n = Number(value);
		if (!isA360Landing()) return Number.isFinite(n) && n > 0 ? n : 0;
		if (!Number.isFinite(n) || n <= 0 || n === 3) return 1999;
		return n;
	}

	function prePriceValue(value) {
		var n = Number(value);
		if (!isA360Landing()) return Number.isFinite(n) && n > 0 ? n : 0;
		if (!Number.isFinite(n) || n <= 0 || n === 2) return 1499;
		return n;
	}

	function moneyInr2(n) {
		var num = Number(n) || 0;
		return "₹" + num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
	}

	var GST_UNITS = {
		conference: { base: 4237, gst: 762, total: 4999 },
		youth: { base: 1695, gst: 304, total: 1999 },
		pre: { base: 1271, gst: 228, total: 1499 }
	};

	function moneyInrPlain(n) {
		return "₹" + Math.round(Number(n) || 0).toLocaleString("en-IN");
	}

	function gstFromInclusive(inclusiveTotal) {
		var total = Math.round(Number(inclusiveTotal) || 0);
		if (total <= 0) return { base: 0, gst: 0, total: 0, qty: 0 };
		var base = Math.round(total / 1.18);
		var gst = total - base;
		return { base: base, gst: gst, total: total, qty: 1 };
	}

	function gstSplit(kind, inclusiveTotal) {
		var total = Math.round(Number(inclusiveTotal) || 0);
		if (total <= 0) return { base: 0, gst: 0, total: 0, qty: 0 };
		if (isA360Landing()) {
			var unit = GST_UNITS[kind] || GST_UNITS.conference;
			if (unit.total && (total === unit.total || total % unit.total === 0)) {
				var qty = Math.max(1, Math.round(total / unit.total));
				return { base: unit.base * qty, gst: unit.gst * qty, total: unit.total * qty, qty: qty };
			}
		}
		return gstFromInclusive(total);
	}

	function gstSplitText(kind, inclusiveTotal) {
		var unit = GST_UNITS[kind] || GST_UNITS.conference;
		var split = gstSplit(kind, inclusiveTotal == null ? unit.total : inclusiveTotal);
		return moneyInrPlain(split.base) + " + GST 18% (" + moneyInrPlain(split.gst) + ")";
	}

	function gstTotalText(kind, inclusiveTotal) {
		var unit = GST_UNITS[kind] || GST_UNITS.conference;
		var split = gstSplit(kind, inclusiveTotal == null ? unit.total : inclusiveTotal);
		return "Total price: " + moneyInrPlain(split.total);
	}

	function gstPriceHtml(kind, inclusiveTotal) {
		return (
			'<span class="price-gst-split">' +
			escapeHtml(gstSplitText(kind, inclusiveTotal)) +
			"</span>" +
			'<span class="price-gst-total">' +
			escapeHtml(gstTotalText(kind, inclusiveTotal)) +
			"</span>"
		);
	}

	function withGstFeeCopy(text) {
		return String(text || "").replace(
			/Registration Fee:\s*₹?\s*4,?999(?:\/-)?/i,
			"Registration Fee: ₹4,237 + GST 18% (₹762). Total: ₹4,999"
		);
	}

	function youthLabelCopy(value) {
		var fallback = "Youth conference — 6th March 2027 (8:30 AM to 5:30 PM)";
		var text = String(value == null ? "" : value).trim();
		if (!text || /december/i.test(text) || !/8:30/i.test(text)) return fallback;
		return text;
	}

	function preLabelCopy(value) {
		var fallback = "Pre-conference — 6th March 2027 (6:00 PM to 10:00 PM)";
		var text = String(value == null ? "" : value).trim();
		if (!text || /december/i.test(text) || !/(6:00|6\s*pm)/i.test(text)) return fallback;
		return text;
	}

	function fetchPublished() {
		var attempts = 0;
		function once() {
			attempts += 1;
			var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
			var timer = controller ? setTimeout(function () { controller.abort(); }, 8000) : null;
			return fetch(apiOrigin() + "/api/landing/" + SLUG, {
				credentials: "omit",
				cache: "no-store",
				signal: controller ? controller.signal : undefined,
			}).then(function (res) {
				if (!res.ok) throw new Error("landing " + res.status);
				return res.json();
			}).finally(function () {
				if (timer) clearTimeout(timer);
			}).catch(function () {
				if (attempts < 2) return once();
				return null;
			});
		}
		return once();
	}

	function applyHeroBanner(hero) {
		var section = document.getElementById("home");
		if (!section || !hero) return;
		var mode = String(hero.banner_mode || "default").toLowerCase();
		if (["default", "image", "video", "color"].indexOf(mode) === -1) mode = "default";
		var src = mediaUrl(hero.banner_url || "");
		if (!isA360Landing() && /action-360/i.test(src)) {
			src = "";
			mode = hero.bg_color ? "color" : "default";
		}
		if (isA360Landing() && (mode === "image" || mode === "default") && !src) {
			mode = "image";
			src = "/images/action-360/hero/banner.jpg?v=88";
		}
		if ((mode === "image" || mode === "video") && !src) {
			mode = hero.bg_color ? "color" : "default";
		}
		section.setAttribute("data-banner-mode", mode);
		if (hero.bg_color) {
			section.style.setProperty("--hero-bg-color", hero.bg_color);
		}
		var media = document.getElementById("heroMedia");
		var image = document.getElementById("heroMediaImage");
		var video = document.getElementById("heroMediaVideo");
		if (media) media.hidden = mode !== "image" && mode !== "video";
		if (image) {
			if (mode === "image" && src) {
				image.src = src;
				image.hidden = false;
			} else {
				image.removeAttribute("src");
				image.hidden = true;
			}
		}
		if (video) {
			if (mode === "video" && src) {
				if (video.getAttribute("src") !== src) video.src = src;
				video.hidden = false;
				try { video.play(); } catch (_) {}
			} else {
				video.removeAttribute("src");
				video.hidden = true;
				try { video.pause(); } catch (_) {}
			}
		}
	}

	function applyConference(payload) {
		var content = payload && payload.content;
		if (!content) return content;
		var pageTitle = isA360Landing()
			? locationCopy(content.page_title, "Action 360 Conference | ITC Grand Chola")
			: (content.page_title || "Your event");
		document.title = pageTitle;
		setMeta("property", "og:title", pageTitle);
		setMeta("name", "twitter:title", pageTitle);

		var logos = (content.header && content.header.logos) || [];
		var logoWrap = document.querySelector(".brand-logos");
		if (logoWrap) {
			var visibleLogos = (logos || []).filter(function (logo) {
				return contentImageSrc(logo && logo.src);
			});
			rebuildItems(logoWrap, "img", visibleLogos.length, function (img, index) {
				img.className = "brand-logo";
				img.removeAttribute("width");
				img.removeAttribute("height");
				showImage(img, contentImageSrc(visibleLogos[index].src), visibleLogos[index].alt);
			});
		}
		var footerLogo = document.querySelector(".footer-rotary-logo");
		if (footerLogo) {
			var footerSrc = contentImageSrc((logos[0] && logos[0].src) || "");
			showImage(footerLogo, footerSrc, (logos[0] && logos[0].alt) || "");
		}
		var headerCta = document.querySelector(".header-cta");
		if (headerCta && content.header && content.header.cta_label) {
			headerCta.innerHTML = escapeHtml(content.header.cta_label) + ' <span aria-hidden="true">↗</span>';
		}

		var hero = content.hero || {};
		setText(
			document.querySelector(".hero-eyebrow"),
			isA360Landing() ? heroEyebrowCopy(hero.eyebrow, "Rotary") : (hero.eyebrow || "Your organisation")
		);
		setText(document.querySelector(".hero-lead"), hero.lead || (isA360Landing() ? "" : "Your event title"));
		var heroLogo = document.querySelector(".hero-logo img");
		if (heroLogo) {
			showImage(heroLogo, contentImageSrc(hero.logo_url), hero.logo_alt);
		}
		var heroCta = document.querySelector(".hero-cta");
		if (heroCta && hero.cta_label) {
			heroCta.innerHTML = escapeHtml(hero.cta_label) + ' <span aria-hidden="true">↗</span>';
		}
		applyHeroBanner(hero);

		var aboutSlides = (content.about && content.about.slides) || [];
		if (aboutSlides[0] && /February/i.test(String(aboutSlides[0].meta || ""))) {
			aboutSlides = [];
		}
		var aboutSection = document.getElementById("about");
		var aboutWrap = document.getElementById("aboutSlides");
		if (aboutSection) aboutSection.hidden = !aboutSlides.length;
		rebuildItems(aboutWrap, ".about-slide", aboutSlides.length, function (slide, index) {
			var item = aboutSlides[index] || {};
			slide.setAttribute("data-theme", ABOUT_THEMES[index % ABOUT_THEMES.length]);
			var num = slide.querySelector(".about-num");
			if (num) num.textContent = padNum(index + 1);
			setText(slide.querySelector("h2"), item.title);
			setText(slide.querySelector(".about-meta"), item.meta);
			var descEl = slide.querySelector(".about-desc");
			if (descEl && item.desc != null) {
				renderAboutDesc(descEl, item.desc);
			}
			setText(slide.querySelector(".about-visual-label"), item.label || item.title);
			var art = slide.querySelector(".about-visual-art");
			var artImg = art && art.querySelector("img");
			if (artImg) {
				var slideSrc = contentImageSrc(item.src);
				if (slideSrc) {
					showImage(artImg, slideSrc, item.alt);
					if (art) art.classList.add("has-photo");
				} else {
					showImage(artImg, "", "");
					if (art) art.classList.remove("has-photo");
				}
			}
			var cta = slide.querySelector(".about-cta");
			if (cta && item.cta) {
				revealTarget(cta).textContent = String(item.cta).replace(/\s*→\s*$/u, "").trim() || "Register Now";
				if (item.cta_href) cta.setAttribute("href", item.cta_href);
			}
			var maps = slide.querySelector(".about-maps");
			if (!maps && item.maps_url) {
				maps = document.createElement("a");
				maps.className = "about-maps";
				maps.target = "_blank";
				maps.rel = "noopener noreferrer";
				maps.textContent = "View on Google Maps";
				if (cta && cta.parentNode) cta.parentNode.insertBefore(maps, cta);
				else slide.querySelector(".about-copy-main") && slide.querySelector(".about-copy-main").appendChild(maps);
			}
			if (maps) {
				if (item.maps_url) {
					maps.href = item.maps_url;
					maps.hidden = false;
				} else {
					maps.removeAttribute("href");
					maps.hidden = true;
				}
			}
		});
		rebuildDots(document.getElementById("aboutDots"), aboutSlides.length);

		var venue = content.venue || {};
		setText(document.querySelector(".venue-eyebrow"), venue.eyebrow);
		var venueSlides = venue.slides || [];
		var venueSection = document.getElementById("venue");
		if (venueSection) venueSection.hidden = !venueSlides.length;
		var venueFrame = document.querySelector(".venue-wipe-frame");
		var venueBefore = venueFrame && (
			venueFrame.querySelector(".venue-scrim") ||
			venueFrame.querySelector(".venue-copy") ||
			document.getElementById("venueDots")
		);
		rebuildItems(venueFrame, ".venue-wipe-slide", venueSlides.length, function (figure, index) {
			var item = venueSlides[index] || {};
			var img = figure.querySelector("img");
			showImage(img, contentImageSrc(item.src), item.alt);
		}, venueBefore);
		rebuildDots(document.getElementById("venueDots"), venueSlides.length);
		var hotelTitle = (venueSlides[0] && venueSlides[0].title) || (isA360Landing() ? "ITC Grand Chola" : "Venue");
		var hotelLead = (venueSlides[0] && venueSlides[0].lead) || (isA360Landing()
			? "Action 360 Conference is hosted at ITC Grand Chola — a landmark setting for sessions, fellowship, and evenings together."
			: "Add venue details.");
		global.__a360VenueCopy = venueSlides.map(function (item) {
			return {
				title: (item && item.title) || hotelTitle,
				lead: (item && item.lead) || hotelLead,
			};
		});
		setText(document.getElementById("venueTitle"), hotelTitle);
		setText(document.getElementById("venueLead"), hotelLead);
		var maps = document.getElementById("venueMaps");
		if (maps) {
			if (isA360Landing()) {
				maps.href = venue.maps_url || "https://maps.app.goo.gl/3VsAEMbGWnXndu5C8";
				maps.hidden = false;
			} else if (venue.maps_url) {
				maps.href = venue.maps_url;
				maps.hidden = false;
			} else {
				maps.removeAttribute("href");
				maps.hidden = true;
			}
		}

		var reg = content.registration || {};
		setText(document.querySelector(".registration-details-eyebrow"), reg.eyebrow);
		setText(document.getElementById("registrationTitle"), reg.section_title);
		setText(
			document.querySelector(".ticket-card-date"),
			isA360Landing() ? marchDateCopy(reg.date_line, "7th · March · 2027") : (reg.date_line || "")
		);
		var ticketTitle = document.querySelector(".ticket-card h3");
		if (ticketTitle) {
			ticketTitle.innerHTML = "<strong>" + escapeHtml(
				isA360Landing()
					? conferenceTitleCopy(reg.ticket_title, "Action 360 Rotary International District 3234")
					: (reg.ticket_title || "Your event")
			) + "</strong>";
		}
		var defaultPoints = [
			"Main Conference — 7th March 2027",
			"Youth conference — 6th March 2027 (8:30 AM to 5:30 PM)",
			"Pre-conference — 6th March 2027 (6:00 PM to 10:00 PM)"
		];
		var points = Array.isArray(reg.points) ? reg.points : [];
		var hasYouth = points.some(function (p) { return /youth conference/i.test(String(p)); });
		var hasPre = points.some(function (p) { return /pre-?conference/i.test(String(p)); });
		if (isA360Landing() && (
			!points.length ||
			points.some(function (p) { return /december/i.test(String(p)); }) ||
			!hasYouth ||
			!hasPre
		)) {
			points = defaultPoints;
		}
		var pointsEl = document.querySelector(".ticket-card-points");
		if (pointsEl && points.length) {
			pointsEl.innerHTML = points.map(function (p) {
				return "<li>" + escapeHtml(p) + "</li>";
			}).join("");
		}
		setText(document.querySelector(".ticket-card-category"), reg.category);
		var priceLabelEl = document.querySelector('[data-price-row="conference"] [data-price-label], [data-price-row="conference"] > span:first-child');
		if (priceLabelEl) {
			setText(
				priceLabelEl,
				reg.price_label || (isA360Landing() ? "Main conference Price" : "Ticket price")
			);
		}
		function setPriceRow(key, value) {
			var el = document.querySelector('[data-price-row="' + key + '"] strong');
			if (el && value != null) el.innerHTML = gstPriceHtml(key, value);
		}
		reg.conference_price = conferencePriceValue(reg.conference_price);
		setPriceRow("conference", reg.conference_price);
		var registerBtn = document.querySelector(".ticket-register-btn");
		if (registerBtn) {
			var ctaText = String(
				reg.register_cta ||
				(content.header && content.header.cta_label) ||
				"Register Now"
			).trim() || "Register Now";
			registerBtn.textContent = ctaText;
		}
		var priceEl = document.querySelector(".ticket-price-total strong");
		if (priceEl && !document.querySelector("[data-price-row]")) {
			priceEl.innerHTML = gstPriceHtml("conference", reg.conference_price);
		}
		var note = isA360Landing()
			? "Youth conference and Pre-conference can be added for each attendee during registration."
			: (reg.price_note || "");
		setText(document.querySelector(".ticket-breakdown-note"), note);

		var footer = content.footer || {};
		var footerName = document.querySelector(".footer-brand-name");
		var footerCopy = document.querySelector(".footer-brand-copy");
		if (footerName) {
			setText(footerName, footer.title || (isA360Landing() ? "Rotary Office Address" : "Contact"));
		}
		if (footerCopy) {
			footerCopy.hidden = false;
			var footerAddress = footer.copy || "";
			if (isA360Landing()) {
				footerAddress = footer.copy ||
					"621, Sire Mansion, 2nd Floor,\nModel School Road, Thousand Lights,\nChennai - 600006, India";
				if (/R\.A\.\s*Puram|Old No\.\s*23|1st Cross Road/i.test(String(footer.copy || ""))) {
					footerAddress =
						"621, Sire Mansion, 2nd Floor,\nModel School Road, Thousand Lights,\nChennai - 600006, India";
				}
			}
			setText(footerCopy, footerAddress);
		}
		var giant = document.querySelector(".footer-giant");
		if (giant) {
			var wordmark = String((footer && footer.giant) || "").trim();
			if (!wordmark) {
				wordmark = isA360Landing()
					? "ACTION 360"
					: String(content.page_title || "").replace(/\s*\|.*$/, "").trim();
			}
			giant.textContent = wordmark;
			giant.hidden = !wordmark;
			giant.style.visibility = wordmark ? "visible" : "hidden";
			giant.classList.toggle("is-multiline", wordmark.length > 18);
		}
		var phoneLink = document.querySelector('.footer-menu a[href^="tel:"], .footer-contact-item[href^="tel:"]');
		if (phoneLink && footer.phone) {
			var digits = String(footer.phone).replace(/\D/g, "");
			phoneLink.setAttribute("href", "tel:+91" + digits);
			phoneLink.textContent = footer.phone;
		}
		var mailLink = document.querySelector('.footer-menu a[href^="mailto:"], .footer-contact-item[href^="mailto:"]');
		if (mailLink && footer.email) {
			mailLink.setAttribute("href", "mailto:" + footer.email);
			mailLink.textContent = footer.email;
		}

		rewriteSiteLinks();
		revealSiteLanding();
		return content;
	}

	function revealSiteLanding() {
		if (isA360Landing()) return;
		document.querySelectorAll("[data-jod-site-hide]").forEach(function (el) {
			el.parentNode && el.parentNode.removeChild(el);
		});
		document.documentElement.classList.remove("jod-site-landing");
	}

	function applyRegister(payload) {
		var content = payload && payload.content;
		if (!content) return null;
		var reg = content.registration || {};
		var brandLabel =
			reg.register_brand ||
			content.page_title ||
			(isA360Landing() ? "Action 360 Conference" : "Your event");
		setText(document.querySelector(".register-flow-brand"), brandLabel);
		setText(
			document.querySelector(".register-flow-meta"),
			isA360Landing() ? registerMetaCopy(reg.register_meta) : (reg.register_meta || "")
		);
		setText(
			document.querySelector(".register-flow-chip"),
			isA360Landing() ? locationCopy(reg.register_chip, "ITC Grand Chola") : (reg.register_chip || "")
		);
		try {
			var cleanTitle = String(brandLabel || "").replace(/\s*\|\s*.*$/, "").trim();
			if (cleanTitle) document.title = "Register | " + cleanTitle;
		} catch (_) {}
		document.querySelectorAll(".summary-card-title").forEach(function (el) {
			setText(el, brandLabel);
		});
		var backLink = document.querySelector(".register-flow-back, a.register-back-home, .register-top a[href]");
		if (backLink && !isA360Landing()) {
			backLink.setAttribute("href", "/" + (PUBLIC_SLUG || SLUG));
		}

		reg.conference_price = conferencePriceValue(reg.conference_price);
		var ticket = document.getElementById("conferenceTicket");
		if (ticket) ticket.dataset.price = String(reg.conference_price);
		setText(
			document.querySelector(".reg-ticket-date"),
			isA360Landing() ? marchDateCopy(reg.ticket_date, "7th March 2027") : (reg.ticket_date || "")
		);
		setText(
			document.querySelector(".reg-ticket-title"),
			isA360Landing() ? conferenceTitleCopy(reg.ticket_title, "Main Conference") : (reg.ticket_title || "Your event")
		);

		reg.youth_price = youthPriceValue(reg.youth_price);
		reg.pre_price = prePriceValue(reg.pre_price);
		reg.youth_label = isA360Landing() ? youthLabelCopy(reg.youth_label) : (reg.youth_label || "Add-on 1");
		reg.pre_label = isA360Landing() ? preLabelCopy(reg.pre_label) : (reg.pre_label || "Add-on 2");

		var categories = [];
		if (Array.isArray(reg.categories) && reg.categories.length) {
			reg.categories.forEach(function (item) {
				var row = item && typeof item === "object" ? item : { label: item };
				var label = String(row.label || "").trim();
				if (!label) return;
				var mode = String(row.club_mode || "text").toLowerCase();
				if (mode !== "dropdown" && mode !== "text" && mode !== "none") mode = "text";
				categories.push({
					id: String(row.id || label).trim(),
					label: label,
					club_mode: mode
				});
			});
		} else if (Array.isArray(reg.positions) && reg.positions.length) {
			reg.positions.forEach(function (label) {
				var text = String(label || "").trim();
				if (!text) return;
				var mode = "text";
				if (/^rotarian$/i.test(text)) mode = "dropdown";
				else if (/^(ann|guest)$/i.test(text)) mode = "none";
				categories.push({ id: text, label: text, club_mode: mode });
			});
		}

		var foodOptions = [];
		(Array.isArray(reg.food_options) ? reg.food_options : []).forEach(function (item) {
			var row = item && typeof item === "object" ? item : { label: item };
			var label = String(row.label || "").trim();
			if (!label) return;
			foodOptions.push({ id: String(row.id || label).trim(), label: label });
		});

		var addons = [];
		if (Array.isArray(reg.addons) && reg.addons.length) {
			reg.addons.forEach(function (item) {
				var row = item && typeof item === "object" ? item : {};
				var label = String(row.label || "").trim();
				if (!label) return;
				var ticketType = String(row.ticket_type || row.id || "addon").trim() || "addon";
				var price = Number(row.price);
				if (!Number.isFinite(price) || price < 0) price = 0;
				addons.push({
					id: String(row.id || ticketType).trim() || ticketType,
					label: label,
					price: price,
					ticket_type: ticketType
				});
			});
		} else {
			addons = [
				{ id: "youth", label: reg.youth_label, price: reg.youth_price, ticket_type: "youth" },
				{ id: "pre", label: reg.pre_label, price: reg.pre_price, ticket_type: "pre" }
			];
		}
		addons.forEach(function (addon) {
			if (addon.ticket_type === "youth") {
				reg.youth_label = addon.label;
				reg.youth_price = addon.price;
			} else if (addon.ticket_type === "pre") {
				reg.pre_label = addon.label;
				reg.pre_price = addon.price;
			}
		});

		var conferencePriceEl = document.getElementById("conferencePriceLabel");
		if (conferencePriceEl) conferencePriceEl.innerHTML = gstPriceHtml("conference", reg.conference_price);
		document.querySelectorAll('[data-addon="youth"]').forEach(function (youth) {
			youth.dataset.price = String(reg.youth_price);
			var youthTitle = youth.querySelector(".interest-card-title");
			if (youthTitle) youthTitle.innerHTML = escapeHtml(reg.youth_label) + " <em>*</em>";
			var youthPrice = youth.querySelector(".interest-card-price");
			if (youthPrice) youthPrice.innerHTML = gstPriceHtml("youth", reg.youth_price);
		});
		document.querySelectorAll('[data-addon="pre"]').forEach(function (pre) {
			pre.dataset.price = String(reg.pre_price);
			var preTitle = pre.querySelector(".interest-card-title");
			if (preTitle) preTitle.innerHTML = escapeHtml(reg.pre_label) + " <em>*</em>";
			var prePrice = pre.querySelector(".interest-card-price");
			if (prePrice) prePrice.innerHTML = gstPriceHtml("pre", reg.pre_price);
		});

		var help = document.getElementById("registerClubHelp");
		if (help && reg.help_phone) {
			help.innerHTML =
				"Cannot find your name? Choose <strong>Others</strong> under Club, or contact us at " +
				escapeHtml(reg.help_phone) +
				".";
		}

		var clubs = {};
		(reg.clubs || []).forEach(function (club) {
			if (!club || !club.name) return;
			clubs[club.name] = Array.isArray(club.members) ? club.members.slice() : [];
		});

		rewriteSiteLinks();
		return {
			clubs: clubs,
			positions: categories.length ? categories.map(function (c) { return c.label; }) : null,
			categories: categories,
			foodOptions: foodOptions,
			addons: addons,
			conferencePrice: reg.conference_price,
			youthPrice: reg.youth_price,
			prePrice: reg.pre_price,
			youthLabel: reg.youth_label,
			preLabel: reg.pre_label,
		};
	}

	global.JodAction360Landing = {
		slug: SLUG,
		publicSlug: PUBLIC_SLUG,
		isAction360: isA360Landing,
		apiOrigin: apiOrigin,
		mediaUrl: mediaUrl,
		fetchPublished: fetchPublished,
		applyConference: applyConference,
		applyRegister: applyRegister,
		revealSiteLanding: revealSiteLanding,
		GST_UNITS: GST_UNITS,
		gstSplit: gstSplit,
		gstSplitText: gstSplitText,
		gstTotalText: gstTotalText,
		gstPriceHtml: gstPriceHtml
	};
})(window);
