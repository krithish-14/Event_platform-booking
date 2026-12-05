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
	if (hero) {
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
					node.style.transform = `translate(-50%, calc(-50% + ${y * 0.35}px))`;
					node.style.opacity = String(Math.max(fade, 0.15));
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

	/* -------- About scroll-flip slideshow -------- */
	const about = document.getElementById("about");
	const slidesWrap = document.getElementById("aboutSlides");
	const dotsWrap = document.getElementById("aboutDots");
	const nextBtn = document.getElementById("aboutNext");

	if (about && slidesWrap && dotsWrap) {
		const slides = Array.from(slidesWrap.querySelectorAll(".about-slide"));
		const dots = Array.from(dotsWrap.querySelectorAll(".about-dot"));
		const total = slides.length;
		const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

		let active = 0;
		let locked = false;

		function paint(next) {
			if (next === active) return;
			const prev = active;
			const prevSlide = slides[prev];
			const nextSlide = slides[next];

			if (!reduceMotion && prevSlide) {
				prevSlide.classList.remove("is-active");
				prevSlide.classList.add("is-exit");
				window.setTimeout(() => prevSlide.classList.remove("is-exit"), 700);
			} else if (prevSlide) {
				prevSlide.classList.remove("is-active");
			}

			nextSlide.classList.add("is-active");
			active = next;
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
			const scrolled = Math.min(Math.max(-rect.top, 0), about.offsetHeight - window.innerHeight);
			const progress = scrolled / Math.max(about.offsetHeight - window.innerHeight, 1);
			const index = Math.min(total - 1, Math.floor(progress * total + 0.001));
			if (index !== active) paint(index);
		}

		function scrollToSlide(index) {
			const target = Math.max(0, Math.min(total - 1, index));
			const top = about.offsetTop + (about.offsetHeight - window.innerHeight) * ((target + 0.5) / total);
			locked = true;
			paint(target);
			window.scrollTo({ top, behavior: reduceMotion ? "auto" : "smooth" });
			window.setTimeout(() => {
				locked = false;
			}, reduceMotion ? 50 : 650);
		}

		dots.forEach((dot) => {
			dot.addEventListener("click", () => scrollToSlide(Number(dot.dataset.index)));
		});

		if (nextBtn) {
			nextBtn.addEventListener("click", () => {
				if (active >= total - 1) {
					const after = about.offsetTop + about.offsetHeight;
					window.scrollTo({ top: after, behavior: reduceMotion ? "auto" : "smooth" });
				} else {
					scrollToSlide(active + 1);
				}
			});
		}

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





