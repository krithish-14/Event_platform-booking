(function (global) {
	"use strict";

	var SLUG = "action-360";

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
		if (/images\/action-360\/about\/slide-[1-4]\.(png|jpg)/i.test(trimmed) && trimmed.indexOf("?") === -1) {
			return trimmed.replace(/\.png$/i, ".jpg") + "?v=98";
		}
		return trimmed;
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
		var raw = String(text == null ? "" : text);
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
		if (!Number.isFinite(n) || n <= 0 || n === 4999) return 1;
		return n;
	}

	function youthPriceValue(value) {
		var n = Number(value);
		if (!Number.isFinite(n) || n <= 0 || n === 1999) return 3;
		return n;
	}

	function prePriceValue(value) {
		var n = Number(value);
		if (!Number.isFinite(n) || n <= 0 || n === 1499) return 2;
		return n;
	}

	function moneyInr2(n) {
		var num = Number(n) || 0;
		return "₹" + num.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
	}

	function fetchPublished() {
		var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
		var timer = controller ? setTimeout(function () { controller.abort(); }, 2500) : null;
		return fetch(apiOrigin() + "/api/landing/" + SLUG, {
			credentials: "omit",
			cache: "no-store",
			signal: controller ? controller.signal : undefined,
		}).then(function (res) {
			if (!res.ok) return null;
			return res.json();
		}).catch(function () {
			return null;
		}).then(function (data) {
			if (timer) clearTimeout(timer);
			return data;
		});
	}

	function applyHeroBanner(hero) {
		var section = document.getElementById("home");
		if (!section || !hero) return;
		var mode = String(hero.banner_mode || "default").toLowerCase();
		if (["default", "image", "video", "color"].indexOf(mode) === -1) mode = "default";
		var src = mediaUrl(hero.banner_url || "");
		if (section.classList.contains("hero-banner")) {
			mode = "image";
			src = "images/action-360/hero/banner.jpg?v=88";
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
		var pageTitle = locationCopy(content.page_title, "Action 360 Conference | ITC Grand Chola");
		document.title = pageTitle;
		setMeta("property", "og:title", pageTitle);
		setMeta("name", "twitter:title", pageTitle);

		var logos = (content.header && content.header.logos) || [];
		document.querySelectorAll(".brand-logos img").forEach(function (img, index) {
			var logo = logos[index];
			if (!logo) return;
			if (logo.src) img.src = mediaUrl(logo.src);
			if (logo.alt) img.alt = logo.alt;
		});
		var headerCta = document.querySelector(".header-cta");
		if (headerCta && content.header && content.header.cta_label) {
			headerCta.innerHTML = escapeHtml(content.header.cta_label) + ' <span aria-hidden="true">↗</span>';
		}

		var hero = content.hero || {};
		setText(document.querySelector(".hero-eyebrow"), heroEyebrowCopy(hero.eyebrow, "Rotary"));
		setText(document.querySelector(".hero-lead"), hero.lead);
		var heroLogo = document.querySelector(".hero-logo img");
		if (heroLogo && hero.logo_url) {
			heroLogo.src = mediaUrl(hero.logo_url);
			if (hero.logo_alt) heroLogo.alt = hero.logo_alt;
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
		document.querySelectorAll(".about-slide").forEach(function (slide, index) {
			var item = aboutSlides[index];
			if (!item) return;
			setText(slide.querySelector("h2"), item.title);
			setText(slide.querySelector(".about-meta"), item.meta);
			var descEl = slide.querySelector(".about-desc");
			if (descEl && item.desc != null) {
				renderAboutDesc(descEl, item.desc);
			}
			setText(slide.querySelector(".about-visual-label"), item.label || item.title);
			var art = slide.querySelector(".about-visual-art");
			var artImg = art && art.querySelector("img");
			if (artImg && item.src) {
				artImg.src = mediaUrl(item.src);
				if (item.alt) artImg.alt = item.alt;
				if (art) art.classList.add("has-photo");
			}
			var cta = slide.querySelector(".about-cta");
			if (cta && item.cta) {
				revealTarget(cta).textContent = String(item.cta).replace(/\s*→\s*$/u, "").trim() || "Register Now";
				if (item.cta_href) cta.setAttribute("href", item.cta_href);
			}
			var maps = slide.querySelector(".about-maps");
			if (maps) {
				if (item.maps_url) {
					maps.href = item.maps_url;
					maps.hidden = false;
				} else if (!(maps.getAttribute("href") || "").trim()) {
					maps.hidden = true;
				}
			}
		});

		var venue = content.venue || {};
		setText(document.querySelector(".venue-eyebrow"), venue.eyebrow);
		var venueSlides = venue.slides || [];
		document.querySelectorAll(".venue-wipe-slide img").forEach(function (img, index) {
			var item = venueSlides[index];
			if (!item) return;
			if (item.src) img.src = mediaUrl(item.src);
			if (item.alt) img.alt = item.alt;
		});
		var hotelTitle = "ITC Grand Chola";
		var hotelLead = "Action 360 Conference is hosted at ITC Grand Chola — a landmark setting for sessions, fellowship, and evenings together.";
		global.__a360VenueCopy = venueSlides.map(function () {
			return { title: hotelTitle, lead: hotelLead };
		});
		setText(document.getElementById("venueTitle"), hotelTitle);
		setText(document.getElementById("venueLead"), hotelLead);
		var maps = document.getElementById("venueMaps");
		if (maps) {
			maps.href = venue.maps_url || "https://maps.app.goo.gl/3VsAEMbGWnXndu5C8";
		}

		var reg = content.registration || {};
		setText(document.querySelector(".registration-details-eyebrow"), reg.eyebrow);
		setText(document.getElementById("registrationTitle"), reg.section_title);
		setText(document.querySelector(".ticket-card-date"), marchDateCopy(reg.date_line, "7th · March · 2027"));
		var ticketTitle = document.querySelector(".ticket-card h3");
		if (ticketTitle) {
			ticketTitle.innerHTML = "<strong>" + escapeHtml(conferenceTitleCopy(reg.ticket_title, "Action 360 Rotary International District 3234")) + "</strong>";
		}
		var defaultPoints = ["Main Conference — 7th March 2027"];
		var points = Array.isArray(reg.points) ? reg.points : [];
		if (
			!points.length ||
			points.some(function (p) {
				return /december|youth conference|pre-?conference/i.test(String(p));
			})
		) {
			points = defaultPoints;
		}
		var pointsEl = document.querySelector(".ticket-card-points");
		if (pointsEl && points.length) {
			pointsEl.innerHTML = points.map(function (p) {
				return "<li>" + escapeHtml(p) + "</li>";
			}).join("");
		}
		setText(document.querySelector(".ticket-card-category"), reg.category);
		function setPriceRow(key, value) {
			var el = document.querySelector('[data-price-row="' + key + '"] strong');
			if (el && value != null) el.textContent = moneyInr(value);
		}
		reg.conference_price = conferencePriceValue(reg.conference_price);
		setPriceRow("conference", reg.conference_price);
		var youthRow = document.querySelector('[data-price-row="youth"]');
		var preRow = document.querySelector('[data-price-row="pre"]');
		if (youthRow) youthRow.remove();
		if (preRow) preRow.remove();
		var priceEl = document.querySelector(".ticket-price-total strong");
		if (priceEl && !document.querySelector("[data-price-row]")) {
			priceEl.textContent = moneyInr(reg.conference_price);
		}
		var note =
			"GST included. Youth conference and Pre-conference can be added for each attendee during registration.";
		setText(document.querySelector(".ticket-breakdown-note"), note);

		var footer = content.footer || {};
		var footerName = document.querySelector(".footer-brand-name");
		var footerCopy = document.querySelector(".footer-brand-copy");
		if (footerName) {
			setText(footerName, footer.title || "Rotary Office Address");
		}
		if (footerCopy) {
			footerCopy.hidden = false;
			var footerAddress =
				footer.copy ||
				"621, Sire Mansion, 2nd Floor,\nModel School Road, Thousand Lights,\nChennai - 600006, India";
			if (/R\.A\.\s*Puram|Old No\.\s*23|1st Cross Road/i.test(String(footer.copy || ""))) {
				footerAddress =
					"621, Sire Mansion, 2nd Floor,\nModel School Road, Thousand Lights,\nChennai - 600006, India";
			}
			setText(footerCopy, footerAddress);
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

		return content;
	}

	function applyRegister(payload) {
		var content = payload && payload.content;
		if (!content) return null;
		var reg = content.registration || {};
		setText(document.querySelector(".register-flow-brand"), reg.register_brand);
		setText(document.querySelector(".register-flow-meta"), registerMetaCopy(reg.register_meta));
		setText(document.querySelector(".register-flow-chip"), locationCopy(reg.register_chip, "ITC Grand Chola"));

		reg.conference_price = conferencePriceValue(reg.conference_price);
		var ticket = document.getElementById("conferenceTicket");
		if (ticket) ticket.dataset.price = String(reg.conference_price);
		setText(document.querySelector(".reg-ticket-date"), marchDateCopy(reg.ticket_date, "7th March 2027"));
		setText(document.querySelector(".reg-ticket-title"), conferenceTitleCopy(reg.ticket_title, "Main Conference"));

		reg.youth_price = youthPriceValue(reg.youth_price);
		reg.pre_price = prePriceValue(reg.pre_price);
		document.querySelectorAll('[data-addon="youth"]').forEach(function (youth) {
			youth.dataset.price = String(reg.youth_price);
			var youthTitle = youth.querySelector(".interest-card-title");
			if (youthTitle) youthTitle.innerHTML = escapeHtml(reg.youth_label || "Youth conference — 6th March 2027") + " <em>*</em>";
			setText(youth.querySelector(".interest-card-price"), moneyInr2(reg.youth_price));
		});
		document.querySelectorAll('[data-addon="pre"]').forEach(function (pre) {
			pre.dataset.price = String(reg.pre_price);
			var preTitle = pre.querySelector(".interest-card-title");
			if (preTitle) preTitle.innerHTML = escapeHtml(reg.pre_label || "Pre conference — 6th March 2027") + " <em>*</em>";
			setText(pre.querySelector(".interest-card-price"), moneyInr2(reg.pre_price));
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

		return {
			clubs: clubs,
			positions: Array.isArray(reg.positions) && reg.positions.length ? reg.positions.slice() : null,
			conferencePrice: reg.conference_price,
			youthPrice: reg.youth_price,
			prePrice: reg.pre_price,
			youthLabel: reg.youth_label,
			preLabel: reg.pre_label,
		};
	}

	global.JodAction360Landing = {
		slug: SLUG,
		apiOrigin: apiOrigin,
		mediaUrl: mediaUrl,
		fetchPublished: fetchPublished,
		applyConference: applyConference,
		applyRegister: applyRegister,
	};
})(window);
