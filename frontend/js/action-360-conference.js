(function () {
	"use strict";

	const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

	const footerYear = document.getElementById("footerYear");
	if (footerYear) footerYear.textContent = String(new Date().getFullYear());

	const menuButton = document.getElementById("menuButton");
	const mainNav = document.getElementById("mainNav");
	if (menuButton && mainNav) {
		menuButton.addEventListener("click", () => {
			const isOpen = mainNav.classList.toggle("mobile-open");
			menuButton.setAttribute("aria-expanded", String(isOpen));
			menuButton.setAttribute("aria-label", isOpen ? "Close navigation" : "Open navigation");
		});
		mainNav.querySelectorAll("a").forEach((link) =>
			link.addEventListener("click", () => {
				mainNav.classList.remove("mobile-open");
				menuButton.setAttribute("aria-expanded", "false");
			})
		);
	}

	/* -------- Sticky header scroll state -------- */
	const siteHeader = document.getElementById("siteHeader");
	function syncHeaderShadow() {
		if (!siteHeader) return;
		siteHeader.classList.toggle("is-scrolled", window.scrollY > 12);
	}
	syncHeaderShadow();
	window.addEventListener("scroll", syncHeaderShadow, { passive: true });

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

	/* -------- About clip-reveal slideshow (Rotary Institute style) -------- */
	const about = document.getElementById("about");
	const slidesWrap = document.getElementById("aboutSlides");
	const dotsWrap = document.getElementById("aboutDots");
	const nextBtn = document.getElementById("aboutNext");

	function wrapReveal(el) {
		if (!el || el.querySelector(".about-reveal-inner")) return;
		const inner = document.createElement("span");
		inner.className = "about-reveal-inner";
		while (el.firstChild) inner.appendChild(el.firstChild);
		el.appendChild(inner);
		el.classList.add("about-reveal");
	}

	function wrapAboutReveals(root) {
		(root || document).querySelectorAll(".about-slide").forEach((slide) => {
			wrapReveal(slide.querySelector(".about-num"));
			wrapReveal(slide.querySelector(".about-copy-main h2"));
			wrapReveal(slide.querySelector(".about-meta"));
			wrapReveal(slide.querySelector(".about-desc"));
			wrapReveal(slide.querySelector(".about-cta"));
		});
	}

	if (about && slidesWrap) {
		wrapAboutReveals(about);
		const slides = Array.from(slidesWrap.querySelectorAll(".about-slide"));
		const dots = dotsWrap ? Array.from(dotsWrap.querySelectorAll(".about-dot")) : [];
		const total = slides.length;
		const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const venue = document.getElementById("venue");
		const home = document.getElementById("home");
		const STEP_LOCK_MS = reduceMotion ? 80 : 860;
		const EXIT_MS = reduceMotion ? 0 : 850;
		const scrollBehavior = reduceMotion ? "auto" : "smooth";

		let active = 0;
		let locked = false;

		function extraScroll() {
			return Math.max(about.offsetHeight - window.innerHeight, 1);
		}

		function unitScroll() {
			return extraScroll() / total;
		}

		function docTop() {
			return window.scrollY + about.getBoundingClientRect().top;
		}

		function scrolledThrough() {
			return Math.min(Math.max(window.scrollY - docTop(), 0), extraScroll());
		}

		function isPinned() {
			const rect = about.getBoundingClientRect();
			const vh = window.innerHeight || 1;
			return rect.top <= 12 && rect.bottom >= vh - 4;
		}

		function topForSlide(index) {
			const target = Math.max(0, Math.min(total - 1, index));
			return docTop() + unitScroll() * (target + 0.12);
		}

		function paint(next) {
			const target = Math.max(0, Math.min(total - 1, next));
			if (target === active) return;
			const prevSlide = slides[active];
			const nextSlide = slides[target];

			if (!reduceMotion && prevSlide) {
				prevSlide.classList.remove("is-active");
				prevSlide.classList.add("is-exit");
				window.setTimeout(() => prevSlide.classList.remove("is-exit"), EXIT_MS);
			} else if (prevSlide) {
				prevSlide.classList.remove("is-active");
			}

			nextSlide.classList.add("is-active");
			active = target;
			about.dataset.active = String(active);

			dots.forEach((dot, index) => {
				const on = index === active;
				dot.classList.toggle("is-active", on);
				dot.setAttribute("aria-selected", on ? "true" : "false");
			});
		}

		function syncFromScroll() {
			if (locked) return;
			const rect = about.getBoundingClientRect();
			if (rect.bottom <= 0 || rect.top >= window.innerHeight) return;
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
			const target = Math.max(0, Math.min(total - 1, index));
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
				if (active >= total - 1) leaveDown();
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

		dots.forEach((dot) => {
			dot.addEventListener("click", () => goToSlide(Number(dot.dataset.index)));
		});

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

		function sizeAboutSlides() {
			if (!window.matchMedia("(max-width: 900px)").matches) {
				slidesWrap.style.minHeight = "";
				return;
			}
			const width = slidesWrap.clientWidth || Math.min(window.innerWidth - 36, 1240);
			const meter = document.createElement("div");
			meter.setAttribute("aria-hidden", "true");
			meter.style.cssText =
				"position:absolute;left:-9999px;top:0;visibility:hidden;pointer-events:none;width:" +
				width +
				"px;";
			slidesWrap.parentNode.appendChild(meter);
			let maxH = 0;
			slides.forEach((slide) => {
				const probe = slide.cloneNode(true);
				probe.classList.add("is-active");
				probe.classList.remove("is-exit");
				probe.style.cssText =
					"position:relative;inset:auto;opacity:1;visibility:visible;display:grid;height:auto;";
				meter.appendChild(probe);
				maxH = Math.max(maxH, probe.offsetHeight);
			});
			meter.remove();
			slidesWrap.style.minHeight = Math.max(maxH, 480) + "px";
		}

		sizeAboutSlides();
		window.addEventListener("resize", sizeAboutSlides, { passive: true });
		slidesWrap.querySelectorAll("img").forEach((img) => {
			if (!img.complete) img.addEventListener("load", sizeAboutSlides, { once: true });
		});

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
		const slides = Array.from(venueWipe.querySelectorAll(".venue-wipe-slide"));
		const dots = Array.from(venueDotsWrap.querySelectorAll(".venue-wipe-dot"));
		const total = slides.length;
		const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const WIPE_MS = 900;
		const HOLD_MS = 4200;
		const fallbackCopy = [
			{
				title: "Hotel Exterior",
				lead: "A grand dusk view of the venue — illuminated facades and a skyline made for Action 360."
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
			dots.forEach((dot, index) => {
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
			const item = COPY[index] || fallbackCopy[index] || { title: "", lead: "" };
			const apply = () => {
				venueTitle.textContent = item.title;
				venueLead.textContent = item.lead;
				setTicker(item);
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
			const target = ((next % total) + total) % total;
			if (target === active || busy) return;
			const current = slides[active];
			const incoming = slides[target];
			busy = true;

			setCopy(target, true);

			if (reduceMotion) {
				current.classList.remove("is-active", "is-leaving");
				incoming.classList.add("is-active");
				active = target;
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
				paintDots();
				busy = false;
			}, WIPE_MS);
		}

		function nextSlide() {
			goTo(active + 1);
		}

		function startTimer() {
			stopTimer();
			timer = window.setInterval(nextSlide, HOLD_MS);
		}

		function stopTimer() {
			if (timer) {
				window.clearInterval(timer);
				timer = null;
			}
		}

		const frame = venueWipe.querySelector(".venue-wipe-frame");

		dots.forEach((dot) => {
			dot.addEventListener("click", (event) => {
				event.stopPropagation();
				stopTimer();
				goTo(Number(dot.dataset.index));
				startTimer();
			});
		});

		if (frame) {
			frame.addEventListener("click", (event) => {
				if (event.target.closest(".venue-wipe-dot")) return;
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

	var venueBooted = false;
	function applyPreviewContent(content) {
		if (!window.JodAction360Landing) return;
		window.JodAction360Landing.applyConference({ content: content });
		if (!venueBooted) {
			initVenueSlideshow();
			venueBooted = true;
		}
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
			initVenueSlideshow();
		}).catch(function () {
			initVenueSlideshow();
		});
	}

	bootLanding();

})();





