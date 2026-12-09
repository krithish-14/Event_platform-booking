(function () {
	"use strict";

	const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

	const footerYear = document.getElementById("footerYear");
	if (footerYear) footerYear.textContent = String(new Date().getFullYear());

	const menuButton = document.getElementById("menuButton");
	const mainNav = document.getElementById("mainNav");
	if (menuButton && mainNav) {
		function closeMobileNav() {
			mainNav.classList.remove("mobile-open");
			menuButton.setAttribute("aria-expanded", "false");
			menuButton.setAttribute("aria-label", "Open navigation");
		}
		menuButton.addEventListener("click", (event) => {
			event.stopPropagation();
			const isOpen = mainNav.classList.toggle("mobile-open");
			menuButton.setAttribute("aria-expanded", String(isOpen));
			menuButton.setAttribute("aria-label", isOpen ? "Close navigation" : "Open navigation");
		});
		mainNav.querySelectorAll("a").forEach((link) =>
			link.addEventListener("click", closeMobileNav)
		);
		document.addEventListener("click", (event) => {
			if (!mainNav.classList.contains("mobile-open")) return;
			if (mainNav.contains(event.target) || menuButton.contains(event.target)) return;
			closeMobileNav();
		});
	}

	const legalOverlay = document.getElementById("legalOverlay");
	function closeLegal() {
		if (!legalOverlay || !legalOverlay.classList.contains("is-open")) return;
		legalOverlay.classList.remove("is-open");
		legalOverlay.setAttribute("aria-hidden", "true");
		document.body.classList.remove("legal-open");
		legalOverlay.querySelectorAll(".legal-card").forEach((card) => {
			card.hidden = true;
		});
	}
	function openLegal(kind) {
		if (!legalOverlay) return;
		if (menuButton && mainNav) {
			mainNav.classList.remove("mobile-open");
			menuButton.setAttribute("aria-expanded", "false");
			menuButton.setAttribute("aria-label", "Open navigation");
		}
		legalOverlay.querySelectorAll(".legal-card").forEach((card) => {
			card.hidden = card.getAttribute("data-legal") !== kind;
		});
		legalOverlay.classList.add("is-open");
		legalOverlay.setAttribute("aria-hidden", "false");
		document.body.classList.add("legal-open");
		const card = legalOverlay.querySelector('.legal-card[data-legal="' + kind + '"]');
		const closeBtn = card ? card.querySelector(".legal-close") : null;
		if (closeBtn) closeBtn.focus();
	}
	document.querySelectorAll("[data-legal-open]").forEach((el) => {
		el.addEventListener("click", (event) => {
			event.preventDefault();
			openLegal(el.getAttribute("data-legal-open"));
		});
	});
	if (legalOverlay) {
		legalOverlay.addEventListener("click", (event) => {
			if (event.target === legalOverlay) closeLegal();
		});
		legalOverlay.querySelectorAll("[data-legal-close]").forEach((btn) => {
			btn.addEventListener("click", closeLegal);
		});
	}
	document.addEventListener("keydown", (event) => {
		if (event.key === "Escape") closeLegal();
	});

	/* -------- Sticky header scroll state -------- */
	const siteHeader = document.getElementById("siteHeader");
	function syncHeaderShadow() {
		if (!siteHeader) return;
		siteHeader.classList.toggle("is-scrolled", window.scrollY > 12);
	}
	function syncHeaderOffsetVar() {
		if (!siteHeader) return;
		const h = Math.max(56, Math.round(siteHeader.getBoundingClientRect().height));
		document.documentElement.style.setProperty("--header-h", h + "px");
	}
	syncHeaderShadow();
	syncHeaderOffsetVar();
	window.addEventListener("scroll", syncHeaderShadow, { passive: true });
	window.addEventListener("resize", syncHeaderOffsetVar);
	if (window.ResizeObserver && siteHeader) {
		new ResizeObserver(syncHeaderOffsetVar).observe(siteHeader);
	}

	/* -------- Nav active underline follows the visible section -------- */
	if (mainNav) {
		const navLinks = Array.from(mainNav.querySelectorAll('a[href^="#"]'));
		const sectionItems = navLinks.map((link) => {
			const id = (link.getAttribute("href") || "").replace("#", "");
			const el = id ? document.getElementById(id) : null;
			return el ? { id, el, link } : null;
		}).filter(Boolean);

		function headerOffset() {
			return (siteHeader && siteHeader.offsetHeight) || 118;
		}

		function setActiveNav(id) {
			if (!id) return;
			navLinks.forEach((link) => {
				const on = (link.getAttribute("href") || "") === "#" + id;
				link.classList.toggle("active", on);
				if (on) link.setAttribute("aria-current", "page");
				else link.removeAttribute("aria-current");
			});
		}

		let navLockUntil = 0;
		function syncActiveNav() {
			if (!sectionItems.length || Date.now() < navLockUntil) return;
			const probe = headerOffset() + 10;
			let current = sectionItems[0].id;
			sectionItems.forEach((item) => {
				if (item.el.getBoundingClientRect().top <= probe) current = item.id;
			});
			setActiveNav(current);
		}

		let navTick = false;
		function onNavScroll() {
			if (navTick) return;
			navTick = true;
			requestAnimationFrame(() => {
				navTick = false;
				syncActiveNav();
			});
		}

		navLinks.forEach((link) => {
			link.addEventListener("click", () => {
				const id = (link.getAttribute("href") || "").replace("#", "");
				if (!id) return;
				setActiveNav(id);
				navLockUntil = Date.now() + 900;
			});
		});

		const hashId = (window.location.hash || "").replace("#", "");
		if (hashId && sectionItems.some((item) => item.id === hashId)) setActiveNav(hashId);
		syncActiveNav();
		window.addEventListener("scroll", onNavScroll, { passive: true });
		window.addEventListener("resize", onNavScroll, { passive: true });
		window.addEventListener("hashchange", syncActiveNav);
	}

	/* -------- Hero cinematic load + parallax -------- */
	const hero = document.getElementById("home");
	if (hero && !hero.classList.contains("hero-banner")) {
		requestAnimationFrame(() => hero.classList.add("is-ready"));

		const parallaxNodes = Array.from(hero.querySelectorAll("[data-parallax]"));
		let ticking = false;

		function applyParallax() {
			ticking = false;
			if (reduceMotion || !parallaxNodes.length) return;
			const rect = hero.getBoundingClientRect();
			const viewH = window.innerHeight || 1;
			const progress = Math.min(Math.max(-rect.top / Math.max(rect.height, 1), 0), 1.2);
			const fade = Math.max(0, 1 - progress * 1.15);

			parallaxNodes.forEach((node) => {
				const factor = Number(node.dataset.parallax) || 0.1;
				const y = progress * factor * viewH * 0.55;
				const isRight = node.classList.contains("stair-arch-right");
				const isCenter = node.classList.contains("hero-center");
				if (isRight) {
					node.style.transform = `scaleX(-1) translate3d(0, ${y}px, 0)`;
				} else if (isCenter) {
					if (window.matchMedia("(max-width: 640px)").matches) {
						node.style.transform = "";
						node.style.opacity = String(Math.max(fade, 0.15));
					} else {
						node.style.transform = `translate(-50%, calc(-50% + ${y * 0.35}px))`;
						node.style.opacity = String(Math.max(fade, 0.15));
					}
				} else {
					node.style.transform = `translate3d(0, ${y}px, 0)`;
				}
			});
		}

		function onScrollParallax() {
			if (ticking) return;
			ticking = true;
			requestAnimationFrame(applyParallax);
		}

		if (!reduceMotion) {
			window.setTimeout(() => {
				applyParallax();
				window.addEventListener("scroll", onScrollParallax, { passive: true });
				window.addEventListener("resize", onScrollParallax, { passive: true });
			}, 1600);
		}
	}

	/* -------- About full-bleed card slideshow (Rotary Institute panel wipe) -------- */
	const about = document.getElementById("about");
	const slidesWrap = document.getElementById("aboutSlides");
	const dotsWrap = document.getElementById("aboutDots");
	const nextBtn = document.getElementById("aboutNext");

	if (about && slidesWrap) {
		function slideEls() {
			return Array.from(slidesWrap.querySelectorAll(".about-slide"));
		}
		function dotEls() {
			return dotsWrap ? Array.from(dotsWrap.querySelectorAll(".about-dot")) : [];
		}
		function totalCount() {
			return Math.max(slideEls().length, 1);
		}
		const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const venue = document.getElementById("venue");
		const home = document.getElementById("home");
		const STEP_LOCK_MS = reduceMotion ? 80 : 1400;
		const scrollBehavior = reduceMotion ? "auto" : "smooth";

		let active = 0;
		let locked = false;

		function extraScroll() {
			return Math.max(about.offsetHeight - window.innerHeight, 1);
		}

		function unitScroll() {
			return extraScroll() / totalCount();
		}

		function docTop() {
			return window.scrollY + about.getBoundingClientRect().top;
		}

		function scrolledThrough() {
			return Math.min(Math.max(window.scrollY - docTop(), 0), extraScroll());
		}

		function isPinned() {
			if (about.hidden) return false;
			const rect = about.getBoundingClientRect();
			const vh = window.innerHeight || 1;
			return rect.top <= 12 && rect.bottom >= vh - 4;
		}

		function topForSlide(index) {
			const target = Math.max(0, Math.min(totalCount() - 1, index));
			return docTop() + unitScroll() * (target + 0.12);
		}

		function paint(next) {
			const total = totalCount();
			const target = Math.max(0, Math.min(total - 1, next));
			slideEls().forEach((slide, index) => {
				slide.classList.toggle("is-active", index === target);
				slide.classList.toggle("is-past", index < target);
			});
			active = target;
			about.dataset.active = String(active);

			dotEls().forEach((dot, index) => {
				const on = index === active;
				dot.classList.toggle("is-active", on);
				dot.setAttribute("aria-selected", on ? "true" : "false");
			});
		}

		function syncFromScroll() {
			if (locked) return;
			if (about.hidden) return;
			const rect = about.getBoundingClientRect();
			if (rect.bottom <= 0 || rect.top >= window.innerHeight) return;
			const total = totalCount();
			const progress = scrolledThrough() / extraScroll();
			const index = Math.min(total - 1, Math.max(0, Math.floor(progress * total + 0.001)));
			paint(index);
		}

		function lockFor(ms) {
			locked = true;
			window.setTimeout(() => {
				locked = false;
				syncFromScroll();
			}, ms);
		}

		function goToSlide(index) {
			const target = Math.max(0, Math.min(totalCount() - 1, index));
			paint(target);
			lockFor(STEP_LOCK_MS);
			window.scrollTo({ top: topForSlide(target), behavior: scrollBehavior });
		}

		function leaveDown() {
			lockFor(STEP_LOCK_MS);
			if (venue) venue.scrollIntoView({ behavior: scrollBehavior, block: "start" });
			else window.scrollTo({ top: docTop() + about.offsetHeight, behavior: scrollBehavior });
		}

		function leaveUp() {
			lockFor(STEP_LOCK_MS);
			if (home) home.scrollIntoView({ behavior: scrollBehavior, block: "start" });
			else window.scrollTo({ top: Math.max(docTop() - window.innerHeight, 0), behavior: scrollBehavior });
		}

		function step(direction) {
			if (direction > 0) {
				if (active >= totalCount() - 1) leaveDown();
				else goToSlide(active + 1);
				return;
			}
			if (active <= 0) leaveUp();
			else goToSlide(active - 1);
		}

		function onWheel(event) {
			if (event.ctrlKey || event.defaultPrevented) return;
			if (!isPinned()) return;
			if (Math.abs(event.deltaY) < 8) return;
			event.preventDefault();
			if (locked) return;
			step(event.deltaY > 0 ? 1 : -1);
		}

		let touchStartY = 0;
		function onTouchStart(event) {
			if (!event.touches || !event.touches.length) return;
			touchStartY = event.touches[0].clientY;
		}
		function onTouchMove(event) {
			if (!isPinned() || !event.touches || !event.touches.length) return;
			const dy = touchStartY - event.touches[0].clientY;
			if (Math.abs(dy) < 36) return;
			event.preventDefault();
			if (locked) return;
			touchStartY = event.touches[0].clientY;
			step(dy > 0 ? 1 : -1);
		}

		function onKey(event) {
			if (!isPinned()) return;
			if (["ArrowDown", "PageDown", " ", "ArrowRight"].includes(event.key)) {
				event.preventDefault();
				if (!locked) step(1);
			} else if (["ArrowUp", "PageUp", "ArrowLeft"].includes(event.key)) {
				event.preventDefault();
				if (!locked) step(-1);
			}
		}

		if (dotsWrap && !dotsWrap.dataset.jodBound) {
			dotsWrap.dataset.jodBound = "1";
			dotsWrap.addEventListener("click", (event) => {
				const dot = event.target.closest(".about-dot");
				if (!dot) return;
				goToSlide(Number(dot.dataset.index));
			});
		}

		if (nextBtn) {
			nextBtn.addEventListener("click", () => step(1));
		}

		window.addEventListener("wheel", onWheel, { passive: false });
		about.addEventListener("touchstart", onTouchStart, { passive: true });
		about.addEventListener("touchmove", onTouchMove, { passive: false });
		window.addEventListener("keydown", onKey);

		let ticking = false;
		window.addEventListener(
			"scroll",
			() => {
				if (ticking) return;
				ticking = true;
				window.requestAnimationFrame(() => {
					syncFromScroll();
					ticking = false;
				});
			},
			{ passive: true }
		);

		syncFromScroll();
	}

	/* -------- Venue full-bleed wipe + running copy -------- */
	function initVenueSlideshow() {
	const venueWipe = document.getElementById("venueWipe");
	const venueDotsWrap = document.getElementById("venueDots");
	const venueCopy = document.getElementById("venueCopy");
	const venueTicker = document.getElementById("venueTicker");
	const venueTitle = document.getElementById("venueTitle");
	const venueLead = document.getElementById("venueLead");

	if (venueWipe && venueDotsWrap && venueCopy && venueTitle && venueLead) {
		if (venueWipe._jodVenueTimer) {
			window.clearInterval(venueWipe._jodVenueTimer);
			venueWipe._jodVenueTimer = null;
		}
		function getSlides() {
			return Array.from(venueWipe.querySelectorAll(".venue-wipe-slide"));
		}
		function getDots() {
			return Array.from(venueDotsWrap.querySelectorAll(".venue-wipe-dot"));
		}
		const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const WIPE_MS = 900;
		const HOLD_MS = 4200;
		const HOTEL_TITLE = "ITC Grand Chola";
		const HOTEL_LEAD = "Action 360 Conference is hosted at ITC Grand Chola — a landmark setting for sessions, fellowship, and evenings together.";
		const fallbackCopy = [
			{
				title: HOTEL_TITLE,
				lead: HOTEL_LEAD
			},
			{
				title: "Arrival Drive",
				lead: "First impressions at the porte-cochère — warm light, open welcome, and Rotary hospitality."
			},
			{
				title: "Courtyard & Pools",
				lead: "Evening gatherings by the illuminated pools — space to connect between sessions."
			},
			{
				title: "Grand Lobby",
				lead: "The sculptural staircase welcome — a landmark interior for arrivals and fellowship."
			}
		];
		const COPY = (window.__a360VenueCopy && window.__a360VenueCopy.length)
			? window.__a360VenueCopy
			: fallbackCopy;

		let active = 0;
		let busy = false;
		let timer = null;

		function paintDots() {
			getDots().forEach((dot, index) => {
				const on = index === active;
				dot.classList.toggle("is-active", on);
				dot.setAttribute("aria-selected", on ? "true" : "false");
			});
		}

		function setTicker(item) {
			if (!venueTicker) return;
			const bits = [item.title, item.lead, item.title, item.lead];
			venueTicker.innerHTML = bits
				.map((text, i) =>
					i % 2 === 1
						? `<span aria-hidden="true">·</span><span>${text}</span>`
						: `<span>${text}</span>`
				)
				.join("") + bits.map((text, i) =>
					i % 2 === 1
						? `<span aria-hidden="true">·</span><span>${text}</span>`
						: `<span>${text}</span>`
				).join("");
		}

		function setCopy(index, animate) {
			const list = (window.__a360VenueCopy && window.__a360VenueCopy.length)
				? window.__a360VenueCopy
				: fallbackCopy;
			const item = list[index] || list[0] || {
				title: HOTEL_TITLE,
				lead: HOTEL_LEAD
			};
			const apply = () => {
				venueTitle.textContent = item.title;
				venueLead.textContent = item.lead;
				venueCopy.classList.remove("is-out");
				venueCopy.classList.add("is-in");
			};

			if (!animate || reduceMotion) {
				venueCopy.classList.remove("is-out", "is-in");
				apply();
				return;
			}

			venueCopy.classList.remove("is-in");
			venueCopy.classList.add("is-out");
			window.setTimeout(() => {
				venueCopy.classList.remove("is-out");
				apply();
			}, 280);
		}

		function goTo(next) {
			const slides = getSlides();
			const total = slides.length;
			if (!total) return;
			const target = ((next % total) + total) % total;
			if (target === active || busy) return;
			const current = slides[active];
			const incoming = slides[target];
			if (!current || !incoming) return;
			busy = true;

			if (reduceMotion) {
				current.classList.remove("is-active", "is-leaving");
				incoming.classList.add("is-active");
				active = target;
				setCopy(target, false);
				paintDots();
				busy = false;
				return;
			}

			incoming.classList.remove("is-leaving");
			incoming.classList.add("is-active");
			current.classList.remove("is-active");
			current.classList.add("is-leaving");

			window.setTimeout(() => {
				current.classList.remove("is-leaving");
				active = target;
				setCopy(target, true);
				paintDots();
				busy = false;
			}, WIPE_MS);
		}

		function nextSlide() {
			goTo(active + 1);
		}

		function startTimer() {
			stopTimer();
			if (getSlides().length < 2) return;
			timer = window.setInterval(nextSlide, HOLD_MS);
			venueWipe._jodVenueTimer = timer;
		}

		function stopTimer() {
			if (venueWipe._jodVenueTimer) {
				window.clearInterval(venueWipe._jodVenueTimer);
				venueWipe._jodVenueTimer = null;
			}
			if (timer) {
				window.clearInterval(timer);
				timer = null;
			}
		}

		const frame = venueWipe.querySelector(".venue-wipe-frame");

		if (venueDotsWrap && !venueDotsWrap.dataset.jodBound) {
			venueDotsWrap.dataset.jodBound = "1";
			venueDotsWrap.addEventListener("click", (event) => {
				const dot = event.target.closest(".venue-wipe-dot");
				if (!dot) return;
				event.stopPropagation();
				stopTimer();
				goTo(Number(dot.dataset.index));
				startTimer();
			});
		}

		if (!venueWipe.dataset.jodVenueBound) {
			venueWipe.dataset.jodVenueBound = "1";
			if (frame) {
				frame.addEventListener("click", (event) => {
					if (event.target.closest(".venue-wipe-dot, .venue-maps")) return;
					stopTimer();
					nextSlide();
					startTimer();
				});
				frame.setAttribute("role", "button");
				frame.setAttribute("tabindex", "0");
				frame.setAttribute("aria-label", "Next venue image");
				frame.addEventListener("keydown", (event) => {
					if (event.key === "Enter" || event.key === " ") {
						event.preventDefault();
						stopTimer();
						nextSlide();
						startTimer();
					}
				});
			}
			venueWipe.addEventListener("mouseenter", stopTimer);
			venueWipe.addEventListener("mouseleave", startTimer);
			const mapsBtn = document.getElementById("venueMaps");
			if (mapsBtn) {
				mapsBtn.addEventListener("click", (event) => event.stopPropagation());
			}
		}

		active = 0;
		setCopy(0, false);
		paintDots();
		startTimer();
	}
	}

	function isPreviewFrame() {
		try {
			return new URLSearchParams(window.location.search).get("jodPreview") === "1";
		} catch (_) {
			return false;
		}
	}

	function showUnpublishedNotice() {
		if (document.getElementById("jodSiteUnpublished")) return;
		var el = document.createElement("div");
		el.id = "jodSiteUnpublished";
		el.setAttribute("role", "status");
		el.style.cssText =
			"position:relative;z-index:80;margin:2rem auto;max-width:40rem;padding:1.5rem 1.25rem;" +
			"background:#fff;border:1px solid #e2e8f0;border-radius:16px;text-align:center;" +
			"font-family:system-ui,sans-serif;color:#0f172a";
		el.innerHTML = "<p style=\"margin:0;font-weight:700\">This website is not published yet.</p>";
		document.body.insertBefore(el, document.body.firstChild);
	}

	var venueBooted = false;
	function applyPreviewContent(content) {
		if (!window.JodAction360Landing) return;
		window.JodAction360Landing.applyConference({ content: content });
		initVenueSlideshow();
		venueBooted = true;
	}

	function bootLanding() {
		if (isPreviewFrame()) {
			document.documentElement.classList.add("a360-preview-frame");
			document.body.classList.add("a360-preview-frame");
			window.addEventListener("message", function (event) {
				if (event.origin !== window.location.origin) return;
				var data = event.data;
				if (!data || data.type !== "jod-a360-preview" || !data.content) return;
				try { applyPreviewContent(data.content); } catch (_) {}
			});
			if (window.parent && window.parent !== window) {
				window.parent.postMessage({ type: "jod-a360-preview-ready" }, window.location.origin);
			}
			return;
		}
		if (!window.JodAction360Landing || typeof window.JodAction360Landing.fetchPublished !== "function") {
			initVenueSlideshow();
			return;
		}
		window.JodAction360Landing.fetchPublished().then(function (data) {
			try { window.JodAction360Landing.applyConference(data); } catch (_) {}
			if (!data && window.JodAction360Landing && !window.JodAction360Landing.isAction360()) {
				showUnpublishedNotice();
			}
			initVenueSlideshow();
		}).catch(function () {
			if (window.JodAction360Landing && !window.JodAction360Landing.isAction360()) {
				showUnpublishedNotice();
			}
			initVenueSlideshow();
		});
	}

	bootLanding();

})();





