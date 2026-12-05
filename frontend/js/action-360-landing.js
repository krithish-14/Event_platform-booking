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
		return trimmed;
	}

	function revealTarget(el) {
		if (!el) return el;
		return el.querySelector(".about-reveal-inner") || el;
	}

	function wrapReveal(el) {
		if (!el || el.querySelector(".about-reveal-inner")) return;
		var inner = document.createElement("span");
		inner.className = "about-reveal-inner";
		while (el.firstChild) inner.appendChild(el.firstChild);
		el.appendChild(inner);
		el.classList.add("about-reveal");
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
		return value;
	}

	function marchDateCopy(value, fallback) {
		var text = String(value == null ? "" : value).trim();
		if (!text || /december/i.test(text)) return fallback;
		return text;
	}

	function conferenceTitleCopy(value, fallback) {
		var text = String(value == null ? "" : value).trim();
		if (!text || /^conference$/i.test(text) || /december/i.test(text)) return fallback;
		return text;
	}

	function heroEyebrowCopy(value, fallback) {
		var text = String(value == null ? "" : value).trim();
		if (!text || mentionsGoa(text) || /action\s*360/i.test(text)) return fallback;
		return text;
	}

	function hostedCopy(value) {
		var fallback = "A gathering of Rotary leaders and change-makers at ITC Hotel — hosted with JOD Events.";
		if (!value || mentionsGoa(value)) return fallback;
		if (!/ITC/i.test(value) && /hosted with JOD Events/i.test(value)) return fallback;
		return value;
	}

	function footerDetailsCopy(value) {
		var fallback = "Action 360 Conference\nRotary International District 3234\n6 & 7 March 2027\nITC Hotel";
		var text = String(value == null ? "" : value).trim();
		if (!text || mentionsGoa(text) || /hosted with JOD Events/i.test(text)) return fallback;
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
			if (!isBullet && /session|evening/i.test(trimmed) && trimmed.length < 40) {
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
		if (/Morning Session/i.test(raw) && /Afternoon Session/i.test(raw)) {
			el.classList.add("about-programme");
			revealTarget(el).innerHTML = programmeHtml(raw);
			return;
		}
		revealTarget(el).innerHTML = escapeHtml(raw).replace(/\n/g, "<br>");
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
			if (mode === "default") mode = "image";
			if (!src) src = "images/action-360/hero/banner.jpg";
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
		var pageTitle = locationCopy(content.page_title, "Action 360 Conference | ITC Hotel");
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
				revealTarget(cta).textContent = String(item.cta).replace(/\s*→\s*$/u, "").trim() || "Register now";
				if (item.cta_href) cta.setAttribute("href", item.cta_href);
			}
			wrapReveal(slide.querySelector(".about-num"));
			wrapReveal(slide.querySelector(".about-copy-main h2"));
			wrapReveal(slide.querySelector(".about-meta"));
			wrapReveal(slide.querySelector(".about-desc"));
			wrapReveal(slide.querySelector(".about-cta"));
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
		global.__a360VenueCopy = venueSlides.map(function (item, index) {
			var title = item.title || "";
			var lead = item.lead || "";
			if (index === 0) {
				if (mentionsGoa(title) || title === "Hotel Exterior") title = "ITC Hotel";
				if (mentionsGoa(lead) || /^A grand dusk/i.test(lead)) {
					lead = "Action 360 Conference is hosted at ITC Hotel — a landmark setting for sessions, fellowship, and evenings together.";
				}
			}
			return { title: title, lead: lead };
		});
		if (global.__a360VenueCopy[0]) {
			setText(document.getElementById("venueTitle"), global.__a360VenueCopy[0].title);
			setText(document.getElementById("venueLead"), global.__a360VenueCopy[0].lead);
		}

		var reg = content.registration || {};
		setText(document.querySelector(".registration-details-eyebrow"), reg.eyebrow);
		setText(document.getElementById("registrationTitle"), reg.section_title);
		setText(document.querySelector(".ticket-card-date"), marchDateCopy(reg.date_line, "6 & 7 · March · 2027"));
		var ticketTitle = document.querySelector(".ticket-card h3");
		if (ticketTitle) {
			ticketTitle.innerHTML = "<strong>" + escapeHtml(conferenceTitleCopy(reg.ticket_title, "Main Conference")) + "</strong>";
		}
		var defaultPoints = [
			"Youth Conference — 6th March 2027 morning · 9:00 AM – 5:00 PM",
			"Pre-conference — 6th March 2027 evening · 6:00 PM – 10:30 PM",
			"Main Conference — 7th March 2027"
		];
		var points = Array.isArray(reg.points) ? reg.points : [];
		if (!points.length || points.some(function (p) { return /december/i.test(String(p)); })) {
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
		setPriceRow("youth", reg.youth_price);
		setPriceRow("pre", reg.pre_price);
		var priceEl = document.querySelector(".ticket-price-total strong");
		if (priceEl && !document.querySelector("[data-price-row]")) {
			priceEl.textContent = moneyInr(reg.conference_price);
		}
		var note = reg.price_note || "";
		if (!/1,?999/.test(note) || !/1,?499/.test(note) || /december/i.test(note) || /4,?999/.test(note)) {
			note =
				"GST included. Main conference " + moneyInr(reg.conference_price) +
				" (7th March 2027). Youth conference " + moneyInr(reg.youth_price || 1999) +
				" (6th March 2027). Pre-conference " + moneyInr(reg.pre_price || 1499) +
				" (6th March 2027). Youth and Pre-conference can be added for each attendee during registration.";
		} else if (!/gst included/i.test(note)) {
			note = "GST included. " + note;
		}
		setText(document.querySelector(".ticket-breakdown-note"), note);

		var scheduleInner = document.querySelector("#schedule .section-stub-inner");
		if (scheduleInner && content.schedule) {
			scheduleInner.innerHTML =
				"<h2>" + escapeHtml(content.schedule.title || "Schedule") + "</h2>" +
				"<p>" + escapeHtml(content.schedule.body || "") + "</p>";
		}

		var galleryInner = document.querySelector("#gallery .section-stub-inner");
		if (galleryInner && content.gallery) {
			var images = Array.isArray(content.gallery.images) ? content.gallery.images : [];
			var heading = "<h2>" + escapeHtml(content.gallery.title || "Gallery") + "</h2>";
			if (images.length) {
				galleryInner.innerHTML =
					heading +
					'<div class="a360-gallery-grid">' +
					images.map(function (img) {
						return (
							'<figure><img src="' +
							escapeHtml(mediaUrl(img.url || img.src)) +
							'" alt="' +
							escapeHtml(img.alt || "") +
							'" loading="lazy" /></figure>'
						);
					}).join("") +
					"</div>";
			} else {
				galleryInner.innerHTML = heading + "<p>" + escapeHtml(content.gallery.body || "") + "</p>";
			}
		}

		var footer = content.footer || {};
		setText(document.querySelector(".footer-headline"), footer.title || "Leadership & Service");
		var footerCopy = document.querySelector(".footer-brand-copy");
		if (footerCopy) {
			footerCopy.innerHTML = escapeHtml(footerDetailsCopy(footer.copy)).replace(/\n/g, "<br>");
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
		setText(document.querySelector(".register-flow-meta"), locationCopy(reg.register_meta, "ITC Hotel · 6th – 7th March, 2027"));
		setText(document.querySelector(".register-flow-chip"), locationCopy(reg.register_chip, "ITC Hotel"));

		reg.conference_price = conferencePriceValue(reg.conference_price);
		var ticket = document.getElementById("conferenceTicket");
		if (ticket) ticket.dataset.price = String(reg.conference_price);
		setText(document.querySelector(".reg-ticket-date"), marchDateCopy(reg.ticket_date, "7th March 2027"));
		setText(document.querySelector(".reg-ticket-title"), conferenceTitleCopy(reg.ticket_title, "Main Conference"));

		document.querySelectorAll('[data-addon="youth"]').forEach(function (youth) {
			if (reg.youth_price != null) youth.dataset.price = String(reg.youth_price);
			var youthTitle = youth.querySelector(".interest-card-title");
			if (youthTitle) youthTitle.innerHTML = escapeHtml(reg.youth_label || "Youth conference — 6th March 2027") + " <em>*</em>";
			setText(youth.querySelector(".interest-card-price"), moneyInr2(reg.youth_price != null ? reg.youth_price : 1999));
		});
		document.querySelectorAll('[data-addon="pre"]').forEach(function (pre) {
			if (reg.pre_price != null) pre.dataset.price = String(reg.pre_price);
			var preTitle = pre.querySelector(".interest-card-title");
			if (preTitle) preTitle.innerHTML = escapeHtml(reg.pre_label || "Pre conference — 6th March 2027") + " <em>*</em>";
			setText(pre.querySelector(".interest-card-price"), moneyInr2(reg.pre_price != null ? reg.pre_price : 1499));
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
