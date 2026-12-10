function capitalize(str) {
	return typeof str === 'string' && str.length > 0
		? str.charAt(0).toUpperCase() + str.slice(1)
		: str;
}

(function initSidebarPermanent() {
	'use strict';

	function resolveTabFromEvent(target) {
		if (!target) return null;
		const item = target.closest('.sidebar-item[data-tab]');
		if (!item) return null;
		return item.getAttribute('data-tab');
	}

	function handleSidebarActivate(tab) {
		if (!tab) return;
		try {
			if (typeof window.switchTab === 'function') {
				window.switchTab(tab);
			} else if (typeof window.dashSwitchTab === 'function') {
				window.dashSwitchTab(tab);
			} else {
				console.warn('[Sidebar] switchTab function not yet available, queuing tab:', tab);
				window.__pendingSidebarTab = tab;
			}
		} catch (err) {
			console.error('[Sidebar] switchTab error:', err);
		}
	}

	function flashSidebarItem(item) {
		if (!item) return;
		try {
			item.classList.add('click-flash');
			setTimeout(function () { item.classList.remove('click-flash'); }, 350);
		} catch (_) { }
	}

	function attachSidebarDelegation() {
		const sidebar = document.querySelector('.dash-sidebar');
		if (!sidebar) return false;
		if (sidebar.dataset.sidebarBound === '1') return true;
		sidebar.dataset.sidebarBound = '1';

		sidebar.addEventListener('click', function (e) {
			const item = e.target.closest('.sidebar-item[data-tab]');
			if (!item) return;
			e.preventDefault();
			e.stopPropagation();
			const tab = item.getAttribute('data-tab');
			handleSidebarActivate(tab);
			flashSidebarItem(item);
		}, true);

		sidebar.addEventListener('keydown', function (e) {
			if (e.key !== 'Enter' && e.key !== ' ') return;
			const item = e.target.closest('.sidebar-item[data-tab]');
			if (!item) return;
			e.preventDefault();
			const tab = item.getAttribute('data-tab');
			handleSidebarActivate(tab);
			flashSidebarItem(item);
		});

		console.debug && console.debug('[Sidebar] Event delegation bound to .dash-sidebar');
		return true;
	}

	function attachIndividualSidebarListeners() {
		const items = document.querySelectorAll('.sidebar-item[data-tab]');
		items.forEach(function (item) {
			if (item.dataset.itemBound === '1') return;
			item.dataset.itemBound = '1';
			item.setAttribute('role', 'tab');
			if (!item.hasAttribute('tabindex')) item.setAttribute('tabindex', '0');

			item.addEventListener('click', function (e) {
				e.preventDefault();
				const tab = item.getAttribute('data-tab');
				handleSidebarActivate(tab);
				flashSidebarItem(item);
			});

			item.addEventListener('keydown', function (e) {
				if (e.key !== 'Enter' && e.key !== ' ') return;
				e.preventDefault();
				const tab = item.getAttribute('data-tab');
				handleSidebarActivate(tab);
				flashSidebarItem(item);
			});
		});
		return items.length;
	}

	function processPendingTab() {
		const pending = window.__pendingSidebarTab;
		if (pending) {
			delete window.__pendingSidebarTab;
			handleSidebarActivate(pending);
		}
	}

	function tryInit(mode) {
		const delegated = attachSidebarDelegation();
		const count = attachIndividualSidebarListeners();
		if (mode === 'DOMContentLoaded') processPendingTab();
		console.debug && console.debug('[Sidebar] Init (' + mode + '): delegation=' + delegated + ', items=' + count);
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', function () { tryInit('DOMContentLoaded'); }, { once: true });
	} else {
		tryInit('immediate');
	}

	setTimeout(function () { tryInit('timeout-safety'); }, 50);
	setTimeout(function () { tryInit('timeout-safety-2'); }, 500);
	setTimeout(function () { tryInit('timeout-safety-3'); }, 2000);

	window.__sidebarPermanentInit = true;
})();

(function initSidebarTabCarousel() {
	'use strict';

	// Must match the horizontal tab-bar breakpoint in organizer-dashboard.css
	const TAB_BAR_QUERY = '(max-width: 900px)';

	function isTabBar() {
		return !!(window.matchMedia && window.matchMedia(TAB_BAR_QUERY).matches);
	}

	function makeArrow(dir) {
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'dash-tabs-arrow ' + (dir < 0 ? 'is-prev' : 'is-next');
		btn.tabIndex = -1;
		btn.setAttribute('aria-label', dir < 0 ? 'Scroll tabs left' : 'Scroll tabs right');
		btn.innerHTML = '<span class="dash-tabs-arrow-icon"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="'
			+ (dir < 0 ? '15 18 9 12 15 6' : '9 18 15 12 9 6') + '"/></svg></span>';
		return btn;
	}

	function setup() {
		if (document.documentElement.classList.contains('admin-embed')) return;
		const bar = document.querySelector('.dash-sidebar');
		if (!bar || bar.dataset.carouselBound === '1') return;
		bar.dataset.carouselBound = '1';

		const prev = makeArrow(-1);
		const next = makeArrow(1);
		bar.insertBefore(prev, bar.firstChild);
		bar.appendChild(next);

		function sync() {
			const max = bar.scrollWidth - bar.clientWidth;
			const on = isTabBar() && max > 2;
			prev.classList.toggle('is-hidden', !on || bar.scrollLeft <= 2);
			next.classList.toggle('is-hidden', !on || bar.scrollLeft >= max - 2);
		}

		function centerActive(smooth) {
			const item = bar.querySelector('.sidebar-item.active');
			if (!item || !isTabBar()) return;
			const left = item.offsetLeft - (bar.clientWidth - item.offsetWidth) / 2;
			bar.scrollTo({ left: Math.max(0, left), behavior: smooth ? 'smooth' : 'auto' });
		}

		[[prev, -1], [next, 1]].forEach(function (pair) {
			pair[0].addEventListener('click', function (e) {
				e.preventDefault();
				e.stopPropagation();
				bar.scrollBy({ left: pair[1] * Math.max(140, bar.clientWidth * 0.7), behavior: 'smooth' });
			});
		});

		bar.addEventListener('scroll', sync, { passive: true });
		window.addEventListener('resize', function () { sync(); centerActive(false); });

		let lastActive = bar.querySelector('.sidebar-item.active');
		new MutationObserver(function () {
			const active = bar.querySelector('.sidebar-item.active');
			if (active && active !== lastActive) {
				lastActive = active;
				centerActive(true);
			}
		}).observe(bar, { subtree: true, attributes: true, attributeFilter: ['class'] });

		centerActive(false);
		sync();
		setTimeout(function () { centerActive(false); sync(); }, 600);
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', setup, { once: true });
	} else {
		setup();
	}
})();

(function initStackTables() {
	'use strict';

	// Phone CSS stacks these tables into labelled rows; labels come from the header cells.
	function label(table) {
		const head = table.tHead && table.tHead.rows[0];
		if (!head) return;
		const names = Array.prototype.map.call(head.cells, function (th) { return th.textContent.trim(); });
		Array.prototype.forEach.call(table.tBodies, function (body) {
			Array.prototype.forEach.call(body.rows, function (row) {
				const cells = row.cells;
				const isEmpty = cells.length === 1 && cells[0].colSpan > 1;
				row.classList.toggle('is-empty-row', isEmpty);
				if (isEmpty) return;
				Array.prototype.forEach.call(cells, function (td, i) {
					if (names[i] && td.getAttribute('data-label') !== names[i]) td.setAttribute('data-label', names[i]);
				});
			});
		});
	}

	function setup() {
		document.querySelectorAll('table.dash-stack-table').forEach(function (table) {
			label(table);
			Array.prototype.forEach.call(table.tBodies, function (body) {
				new MutationObserver(function () { label(table); }).observe(body, { childList: true });
			});
		});
	}

	if (document.readyState === 'loading') {
		document.addEventListener('DOMContentLoaded', setup, { once: true });
	} else {
		setup();
	}
})();

function normalizeTab(tabName) {
	if (!tabName || typeof tabName !== 'string') return 'overview';
	const t = tabName.trim().toLowerCase();
	// Map common aliases to internal section keys
	if (t === 'event-day' || t === 'event_day' || t === 'eventday') return 'eventday';
	if (t === 'registration' || t === 'registrations') return 'registrations';
	if (t === 'exhibitor' || t === 'exhibitors') return 'exhibitors';
	if (t === 'communicate' || t === 'communication' || t === 'promote') return 'communicate';
	if (t === 'report' || t === 'reports' || t === 'analytics') return 'reports';
	if (t === 'setting' || t === 'settings') return 'settings';
	if (t === 'design' || t === 'designstudio') return 'design';
	if (t === 'ticket' || t === 'tickets' || t === 'ticketstudio' || t === 'ticket-studio') return 'ticket';
	if (t === 'manage' || t === 'create') return 'manage';
	if (t === 'history' || t === 'event-history' || t === 'event_history' || t === 'past') return 'history';
	if (t === 'support' || t === 'help' || t === 'help-support' || t === 'helpdesk') return 'support';
	return t;
}

function getInitialTabFromUrl() {
	const urlParams = new URLSearchParams(window.location.search);
	let tab = urlParams.get('tab');
	if (!tab || tab.trim() === '') {
		const hash = window.location.hash.slice(1);
		tab = (hash && hash.trim() !== '' && hash !== 'overview') ? hash : '';
	}
	if (!tab || tab.trim() === '' || tab.trim().toLowerCase() === 'overview') return '';
	return normalizeTab(tab);
}

/** Stub until initOrganizerDashboard registers the real implementation. */
function queueSwitchTab(tabName) {
	if (!tabName || typeof tabName !== 'string') return;
	const normalized = normalizeTab(tabName);
	window.__pendingDashboardTab = normalized;
	if (typeof window.__dashboardSwitchTabImpl === 'function') {
		window.__dashboardSwitchTabImpl(normalized);
		delete window.__pendingDashboardTab;
	}
}

window.switchTab = window.dashSwitchTab = queueSwitchTab;

async function initOrganizerDashboard() {
	let venueMap = null;
	let venueMarker = null;
	let venueAutocomplete = null;
	let venueFillingFromMap = false;
	let venueAdjustMode = false;

	const API_BASE = (((window.JodHealth && window.JodHealth.getApiBaseUrl && window.JodHealth.getApiBaseUrl()) || (window.JodConfig && window.JodConfig.getApiOrigin && window.JodConfig.getApiOrigin()) || (window.JodAuth && window.JodAuth.API_BASE) || (window.JOD_API_BASE_OVERRIDE) || "").replace(/\/$/, '') + '/api/organizers');

	const HOST_EVENTS_API_BASE = (((window.JodHealth && window.JodHealth.getApiBaseUrl && window.JodHealth.getApiBaseUrl()) || (window.JodConfig && window.JodConfig.getApiOrigin && window.JodConfig.getApiOrigin()) || (window.JodAuth && window.JodAuth.API_BASE) || (window.JOD_API_BASE_OVERRIDE) || "").replace(/\/$/, '') + '/api/host-events');

	const VOLUNTEERS_API = (((window.JodHealth && window.JodHealth.getApiBaseUrl && window.JodHealth.getApiBaseUrl()) || (window.JodConfig && window.JodConfig.getApiOrigin && window.JodConfig.getApiOrigin()) || (window.JodAuth && window.JodAuth.API_BASE) || (window.JOD_API_BASE_OVERRIDE) || "").replace(/\/$/, '') + '/api/volunteers');

	function getUploadOrigin() {
		if (HOST_EVENTS_API_BASE.startsWith("http")) {
			return HOST_EVENTS_API_BASE.replace(/\/api\/host-events\/?$/, "");
		}
		return window.location.origin;
	}

	function resolveUploadUrl(url) {
		if (!url) return "";
		const trimmed = String(url).trim();
		const lower = trimmed.toLowerCase();
		if (lower.startsWith("javascript:") || lower.startsWith("vbscript:") || lower.startsWith("data:text") || lower.startsWith("data:image/svg")) {
			return "";
		}
		if (trimmed.startsWith("blob:") || lower.startsWith("data:image/")) return trimmed;
		if (window.JodConfig && typeof window.JodConfig.safeMediaUrl === "function") {
			return window.JodConfig.safeMediaUrl(trimmed, "images/hero-event.jpg");
		}
		if (trimmed.startsWith("https://")) return trimmed;
		if (trimmed.startsWith("http://")) {
			try {
				const parsed = new URL(trimmed);
				if (parsed.pathname.indexOf("/api/media") === 0 || parsed.pathname.indexOf("/uploads/") === 0) {
					return `${getUploadOrigin()}${parsed.pathname}${parsed.search || ""}`;
				}
				if (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") return trimmed;
			} catch (_) {}
			return "";
		}
		if (trimmed.startsWith("/api/media") || trimmed.startsWith("/uploads/") || trimmed.startsWith("uploads/")) {
			return `${getUploadOrigin()}/${String(trimmed).replace(/^\//, "")}`;
		}
		if (trimmed.startsWith("images/") || trimmed.startsWith("./images/") || trimmed.startsWith("/images/")) {
			if (window.JodConfig && typeof window.JodConfig.assetUrl === "function") {
				return window.JodConfig.assetUrl(trimmed);
			}
			return "https://assets.jodevents.com/images/" + trimmed.replace(/^(\.\/)?images\//, "");
		}
		if (trimmed.startsWith("/") || trimmed.startsWith("./")) return trimmed;
		return "";
	}

	function bindPrivateDocumentLink(el, url) {
		if (!el || !url) return;
		const fullUrl = resolveUploadUrl(url);
		el.href = fullUrl;
		el.onclick = async (e) => {
			if (!String(fullUrl).includes("/api/media/private/")) return;
			e.preventDefault();
			try {
				const fetchFn = window.JodAuth && typeof window.JodAuth.fetchAuth === "function"
					? window.JodAuth.fetchAuth
					: fetch;
				const res = await fetchFn(fullUrl);
				if (!res.ok) throw new Error("Could not open document.");
				const blob = await res.blob();
				window.open(URL.createObjectURL(blob), "_blank");
			} catch (_) {
				showNotification("Sign in to view this private document.");
			}
		};
	}

	// KYC verification UI is hidden until Admin Portal is implemented.
	const VERIFICATION_UI_ENABLED = false;

	let activeEventId = null;
	let activeEventSlug = "";
	function rememberPublicSlug(value) {
		activeEventSlug = String(value || "").replace(/^\/+|\/+$/g, "");
	}
	let activeEventSchedule = { status: "", start: "", end: "" };
	let hostEventCancelled = false;
	let activeCustomerId = null;
	let activeHostId = null;

	if (window.JodEventSessions) {
		window.JodEventSessions.configure({
			apiOrigin: () => HOST_EVENTS_API_BASE.replace(/\/api\/host-events\/?$/, ""),
			authHeaders: () => getAuthHeaders(),
			eventId: () => activeEventId,
			notify: (msg) => (typeof window.showNotification === "function" ? window.showNotification(msg) : alert(msg)),
			ticketTypes: () => {
				try {
					return (collectTicketsJson() || [])
						.map((t) => String((t && (t.name || t.ticket_name)) || "").trim())
						.filter((name, i, all) => name && all.indexOf(name) === i);
				} catch (_) {
					return [];
				}
			},
			eventDefaults: () => {
				const start = (document.getElementById("eventDateInput") || {}).value || "";
				const end = (document.getElementById("eventEndDateInput") || {}).value || "";
				const venue = ((document.getElementById("eventLocationInput") || {}).value || "").trim();
				return {
					session_date: start.slice(0, 10),
					start_time: start.slice(11, 16),
					end_time: end && end.slice(0, 10) === start.slice(0, 10) ? end.slice(11, 16) : "",
					venue_name: venue.split(",")[0].trim(),
					venue_address: venue
				};
			}
		});
	}
	if (window.JodHostSupport) {
		window.JodHostSupport.configure({
			apiOrigin: () => HOST_EVENTS_API_BASE.replace(/\/api\/host-events\/?$/, ""),
			authHeaders: () => getAuthHeaders(),
			eventId: () => {
				if (activeEventId) return activeEventId;
				if (typeof isEndedOverviewActive === "function" && isEndedOverviewActive() && endedOverview && endedOverview.eventId) {
					return endedOverview.eventId;
				}
				return null;
			},
			eventTitle: () => {
				const typed = ((document.getElementById("eventTitleInput") || {}).value || "").trim();
				const header = ((document.getElementById("dashEventTitle") || {}).textContent || "").trim();
				if (typed) return typed;
				if (endedOverview && endedOverview.title) return endedOverview.title;
				return (header && header !== "My Events Dashboard" ? header : "");
			},
			needsApproval: () => isPublishedLifecycle() || (typeof isEndedOverviewActive === "function" && isEndedOverviewActive()),
			notify: (msg) => (typeof window.showNotification === "function" ? window.showNotification(msg) : alert(msg)),
			runCancel: () => {
				if (typeof window.__jodRunApprovedEventCancel === "function") window.__jodRunApprovedEventCancel();
			}
		});
	}
	let bannerImageUrl = null;
	let detailsBannerImageUrl = null;
	let cardImageUrl = null;
	let galleryImageUrls = [];
	let adItems = [];
	let adsReady = false; // prevent autosave from wiping ads before hydrate
	let pendingHostDesignData = null;
	let pendingManageEvent = null;
	let pendingRegistrationForm = null;
	let hostIsPremium = false;
	let ticketTemplatesCatalog = [];
	let ticketLayoutState = null;
	let ticketPublishedLayoutState = null;
	let ticketLayoutEventId = null;
	let ticketDraftDirty = false;
	let ticketSeedBlankDraft = false;
	let ticketDraftSaveTimer = null;
	let ticketCanvasCtrl = null;
	let ticketA360ClubSeeded = {};
	let currentLifecycle = "draft";
	let canPublishNew = true;
	let canCreateNew = true;
	let _publishInFlight = false;
	/* After an event ends: editors clear for a new draft; Overview stays for 24h. */
	const ENDED_OVERVIEW_MS = 24 * 60 * 60 * 1000;
	let endedOverview = null;
	let endedOverviewTimer = null;

	function apiErrorMessage(data, fallback) {
		if (!data) return fallback;
		const d = data.detail;
		if (typeof d === "string" && d.trim()) return d;
		if (Array.isArray(d) && d.length) {
			return d.map((item) => (item && item.msg) ? item.msg : String(item)).join(" ");
		}
		if (data.message) return data.message;
		return fallback;
	}

	function isPublishedLifecycle() {
		return currentLifecycle === "published" || currentLifecycle === "live";
	}

	function isEndedOverviewActive() {
		return !!(endedOverview && endedOverview.untilMs && Date.now() < endedOverview.untilMs);
	}

	function isOverviewLifecycle(life) {
		if (life == null && isEndedOverviewActive()) return true;
		const l = String(life == null ? currentLifecycle : life).toLowerCase();
		return l === "published" || l === "live" || l === "ended";
	}

	function endedOverviewStorageKey() {
		return email ? `ended_overview_${email}` : "";
	}

	function clearEndedOverviewTimer() {
		if (endedOverviewTimer) {
			clearTimeout(endedOverviewTimer);
			endedOverviewTimer = null;
		}
	}

	function persistEndedOverview() {
		const key = endedOverviewStorageKey();
		if (!key) return;
		try {
			if (endedOverview && isEndedOverviewActive()) {
				sessionStorage.setItem(key, JSON.stringify(endedOverview));
			} else {
				sessionStorage.removeItem(key);
			}
		} catch (_) {}
	}

	function restoreEndedOverview() {
		const key = endedOverviewStorageKey();
		if (!key) return null;
		try {
			const raw = sessionStorage.getItem(key);
			if (!raw) return null;
			const parsed = JSON.parse(raw);
			if (!parsed || !parsed.untilMs || Date.now() >= parsed.untilMs) {
				sessionStorage.removeItem(key);
				return null;
			}
			endedOverview = parsed;
			scheduleEndedOverviewExpiry();
			return endedOverview;
		} catch (_) {
			return null;
		}
	}

	function scheduleEndedOverviewExpiry() {
		clearEndedOverviewTimer();
		if (!endedOverview || !endedOverview.untilMs) return;
		const wait = Math.max(0, endedOverview.untilMs - Date.now());
		endedOverviewTimer = setTimeout(function () {
			expireEndedOverview();
		}, Math.min(wait + 50, ENDED_OVERVIEW_MS + 1000));
	}

	function expireEndedOverview() {
		clearEndedOverviewTimer();
		endedOverview = null;
		persistEndedOverview();
		if (isPublishedLifecycle()) {
			hasEvent = true;
			renderOverviewState();
			return;
		}
		if (activeEventId) {
			paintDraftOverview();
			return;
		}
		paintEmptyHostDashboard();
	}

	function captureEndedOverview(hostData) {
		const ev = (hostData && hostData.event) || {};
		const endUtc = hostData.event_end_datetime_utc || ev.event_end_datetime_utc || null;
		const endMs = endUtc ? Date.parse(endUtc) : NaN;
		const untilMs = (Number.isFinite(endMs) ? endMs : Date.now()) + ENDED_OVERVIEW_MS;
		if (Date.now() >= untilMs) {
			endedOverview = null;
			persistEndedOverview();
			return false;
		}
		endedOverview = {
			eventId: String(ev.event_id || ""),
			title: ev.event_title || "Ended event",
			endUtc: endUtc,
			untilMs: untilMs,
			venue: ev.venue || "",
			category: ev.event_category || "",
			is_private: !!ev.is_private,
			banner_image: ev.banner_image || ev.image_url || "",
			event_start_date: ev.event_start_date || ev.event_start_date_local || "",
			event_end_date: ev.event_end_date || ev.event_end_date_local || "",
		};
		persistEndedOverview();
		scheduleEndedOverviewExpiry();
		return true;
	}

	function prepareWorkspaceAfterEnded(hostData) {
		const keepOverview = captureEndedOverview(hostData);
		clearHostWorkspaceForms();
		activeEventId = null;
		rememberPublicSlug("");
		sessionStorage.removeItem(`active_event_id_${email}`);
		rememberEventSchedule(null);
		canPublishNew = hostData.can_publish_new !== false;
		canCreateNew = hostData.can_create_new !== false;
		pendingManageEvent = null;
		pendingHostDesignData = null;
		pendingRegistrationForm = null;
		if (!keepOverview) {
			hasEvent = false;
			currentLifecycle = "draft";
			sessionStorage.removeItem(`has_event_${email}`);
			paintEmptyHostDashboard();
			return;
		}
		hasEvent = true;
		/* Workspace is a blank new draft; Overview still uses endedOverview for 24h. */
		currentLifecycle = "draft";
		sessionStorage.setItem(`has_event_${email}`, "true");
		if (dashEventTitle) dashEventTitle.textContent = endedOverview.title || "Ended event";
		renderOverviewState();
		loadDashboardData();
	}

	function setPublishedHeaderTitle(title) {
		if (!dashEventTitle || !title) return;
		if (isOverviewLifecycle()) dashEventTitle.textContent = title;
	}

	function toIstIsoFromDatetimeLocal(value) {
		if (!value) return undefined;
		if (value.includes("Z") || value.includes("+")) return value;
		return value.length === 16 ? value + ":00+05:30" : value + "+05:30";
	}

	function timeFromDatetimeLocal(value) {
		if (!value || !value.includes("T")) return undefined;
		return value.split("T")[1];
	}

	function isoToDatetimeLocal(value) {
		if (!value) return "";
		const s = String(value).trim();
		if (!s) return "";
		// Already a datetime-local / IST wall-clock string without offset
		if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) && !/[zZ]|[+-]\d{2}:\d{2}$/.test(s)) {
			return s.slice(0, 16);
		}
		const d = new Date(s.includes("T") || s.includes("Z") || s.includes("+") ? s : s.replace(" ", "T"));
		if (Number.isNaN(d.getTime())) return s.slice(0, 16);
		const parts = new Intl.DateTimeFormat("en-CA", {
			timeZone: "Asia/Kolkata",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			hour12: false
		}).formatToParts(d);
		const get = (type) => (parts.find((p) => p.type === type) || {}).value || "00";
		return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
	}

	function endIsBeforeStart() {
		const dateInput = document.getElementById("eventDateInput");
		const endDateInput = document.getElementById("eventEndDateInput");
		if (!dateInput || !endDateInput || !dateInput.value || !endDateInput.value) return false;
		const startMs = new Date(dateInput.value).getTime();
		const endMs = new Date(endDateInput.value).getTime();
		return Number.isFinite(startMs) && Number.isFinite(endMs) && endMs <= startMs;
	}

	function attrEscape(value) {
		return String(value ?? "")
			.replace(/&/g, "&amp;")
			.replace(/"/g, "&quot;")
			.replace(/</g, "&lt;");
	}

	function newTicketSectionId() {
		if (window.crypto && typeof window.crypto.randomUUID === "function") return window.crypto.randomUUID();
		return "sec-" + Date.now().toString(36) + "-" + Math.random().toString(16).slice(2);
	}

	const TICKET_SUBTYPES = [
		["early_bird", "Early Bird"],
		["coupon", "Coupon"],
		["group", "Group ticket"],
		["standard", "Add ticket"]
	];
	const SUBTICKET_KINDS = [
		["early_bird", "Early Bird"],
		["coupon", "Coupon"]
	];
	const COUPON_CODE_RE = /^[A-Z0-9_-]{3,30}$/;

	function formatTicketRupees(amount) {
		const n = Math.round((Number(amount) || 0) * 100) / 100;
		return "\u20b9" + n.toLocaleString("en-IN");
	}

	function numberOrNull(raw) {
		if (String(raw ?? "").trim() === "") return null;
		const n = Number(raw);
		return Number.isFinite(n) ? n : null;
	}

	function ensureOfferId(el) {
		if (!el.dataset.offerId) el.dataset.offerId = newTicketSectionId();
		return el.dataset.offerId;
	}

	function rowMainName(row) {
		return String(row.querySelector(".ticket-type-input")?.value || "").trim();
	}

	function rowMainPrice(row) {
		const n = numberOrNull(row.querySelector(".ticket-price-input")?.value);
		return n !== null && n >= 0 ? n : null;
	}

	function earlyBirdUnit(mainPrice, percent) {
		return Math.round(mainPrice * (100 - percent)) / 100;
	}

	function subtypeValue(card, cls) {
		return String(card.querySelector("." + cls)?.value ?? "").trim();
	}

	/** Early Bird % off main offer, or off a parent "Add ticket" price when nested. */
	function earlyBirdBaseContext(card, row) {
		const parent = card.closest(".ticket-subtype-card[data-kind='standard']");
		if (parent && parent !== card) {
			const price = numberOrNull(subtypeValue(parent, "subtype-price-input"));
			return {
				price: price !== null && price >= 0 ? price : null,
				name: subtypeValue(parent, "subtype-name-input") || "Ticket",
				offerId: ensureOfferId(parent),
				fromStandard: true,
				priceEl: parent.querySelector(".subtype-price-input")
			};
		}
		return {
			price: rowMainPrice(row),
			name: rowMainName(row) || "Main ticket",
			offerId: ensureOfferId(row),
			fromStandard: false,
			priceEl: row.querySelector(".ticket-price-input")
		};
	}

	function groupLineLabel(line) {
		const people = Math.round(Number(line.querySelector(".group-people-input")?.value) || 0);
		const custom = String(line.querySelector(".group-name-input")?.value || "").trim();
		return custom || (people >= 2 ? "Group of " + people : "Group");
	}

	function cardOffers(row, card) {
		const kind = card.dataset.kind;
		const main = rowMainName(row);
		if (kind === "early_bird") {
			const percent = Number(subtypeValue(card, "subtype-percent-input"));
			const base = earlyBirdBaseContext(card, row);
			return [{
				el: card,
				name: base.name + " \u00b7 " + (subtypeValue(card, "subtype-name-input") || "Early Bird"),
				price: base.price !== null && percent >= 1 && percent <= 90 ? earlyBirdUnit(base.price, percent) : null
			}];
		}
		if (kind === "standard") {
			const name = subtypeValue(card, "subtype-name-input");
			return name ? [{ el: card, name, price: numberOrNull(subtypeValue(card, "subtype-price-input")) }] : [];
		}
		if (kind === "group") {
			return [...card.querySelectorAll(".group-line")].map((line) => {
				const peopleRaw = String(line.querySelector(".group-people-input")?.value || "").trim();
				const priceRaw = String(line.querySelector(".group-price-input")?.value || "").trim();
				return {
					el: line,
					name: main + " \u00b7 " + groupLineLabel(line),
					price: numberOrNull(priceRaw),
					people: Math.round(Number(peopleRaw) || 0),
					blank: peopleRaw === "" && priceRaw === ""
				};
			}).filter((offer) => !offer.blank);
		}
		return [];
	}

	function subtypeTimeNoteHtml(kind, data) {
		const endHint = kind === "coupon"
			? "Leave blank and the code works until ticket sales close."
			: "Leave blank to use the main ticket's offer dates.";
		const notePlaceholder = kind === "coupon"
			? "e.g. Valid for students with ID"
			: "e.g. Limited seats at this price";
		return `
			<div class="setup-grid-2">
				<div class="setup-form-group">
					<label>Offer starts</label>
					<input type="datetime-local" class="setup-input subtype-start-input" value="${attrEscape(data.start || "")}" />
				</div>
				<div class="setup-form-group">
					<label>Offer ends</label>
					<input type="datetime-local" class="setup-input subtype-end-input" value="${attrEscape(data.end || "")}" />
					<p class="ticket-offer-hint">${endHint}</p>
				</div>
			</div>
			<div class="setup-form-group">
				<label>Price note</label>
				<input type="text" class="setup-input subtype-note-input" maxlength="200" placeholder="${notePlaceholder}" value="${attrEscape(data.note || "")}" />
			</div>`;
	}

	function subtypeFieldsHtml(kind, data) {
		const d = data || {};
		if (kind === "early_bird") {
			return `
			<div class="setup-grid-3">
				<div class="setup-form-group">
					<label>Name</label>
					<input type="text" class="setup-input subtype-name-input" maxlength="60" placeholder="Early Bird" value="${attrEscape(d.label || "")}" />
				</div>
				<div class="setup-form-group">
					<label>Discount (%)</label>
					<input type="number" class="setup-input subtype-percent-input" min="1" max="90" step="1" placeholder="e.g. 20" value="${attrEscape(d.percent ?? "")}" />
				</div>
				<div class="setup-form-group">
					<label>Early Bird price</label>
					<div class="ticket-subtype-computed" data-subtype-computed></div>
				</div>
			</div>` + subtypeTimeNoteHtml(kind, d);
		}
		if (kind === "group") {
			return `
			<div class="group-line-list"></div>
			<p class="ticket-offer-hint">Each group is priced on its own, not from the main ticket. Use Add group for Group of 3, Group of 6, Group of 10, and so on.</p>` + subtypeTimeNoteHtml(kind, d);
		}
		if (kind === "standard") {
			return `
			<div class="setup-grid-3">
				<div class="setup-form-group">
					<label>Ticket name <span style="color: #ef4444;">*</span></label>
					<input type="text" class="setup-input subtype-name-input" maxlength="100" placeholder="e.g. VIP Pass" value="${attrEscape(d.name || "")}" />
				</div>
				<div class="setup-form-group">
					<label>Price per person (\u20b9)</label>
					<input type="number" class="setup-input subtype-price-input" min="0" step="0.01" placeholder="e.g. 999" value="${attrEscape(d.price ?? "")}" />
				</div>
				<div class="setup-form-group">
					<label>Capacity</label>
					<input type="number" class="setup-input subtype-qty-input" min="0" placeholder="Blank = no cap" value="${attrEscape(d.qty ?? "")}" />
				</div>
			</div>` + subtypeTimeNoteHtml(kind, d);
		}
		if (kind === "coupon") {
			return `
			<div class="setup-grid-3">
				<div class="setup-form-group">
					<label>Coupon code</label>
					<input type="text" class="setup-input subtype-code-input" maxlength="30" placeholder="e.g. 2GSIU34" value="${attrEscape(d.code || "")}" style="text-transform: uppercase;" />
				</div>
				<div class="setup-form-group">
					<label>Amount off each ticket (\u20b9)</label>
					<input type="number" class="setup-input subtype-amount-input" min="1" step="0.01" placeholder="e.g. 100" value="${attrEscape(d.amount ?? "")}" />
				</div>
				<div class="setup-form-group">
					<label>Amount preview</label>
					<div class="ticket-subtype-computed" data-coupon-amount></div>
				</div>
			</div>
			<div class="setup-form-group">
				<label>Works on</label>
				<div class="coupon-target-list" data-saved-value="${attrEscape(JSON.stringify(couponTargetIds(d.applies_to)))}"></div>
			</div>
			<p class="ticket-offer-hint" data-subtype-computed></p>` + subtypeTimeNoteHtml(kind, d);
		}
		return "";
	}

	function createGroupLine(data = {}) {
		const line = document.createElement("div");
		line.className = "group-line";
		line.dataset.offerId = data.offer_id ? String(data.offer_id) : newTicketSectionId();
		line.innerHTML = `
			<div class="group-line-grid">
				<div class="setup-form-group">
					<label>Group name</label>
					<input type="text" class="setup-input group-name-input" maxlength="60" placeholder="e.g. Group of 5" value="${attrEscape(data.label || "")}" />
				</div>
				<div class="setup-form-group">
					<label>Number of tickets</label>
					<input type="number" class="setup-input group-people-input" min="2" step="1" placeholder="e.g. 5" value="${attrEscape(data.people ?? "")}" />
				</div>
				<div class="setup-form-group">
					<label>Group price (\u20b9)</label>
					<input type="number" class="setup-input group-price-input" min="0" step="0.01" placeholder="e.g. 1999" value="${attrEscape(data.price ?? "")}" />
				</div>
				<button type="button" class="btn-remove-package btn-remove-group-line" title="Remove this group">&times;</button>
			</div>
			<p class="ticket-offer-hint" data-group-computed></p>
		`;
		line.querySelector(".btn-remove-group-line").addEventListener("click", () => {
			const card = line.closest(".ticket-subtype-card");
			const list = line.parentElement;
			line.remove();
			if (list && !list.querySelector(".group-line")) list.appendChild(createGroupLine());
			updateTicketOfferPreview(card && card.closest(".ticket-tier-row"));
			triggerManageAutoSave();
		});
		return line;
	}

	function renderSubtypeFields(card, kind, data) {
		card.dataset.kind = kind || "";
		const fields = card.querySelector(".ticket-subtype-fields");
		fields.innerHTML = subtypeFieldsHtml(kind, data);
		const addGroup = card.querySelector(".btn-add-group-line");
		if (addGroup) addGroup.hidden = kind !== "group";
		if (kind === "early_bird" || kind === "standard") ensureOfferId(card);
		if (kind === "group") {
			if (!card.dataset.cardId) card.dataset.cardId = (data && data.card_id) || newTicketSectionId();
			const list = card.querySelector(".group-line-list");
			const lines = data && Array.isArray(data.lines) && data.lines.length ? data.lines : [{}];
			lines.forEach((item) => list.appendChild(createGroupLine(item)));
		}
		if (kind === "coupon") {
			const code = card.querySelector(".subtype-code-input");
			if (code) {
				code.addEventListener("input", () => {
					const caret = code.selectionStart;
					code.value = code.value.toUpperCase().replace(/\s+/g, "");
					try { code.setSelectionRange(caret, caret); } catch (_) {}
				});
			}
		}
		syncSubticketBlock(card, data);
	}

	function syncSubticketBlock(card, data) {
		if (card.classList.contains("is-subticket")) return;
		let block = card.querySelector(":scope > .ticket-subticket-block");
		if (card.dataset.kind !== "standard") {
			if (block) block.remove();
			return;
		}
		if (!block) {
			block = document.createElement("div");
			block.className = "ticket-subticket-block";
			block.innerHTML = `
				<div class="ticket-package-head">
					<label>Sub-tickets</label>
					<button type="button" class="btn-add-package btn-add-subticket">+ Add Sub-ticket</button>
				</div>
				<p class="ticket-offer-hint">Early Bird takes a % off this ticket&rsquo;s price. Coupon takes a fixed amount off tickets you pick.</p>
				<div class="ticket-subticket-list"></div>`;
			card.appendChild(block);
			block.querySelector(".btn-add-subticket").addEventListener("click", () => {
				const list = block.querySelector(".ticket-subticket-list");
				const parentId = ensureOfferId(card);
				const sub = createSubtypeCard("", {}, { kinds: SUBTICKET_KINDS, nested: true, preferTargetId: parentId });
				list.appendChild(sub);
				const select = sub.querySelector(".subtype-kind-select");
				if (select) select.focus();
				updateTicketOfferPreview(card.closest(".ticket-tier-row"));
			});
		}
		const list = block.querySelector(".ticket-subticket-list");
		if (data && Array.isArray(data.subtickets) && data.subtickets.length && !list.children.length) {
			const parentId = ensureOfferId(card);
			data.subtickets.forEach((item) => {
				list.appendChild(createSubtypeCard(item.kind, item.data || {}, {
					kinds: SUBTICKET_KINDS,
					nested: true,
					preferTargetId: parentId
				}));
			});
		}
	}

	function createSubtypeCard(kind = "", data = {}, opts = {}) {
		const optionsList = Array.isArray(opts.kinds) && opts.kinds.length ? opts.kinds : TICKET_SUBTYPES;
		const nested = !!opts.nested;
		const preferTargetId = opts.preferTargetId ? String(opts.preferTargetId) : "";
		const card = document.createElement("div");
		card.className = "ticket-subtype-card" + (nested ? " is-subticket" : "");
		if (data.offer_id) card.dataset.offerId = String(data.offer_id);
		if (data.card_id) card.dataset.cardId = String(data.card_id);
		const options = optionsList.map(([value, label]) => `<option value="${value}"${value === kind ? " selected" : ""}>${label}</option>`).join("");
		card.innerHTML = `
			<div class="ticket-subtype-head">
				<div class="setup-form-group">
					<label>${nested ? "Sub-ticket type" : "Ticket type"}</label>
					<select class="setup-input subtype-kind-select">
						<option value=""${kind ? "" : " selected"}>${nested ? "Choose Early Bird or Coupon" : "Choose a ticket type"}</option>
						${options}
					</select>
				</div>
				<div class="ticket-subtype-actions">
					<button type="button" class="btn-add-package btn-add-group-line" hidden>+ Add group</button>
					<button type="button" class="btn-remove-package btn-remove-subtype" title="Remove">&times;</button>
				</div>
			</div>
			<div class="ticket-subtype-fields"></div>
		`;
		renderSubtypeFields(card, kind, data);
		card.querySelector(".subtype-kind-select").addEventListener("change", (e) => {
			const keep = {
				start: subtypeValue(card, "subtype-start-input"),
				end: subtypeValue(card, "subtype-end-input"),
				note: subtypeValue(card, "subtype-note-input"),
				applies_to: preferTargetId ? [preferTargetId] : couponTargetIds(data.applies_to)
			};
			renderSubtypeFields(card, e.target.value, keep);
			if (e.target.value === "coupon" && preferTargetId) {
				const list = card.querySelector(".coupon-target-list");
				if (list) list.dataset.savedValue = JSON.stringify([preferTargetId]);
			}
			updateTicketOfferPreview(card.closest(".ticket-tier-row"));
		});
		card.querySelector(".btn-add-group-line").addEventListener("click", () => {
			const list = card.querySelector(".group-line-list");
			if (!list) return;
			const line = createGroupLine();
			list.appendChild(line);
			const first = line.querySelector(".group-name-input");
			if (first) first.focus();
			updateTicketOfferPreview(card.closest(".ticket-tier-row"));
		});
		card.querySelector(".btn-remove-subtype").addEventListener("click", () => {
			const row = card.closest(".ticket-tier-row");
			card.remove();
			updateTicketOfferPreview(row);
			triggerManageAutoSave();
		});
		if (kind === "coupon" && preferTargetId && !(Array.isArray(data.applies_to) && data.applies_to.length)) {
			const list = card.querySelector(".coupon-target-list");
			if (list) list.dataset.savedValue = JSON.stringify([preferTargetId]);
		}
		return card;
	}

	function clearTicketTierRow(row) {
		if (!row) return;
		[".ticket-type-input", ".ticket-price-input", ".ticket-qty-input", ".ticket-offer-start-input", ".ticket-offer-end-input", ".ticket-max-input"].forEach((sel) => {
			const el = row.querySelector(sel);
			if (el) el.value = "";
		});
		row.dataset.offerId = newTicketSectionId();
		const list = row.querySelector(".ticket-subtype-list");
		if (list) list.innerHTML = "";
		updateTicketOfferPreview(row);
	}

	function ticketTargetsForCoupons() {
		const out = [];
		document.querySelectorAll("#ticketTiersRows .ticket-tier-row").forEach((row) => {
			const main = rowMainName(row);
			if (!main) return;
			const mainPrice = rowMainPrice(row);
			if (mainPrice !== null) out.push({ id: ensureOfferId(row), name: main, price: mainPrice });
			row.querySelectorAll(".ticket-subtype-card").forEach((card) => {
				if (!card.dataset.kind || card.dataset.kind === "coupon") return;
				cardOffers(row, card).forEach((offer) => {
					out.push({ id: ensureOfferId(offer.el), name: offer.name, price: offer.price });
				});
			});
		});
		return out;
	}

	function couponTargetIds(value) {
		if (Array.isArray(value)) return value.map((v) => String(v || "").trim()).filter(Boolean);
		const text = String(value || "").trim();
		if (!text) return [];
		if (text.startsWith("[")) {
			try { return couponTargetIds(JSON.parse(text)); } catch (_) { return []; }
		}
		return [text];
	}

	function selectedCouponTargets(list) {
		if (!list.dataset.rendered) return couponTargetIds(list.dataset.savedValue);
		return [...list.querySelectorAll(".coupon-target-input:checked")].map((box) => box.value);
	}

	function refreshCouponTargets() {
		const targets = ticketTargetsForCoupons();
		const signature = JSON.stringify(targets.map((t) => [t.id, t.name]));
		document.querySelectorAll("#ticketTiersRows .coupon-target-list").forEach((list) => {
			const chosen = selectedCouponTargets(list).filter((id) => targets.some((t) => t.id === id));
			if (list.dataset.signature !== signature) {
				list.innerHTML = `<label class="coupon-target-chip coupon-target-all"><input type="checkbox" class="coupon-target-all-input"${chosen.length ? "" : " checked"} /> All tickets</label>`
					+ targets.map((t) => `<label class="coupon-target-chip"><input type="checkbox" class="coupon-target-input" value="${attrEscape(t.id)}"${chosen.includes(t.id) ? " checked" : ""} /> ${attrEscape(t.name)}</label>`).join("");
				list.dataset.signature = signature;
				list.dataset.rendered = "1";
			}
			const card = list.closest(".ticket-subtype-card");
			const amount = Number(subtypeValue(card, "subtype-amount-input"));
			const amountBox = card.querySelector("[data-coupon-amount]");
			if (amountBox) amountBox.textContent = amount > 0 ? formatTicketRupees(amount) + " off each ticket" : "Enter an amount";
			const hint = card.querySelector("[data-subtype-computed]");
			if (!hint) return;
			const picked = targets.filter((t) => chosen.includes(t.id));
			if (!(amount > 0)) {
				hint.textContent = "Buyers type this code on the payment page to get the amount off.";
			} else if (!picked.length) {
				hint.textContent = "Works on every ticket: " + formatTicketRupees(amount) + " off each ticket bought with this code.";
			} else {
				hint.textContent = "Works only on: " + picked.map((t) => t.price !== null
					? t.name + " (" + formatTicketRupees(t.price) + " \u2192 " + formatTicketRupees(Math.max(0, t.price - amount)) + ")"
					: t.name).join(", ") + ".";
			}
		});
	}

	function bindCouponTargetClicks() {
		const host = document.getElementById("ticketTiersRows");
		if (!host || host.dataset.couponTargetsBound) return;
		host.dataset.couponTargetsBound = "1";
		host.addEventListener("change", (e) => {
			const box = e.target;
			if (!box || !box.closest) return;
			const list = box.closest(".coupon-target-list");
			if (!list) return;
			const all = list.querySelector(".coupon-target-all-input");
			const tickets = [...list.querySelectorAll(".coupon-target-input")];
			if (box.classList.contains("coupon-target-all-input")) {
				if (box.checked) tickets.forEach((item) => { item.checked = false; });
				else if (!tickets.some((item) => item.checked)) box.checked = true;
			} else if (all) {
				all.checked = !tickets.some((item) => item.checked);
			}
		}, true);
	}

	function updateTicketOfferPreview(row) {
		bindCouponTargetClicks();
		if (row) {
			row.querySelectorAll(".ticket-subtype-card").forEach((card) => {
				const kind = card.dataset.kind;
				if (kind === "early_bird") {
					const computed = card.querySelector("[data-subtype-computed]");
					if (!computed) return;
					const percent = Number(subtypeValue(card, "subtype-percent-input"));
					const base = earlyBirdBaseContext(card, row);
					if (base.price === null) {
						computed.textContent = base.fromStandard
							? "Set this Add ticket price first"
							: "Set the main ticket price first";
					} else if (!(percent >= 1 && percent <= 90)) {
						computed.textContent = formatTicketRupees(base.price) + " \u2014 enter 1 to 90%";
					} else {
						const unit = earlyBirdUnit(base.price, percent);
						computed.textContent = formatTicketRupees(unit) + " (" + formatTicketRupees(base.price - unit) + " off " + formatTicketRupees(base.price) + ")";
					}
				} else if (kind === "group") {
					card.querySelectorAll(".group-line").forEach((line) => {
						const computed = line.querySelector("[data-group-computed]");
						if (!computed) return;
						const people = Math.round(Number(line.querySelector(".group-people-input")?.value) || 0);
						const price = numberOrNull(line.querySelector(".group-price-input")?.value);
						computed.textContent = people >= 2 && price !== null
							? groupLineLabel(line) + ": " + formatTicketRupees(price) + " for " + people + " tickets (" + formatTicketRupees(price / people) + " each)."
							: "Enter how many tickets this group gets and the price for the whole group.";
					});
				}
			});
			const preview = row.querySelector(".ticket-offer-preview");
			if (preview) {
				const parts = [];
				const mainPrice = rowMainPrice(row);
				if (mainPrice !== null) parts.push((rowMainName(row) || "Main ticket") + " " + formatTicketRupees(mainPrice) + " per person");
				row.querySelectorAll(".ticket-subtype-list > .ticket-subtype-card, .ticket-subticket-list > .ticket-subtype-card").forEach((card) => {
					if (!card.dataset.kind || card.dataset.kind === "coupon") return;
					cardOffers(row, card).forEach((offer) => parts.push(offer.name));
				});
				const coupons = [...row.querySelectorAll('.ticket-subtype-card[data-kind="coupon"]')]
					.map((card) => subtypeValue(card, "subtype-code-input")).filter(Boolean);
				if (coupons.length) parts.push("Coupons: " + coupons.join(", "));
				preview.textContent = parts.length
					? "Buyers will see: " + parts.join(" \u00b7 ") + "."
					: "Add the main ticket name and price, then use Add ticket type — or Add Sub-ticket on an Add ticket for Early Bird / Coupon.";
			}
			refreshTicketTierSummary(row);
		}
		refreshCouponTargets();
	}

	function collectTicketsJson() {
		const rows = document.querySelectorAll(".ticket-tier-row");
		const out = [];
		rows.forEach((row) => {
			const name = rowMainName(row);
			if (!name) return;
			if (!row.dataset.sectionId) row.dataset.sectionId = newTicketSectionId();
			const mainId = ensureOfferId(row);
			const maxRaw = row.querySelector(".ticket-max-input")?.value;
			const shared = {
				qty: Number(row.querySelector(".ticket-qty-input")?.value || 0),
				sales_start: toIstIsoFromDatetimeLocal(row.querySelector(".ticket-offer-start-input")?.value || "") || null,
				sales_end: toIstIsoFromDatetimeLocal(row.querySelector(".ticket-offer-end-input")?.value || "") || null,
				is_active: true,
				members_only: !!(row.querySelector(".ticket-members-input") && row.querySelector(".ticket-members-input").checked),
				section_id: row.dataset.sectionId
			};
			if (maxRaw !== undefined && String(maxRaw).trim() !== "") shared.max_per_order = Number(maxRaw);
			const mainPrice = rowMainPrice(row);
			if (mainPrice !== null) {
				out.push(Object.assign({
					name,
					ticket_kind: "main",
					pricing_type: "per_person",
					unit_price: mainPrice,
					price: mainPrice,
					offer_id: mainId
				}, shared));
			}
			row.querySelectorAll(".ticket-subtype-card").forEach((card) => {
				const kind = card.dataset.kind;
				if (!kind || kind === "coupon") return;
				const base = {
					ticket_kind: kind,
					section_id: shared.section_id,
					is_active: shared.is_active,
					members_only: shared.members_only,
					sales_start: toIstIsoFromDatetimeLocal(subtypeValue(card, "subtype-start-input")) || shared.sales_start,
					sales_end: toIstIsoFromDatetimeLocal(subtypeValue(card, "subtype-end-input")) || shared.sales_end
				};
				if (shared.max_per_order) base.max_per_order = shared.max_per_order;
				const note = subtypeValue(card, "subtype-note-input");
				if (note) base.price_note = note;
				if (kind === "early_bird") {
					const percent = Math.round(Number(subtypeValue(card, "subtype-percent-input")) || 0);
					if (!percent) return;
					const baseCtx = earlyBirdBaseContext(card, row);
					const unit = baseCtx.price !== null ? earlyBirdUnit(baseCtx.price, percent) : 0;
					out.push(Object.assign(base, {
						offer_id: ensureOfferId(card),
						name: cardOffers(row, card)[0].name,
						pricing_type: "per_person",
						unit_price: unit,
						price: unit,
						discount_percent: percent,
						base_offer_id: baseCtx.offerId || mainId,
						qty: shared.qty
					}));
				} else if (kind === "group") {
					cardOffers(row, card).forEach((offer) => {
						const price = offer.price !== null ? offer.price : 0;
						out.push(Object.assign({}, base, {
							offer_id: ensureOfferId(offer.el),
							group_card_id: card.dataset.cardId || "",
							name: offer.name,
							pricing_type: "package",
							package_quantity: offer.people,
							package_price: price,
							price,
							qty: shared.qty
						}));
					});
				} else if (kind === "standard") {
					const ticketName = subtypeValue(card, "subtype-name-input");
					if (!ticketName) return;
					const price = Number(subtypeValue(card, "subtype-price-input") || 0);
					out.push(Object.assign(base, {
						offer_id: ensureOfferId(card),
						name: ticketName,
						pricing_type: "per_person",
						unit_price: price,
						price,
						qty: Number(subtypeValue(card, "subtype-qty-input") || 0)
					}));
				}
			});
		});
		return out;
	}

	function collectCouponsJson() {
		const targets = ticketTargetsForCoupons();
		const out = [];
		document.querySelectorAll("#ticketTiersRows .ticket-tier-row").forEach((row) => {
			row.querySelectorAll('.ticket-subtype-card[data-kind="coupon"]').forEach((card) => {
				const code = subtypeValue(card, "subtype-code-input").toUpperCase();
				const amount = Number(subtypeValue(card, "subtype-amount-input"));
				if (!COUPON_CODE_RE.test(code) || !(amount > 0)) return;
				const list = card.querySelector(".coupon-target-list");
				const picked = list ? targets.filter((t) => selectedCouponTargets(list).includes(t.id)) : [];
				out.push({
					code,
					amount,
					applies_to: picked.map((t) => t.id),
					applies_to_names: picked.map((t) => t.name),
					sales_start: toIstIsoFromDatetimeLocal(subtypeValue(card, "subtype-start-input")) || null,
					sales_end: toIstIsoFromDatetimeLocal(subtypeValue(card, "subtype-end-input")) || null,
					note: subtypeValue(card, "subtype-note-input"),
					section_id: row.dataset.sectionId || ""
				});
			});
		});
		return out;
	}

	function validateTicketTypes() {
		const codes = new Set();
		const rows = [...document.querySelectorAll("#ticketTiersRows .ticket-tier-row")];
		for (const row of rows) {
			const main = rowMainName(row) || "this ticket";
			const names = new Set();
			if (rowMainName(row)) names.add(rowMainName(row).toLowerCase());
			for (const card of row.querySelectorAll(".ticket-subtype-card")) {
				const kind = card.dataset.kind;
				if (!kind) continue;
				const start = subtypeValue(card, "subtype-start-input");
				const end = subtypeValue(card, "subtype-end-input");
				if (start && end && new Date(end).getTime() <= new Date(start).getTime()) {
					return { el: card.querySelector(".subtype-end-input"), msg: "An offer end time must be after its start time." };
				}
				if (kind === "early_bird") {
					const percent = Number(subtypeValue(card, "subtype-percent-input"));
					const baseCtx = earlyBirdBaseContext(card, row);
					if (baseCtx.price === null) {
						return {
							el: baseCtx.priceEl || row.querySelector(".ticket-price-input"),
							msg: baseCtx.fromStandard
								? "Early Bird needs the Add ticket price first."
								: ("Early Bird needs the main ticket price for " + main + ".")
						};
					}
					if (!(percent >= 1 && percent <= 90)) return { el: card.querySelector(".subtype-percent-input"), msg: "Early Bird discount must be between 1% and 90%." };
				} else if (kind === "group") {
					for (const offer of cardOffers(row, card)) {
						if (!(offer.people >= 2)) return { el: offer.el.querySelector(".group-people-input"), msg: "Each group needs at least 2 tickets." };
						if (offer.price === null || offer.price < 0) return { el: offer.el.querySelector(".group-price-input"), msg: "Enter the price for " + offer.name + "." };
					}
				} else if (kind === "standard") {
					if (!subtypeValue(card, "subtype-name-input")) return { el: card.querySelector(".subtype-name-input"), msg: "Enter a name for the added ticket, for example VIP Pass." };
					const price = numberOrNull(subtypeValue(card, "subtype-price-input"));
					if (price === null || price < 0) return { el: card.querySelector(".subtype-price-input"), msg: "Enter a price for " + subtypeValue(card, "subtype-name-input") + "." };
				} else if (kind === "coupon") {
					const code = subtypeValue(card, "subtype-code-input").toUpperCase();
					if (!COUPON_CODE_RE.test(code)) return { el: card.querySelector(".subtype-code-input"), msg: "Coupon code must be 3 to 30 letters or numbers (dash and underscore allowed)." };
					if (codes.has(code)) return { el: card.querySelector(".subtype-code-input"), msg: "Coupon code " + code + " is used more than once." };
					codes.add(code);
					if (!(Number(subtypeValue(card, "subtype-amount-input")) > 0)) return { el: card.querySelector(".subtype-amount-input"), msg: "Enter the amount coupon " + code + " takes off each ticket." };
					continue;
				}
				for (const offer of cardOffers(row, card)) {
					const key = offer.name.toLowerCase();
					if (names.has(key)) {
						const field = offer.el.querySelector(".group-name-input, .subtype-name-input");
						return { el: field, msg: "Two tickets are both called \"" + offer.name + "\". Give each one a different name." };
					}
					names.add(key);
				}
			}
		}
		return null;
	}

	function subtypeWindowFields(ticket, mainStart, mainEnd) {
		const start = ticket.sales_start || "";
		const end = ticket.sales_end || "";
		const inherited = String(start) === String(mainStart || "") && String(end) === String(mainEnd || "");
		return {
			start: inherited ? "" : isoToDatetimeLocal(start),
			end: inherited ? "" : isoToDatetimeLocal(end),
			note: ticket.price_note || ""
		};
	}

	function groupSavedTicketSections(tickets) {
		const order = [];
		const map = new Map();
		(tickets || []).forEach((ticket) => {
			const key = ticket.section_id || ("solo:" + (ticket.offer_id || ticket.name || order.length));
			if (!map.has(key)) {
				map.set(key, {
					name: "",
					price: "",
					qty: ticket.qty != null ? ticket.qty : (ticket.quantity != null ? ticket.quantity : ""),
					start: "",
					end: "",
					hasMain: false,
					rawSubs: [],
					offer: {
						section_id: ticket.section_id || "",
						subs: [],
						max_per_order: ticket.max_per_order,
						is_active: ticket.is_active !== false,
						members_only: ticket.members_only === true,
						offer_id: ""
					}
				});
				order.push(key);
			}
			const section = map.get(key);
			const kind = String(ticket.ticket_kind || "");
			const isSub = kind === "early_bird" || kind === "group" || kind === "standard"
				|| (!kind && ticket.pricing_type === "package")
				|| (!kind && section.hasMain);
			if (isSub) {
				section.rawSubs.push(ticket);
				return;
			}
			section.hasMain = true;
			section.name = ticket.name || ticket.ticket_name || ticket.type || "";
			section.price = ticket.unit_price != null ? ticket.unit_price : (ticket.price != null ? ticket.price : "");
			section.qty = ticket.qty != null ? ticket.qty : (ticket.quantity != null ? ticket.quantity : section.qty);
			section.start = ticket.sales_start || ticket.offer_start || ticket.sale_start || "";
			section.end = ticket.sales_end || ticket.offer_end || ticket.sale_end || "";
			section.offer.max_per_order = ticket.max_per_order;
			section.offer.is_active = ticket.is_active !== false;
			section.offer.offer_id = ticket.offer_id || "";
		});
		return order.map((key) => {
			const section = map.get(key);
			if (!section.hasMain && section.rawSubs.length) {
				const first = section.rawSubs[0];
				section.name = String(first.name || "").replace(/\s\u00b7\s.*$/, "") || first.name || "";
				section.start = first.sales_start || "";
				section.end = first.sales_end || "";
				section.offer.max_per_order = first.max_per_order;
				section.offer.is_active = first.is_active !== false;
			}
			const prefix = section.name ? section.name + " \u00b7 " : "";
			const stripPrefix = (name) => {
				const text = String(name || "");
				return prefix && text.startsWith(prefix) ? text.slice(prefix.length) : text;
			};
			const stripAnyPrefix = (name) => {
				const text = String(name || "");
				const idx = text.lastIndexOf(" \u00b7 ");
				return idx >= 0 ? text.slice(idx + 3) : text;
			};
			const groupCards = new Map();
			const standardsById = new Map();
			const deferredEarly = [];
			section.rawSubs.forEach((ticket) => {
				const kind = ticket.ticket_kind || (ticket.pricing_type === "package" ? "group" : "standard");
				const win = subtypeWindowFields(ticket, section.start, section.end);
				if (kind === "early_bird") {
					deferredEarly.push({ ticket, win });
					return;
				}
				if (kind === "group") {
					const people = ticket.package_quantity;
					const label = stripPrefix(ticket.name);
					const line = {
						offer_id: ticket.offer_id || "",
						label: label === ("Group of " + people) ? "" : label,
						people: people != null ? people : "",
						price: ticket.package_price != null ? ticket.package_price : (ticket.price != null ? ticket.price : "")
					};
					const cardKey = ticket.group_card_id || "legacy";
					if (!groupCards.has(cardKey)) {
						const card = { kind: "group", data: Object.assign(win, { card_id: ticket.group_card_id || "", lines: [] }) };
						groupCards.set(cardKey, card);
						section.offer.subs.push(card);
					}
					groupCards.get(cardKey).data.lines.push(line);
				} else {
					const sub = { kind: "standard", data: Object.assign(win, {
						offer_id: ticket.offer_id || "",
						name: ticket.name || "",
						price: ticket.unit_price != null ? ticket.unit_price : (ticket.price != null ? ticket.price : ""),
						qty: ticket.qty != null && Number(ticket.qty) > 0 ? ticket.qty : "",
						subtickets: []
					}) };
					section.offer.subs.push(sub);
					if (ticket.offer_id) standardsById.set(String(ticket.offer_id), sub);
				}
			});
			deferredEarly.forEach(({ ticket, win }) => {
				const labelRaw = stripAnyPrefix(ticket.name);
				const data = Object.assign({}, win, {
					offer_id: ticket.offer_id || "",
					label: labelRaw === "Early Bird" ? "" : labelRaw,
					percent: ticket.discount_percent != null ? ticket.discount_percent : ""
				});
				const parent = standardsById.get(String(ticket.base_offer_id || ""));
				if (parent) parent.data.subtickets.push({ kind: "early_bird", data });
				else section.offer.subs.push({ kind: "early_bird", data });
			});
			return section;
		});
	}

	function placeSavedCoupons(coupons) {
		const rows = [...document.querySelectorAll("#ticketTiersRows .ticket-tier-row")];
		if (!rows.length || !Array.isArray(coupons)) return;
		rows.forEach((row) => row.querySelectorAll('.ticket-subtype-card[data-kind="coupon"]').forEach((card) => card.remove()));
		coupons.forEach((coupon) => {
			if (!coupon || !coupon.code) return;
			const row = rows.find((r) => r.dataset.sectionId && r.dataset.sectionId === coupon.section_id) || rows[0];
			const list = row.querySelector(".ticket-subtype-list");
			if (!list) return;
			list.appendChild(createSubtypeCard("coupon", {
				code: coupon.code,
				amount: coupon.amount,
				applies_to: couponTargetIds(coupon.applies_to),
				start: isoToDatetimeLocal(coupon.sales_start || ""),
				end: isoToDatetimeLocal(coupon.sales_end || ""),
				note: coupon.note || ""
			}));
		});
		rows.forEach((row) => updateTicketOfferPreview(row));
	}

	function collectAgendaJson() {
		const rows = document.querySelectorAll(".agenda-row");
		const out = [];
		rows.forEach((row) => {
			const title = row.querySelector(".agenda-title-input")?.value?.trim();
			if (!title) return;
			out.push({
				time: row.querySelector(".agenda-time-input")?.value?.trim() || "",
				title,
				speaker: row.querySelector(".agenda-speaker-input")?.value?.trim() || ""
			});
		});
		return out;
	}

	function getAuthHeaders() {
		const token = window.JodAuth ? window.JodAuth.getToken() : null;
		return token ? { "Authorization": `Bearer ${token}` } : {};
	}

	const ALLOWED_IMAGE_EXTS = [".jpg", ".jpeg", ".png", ".webp"];
	const ALLOWED_IMAGE_MIMES = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
	const IMAGE_TYPE_MSG = "Your image is not in this standard file type. Please use JPG, JPEG, PNG, or WEBP.";
	const KB = 1024;
	const MB = 1024 * 1024;
	/* Recommended band through the maximum upload. Files outside this window are rejected. */
	const IMAGE_FILE_LIMITS = {
		banner: { min: 500 * KB, max: 5 * MB, recommended: "500 KB\u20131 MB", maximum: "5 MB" },
		details_banner: { min: 500 * KB, max: 5 * MB, recommended: "500 KB\u20131 MB", maximum: "5 MB" },
		card_image: { min: 200 * KB, max: 2 * MB, recommended: "200\u2013500 KB", maximum: "2 MB" },
		profile: { min: 100 * KB, max: 2 * MB, recommended: "100\u2013300 KB", maximum: "2 MB" },
		gallery: { min: 500 * KB, max: 5 * MB, recommended: "500 KB\u20131.5 MB", maximum: "5 MB" },
		sponsor_logo: { min: 50 * KB, max: 1 * MB, recommended: "50\u2013200 KB", maximum: "1 MB" },
		artist_photo: { min: 200 * KB, max: 2 * MB, recommended: "200\u2013500 KB", maximum: "2 MB" },
		ticket: { min: 200 * KB, max: 3 * MB, recommended: "200\u2013800 KB", maximum: "3 MB" },
		ticket_bg: { min: 1 * MB, max: 5 * MB, recommended: "1\u20135 MB", maximum: "5 MB" },
		document: { min: 500 * KB, max: 5 * MB, recommended: "500 KB\u20132 MB", maximum: "5 MB" },
	};
	const BANNER_TARGET_W = 1200;
	const BANNER_TARGET_H = 600;
	const BANNER_DIM_MSG = "Your image is not in this standard size. Use 1200 \u00d7 600 px. Up to 99 px higher or lower is allowed; 100 px or more off will be rejected.";
	const CARD_TARGET_W = 400;
	const CARD_TARGET_H = 200;
	const CARD_DIM_MSG = "Your image is not in this standard size. Use 400 \u00d7 200 px. Up to 99 px higher or lower is allowed; 100 px or more off will be rejected.";
	/* Match ticket canvas designSize() in ticket-canvas.js */
	const TICKET_BG_PORTRAIT_W = 570;
	const TICKET_BG_PORTRAIT_H = 760;
	const TICKET_BG_LANDSCAPE_W = 760;
	const TICKET_BG_LANDSCAPE_H = 291;
	const TICKET_BG_PORTRAIT_MSG = "Your image is not in this standard size. Portrait / default tickets need 570 \u00d7 760 px. Up to 99 px higher or lower is allowed; 100 px or more off will be rejected.";
	const TICKET_BG_LANDSCAPE_MSG = "Your image is not in this standard size. Landscape tickets need 760 \u00d7 291 px. Up to 99 px higher or lower is allowed; 100 px or more off will be rejected.";

	function imageFileLimit(limitKey) {
		return IMAGE_FILE_LIMITS[limitKey] || IMAGE_FILE_LIMITS.gallery;
	}

	function imageFileSizeMessage(fileSize, limit) {
		const range = "Use " + limit.recommended + ", and no larger than " + limit.maximum + ".";
		if (fileSize > limit.max) return "This file is too large. Maximum is " + limit.maximum + ". " + range;
		if (fileSize < limit.min) return "This file is too small. " + range;
		return "";
	}

	function hasAllowedImageMagicBytes(bytes) {
		if (!bytes || bytes.length < 12) return false;
		const jpeg = bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF;
		const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47;
		const webp = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
			&& bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
		return jpeg || png || webp;
	}

	async function validateImageFile(file, options) {
		const opts = options || {};
		if (!file) throw new Error(IMAGE_TYPE_MSG);

		const name = String(file.name || "").toLowerCase();
		const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
		const mime = String(file.type || "").toLowerCase();
		const extOk = ALLOWED_IMAGE_EXTS.includes(ext);
		const mimeOk = !mime || mime === "application/octet-stream" || ALLOWED_IMAGE_MIMES.includes(mime);
		if (!extOk || !mimeOk) throw new Error(IMAGE_TYPE_MSG);

		const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
		if (!hasAllowedImageMagicBytes(header)) throw new Error(IMAGE_TYPE_MSG);

		const limit = imageFileLimit(opts.limitKey);
		const sizeMsg = imageFileSizeMessage(file.size, limit);
		if (sizeMsg) throw new Error(sizeMsg);

		if (opts.requireBannerSize) {
			await assertImagePixelSize(file, BANNER_TARGET_W, BANNER_TARGET_H, BANNER_DIM_MSG);
		}
		if (opts.requireCardSize) {
			await assertImagePixelSize(file, CARD_TARGET_W, CARD_TARGET_H, CARD_DIM_MSG);
		}
		if (opts.requireTicketBgSize) {
			const portrait = String(opts.ticketBgOrientation || "").toLowerCase() === "portrait";
			await assertImagePixelSize(
				file,
				portrait ? TICKET_BG_PORTRAIT_W : TICKET_BG_LANDSCAPE_W,
				portrait ? TICKET_BG_PORTRAIT_H : TICKET_BG_LANDSCAPE_H,
				portrait ? TICKET_BG_PORTRAIT_MSG : TICKET_BG_LANDSCAPE_MSG
			);
		}
	}

	function assertImagePixelSize(file, targetW, targetH, message) {
		return new Promise((resolve, reject) => {
				const url = URL.createObjectURL(file);
				const img = new Image();
				img.onload = () => {
					URL.revokeObjectURL(url);
				const widthOff = Math.abs(img.naturalWidth - targetW);
				const heightOff = Math.abs(img.naturalHeight - targetH);
				if (widthOff >= 100 || heightOff >= 100) reject(new Error(message));
				else resolve();
				};
				img.onerror = () => {
					URL.revokeObjectURL(url);
					reject(new Error(IMAGE_TYPE_MSG));
				};
				img.src = url;
			});
	}

	function formatDesignUploadError(err) {
		const msg = err && err.message ? String(err.message) : "";
		if (/standard file type|wrong file type|valid image file|jpg, jpeg, png/i.test(msg)) {
			return IMAGE_TYPE_MSG;
		}
			if (/1200/.test(msg)) return BANNER_DIM_MSG;
		if (/400/.test(msg) && /200/.test(msg)) return CARD_DIM_MSG;
		if (/too large|too small|Maximum is/i.test(msg)) return msg;
		if (/failed to fetch|networkerror|load failed/i.test(msg)) {
			return "Could not upload the image. Check your connection and try again.";
		}
		return msg || IMAGE_TYPE_MSG;
	}

	function setInlineUploadError(hostEl, message) {
		if (!hostEl) return;
		let el = hostEl.querySelector(":scope > .design-upload-error");
		if (!el) {
			el = document.createElement("p");
			el.className = "design-upload-error";
			el.setAttribute("role", "alert");
			el.style.cssText = "margin:0.45rem 0 0; font-size:0.82rem; font-weight:600; color:#dc2626; line-height:1.4;";
			hostEl.appendChild(el);
		}
		el.textContent = message || "";
		el.style.display = message ? "block" : "none";
	}

	async function uploadDesignAsset(file, assetType, options) {
		if (!file || !email) throw new Error("Missing file or organizer email.");
		const opts = options || {};
		const isTicketBg = assetType === "ticket_bg";
		const isVideo = assetType === "ad_video";
		if (!isVideo) {
			await validateImageFile(file, {
				requireBannerSize: assetType === "banner" || assetType === "details_banner",
				requireCardSize: assetType === "card_image",
				requireTicketBgSize: isTicketBg || !!opts.requireTicketBgSize,
				ticketBgOrientation: opts.ticketBgOrientation || "landscape",
				limitKey: assetType === "ad_image" ? "gallery" : assetType
			});
		} else {
			const name = String(file.name || "").toLowerCase();
			const mime = String(file.type || "").toLowerCase();
			const okExt = /\.(mp4|webm|mov)$/i.test(name);
			const okMime = !mime || mime.startsWith("video/");
			if (!okExt || !okMime) throw new Error("Use MP4, WEBM, or MOV for ad videos.");
			const maxBytes = 40 * 1024 * 1024;
			if (file.size > maxBytes) throw new Error("Ad video must be 40 MB or smaller.");
			if (file.size < 50 * 1024) throw new Error("Ad video looks too small. Please upload a real video file.");
		}
		const fd = new FormData();
		fd.append("email", email);
		fd.append("asset_type", assetType);
		fd.append("file", file);
		if (activeEventId) fd.append("event_id", String(activeEventId));
		let res;
		try {
			res = await fetch(`${HOST_EVENTS_API_BASE}/upload-asset`, {
				method: "POST",
				headers: getAuthHeaders(),
				body: fd
			});
		} catch (networkErr) {
			throw new Error(isVideo ? "Could not upload the video. Check your connection and try again." : "Could not upload the image. Check your connection and try again.");
		}
		const data = await res.json().catch(() => ({}));
		if (!res.ok) {
			const detail = data.detail;
			const text = typeof detail === "string" ? detail : (isVideo ? "Could not upload video." : IMAGE_TYPE_MSG);
			throw new Error(text);
		}
		return data.file_url;
	}

	function collectSponsorDetails() {
		const rows = document.querySelectorAll("#sponsorsRows .sponsor-row");
		const out = [];
		rows.forEach(row => {
			const name = row.querySelector(".sponsor-name-input")?.value?.trim();
			if (!name) return;
			const tierEl = row.querySelector(".sponsor-tier-select") || row.querySelector(".sponsor-tier-input");
			out.push({
				name,
				tier: tierEl ? tierEl.value : "",
				logo_url: row.dataset.logoUrl || ""
			});
		});
		return out;
	}

	function collectSpeakerDetails() {
		const rows = document.querySelectorAll("#artistsRows .artist-row");
		const out = [];
		rows.forEach(row => {
			const name = row.querySelector(".artist-name-input")?.value?.trim();
			if (!name) return;
			out.push({
				name,
				role: row.querySelector(".artist-role-input")?.value?.trim() || "",
				photo_url: row.dataset.photoUrl || ""
			});
		});
		return out;
	}

	const EVENT_CATEGORY_OTHERS = "__others__";
	const EVENT_CATEGORY_PRESETS = new Set([
		"Sports",
		"Conferences",
		"Performances",
		"Parties",
		"Workshops",
		"Experiences",
		"Expositions"
	]);

	function syncEventCategoryCustomVisibility(focusCustom) {
		const select = document.getElementById("eventCategorySelect");
		const wrap = document.getElementById("eventCategoryCustomWrap");
		const custom = document.getElementById("eventCategoryCustom");
		if (!select || !wrap) return;
		const isOther = select.value === EVENT_CATEGORY_OTHERS;
		wrap.hidden = !isOther;
		if (!isOther && custom) custom.value = "";
		if (isOther && focusCustom && custom) custom.focus();
	}

	function collectEventCategory() {
		const select = document.getElementById("eventCategorySelect");
		const custom = document.getElementById("eventCategoryCustom");
		if (!select) return "";
		if (select.value === EVENT_CATEGORY_OTHERS) {
			return (custom && custom.value.trim()) || "";
		}
		return String(select.value || "").trim();
	}

	function applyEventCategory(category) {
		const select = document.getElementById("eventCategorySelect");
		const custom = document.getElementById("eventCategoryCustom");
		const wrap = document.getElementById("eventCategoryCustomWrap");
		if (!select) return;
		const value = String(category || "").trim();
		if (!value) {
			select.value = "";
			if (custom) custom.value = "";
			if (wrap) wrap.hidden = true;
			return;
		}
		if (EVENT_CATEGORY_PRESETS.has(value) || Array.from(select.options).some((opt) => opt.value === value && opt.value !== EVENT_CATEGORY_OTHERS)) {
			select.value = value;
			if (custom) custom.value = "";
			if (wrap) wrap.hidden = true;
			return;
		}
		select.value = EVENT_CATEGORY_OTHERS;
		if (custom) custom.value = value;
		if (wrap) wrap.hidden = false;
	}

	function collectPerformersTitle() {
		const select = document.getElementById("performersTitleSelect");
		const custom = document.getElementById("performersTitleCustom");
		if (!select) return "";
		if (select.value === "__other__") {
			return (custom && custom.value.trim()) || "";
		}
		return String(select.value || "").trim();
	}

	function syncPerformersTitleCustomVisibility() {
		const select = document.getElementById("performersTitleSelect");
		const custom = document.getElementById("performersTitleCustom");
		if (!select || !custom) return;
		const isOther = select.value === "__other__";
		custom.hidden = !isOther;
		if (isOther) custom.focus();
	}

	function applyPerformersTitle(title) {
		const select = document.getElementById("performersTitleSelect");
		const custom = document.getElementById("performersTitleCustom");
		if (!select) return;
		const value = String(title || "").trim();
		if (!value) {
			select.value = "";
			if (custom) {
				custom.value = "";
				custom.hidden = true;
			}
			return;
		}
		const match = Array.from(select.options).find((opt) => opt.value === value);
		if (match && value !== "__other__") {
			select.value = value;
			if (custom) {
				custom.value = "";
				custom.hidden = true;
			}
			return;
		}
		select.value = "__other__";
		if (custom) {
			custom.value = value;
			custom.hidden = false;
		}
	}

	function currentPerPersonLimit() {
		let limit = Number(document.getElementById("ticketPerPersonLimitInput")?.value || 4);
		if (!Number.isFinite(limit)) limit = 4;
		return Math.max(2, Math.min(20, Math.round(limit)));
	}

	function normalizeBulkOffers(raw, limit) {
		const cap = Math.max(2, Math.min(20, Number(limit) || 20));
		const byCount = new Map();
		(Array.isArray(raw) ? raw : []).forEach((item) => {
			const tickets = Math.round(Number(item && item.tickets));
			const percent = Math.round(Number(item && item.percent));
			if (!Number.isFinite(tickets) || tickets < 2 || tickets > cap) return;
			if (!Number.isFinite(percent) || percent < 1 || percent > 90) return;
			byCount.set(tickets, percent);
		});
		return Array.from(byCount.entries())
			.sort((a, b) => a[0] - b[0])
			.slice(0, 5)
			.map(([tickets, percent]) => ({ tickets, percent }));
	}

	function readBulkOfferInputs() {
		const rows = document.querySelectorAll("#bulkOfferRows .bulk-offer-row");
		const raw = [];
		rows.forEach((row) => {
			raw.push({
				tickets: row.querySelector(".bulk-offer-tickets")?.value,
				percent: row.querySelector(".bulk-offer-percent")?.value
			});
		});
		return normalizeBulkOffers(raw, currentPerPersonLimit());
	}

	function sampleTicketForBulkPreview() {
		const row = document.querySelector("#ticketTiersRows .ticket-tier-row");
		if (!row) return null;
		const name = String(row.querySelector(".ticket-type-input")?.value || "").trim();
		const price = Number(row.querySelector(".ticket-price-input")?.value);
		if (!Number.isFinite(price) || price <= 0) return null;
		return { name: name || "Ticket", price };
	}

	function formatBulkRupees(amount) {
		const n = Math.round(Number(amount) || 0);
		return "\u20b9" + n.toLocaleString("en-IN");
	}

	function renderBulkOfferPreview() {
		const host = document.getElementById("bulkOfferPreview");
		if (!host) return;
		const offers = readBulkOfferInputs();
		if (!offers.length) {
			host.innerHTML = "";
			return;
		}
		const sample = sampleTicketForBulkPreview();
		const rows = offers.map((offer) => {
			const total = sample
				? Math.round(sample.price * offer.tickets * (100 - offer.percent) / 100)
				: 0;
			const totalCell = sample
				? formatBulkRupees(total) + " total"
				: "Set a ticket price in section 3 to see the total";
			return "<tr><td>Group of " + offer.tickets + "</td><td>" + offer.percent + "% off</td><td>" + totalCell + "</td></tr>";
		}).join("");
		const caption = sample
			? "Example on " + sample.name + " (" + formatBulkRupees(sample.price) + " per ticket)"
			: "The highest group the buyer reaches applies to the whole purchase.";
		host.innerHTML = "<p class=\"ticket-offer-hint\" style=\"margin:0.75rem 0 0.4rem;\">" + caption + "</p>"
			+ "<table class=\"bulk-offer-table\"><thead><tr><th>Ticket group</th><th>Offer</th><th>Price</th></tr></thead><tbody>"
			+ rows + "</tbody></table>";
	}

	let bulkOfferRendering = false;

	function bulkOfferRowHtml(offer, limit) {
		const tickets = offer && offer.tickets ? offer.tickets : "";
		const percent = offer && offer.percent ? offer.percent : "";
		return "<div class=\"bulk-offer-row\">"
			+ "<label>Number of tickets<input type=\"number\" class=\"setup-input bulk-offer-tickets\" min=\"2\" max=\"" + limit + "\" value=\"" + tickets + "\" /></label>"
			+ "<label>Percentage off<input type=\"number\" class=\"setup-input bulk-offer-percent\" min=\"1\" max=\"90\" value=\"" + percent + "\" /></label>"
			+ "<button type=\"button\" class=\"bulk-offer-remove\">Remove</button>"
			+ "</div>";
	}

	function renderBulkOfferRows(offers) {
		const host = document.getElementById("bulkOfferRows");
		if (!host || bulkOfferRendering) return;
		bulkOfferRendering = true;
		const limit = currentPerPersonLimit();
		const list = normalizeBulkOffers(offers, limit);
		host.innerHTML = list.map((offer) => bulkOfferRowHtml(offer, limit)).join("");
		bulkOfferRendering = false;
		renderBulkOfferPreview();
	}

	function collectPoliciesJson() {
		const modeEl = document.getElementById("ticketPurchaseModeInput");
		const mode = (modeEl && modeEl.value === "multiple") ? "multiple" : "single";
		let limit = currentPerPersonLimit();
		if (mode === "single") limit = 1;
		const note = String(document.getElementById("ticketPriceNoteInput")?.value || "").trim().slice(0, 200);
		const purchase = { mode, per_person_limit: limit };
		if (mode === "multiple") {
			const offers = readBulkOfferInputs();
			if (offers.length) purchase.bulk_offers = offers;
		}
		if (note) purchase.price_note = note;
		return {
			event_policy: document.getElementById("policyEventInput")?.value?.trim() || "",
			cancellation_policy: document.getElementById("policyCancellationInput")?.value?.trim() || "",
			refund_policy: document.getElementById("policyRefundInput")?.value?.trim() || "",
			terms_and_conditions: document.getElementById("policyTermsInput")?.value?.trim() || "",
			privacy_policy: document.getElementById("policyPrivacyInput")?.value?.trim() || "",
			age_policy: document.getElementById("policyAgeInput")?.value?.trim() || "",
			_ticket_purchase: purchase,
			_coupons: collectCouponsJson()
		};
	}

	function applyTicketPurchaseMode(mode, limit, priceNote, offers) {
		const normalized = mode === "multiple" ? "multiple" : "single";
		const modeEl = document.getElementById("ticketPurchaseModeInput");
		if (modeEl) modeEl.value = normalized;
		document.querySelectorAll("#ticketModePills .ticket-mode-pill").forEach((pill) => {
			pill.classList.toggle("active", pill.getAttribute("data-ticket-mode") === normalized);
		});
		const wrap = document.getElementById("ticketPerPersonLimitWrap");
		if (wrap) wrap.hidden = normalized !== "multiple";
		const limitEl = document.getElementById("ticketPerPersonLimitInput");
		if (limitEl && normalized === "multiple") {
			const n = Number(limit);
			limitEl.value = String(Number.isFinite(n) && n >= 2 ? Math.min(20, Math.round(n)) : 4);
		}
		if (Array.isArray(offers)) renderBulkOfferRows(offers);
		else if (normalized === "multiple") renderBulkOfferPreview();
		if (typeof priceNote === "string") {
			const noteEl = document.getElementById("ticketPriceNoteInput");
			if (noteEl) noteEl.value = priceNote;
		}
	}

	function populatePoliciesFromJson(policies) {
		if (!policies || typeof policies !== "object") return;
		const map = [
			["policyEventInput", "event_policy"],
			["policyCancellationInput", "cancellation_policy"],
			["policyRefundInput", "refund_policy"],
			["policyTermsInput", "terms_and_conditions"],
			["policyPrivacyInput", "privacy_policy"],
			["policyAgeInput", "age_policy"]
		];
		map.forEach(([id, key]) => {
			const el = document.getElementById(id);
			if (el && policies[key]) el.value = policies[key];
		});
		const purchase = policies._ticket_purchase;
		if (purchase && typeof purchase === "object") {
			applyTicketPurchaseMode(purchase.mode || "single", purchase.per_person_limit, purchase.price_note || "", purchase.bulk_offers || []);
		}
	}

	function populateDesignRows(sponsors, speakers) {
		const sRows = document.getElementById("sponsorsRows");
		const aRows = document.getElementById("artistsRows");
		if (sRows) {
			sRows.innerHTML = "";
			const list = (sponsors && sponsors.length) ? sponsors : [{}];
			list.forEach(s => sRows.appendChild(createSponsorRowHtml(s.name || "", s.tier || "Title Sponsor", s.logo_url || "")));
		}
		if (aRows) {
			aRows.innerHTML = "";
			const list = (speakers && speakers.length) ? speakers : [{}];
			list.forEach(s => aRows.appendChild(createArtistRowHtml(s.name || "", s.role || "", s.photo_url || "")));
		}
	}

	const currentUser = window.JodAuth ? window.JodAuth.getUser() : null;
	const urlParams = new URLSearchParams(window.location.search);
	const isAdminEmbed = urlParams.get("adminEmbed") === "1"
		|| document.documentElement.classList.contains("admin-embed");
	const isAdminUser = Boolean(
		currentUser && (
			currentUser.is_admin
			|| currentUser.is_super_admin
			|| (window.JodAuth && typeof window.JodAuth.isAdminUser === "function" && window.JodAuth.isAdminUser(currentUser))
		)
	);
	if (isAdminEmbed) {
		document.documentElement.classList.add("admin-embed");
		document.body.classList.add("admin-embed");
	}
	let email = (currentUser && currentUser.email)
		? currentUser.email
		: (urlParams.get("email") || sessionStorage.getItem("verified_organizer_email") || "");

	// Global error hook for diagnostics during development
	try {
		window.addEventListener('error', (ev) => {
			try { console.error('Uncaught error:', ev.message, ev.filename + ':' + ev.lineno, ev.error); } catch (_) {}
		});
	} catch (_) {}

	if (!email) {
		window.location.replace("login.html?redirect=" + encodeURIComponent(
			isAdminEmbed ? "admin-portal.html" : "organizer-dashboard.html"
		));
		return;
	}

	// Require authenticated session \u2014 do not fabricate tokens
	const isLoggedIn = window.JodAuth && typeof window.JodAuth.isLoggedIn === "function" && window.JodAuth.isLoggedIn();
	if (!isLoggedIn) {
		window.location.replace("login.html?redirect=" + encodeURIComponent(
			isAdminEmbed
				? "admin-portal.html"
				: `organizer-dashboard.html?email=${encodeURIComponent(email)}`
		));
		return;
	}

	if (currentUser && currentUser.email && currentUser.email.toLowerCase() !== email.toLowerCase()) {
		email = currentUser.email;
	}

	try {
		sessionStorage.setItem("verified_organizer_email", email);
	} catch (_) {}

	const WEBSITE_STUDIO_EMAILS = ["developer.jodbs@gmail.com"];
	function emailHasWebsiteStudio(value) {
		const cleaned = String(value || "").trim().toLowerCase();
		return Boolean(cleaned) && WEBSITE_STUDIO_EMAILS.indexOf(cleaned) !== -1;
	}
	function studioSlugFromEmail(value, superAdmin) {
		if (superAdmin) return "action-360";
		const cleaned = String(value || "").trim().toLowerCase();
		if (!cleaned) return "action-360";
		const local = cleaned.split("@")[0].replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
		return local ? `site-${local}` : "action-360";
	}
	let isSuperAdmin = Boolean(
		(currentUser && currentUser.is_super_admin)
		|| (typeof window !== "undefined" && window.__adminMe && window.__adminMe.is_super_admin)
	);
	let hasWebsiteStudio = Boolean(
		isSuperAdmin
		|| (currentUser && currentUser.website_studio)
		|| (typeof window !== "undefined" && window.__adminMe && window.__adminMe.website_studio)
		|| emailHasWebsiteStudio(email)
		|| emailHasWebsiteStudio(currentUser && currentUser.email)
	);
	let websiteStudioSlug = String(
		(currentUser && currentUser.website_studio_slug)
		|| (typeof window !== "undefined" && window.__adminMe && window.__adminMe.website_studio_slug)
		|| studioSlugFromEmail(email || (currentUser && currentUser.email), isSuperAdmin)
	).trim().toLowerCase();
	if (isAdminEmbed && isAdminUser && (!isSuperAdmin || !hasWebsiteStudio || !websiteStudioSlug)) {
		try {
			const origin = String(HOST_EVENTS_API_BASE || "").replace(/\/api\/host-events\/?$/, "");
			const meRes = await fetch(`${origin}/api/admin/me`, {
				credentials: "include",
				headers: getAuthHeaders()
			});
			if (meRes.ok) {
				const me = await meRes.json();
				window.__adminMe = me;
				isSuperAdmin = Boolean(me && me.is_super_admin);
				hasWebsiteStudio = Boolean(
					isSuperAdmin
					|| (me && me.website_studio)
					|| emailHasWebsiteStudio(me && me.email)
					|| emailHasWebsiteStudio(email)
				);
				websiteStudioSlug = String(
					(me && me.website_studio_slug)
					|| studioSlugFromEmail(me && me.email, isSuperAdmin)
				).trim().toLowerCase();
			}
		} catch (_) {}
	}
	window.__jodIsSuperAdmin = isSuperAdmin;
	window.__jodWebsiteStudio = hasWebsiteStudio;
	window.__jodWebsiteStudioSlug = websiteStudioSlug;

	/* Admin embed: skip host KYC / pending gates so admins can host inside Admin Portal */
	if (!(isAdminEmbed && isAdminUser)) {
	try {
		const bankRes = await fetch(`${API_BASE}/account-setup?email=${encodeURIComponent(email)}`, {
			headers: getAuthHeaders()
		});
		if (bankRes.status === 404) {
				window.location.replace("account-setup.html");
			return;
		}
		if (bankRes.ok) {
			const bankData = await bankRes.json();
			const acc = bankData.account;
			const setupComplete = window.JodAuth && typeof window.JodAuth.isHostSetupComplete === "function"
				? window.JodAuth.isHostSetupComplete(acc, bankData)
				: Boolean(bankData.setup_complete);
			if (!setupComplete) {
					window.location.replace("account-setup.html");
				return;
			}
			const access = window.JodAuth && typeof window.JodAuth.canAccessHostDashboard === "function"
				? window.JodAuth.canAccessHostDashboard(bankData)
				: Boolean(bankData.dashboard_access);
			if (!access) {
					window.location.replace("host-pending.html");
				return;
			}
		}
	} catch (_) {}
	}

	/* Bottom host nav (admin embed only) — full-width row under content */
	(function initHostToolkit() {
		if (!isAdminEmbed) return;
		document.body.classList.remove("host-toolkit-open");
		document.documentElement.classList.remove("host-toolkit-open");
		if (typeof window.__jodLayoutAdminEmbed === "function") {
			window.__jodLayoutAdminEmbed();
		}
		try { sessionStorage.removeItem("jod_admin_host_toolkit_open"); } catch (_) {}
	})();

	if (isAdminEmbed && isAdminUser && hasWebsiteStudio) {
		window.__jodA360StudioActive = true;
		(function loadAdminLandingStudio() {
			function mountStudio() {
				if (window.JodAdminLandingStudio && typeof window.JodAdminLandingStudio.mount === "function") {
					window.JodAdminLandingStudio.mount();
				}
			}
			if (window.JodAdminLandingStudio) {
				mountStudio();
				return;
			}
			const css = document.createElement("link");
			css.rel = "stylesheet";
			css.href = "/css/admin-landing-studio.css?v=11";
			document.head.appendChild(css);
			const script = document.createElement("script");
			script.src = "/js/admin-landing-studio.js?v=22";
			script.onload = mountStudio;
			script.onerror = function () {
				console.error("Action 360 studio failed to load.");
			};
			document.head.appendChild(script);
		})();
	} else {
		window.__jodA360StudioActive = false;
	}

	// \u2500\u2500 Organizer Verification State Management \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
	let currentVerificationInfo = null;

	async function fetchVerificationStatus(forceRefresh) {
		try {
			const res = await fetch(`${API_BASE}/verification-status?email=${encodeURIComponent(email)}`, {
				headers: getAuthHeaders()
			});
			if (!res.ok) {
				// No record / 404 etc \u2014 treat as NOT_SUBMITTED
				currentVerificationInfo = {
					verification_status: "NOT_SUBMITTED",
					can_publish_events: false,
					required_fields: {
						beneficiary_name: false,
						bank_name: false,
						account_number: false,
						bank_ifsc: false,
						pan_number: false,
						pan_card_uploaded: false,
						cancelled_cheque_uploaded: false
					},
					has_record: false
				};
				return currentVerificationInfo;
			}
			const data = await res.json();
			currentVerificationInfo = data;
			return currentVerificationInfo;
		} catch (err) {
			console.warn("verification-status fetch failed:", err);
			currentVerificationInfo = {
				verification_status: "NOT_SUBMITTED",
				can_publish_events: false,
				required_fields: {
					beneficiary_name: false,
					bank_name: false,
					account_number: false,
					bank_ifsc: false,
					pan_number: false,
					pan_card_uploaded: false,
					cancelled_cheque_uploaded: false
				},
				has_record: false
			};
			return currentVerificationInfo;
		}
	}

	function showVerificationOverlay() {
		const overlay = document.getElementById("organizerVerificationOverlay");
		if (overlay) {
			overlay.style.display = "flex";
		}
	}

	function hideVerificationOverlay() {
		const overlay = document.getElementById("organizerVerificationOverlay");
		if (overlay) {
			overlay.style.display = "none";
		}
	}

	function progressStepClass(idx, completed) {
		return completed ? "\u2713" : "\u25cb";
	}

	function renderVerificationPanel(info) {
		const panel = document.getElementById("organizerVerificationPanel");
		if (!panel) return;

		const status = info.verification_status || "NOT_SUBMITTED";
		const account = info.account || {};
		const req = info.required_fields || {};
		const rejection = info.rejection_reason;

		const steps = [
			{ label: "Bank Details", key: "bank", ok: !!(account.beneficiary_name && account.bank_name && account.account_number && account.bank_ifsc) },
			{ label: "PAN Card", key: "pan", ok: !!(account.pan_number && req.pan_card_uploaded) },
			{ label: "Cancelled Cheque", key: "cheque", ok: !!req.cancelled_cheque_uploaded },
			{ label: "Verification Review", key: "review", ok: status === "VERIFIED" }
		];

		let headerHtml = `
			<div style="padding:1.75rem 2rem; background:linear-gradient(135deg, #1e40af 0%, #2563eb 100%); color:#ffffff; display:flex; align-items:flex-start; justify-content:space-between; gap:1rem;">
				<div>
					<div style="font-size:0.75rem; font-weight:700; opacity:0.9; letter-spacing:0.08em; text-transform:uppercase; margin-bottom:0.4rem;">Organizer Verification</div>
					<h2 style="margin:0; font-size:1.55rem; font-weight:800;">Complete Your KYC to Publish Events</h2>
					<p style="margin:0.4rem 0 0; opacity:0.92; font-size:0.92rem; line-height:1.45;">All information is encrypted and used exclusively for payout verification.</p>
				</div>
				${status === "VERIFIED" ? `
					<div style="background:rgba(255,255,255,0.15); padding:0.35rem 0.85rem; border-radius:999px; font-size:0.78rem; font-weight:700;">\u2713 VERIFIED</div>
				` : status === "PENDING" ? `
					<div style="background:rgba(255,255,255,0.15); padding:0.35rem 0.85rem; border-radius:999px; font-size:0.78rem; font-weight:700;">\u23f3 UNDER REVIEW</div>
				` : status === "REJECTED" ? `
					<div style="background:rgba(239,68,68,0.25); padding:0.35rem 0.85rem; border-radius:999px; font-size:0.78rem; font-weight:700;">\u2717 REJECTED</div>
				` : `
					<div style="background:rgba(255,255,255,0.15); padding:0.35rem 0.85rem; border-radius:999px; font-size:0.78rem; font-weight:700;">\u25cb NOT SUBMITTED</div>
				`}
			</div>

			<!-- Progress Indicator -->
			<div style="display:grid; grid-template-columns:repeat(4, 1fr); gap:0.6rem; padding:1.15rem 2rem; background:#f8fafc; border-bottom:1px solid #e2e8f0;">
				${steps.map((s, i) => `
					<div style="display:flex; align-items:center; gap:0.55rem;">
						<div style="width:28px; height:28px; border-radius:50%; display:flex; align-items:center; justify-content:center; font-size:0.85rem; font-weight:800;
							background:${s.ok ? '#10b981' : (status === 'PENDING' && i === 3 ? '#f59e0b' : '#e2e8f0')};
							color:${s.ok || (status === 'PENDING' && i === 3) ? '#ffffff' : '#64748b'};">
							${s.ok ? '\u2713' : (status === 'PENDING' && i === 3 ? '\u25f7' : (i + 1))}
						</div>
						<div style="font-size:0.8rem; font-weight:700; color:${s.ok ? '#065f46' : '#334155'};">${s.label}</div>
					</div>
				`).join('')}
			</div>
		`;

		let bodyHtml = "";

		if (status === "PENDING") {
			bodyHtml = `
				<div style="padding:2.5rem 2rem; text-align:center;">
					<div style="font-size:3.2rem; margin-bottom:0.8rem;">\u23f3</div>
					<h3 style="margin:0 0 0.5rem; font-size:1.35rem; font-weight:800; color:#0f172a;">Verification is under review</h3>
					<p style="margin:0 0 1.5rem; color:#475569; line-height:1.55;">
						We have received your organizer KYC documents and are currently verifying them.
						<br/>You will be able to publish events immediately after approval.
					</p>
					<div style="background:#eff6ff; border:1px solid #bfdbfe; color:#1e40af; padding:1rem 1.2rem; border-radius:10px; font-size:0.9rem; font-weight:600; max-width:540px; margin:0 auto 1.5rem; text-align:left;">
						Your organizer verification is currently under review. You can publish this event after verification is approved.
					</div>
					<button id="btnKycPendingClose" type="button" style="background:#2563eb; color:#fff; padding:0.65rem 1.6rem; border:none; border-radius:8px; font-weight:700; font-size:0.92rem; cursor:pointer;">
						Close & Return to Dashboard
					</button>
				</div>
			`;
		} else if (status === "VERIFIED") {
			bodyHtml = `
				<div style="padding:2.5rem 2rem; text-align:center;">
					<div style="font-size:3.2rem; margin-bottom:0.8rem;">\u2705</div>
					<h3 style="margin:0 0 0.5rem; font-size:1.35rem; font-weight:800; color:#0f172a;">Organizer verification completed successfully</h3>
					<p style="margin:0 0 1.5rem; color:#475569; line-height:1.55;">
						You can now publish events. Your payout bank details have been locked for security.
					</p>
					<button id="btnKycPendingClose" type="button" style="background:#10b981; color:#fff; padding:0.65rem 1.6rem; border:none; border-radius:8px; font-weight:700; font-size:0.92rem; cursor:pointer;">
						Continue to Dashboard
					</button>
				</div>
			`;
		} else {
			// NOT_SUBMITTED or REJECTED \u2192 show KYC form
			const isRejected = status === "REJECTED";
			bodyHtml = `
				<div style="padding:1.75rem 2rem; overflow-y:auto; flex:1;">
					${isRejected ? `
						<div style="background:#fef2f2; border:1px solid #fecaca; color:#991b1b; padding:1rem 1.1rem; border-radius:10px; margin-bottom:1.25rem;">
							<div style="font-weight:800; margin-bottom:0.35rem; font-size:0.95rem;">Your verification was rejected</div>
							<div style="font-size:0.88rem; line-height:1.45;">
								<strong>Reason:</strong> ${rejection || 'Please review and update your details, then resubmit for verification.'}
							</div>
						</div>
					` : ''}

					<form id="kycForm" autocomplete="off" novalidate>
						<div style="margin-bottom:1.4rem;">
							<div style="font-size:1.05rem; font-weight:800; color:#0f172a; margin-bottom:0.9rem; display:flex; align-items:center; gap:0.4rem;">
								<span style="background:#eff6ff; color:#1e40af; width:26px; height:26px; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:0.8rem;">1</span>
								Bank Account Details
							</div>
							<div style="display:grid; grid-template-columns:1fr 1fr; gap:0.9rem;">
								<div>
									<label style="display:block; font-size:0.82rem; font-weight:700; color:#334155; margin-bottom:0.35rem;">Account Holder Name (Beneficiary) <span style="color:#ef4444;">*</span></label>
									<input type="text" id="kyc_beneficiary_name" class="setup-input" style="width:100%; padding:0.6rem 0.85rem; border:1.5px solid #cbd5e1; border-radius:8px; font-size:0.92rem;" placeholder="As per bank records" value="${account.beneficiary_name || ''}" required />
								</div>
								<div>
									<label style="display:block; font-size:0.82rem; font-weight:700; color:#334155; margin-bottom:0.35rem;">Bank Name <span style="color:#ef4444;">*</span></label>
									<input type="text" id="kyc_bank_name" class="setup-input" style="width:100%; padding:0.6rem 0.85rem; border:1.5px solid #cbd5e1; border-radius:8px; font-size:0.92rem;" placeholder="e.g. HDFC Bank" value="${account.bank_name || ''}" required />
								</div>
								<div>
									<label style="display:block; font-size:0.82rem; font-weight:700; color:#334155; margin-bottom:0.35rem;">Account Number <span style="color:#ef4444;">*</span></label>
									<input type="text" id="kyc_account_number" class="setup-input" style="width:100%; padding:0.6rem 0.85rem; border:1.5px solid #cbd5e1; border-radius:8px; font-size:0.92rem;" placeholder="Bank account number" value="${account.account_number || ''}" required />
								</div>
								<div>
									<label style="display:block; font-size:0.82rem; font-weight:700; color:#334155; margin-bottom:0.35rem;">Account Type</label>
									<select id="kyc_account_type" class="setup-input" style="width:100%; padding:0.6rem 0.85rem; border:1.5px solid #cbd5e1; border-radius:8px; font-size:0.92rem; background:#fff;">
										<option value="">Select account type</option>
										<option value="Savings" ${account.account_type === 'Savings' ? 'selected' : ''}>Savings</option>
										<option value="Current" ${account.account_type === 'Current' ? 'selected' : ''}>Current</option>
										<option value="NRE" ${account.account_type === 'NRE' ? 'selected' : ''}>NRE</option>
										<option value="NRO" ${account.account_type === 'NRO' ? 'selected' : ''}>NRO</option>
									</select>
								</div>
								<div>
									<label style="display:block; font-size:0.82rem; font-weight:700; color:#334155; margin-bottom:0.35rem;">IFSC Code <span style="color:#ef4444;">*</span></label>
									<input type="text" id="kyc_bank_ifsc" class="setup-input" style="width:100%; padding:0.6rem 0.85rem; border:1.5px solid #cbd5e1; border-radius:8px; font-size:0.92rem; text-transform:uppercase;" placeholder="e.g. HDFC0001234" value="${account.bank_ifsc || ''}" required />
								</div>
							</div>
						</div>

						<div style="margin-bottom:1.4rem;">
							<div style="font-size:1.05rem; font-weight:800; color:#0f172a; margin-bottom:0.9rem; display:flex; align-items:center; gap:0.4rem;">
								<span style="background:#eff6ff; color:#1e40af; width:26px; height:26px; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:0.8rem;">2</span>
								PAN Card
							</div>
							<div style="display:grid; grid-template-columns:1fr 1.1fr; gap:0.9rem; align-items:start;">
								<div>
									<label style="display:block; font-size:0.82rem; font-weight:700; color:#334155; margin-bottom:0.35rem;">PAN Number <span style="color:#ef4444;">*</span></label>
									<input type="text" id="kyc_pan_number" class="setup-input" style="width:100%; padding:0.6rem 0.85rem; border:1.5px solid #cbd5e1; border-radius:8px; font-size:0.92rem; text-transform:uppercase;" maxlength="10" placeholder="ABCDE1234F" value="${account.pan_number || ''}" required />
								</div>
								<div>
									<label style="display:block; font-size:0.82rem; font-weight:700; color:#334155; margin-bottom:0.35rem;">Upload PAN Card Image <span style="color:#ef4444;">*</span></label>
									<input type="file" id="kyc_pan_file" accept=".jpg,.jpeg,.png,.pdf" style="width:100%; padding:0.55rem; border:1.5px dashed #cbd5e1; border-radius:8px; font-size:0.86rem; background:#f8fafc;" />
									${account.pan_card_url ? `<div id="kyc_pan_existing" style="margin-top:0.5rem; font-size:0.82rem; color:#166534; font-weight:600;">\u2713 PAN document on file. You may upload a new copy to replace it.</div>` : ''}
									<div id="kyc_pan_file_error" style="color:#dc2626; font-size:0.78rem; font-weight:600; margin-top:0.25rem; display:none;"></div>
								</div>
							</div>
						</div>

						<div style="margin-bottom:1.4rem;">
							<div style="font-size:1.05rem; font-weight:800; color:#0f172a; margin-bottom:0.9rem; display:flex; align-items:center; gap:0.4rem;">
								<span style="background:#eff6ff; color:#1e40af; width:26px; height:26px; border-radius:6px; display:flex; align-items:center; justify-content:center; font-size:0.8rem;">3</span>
								Cancelled Cheque
							</div>
							<div>
								<label style="display:block; font-size:0.82rem; font-weight:700; color:#334155; margin-bottom:0.35rem;">Upload Cancelled Cheque Image <span style="color:#ef4444;">*</span></label>
								<input type="file" id="kyc_cheque_file" accept=".jpg,.jpeg,.png,.pdf" style="width:100%; padding:0.55rem; border:1.5px dashed #cbd5e1; border-radius:8px; font-size:0.86rem; background:#f8fafc;" />
								${account.cancelled_cheque_url ? `<div id="kyc_cheque_existing" style="margin-top:0.5rem; font-size:0.82rem; color:#166534; font-weight:600;">\u2713 Cancelled cheque on file. You may upload a new copy to replace it.</div>` : ''}
								<div id="kyc_cheque_file_error" style="color:#dc2626; font-size:0.78rem; font-weight:600; margin-top:0.25rem; display:none;"></div>
							</div>
						</div>

						<div id="kycStatusMessage" style="display:none; margin-bottom:1rem; padding:0.85rem 1rem; border-radius:8px; font-size:0.88rem; font-weight:600;"></div>

						<div style="display:flex; justify-content:space-between; align-items:center; gap:0.8rem; padding-top:1rem; border-top:1px solid #e2e8f0;">
							${status === "NOT_SUBMITTED" ? `<button id="btnKycSkip" type="button" style="background:#ffffff; border:1.5px solid #cbd5e1; color:#475569; padding:0.6rem 1.2rem; border-radius:8px; font-weight:700; font-size:0.9rem; cursor:pointer;">Complete Later</button>` : ''}
							<div style="display:flex; gap:0.7rem;">
								<button id="btnKycSaveDraft" type="button" style="background:#ffffff; border:1.5px solid #2563eb; color:#2563eb; padding:0.6rem 1.2rem; border-radius:8px; font-weight:700; font-size:0.9rem; cursor:pointer;">Save Draft</button>
								<button id="btnKycSubmit" type="button" style="background:linear-gradient(135deg, #2563eb 0%, #1e40af 100%); color:#fff; padding:0.6rem 1.5rem; border:none; border-radius:8px; font-weight:700; font-size:0.92rem; cursor:pointer;">
									${isRejected ? 'Update & Resubmit for Verification' : 'Submit for Verification'}
								</button>
							</div>
						</div>
					</form>
				</div>
			`;
		}

		panel.innerHTML = headerHtml + bodyHtml;

		// Wire up handlers inside panel
		const btnClose = document.getElementById("btnKycPendingClose");
		if (btnClose) {
			btnClose.addEventListener("click", () => {
				hideVerificationOverlay();
			});
		}
		const btnSkip = document.getElementById("btnKycSkip");
		if (btnSkip) {
			btnSkip.addEventListener("click", () => {
				hideVerificationOverlay();
			});
		}

		// KYC form actions
		const btnSaveDraft = document.getElementById("btnKycSaveDraft");
		const btnSubmit = document.getElementById("btnKycSubmit");
		if (btnSaveDraft) {
			btnSaveDraft.addEventListener("click", () => submitKycForm(false));
		}
		if (btnSubmit) {
			btnSubmit.addEventListener("click", () => submitKycForm(true));
		}
	}

	function setKycStatusMessage(msg, type) {
		const el = document.getElementById("kycStatusMessage");
		if (!el) return;
		el.style.display = "block";
		if (type === "error") {
			el.style.background = "#fef2f2";
			el.style.color = "#991b1b";
			el.style.border = "1px solid #fecaca";
		} else if (type === "success") {
			el.style.background = "#f0fdf4";
			el.style.color = "#166534";
			el.style.border = "1px solid #bbf7d0";
		} else {
			el.style.background = "#eff6ff";
			el.style.color = "#1e40af";
			el.style.border = "1px solid #bfdbfe";
		}
		el.textContent = msg;
	}

	async function uploadDocument(docType, fileInputId) {
		const input = document.getElementById(fileInputId);
		if (!input || !input.files || input.files.length === 0) {
			return null;
		}
		const file = input.files[0];
		const allowed = [".jpg", ".jpeg", ".png", ".pdf"];
		const ext = "." + (file.name.split(".").pop() || "").toLowerCase();
		if (allowed.indexOf(ext) < 0) {
			const err = document.getElementById(docType === "pan_card" ? "kyc_pan_file_error" : "kyc_cheque_file_error");
			if (err) { err.textContent = "Invalid file format. Please upload .jpg, .png, or .pdf (recommended 500 KB\u20132 MB, maximum 5 MB)."; err.style.display = "block"; }
			throw new Error("Invalid file format");
		}
		const docLimit = imageFileLimit("document");
		const docSizeMsg = imageFileSizeMessage(file.size, docLimit);
		if (docSizeMsg) {
			const err = document.getElementById(docType === "pan_card" ? "kyc_pan_file_error" : "kyc_cheque_file_error");
			if (err) { err.textContent = docSizeMsg; err.style.display = "block"; }
			throw new Error(docSizeMsg);
		}
		const fd = new FormData();
		fd.append("email", email);
		fd.append("doc_type", docType);
		fd.append("file", file);
		const res = await fetch(`${API_BASE}/upload-document`, {
			method: "POST",
			headers: getAuthHeaders(),
			body: fd
		});
		const data = await res.json();
		if (!res.ok) throw new Error(data.detail || "Document upload failed");
		return data.file_url;
	}

	async function submitKycForm(isFinalSubmit) {
		const getVal = (id) => {
			const el = document.getElementById(id);
			return el ? (el.value || "").trim() : "";
		};
		const setErr = (id, msg) => {
			const el = document.getElementById(id);
			if (!el) return;
			el.style.border = msg ? "1.5px solid #ef4444" : "1.5px solid #cbd5e1";
		};

		const beneficiary_name = getVal("kyc_beneficiary_name");
		const bank_name = getVal("kyc_bank_name");
		const account_number = getVal("kyc_account_number");
		const bank_ifsc = getVal("kyc_bank_ifsc");
		const account_type = getVal("kyc_account_type") || (currentVerificationInfo && currentVerificationInfo.account ? currentVerificationInfo.account.account_type : null);
		const pan_number = getVal("kyc_pan_number");

		let valid = true;
		if (isFinalSubmit) {
			if (!beneficiary_name) { setErr("kyc_beneficiary_name", true); valid = false; }
			if (!bank_name) { setErr("kyc_bank_name", true); valid = false; }
			if (!account_number) { setErr("kyc_account_number", true); valid = false; }
			if (!bank_ifsc) { setErr("kyc_bank_ifsc", true); valid = false; }
			if (!pan_number || pan_number.length < 8) { setErr("kyc_pan_number", true); valid = false; }
		}
		if (!valid) {
			setKycStatusMessage("Please complete all required fields before submitting.", "error");
			return;
		}

		const existingPan = (currentVerificationInfo && currentVerificationInfo.account) ? currentVerificationInfo.account.pan_card_url : null;
		const existingCheque = (currentVerificationInfo && currentVerificationInfo.account) ? currentVerificationInfo.account.cancelled_cheque_url : null;

		let pan_card_url = existingPan || null;
		let cancelled_cheque_url = existingCheque || null;

		try {
			setKycStatusMessage("Uploading documents...", "info");
			const panInput = document.getElementById("kyc_pan_file");
			const chequeInput = document.getElementById("kyc_cheque_file");
			const panHasFile = panInput && panInput.files && panInput.files.length > 0;
			const chequeHasFile = chequeInput && chequeInput.files && chequeInput.files.length > 0;

			if (panHasFile) {
				pan_card_url = await uploadDocument("pan_card", "kyc_pan_file");
			} else if (isFinalSubmit && !pan_card_url) {
				const err = document.getElementById("kyc_pan_file_error");
				if (err) { err.textContent = "PAN card image is required."; err.style.display = "block"; }
				throw new Error("PAN card upload required");
			}

			if (chequeHasFile) {
				cancelled_cheque_url = await uploadDocument("cancelled_cheque", "kyc_cheque_file");
			} else if (isFinalSubmit && !cancelled_cheque_url) {
				const err = document.getElementById("kyc_cheque_file_error");
				if (err) { err.textContent = "Cancelled cheque image is required."; err.style.display = "block"; }
				throw new Error("Cancelled cheque upload required");
			}

			setKycStatusMessage("Saving verification details...", "info");

			const payload = {
				email: email,
				beneficiary_name: beneficiary_name || null,
				bank_name: bank_name || null,
				account_number: account_number || null,
				bank_ifsc: bank_ifsc || null,
				account_type: account_type || null,
				pan_number: pan_number || null,
				pan_card_url: pan_card_url,
				cancelled_cheque_url: cancelled_cheque_url,
				org_name: (currentVerificationInfo && currentVerificationInfo.account) ? (currentVerificationInfo.account.org_name || null) : null,
				contact_full_name: (currentVerificationInfo && currentVerificationInfo.account) ? (currentVerificationInfo.account.contact_full_name || null) : null,
				contact_mobile: (currentVerificationInfo && currentVerificationInfo.account) ? (currentVerificationInfo.account.contact_mobile || null) : null,
				is_final_submit: isFinalSubmit
			};

			const res = await fetch(`${API_BASE}/account-setup`, {
				method: "POST",
				headers: Object.assign({}, getAuthHeaders(), { "Content-Type": "application/json" }),
				body: JSON.stringify(payload)
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.detail || "Failed to save KYC details");

			// Refresh verification info
			await fetchVerificationStatus(true);

			if (isFinalSubmit) {
				setKycStatusMessage("Your verification details have been submitted successfully and are currently under review.", "success");
				setTimeout(() => {
					renderVerificationPanel(currentVerificationInfo);
				}, 1200);
			} else {
				setKycStatusMessage("Draft saved.", "success");
			}

			// If now VERIFIED (unlikely but possible), auto-close after short delay
			if (currentVerificationInfo && currentVerificationInfo.verification_status === "VERIFIED") {
				setTimeout(() => hideVerificationOverlay(), 1000);
			}
		} catch (err) {
			setKycStatusMessage(err.message || "Submission failed. Please check your details and try again.", "error");
		}
	}

	// \u2500\u2500 Access Control: verification overlay (disabled until admin portal) \u2500\u2500
	if (VERIFICATION_UI_ENABLED) {
	await fetchVerificationStatus(true);
	const vs = currentVerificationInfo ? currentVerificationInfo.verification_status : "NOT_SUBMITTED";
	if (vs !== "VERIFIED") {
		showVerificationOverlay();
		renderVerificationPanel(currentVerificationInfo || { verification_status: vs });
		} else {
			hideVerificationOverlay();
		}
	} else {
		hideVerificationOverlay();
	}

	const dashEventTitle = document.getElementById("dashEventTitle");
	const dashEventMeta = document.getElementById("dashEventMeta");
	const dashEventStatus = document.getElementById("dashEventStatus");
	const dashUserAvatar = document.getElementById("dashUserAvatar");
	const dashNotification = document.getElementById("dashNotification");

	const kpiSales = document.getElementById("kpiSales");
	const kpiRegs = document.getElementById("kpiRegs");
	const kpiPending = document.getElementById("kpiPending");
	const kpiAttendees = document.getElementById("kpiAttendees");
	const kpiDays = document.getElementById("kpiDays");

	const emptyStateCard = document.getElementById("emptyStateCard");
	const populatedOverviewGrid = document.getElementById("populatedOverviewGrid");
	const btnManageYourEvent = document.getElementById("btnManageYourEvent");

	const sectionOverview = document.getElementById("sectionOverview");
	const sectionManage = document.getElementById("sectionManage");
	const sectionSettings = document.getElementById("sectionSettings");
	const sectionDesign = document.getElementById("sectionDesign");
	const sectionTicket = document.getElementById("sectionTicket");
	const sectionRegistrations = document.getElementById("sectionRegistrations");
	const sectionExhibitors = document.getElementById("sectionExhibitors");
	const sectionCommunicate = document.getElementById("sectionCommunicate");
	const sectionReports = document.getElementById("sectionReports");
	const sectionEventday = document.getElementById("sectionEventday");
	const sectionAttendance = document.getElementById("sectionAttendance");
	const sectionHistory = document.getElementById("sectionHistory");
	const sectionSupport = document.getElementById("sectionSupport");
	const sidebarRoot = document.querySelector(".dash-sidebar");

	const createEventForm = document.getElementById("createEventForm");
	const eventTitleInput = document.getElementById("eventTitleInput");

	const allTabSections = [
		sectionOverview,
		sectionManage,
		sectionSettings,
		sectionDesign,
		sectionTicket,
		sectionRegistrations,
		sectionExhibitors,
		sectionCommunicate,
		sectionReports,
		sectionEventday,
		sectionAttendance,
		sectionHistory,
		sectionSupport
	].filter(Boolean);

	// Track whether event has been created for this organizer
	let hasEvent = sessionStorage.getItem(`has_event_${email}`) === "true";
	const requestedInitialTab = getInitialTabFromUrl();

	// Diagnostic: log initial state for reproduction
	try {
		console.debug && console.debug('initOrganizerDashboard start', {
			initialTab: requestedInitialTab || 'overview',
			email: email,
			hasEvent: hasEvent,
			sidebarCount: document.querySelectorAll('.sidebar-item[data-tab]').length
		});
	} catch (_) {}

	let dashToastTimer = null;

	function showNotification(msg) {
		if (!dashNotification) return;
		dashNotification.textContent = String(msg || "");
		dashNotification.classList.add("show");
		if (dashToastTimer) clearTimeout(dashToastTimer);
		dashToastTimer = setTimeout(() => {
			dashNotification.classList.remove("show");
		}, 3200);
	}
	window.showNotification = showNotification;

	function readAboutEventHtml() {
		if (window.JodDescEditor && typeof window.JodDescEditor.sync === "function") {
			return window.JodDescEditor.sync();
		}
		const descEl = document.getElementById("eventDescInput");
		return descEl ? String(descEl.value || "") : "";
	}

	function writeAboutEventHtml(html) {
		if (window.JodDescEditor && typeof window.JodDescEditor.setHtml === "function") {
			window.JodDescEditor.setHtml(html || "");
			return;
		}
		const descEl = document.getElementById("eventDescInput");
		if (descEl) descEl.value = html || "";
	}

	function aboutEventIsEmpty() {
		if (window.JodDescEditor && typeof window.JodDescEditor.isEmpty === "function") {
			return window.JodDescEditor.isEmpty();
		}
		const descEl = document.getElementById("eventDescInput");
		return !descEl || !String(descEl.value || "").trim();
	}

	function setSectionVisible(section, visible) {
		if (!section) return;
		/* Classic host-dashboard: class + inline display only (no hidden attr fights). */
		section.removeAttribute("hidden");
		if (visible) {
			section.classList.add("active-tab");
			section.style.display = "block";
		} else {
			section.classList.remove("active-tab");
			section.style.display = "none";
		}
		section.style.removeProperty("visibility");
		section.style.removeProperty("opacity");
		section.style.removeProperty("height");
		section.style.removeProperty("max-height");
		section.style.removeProperty("overflow");
		section.style.removeProperty("position");
		section.style.removeProperty("left");
		section.style.removeProperty("top");
	}

	/** Keep every tab-section inside .dash-content (guards against bad HTML closes). */
	function repairDashboardNesting() {
		const content = document.querySelector(".dash-content");
		if (!content) return;
		const orphans = [];
		document.querySelectorAll(".tab-section").forEach(function (el) {
			if (!content.contains(el)) orphans.push(el);
		});
		orphans.forEach(function (el) {
			content.appendChild(el);
		});
	}

	/** Keep header/sidebar/content shell intact for every tab (Ticket → Attendance included). */
	function enforceAppShellLayout() {
		repairDashboardNesting();
		if (isAdminEmbed || document.documentElement.classList.contains("admin-embed")) {
			if (typeof window.__jodLayoutAdminEmbed === "function") {
				window.__jodLayoutAdminEmbed();
			}
			return;
		}
		const root = document.documentElement;
		const body = document.body;
		const shell = document.querySelector(".dash-shell");
		const sidebar = document.querySelector(".dash-sidebar");
		const content = document.querySelector(".dash-content");
		const isNarrow = window.matchMedia && window.matchMedia("(max-width: 900px)").matches;
		if (root) {
			root.style.setProperty("height", "100%", "important");
			root.style.setProperty("overflow", "hidden", "important");
		}
		if (body) {
			body.style.setProperty("display", "flex", "important");
			body.style.setProperty("flex-direction", "column", "important");
			body.style.setProperty("height", "100dvh", "important");
			body.style.setProperty("max-height", "100dvh", "important");
			body.style.setProperty("overflow", "hidden", "important");
			body.style.setProperty("margin", "0", "important");
			body.style.setProperty("padding", "0", "important");
		}
		if (shell) {
			if (isNarrow) {
				shell.style.setProperty("display", "flex", "important");
				shell.style.setProperty("flex-direction", "column", "important");
				shell.style.removeProperty("grid-template-columns");
				shell.style.removeProperty("grid-template-rows");
			} else {
				shell.style.setProperty("display", "grid", "important");
				shell.style.setProperty("grid-template-columns", "78px minmax(0, 1fr)", "important");
				shell.style.setProperty("grid-template-rows", "minmax(0, 1fr)", "important");
				shell.style.setProperty("flex-direction", "row", "important");
			}
			shell.style.setProperty("flex", "1 1 auto", "important");
			shell.style.setProperty("min-height", "0", "important");
			shell.style.setProperty("height", "calc(100dvh - 60px)", "important");
			shell.style.setProperty("max-height", "calc(100dvh - 60px)", "important");
			shell.style.setProperty("overflow", "hidden", "important");
			shell.style.setProperty("align-items", "stretch", "important");
			shell.style.setProperty("width", "100%", "important");
		}
		if (sidebar) {
			sidebar.style.setProperty("display", "flex", "important");
			sidebar.style.setProperty("visibility", "visible", "important");
			sidebar.style.setProperty("align-self", "stretch", "important");
			sidebar.style.setProperty("position", "relative", "important");
			sidebar.style.setProperty("top", "auto", "important");
			sidebar.style.setProperty("overflow-x", isNarrow ? "auto" : "hidden", "important");
			sidebar.style.setProperty("overflow-y", "hidden", "important");
			if (isNarrow) {
				sidebar.style.setProperty("flex", "0 0 auto", "important");
				sidebar.style.setProperty("width", "100%", "important");
				sidebar.style.setProperty("min-width", "0", "important");
				sidebar.style.setProperty("max-width", "none", "important");
				sidebar.style.setProperty("height", "auto", "important");
				sidebar.style.setProperty("flex-direction", "row", "important");
			} else {
				sidebar.style.setProperty("flex", "0 0 78px", "important");
				sidebar.style.setProperty("width", "78px", "important");
				sidebar.style.setProperty("min-width", "78px", "important");
				sidebar.style.setProperty("max-width", "78px", "important");
				sidebar.style.setProperty("height", "100%", "important");
				sidebar.style.setProperty("max-height", "none", "important");
				sidebar.style.setProperty("flex-direction", "column", "important");
			}
		}
		if (content) {
			content.style.setProperty("display", "block", "important");
			content.style.setProperty("flex", "1 1 auto", "important");
			content.style.setProperty("min-width", "0", "important");
			content.style.setProperty("min-height", "0", "important");
			content.style.setProperty("align-self", "stretch", "important");
			content.style.setProperty("height", isNarrow ? "auto" : "100%", "important");
			content.style.setProperty("max-height", isNarrow ? "none" : "100%", "important");
			content.style.setProperty("overflow-x", "hidden", "important");
			content.style.setProperty("overflow-y", "auto", "important");
			content.style.setProperty("position", "relative", "important");
		}
	}

	function loadTabModuleData(tabName) {
		if (tabName === 'overview') {
			renderOverviewState();
			loadDashboardData();
		} else if (tabName === 'support') {
			if (window.JodHostSupport) window.JodHostSupport.load();
		} else if (tabName === 'settings') {
			renderHostSettingsAvatar();
			loadProfileAndBankDetails();
			if (window.JodHostSupport) window.JodHostSupport.refreshCancelState();
		} else if (tabName === 'registrations') {
			if (typeof window.renderFormBuilderQuestions === 'function') {
				window.renderFormBuilderQuestions();
			}
			if (typeof window.renderFormLivePreview === 'function') {
				window.renderFormLivePreview();
			}
			loadRegistrationModuleData();
		} else if (tabName === 'exhibitors') {
			loadExhibitors();
		} else if (tabName === 'communicate') {
			loadCommunicationsData();
		} else if (tabName === 'reports') {
			loadReportsData();
		} else if (tabName === 'eventday') {
			syncEventLiveNowBadge();
			if (window.JodEventSessions) window.JodEventSessions.refreshOverview();
			loadGates();
			loadVolunteers();
			loadEventDayVolunteerStats();
			loadDashboardData();
		} else if (tabName === 'attendance') {
			loadAttendanceData();
			startAttendancePolling();
		} else if (tabName === 'history') {
			loadHistoryList();
			stopAttendancePolling();
		} else {
			stopAttendancePolling();
		}
	}

// Dynamic Tab Switching
	function switchTab(tabName) {
		console.debug && console.debug("switchTab invoked:", tabName);
		if (!tabName || typeof tabName !== "string") {
			console.warn("switchTab ignored invalid tabName:", tabName);
			return;
		}
		tabName = normalizeTab(tabName);

		try {
			const newUrl = new URL(window.location.href);
			newUrl.searchParams.set("tab", tabName);
			window.history.replaceState({}, "", newUrl);
		} catch (_) {}

		document.querySelectorAll(".sidebar-item[data-tab]").forEach(item => {
			const isActive = item.getAttribute("data-tab") === tabName;
			item.classList.toggle("active", isActive);
			item.setAttribute("aria-selected", isActive ? "true" : "false");
		});

		try {
			document.body.classList.remove("ticket-studio-open", "ticket-studio-scroll");
			document.documentElement.classList.remove("ticket-studio-scroll");
			enforceAppShellLayout();
		} catch (_) {}

		const targetSections = {
			overview: sectionOverview,
			manage: sectionManage,
			settings: sectionSettings,
			design: sectionDesign,
			ticket: sectionTicket,
			registrations: sectionRegistrations,
			exhibitors: sectionExhibitors,
			communicate: sectionCommunicate,
			reports: sectionReports,
			eventday: sectionEventday,
			attendance: sectionAttendance,
			history: sectionHistory,
			support: sectionSupport
		};

		const targetSection = targetSections[tabName] || sectionOverview;

		allTabSections.forEach(section => {
			setSectionVisible(section, section === targetSection);
		});

		/* Hard guarantee: only one panel visible (classic host flow). */
		try {
			document.querySelectorAll(".dash-content > .tab-section").forEach(function (el) {
				const on = el === targetSection;
				el.classList.toggle("active-tab", on);
				el.style.setProperty("display", on ? "block" : "none", "important");
			});
			document.body.classList.remove("ticket-studio-open", "ticket-studio-scroll");
			document.documentElement.classList.remove("ticket-studio-scroll");
		} catch (_) {}

		loadTabModuleData(tabName);
		if (tabName === "ticket") {
			ensureTicketCanvas();
			updateTicketPublishUi();
		}
		if (tabName === "manage") {
			setTimeout(() => {
				initVenueMapPicker();
				invalidateVenueMap();
			}, 80);
			setTimeout(() => invalidateVenueMap(), 300);
		}

		/* Re-assert shell after tab modules mount (Ticket canvas / form builder). */
		try {
			enforceAppShellLayout();
			requestAnimationFrame(function () { enforceAppShellLayout(); });
			setTimeout(enforceAppShellLayout, 50);
		} catch (_) {}

		try {
			const dashContent = document.querySelector(".dash-content");
			if (dashContent) dashContent.scrollTop = 0;
		} catch (_) {}

		try {
			const sectionIds = ['sectionOverview','sectionManage','sectionSettings','sectionDesign','sectionTicket','sectionRegistrations','sectionExhibitors','sectionCommunicate','sectionReports','sectionEventday','sectionAttendance','sectionHistory','sectionSupport'];
			const visible = sectionIds.filter(id => {
				const el = document.getElementById(id);
				return el && (el.classList.contains('active-tab') || el.style.display === 'block');
			});
			console.debug && console.debug('switchTab result - active tab:', tabName, 'visible sections:', visible);
		} catch (_) {}
	}
	// Expose globally immediately after definition
	window.__dashboardSwitchTabImpl = switchTab;
	window.switchTab = switchTab;
	window.dashSwitchTab = switchTab;

	function updateEventPagePreview(data) {
		const link = document.getElementById("eventPagePreviewLink");
		const banner = document.getElementById("webBannerImg");
		const badge = document.getElementById("webTitleBadge");
		const headline = document.getElementById("webHeadline");
		const venue = document.getElementById("webDate");
		const eventId = (data && data.event_id) || activeEventId;
		const title = (data && data.event_title) || (headline && headline.textContent) || "My Event";
		const isLive = data && String(data.event_status || "").toLowerCase() === "published";

		if (data && data.slug) activeEventSlug = String(data.slug).replace(/^\/+|\/+$/g, "");
		if (link) {
			link.href = (window.JodUrls && typeof window.JodUrls.eventHref === "function")
				? window.JodUrls.eventHref({ slug: (data && data.slug) || activeEventSlug, id: eventId, event_id: eventId })
				: (eventId ? `event-details.html?id=${encodeURIComponent(eventId)}` : "event-details.html");
		}
		if (banner) {
			const imgSrc = (data && (data.details_banner_image || data.banner_image || data.image_url))
				|| detailsBannerImageUrl
				|| bannerImageUrl
				|| (window.JodConfig && window.JodConfig.assetUrl
					? window.JodConfig.assetUrl("images/hero-event.jpg")
					: "https://assets.jodevents.com/images/hero-event.jpg");
			banner.src = resolveUploadUrl(imgSrc);
			banner.alt = `${title} banner`;
		}
		if (badge) {
			badge.textContent = isLive ? "Live" : "Draft";
			badge.classList.toggle("is-draft", !isLive);
		}
		if (headline) headline.textContent = title;
		if (venue) {
			venue.textContent = (data && data.venue) || (document.getElementById("eventLocationInput")?.value.trim()) || "Venue TBD";
		}
	}

	function zeroHostKpis() {
		if (kpiSales) kpiSales.textContent = "\u20b90.00";
		if (kpiRegs) kpiRegs.textContent = "0";
		if (kpiPending) kpiPending.textContent = "0";
		if (kpiAttendees) kpiAttendees.textContent = "0";
		if (kpiDays) kpiDays.textContent = "0";
		["numSpeakers", "numSponsors", "numExhibitors", "exKpiTotal", "exKpiConfirmed", "exKpiPending", "exKpiSponsors", "valSold", "valPending", "valAvail", "valCheckedIn", "valYetToCheckIn", "sidebarCheckinCount"].forEach((id) => {
			const el = document.getElementById(id);
			if (el) el.textContent = id === "valSold" || id === "valPending" || id === "valAvail" ? "0 (0%)" : "0";
		});
		const donutCaption = document.getElementById("donutCaption");
		if (donutCaption) donutCaption.textContent = "No active event.";
		drawTrendChart([]);
		paintRegsPie(0, 0, 0);
		paintCheckinPie(0, 0);
	}

	function paintEmptyHostDashboard() {
		hasEvent = false;
		activeEventId = null;
		rememberPublicSlug("");
		currentLifecycle = "draft";
		canPublishNew = true;
		canCreateNew = true;
		sessionStorage.removeItem(`has_event_${email}`);
		sessionStorage.removeItem(`active_event_id_${email}`);
		if (dashEventTitle) dashEventTitle.textContent = "My Events Dashboard";
		zeroHostKpis();
		updateEventPagePreview({
			event_id: null,
			event_title: "My Event",
			event_status: "draft",
			venue: "Venue TBD",
			banner_image: ""
		});
		renderOverviewState();
		rememberEventSchedule(null);
	}

	function paintDraftOverview() {
		hasEvent = false;
		sessionStorage.removeItem(`has_event_${email}`);
		if (dashEventTitle) dashEventTitle.textContent = "My Events Dashboard";
		if (dashEventMeta) dashEventMeta.textContent = "";
		zeroHostKpis();
		if (emptyStateCard) emptyStateCard.style.display = "flex";
		if (populatedOverviewGrid) populatedOverviewGrid.style.display = "none";
		applyLifecycleStatusBadge();
		updateLifecycleBanners();
		applySectionActionLabels();
		applyLiveOverview();
	}

	function clearHostWorkspaceForms() {
		pendingManageEvent = null;
		pendingHostDesignData = null;
		pendingRegistrationForm = null;
		resetTicketLayoutState();
		bannerImageUrl = null;
		detailsBannerImageUrl = null;
		cardImageUrl = null;
		galleryImageUrls = [];
		adItems = [];
		adsReady = false;
		if (typeof window.__jodApplyAdItems === "function") window.__jodApplyAdItems([]);
		const ticketStudio = document.getElementById("ticketDesignStudioHost");
		if (ticketStudio) ticketStudio.innerHTML = "";
		if (createEventForm) createEventForm.reset();
		if (eventTitleInput) eventTitleInput.value = "";
		applyEventCategory("");
		["eventDescInput", "eventDateInput", "eventEndDateInput", "eventLocationInput", "eventDurationInput", "eventVenueLat", "eventVenueLon", "eventVenuePlaceId", "policyEventInput", "policyCancellationInput", "policyRefundInput", "policyTermsInput", "policyPrivacyInput", "policyAgeInput", "ticketPriceNoteInput"].forEach((id) => {
			const el = document.getElementById(id);
			if (el) el.value = "";
		});
		writeAboutEventHtml("");
		const ticketHost = document.getElementById("ticketTiersRows");
		if (ticketHost) {
			ticketHost.innerHTML = "";
			if (typeof createTicketTierRowHtml === "function") {
				ticketHost.appendChild(createTicketTierRowHtml("", "", ""));
			}
		}
		if (typeof applyTicketPurchaseMode === "function") applyTicketPurchaseMode("single", 4, "", []);
		const agendaHost = document.getElementById("agendaRows");
		if (agendaHost) {
			agendaHost.innerHTML = "";
			if (typeof createAgendaRowHtml === "function") {
				agendaHost.appendChild(createAgendaRowHtml("", "", ""));
			}
		}
		const bannerPreviewBoxEl = document.getElementById("bannerPreviewBox");
		const bannerPreviewImgEl = document.getElementById("bannerPreviewImg");
		const bannerDropzoneContentEl = document.getElementById("bannerDropzoneContent");
		if (bannerPreviewBoxEl) bannerPreviewBoxEl.style.display = "none";
		if (bannerPreviewImgEl) bannerPreviewImgEl.removeAttribute("src");
		if (bannerDropzoneContentEl) bannerDropzoneContentEl.style.display = "";
		const detailsPreviewBoxEl = document.getElementById("detailsBannerPreviewBox");
		const detailsPreviewImgEl = document.getElementById("detailsBannerPreviewImg");
		const detailsDropzoneContentEl = document.getElementById("detailsBannerDropzoneContent");
		if (detailsPreviewBoxEl) detailsPreviewBoxEl.style.display = "none";
		if (detailsPreviewImgEl) detailsPreviewImgEl.removeAttribute("src");
		if (detailsDropzoneContentEl) detailsDropzoneContentEl.style.display = "";
		const cardPreviewBox = document.getElementById("cardImagePreviewBox");
		const cardPreviewImg = document.getElementById("cardImagePreviewImg");
		if (cardPreviewBox) cardPreviewBox.style.display = "none";
		if (cardPreviewImg) cardPreviewImg.removeAttribute("src");
		const galleryPreview = document.getElementById("galleryPreviewGrid");
		if (galleryPreview) galleryPreview.innerHTML = "";
		if (window.JodFormBuilder && typeof window.JodFormBuilder.reset === "function") {
			window.JodFormBuilder.reset();
		} else if (window.JodFormBuilder && typeof window.JodFormBuilder.loadFromHost === "function") {
			window.JodFormBuilder.loadFromHost({ questions_json: [], form_json: {}, settings_json: {} });
		}
		if (typeof populateDesignRows === "function") populateDesignRows([], []);
		if (window.JodEventSessions && typeof window.JodEventSessions.reset === "function") {
			window.JodEventSessions.reset();
		}
		setVisibilityUi(false);
		applyEventLink({ linked_event_id: null, link_status: null, linked_event: null });
	}

	// \u2500\u2500 Dynamic Dashboard Data Loader \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
	async function loadDashboardData() {
		if (!email) return;
		try {
			const overviewId = (isEndedOverviewActive() && endedOverview && endedOverview.eventId)
				? endedOverview.eventId
				: activeEventId;
			const res = await fetch(`${HOST_EVENTS_API_BASE}/dashboard?email=${encodeURIComponent(email)}${overviewId ? '&event_id=' + encodeURIComponent(overviewId) : ''}`, {
				headers: getAuthHeaders()
			});
			if (res.ok) {
				const d = await res.json();
				if (d.customer_id) activeCustomerId = d.customer_id;
				if (d.host_id) activeHostId = d.host_id;
				if (d.slug) rememberPublicSlug(d.slug);
				else if (d.event && d.event.slug) rememberPublicSlug(d.event.slug);
				const life = String(d.lifecycle || d.event_status || currentLifecycle || "").toLowerCase();
				if (life === "cancelled" || life === "unpublished") {
					if (!isEndedOverviewActive()) paintEmptyHostDashboard();
					return;
				}
				if (!d.has_event || !isOverviewLifecycle(life)) {
					if (isEndedOverviewActive()) {
						hasEvent = true;
						if (dashEventTitle && endedOverview.title) dashEventTitle.textContent = endedOverview.title;
						applyLifecycleStatusBadge();
						updateLifecycleBanners();
						applyLiveOverview(d);
						return;
					}
					if (d.event_id && life !== "ended") {
						activeEventId = d.event_id;
						sessionStorage.setItem(`active_event_id_${email}`, String(activeEventId));
					}
					if (life && life !== "ended") currentLifecycle = life;
					syncEventLiveNowBadge();
					if (d.event_id || activeEventId) {
						paintDraftOverview();
					} else {
					paintEmptyHostDashboard();
					}
					return;
				}
				if (d.has_event) {
					hasEvent = true;
					if (life === "ended") {
						/* Keep workspace cleared; do not bind editors to the ended event id. */
						if (!isEndedOverviewActive()) {
							captureEndedOverview({
								event: {
									event_id: d.event_id,
									event_title: d.event_title,
									venue: d.venue,
									banner_image: d.banner_image || d.image_url,
									event_category: d.event_category,
									is_private: d.is_private,
									event_start_date: d.event_start_date || d.event_start_local,
									event_end_date: d.event_end_date || d.event_end_local,
									event_end_datetime_utc: d.event_end_datetime_utc,
								},
								event_end_datetime_utc: d.event_end_datetime_utc,
								can_publish_new: true,
								can_create_new: true,
							});
							clearHostWorkspaceForms();
						}
						currentLifecycle = "draft";
						activeEventId = null;
						rememberPublicSlug("");
						sessionStorage.removeItem(`active_event_id_${email}`);
					} else if (d.lifecycle) {
						currentLifecycle = String(d.lifecycle).toLowerCase();
						if (d.event_id) {
							activeEventId = d.event_id;
							sessionStorage.setItem(`active_event_id_${email}`, String(activeEventId));
						}
						rememberPublicSlug(d.slug || (d.event && d.event.slug) || activeEventSlug);
					}
					syncEventLiveNowBadge();
					if (d.event_title && dashEventTitle) dashEventTitle.textContent = d.event_title;

					// Top 3 KPI Cards
					if (kpiSales) kpiSales.textContent = `\u20b9${(d.total_sales || 0).toLocaleString("en-IN", {minimumFractionDigits: 2})}`;
					if (kpiRegs) kpiRegs.textContent = (d.total_registrations || 0).toLocaleString("en-IN");
					if (kpiPending) {
						const pendingCount = (d.pending_registrations != null)
							? d.pending_registrations
							: Math.max(0, Number(d.total_registrations || 0) - Number(d.tickets_sold || 0));
						kpiPending.textContent = Number(pendingCount || 0).toLocaleString("en-IN");
					}
					if (kpiAttendees) kpiAttendees.textContent = (d.attendees_count || d.tickets_sold || 0).toLocaleString("en-IN");
					if (kpiDays) kpiDays.textContent = d.days_to_event !== undefined ? d.days_to_event : 0;

					applyLiveAttendanceStats(d);
					drawTrendChart(d.registration_trend);
					updateEventPagePreview(d);
					applyLiveOverview(d);
					if (window.JodHostSupport) window.JodHostSupport.refreshCancelState();

					// Event Numbers Grid
					const numSpeakers = document.getElementById("numSpeakers");
					const numSponsors = document.getElementById("numSponsors");
					const numExhibitors = document.getElementById("numExhibitors");

					if (numSpeakers) numSpeakers.textContent = d.speakers_count || 0;
					if (numSponsors) numSponsors.textContent = d.sponsors_count || 0;
					if (numExhibitors) numExhibitors.textContent = d.exhibitors_count || 0;

					// Exhibitor KPI Cards
					const exKpiTotal = document.getElementById("exKpiTotal");
					const exKpiConfirmed = document.getElementById("exKpiConfirmed");
					const exKpiPending = document.getElementById("exKpiPending");
					const exKpiSponsors = document.getElementById("exKpiSponsors");

					if (exKpiTotal) exKpiTotal.textContent = d.exhibitors_count || 0;
					if (exKpiConfirmed) exKpiConfirmed.textContent = d.exhibitors_confirmed || 0;
					if (exKpiPending) exKpiPending.textContent = d.exhibitors_pending || 0;
					if (exKpiSponsors) exKpiSponsors.textContent = d.sponsors_count || 0;
				}
			}
		} catch (err) {
			console.warn("Could not load dynamic dashboard data:", err);
		}
	}

	function applyLiveAttendanceStats(d) {
		const sold = Number(d.tickets_sold || 0);
		const pending = Number(
			d.pending_registrations != null
				? d.pending_registrations
				: Math.max(0, Number(d.total_registrations || 0) - sold)
		);
		const claimed = sold + pending;
		const capacity = Number(d.ticket_capacity || 0);
		const avail = capacity > 0
			? Math.max(0, capacity - claimed)
			: Number(d.tickets_available || 0);
		const total = (capacity > 0 ? capacity : (claimed + avail)) || 1;

		const rawSold = (sold / total) * 100;
		const rawPending = (pending / total) * 100;
		const soldPct = total > 0 ? rawSold : 0;
		const pendingPct = total > 0 ? rawPending : 0;
		const availPct = Math.max(0, 100 - soldPct - pendingPct);

		function fmtPct(n) {
			if (!Number.isFinite(n) || n <= 0) return "0";
			if (n < 1) return n.toFixed(1);
			return String(Math.round(n));
		}

		const checked = Number(d.checked_in || 0);
		const yetCheck = Number(d.yet_to_checkin || 0);
		const attendeeTotal = Math.max(sold, checked + yetCheck);
		const checkedPct = attendeeTotal > 0 ? Math.round((checked / attendeeTotal) * 100) : 0;

		const valSold = document.getElementById("valSold");
		const valPending = document.getElementById("valPending");
		const valAvail = document.getElementById("valAvail");
		if (valSold) valSold.textContent = `${sold.toLocaleString()} (${fmtPct(soldPct)}%)`;
		if (valPending) valPending.textContent = `${pending.toLocaleString()} (${fmtPct(pendingPct)}%)`;
		if (valAvail) valAvail.textContent = `${avail.toLocaleString()} (${fmtPct(availPct)}%)`;

		paintRegsPie(sold, pending, avail);

		const donutCaption = document.getElementById("donutCaption");
		if (donutCaption) {
			donutCaption.textContent = `${sold.toLocaleString()} sold + ${pending.toLocaleString()} pending are held. ${avail.toLocaleString()} still available.`;
		}

		const valCheckedIn = document.getElementById("valCheckedIn");
		const valYetToCheckIn = document.getElementById("valYetToCheckIn");
		if (valCheckedIn) valCheckedIn.textContent = checked.toLocaleString();
		if (valYetToCheckIn) valYetToCheckIn.textContent = yetCheck.toLocaleString();
		paintCheckinPie(checked, yetCheck);

		const sidebarBadge = document.getElementById("sidebarCheckinCount");
		if (sidebarBadge) {
			sidebarBadge.textContent = String(checked);
			sidebarBadge.classList.toggle("is-visible", checked > 0);
		}

		const evTotalTickets = document.getElementById("evTotalTickets");
		const evCheckedIn = document.getElementById("evCheckedIn");
		const evNotCheckedIn = document.getElementById("evNotCheckedIn");
		const evCheckinRate = document.getElementById("evCheckinRate");
		if (evTotalTickets) evTotalTickets.textContent = sold.toLocaleString();
		if (evCheckedIn) evCheckedIn.textContent = checked.toLocaleString();
		if (evNotCheckedIn) evNotCheckedIn.textContent = yetCheck.toLocaleString();
		if (evCheckinRate) evCheckinRate.textContent = `${checkedPct}%`;

		const attKpiCheckedIn = document.getElementById("attKpiCheckedIn");
		const attKpiYetToCheckIn = document.getElementById("attKpiYetToCheckIn");
		const attKpiSold = document.getElementById("attKpiSold");
		if (attKpiCheckedIn) attKpiCheckedIn.textContent = checked.toLocaleString();
		if (attKpiYetToCheckIn) attKpiYetToCheckIn.textContent = yetCheck.toLocaleString();
		if (attKpiSold) attKpiSold.textContent = sold.toLocaleString();

		if (Array.isArray(d.checked_in_attendees)) {
			renderAttendanceTable(d.checked_in_attendees);
		} else if (Array.isArray(d.attendees)) {
			renderAttendanceTable(d.attendees.filter((row) => row && row.status === "checked_in"));
		}
	}

	function renderAttendanceTable(attendees) {
		const body = document.getElementById("attendanceTableBody");
		if (!body) return;
		const rows = (attendees || []).slice().sort((a, b) => {
			const ta = new Date(a && a.checked_in_at ? a.checked_in_at : 0).getTime();
			const tb = new Date(b && b.checked_in_at ? b.checked_in_at : 0).getTime();
			return tb - ta;
		});
		if (!rows.length) {
			body.innerHTML = `<tr><td colspan="5" style="text-align: center; padding: 2rem; color: #94a3b8;">No check-ins yet. Names appear here after a host or volunteer verifies a ticket.</td></tr>`;
			return;
		}
		body.innerHTML = rows.map((row) => {
			const checked = row.status === "checked_in";
			const when = row.checked_in_at ? new Date(row.checked_in_at).toLocaleString() : "\u2014";
			const volunteer = checked ? (row.volunteer_name || row.scanned_by || "\u2014") : "\u2014";
			const ticketBits = [row.booking_ref, row.ticket_type, row.session_name].filter((bit) => String(bit || "").trim());
			const ticketLabel = ticketBits.length ? ticketBits.join(" \u00b7 ") : "Ticket";
			const badge = checked
				? `<span style="background:#dcfce7;color:#166534;border:1px solid #bbf7d0;padding:0.15rem 0.6rem;border-radius:999px;font-size:0.75rem;font-weight:700;">Checked-in</span>`
				: `<span style="background:#fff7ed;color:#c2410c;border:1px solid #fdba74;padding:0.15rem 0.6rem;border-radius:999px;font-size:0.75rem;font-weight:700;">Yet to check-in</span>`;
			return `<tr style="border-bottom:1px solid #f1f5f9;">
				<td style="padding:0.85rem 1.2rem;">
					<div class="dash-ink" style="font-weight:700;">${escapeVolunteerHtml(stripCheckinGuestLabel(row.attendee_name) || "Attendee")}</div>
					<div class="dash-muted-text" style="font-size:0.78rem;">${escapeVolunteerHtml(row.attendee_email || "")}</div>
				</td>
				<td class="dash-muted-text" style="padding:0.85rem 1.2rem;">${escapeVolunteerHtml(ticketLabel)}</td>
				<td style="padding:0.85rem 1.2rem;">${badge}</td>
				<td class="dash-muted-text" style="padding:0.85rem 1.2rem;">${when}</td>
				<td class="dash-ink" style="padding:0.85rem 1.2rem;font-weight:600;">${escapeVolunteerHtml(volunteer)}</td>
			</tr>`;
		}).join("");
	}

	let attendancePollTimer = null;
	const ATTENDANCE_POLL_MS = 8000;

	function startAttendancePolling() {
		stopAttendancePolling();
		attendancePollTimer = setInterval(() => {
			if (document.visibilityState === "visible") loadAttendanceData();
		}, ATTENDANCE_POLL_MS);
	}

	function stopAttendancePolling() {
		if (attendancePollTimer) {
			clearInterval(attendancePollTimer);
			attendancePollTimer = null;
		}
	}

	async function loadAttendanceData() {
		if (!email) return;
		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/attendance?email=${encodeURIComponent(email)}${activeEventId ? "&event_id=" + activeEventId : ""}`, {
				headers: getAuthHeaders(),
				credentials: "include",
				cache: "no-store"
			});
			if (!res.ok) return;
			const data = await res.json();
			applyLiveAttendanceStats(data);
			if (window.JodEventSessions) window.JodEventSessions.refreshOverview();
		} catch (err) {
			console.warn("Could not load attendance data:", err);
		}
	}

	function escapeCheckinHtml(value) {
		return String(value == null ? "" : value)
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	}

	function stripCheckinGuestLabel(value) {
		let name = String(value == null ? "" : value).trim();
		if (!name) return "";
		const lower = name.toLowerCase();
		[" (guest)", " - guest", " – guest", " — guest"].forEach((suffix) => {
			if (lower.endsWith(suffix)) name = name.slice(0, -suffix.length).trim();
		});
		if (name.toLowerCase() === "guest") return "";
		return name;
	}

	function checkinDisplayName(data) {
		if (!data || typeof data !== "object") return "";
		return stripCheckinGuestLabel(data.attendee_name || data.customer_name || "");
	}

	function checkinDetailRows(data) {
		if (!data || typeof data !== "object") return [];
		const eligible = Array.isArray(data.eligible_sessions) ? data.eligible_sessions : [];
		const sessionLabel = data.session_name
			|| eligible.map((row) => row && row.session_name).filter(Boolean).join(", ");
		const when = data.session_start_display
			|| (data.session_date && data.session_time ? `${data.session_date} · ${data.session_time}` : "")
			|| (eligible.length === 1 && eligible[0] ? `${eligible[0].session_date || ""} · ${eligible[0].time_label || ""}`.trim() : "")
			|| data.event_start_display
			|| "";
		const rows = [
			["Name", checkinDisplayName(data)],
			["Event", data.event_title || data.linked_event_title || ""],
			["Session", sessionLabel || ""],
			["Time", when],
			["Venue", data.venue || ""],
			["Ticket", data.ticket_type || ""],
			["Club", data.club || data.a360_club || ""],
			["Seat", data.seat_number || ""],
			["Ticket ID", data.ticket_id || data.attendee_ref || ""]
		];
		return rows.filter((pair) => String(pair[1] || "").trim());
	}

	function paintCheckinResult(el, ok, message, already, tone, data) {
		if (!el) return;
		el.style.display = "block";
		if (ok) {
			el.style.background = "#f0fdf4";
			el.style.borderColor = "#bbf7d0";
			el.style.color = "#166534";
		} else if (tone === "yellow") {
			el.style.background = "#fefce8";
			el.style.borderColor = "#fde047";
			el.style.color = "#854d0e";
		} else if (already) {
			el.style.background = "#fff7ed";
			el.style.borderColor = "#fdba74";
			el.style.color = "#9a3412";
		} else {
			el.style.background = "#fef2f2";
			el.style.borderColor = "#fecaca";
			el.style.color = "#b91c1c";
		}
		const rows = checkinDetailRows(data);
		const headline = (ok ? "\u2713 " : already ? "\u26a0 " : "\u2715 ") + String(message || "").replace(/^[\u2713\u26a0\u2715]\s*/, "");
		if (!rows.length) {
			el.textContent = headline;
			return;
		}
		el.innerHTML = `<div style="font-weight:800;margin-bottom:0.45rem;">${escapeCheckinHtml(headline)}</div>`
			+ `<dl style="display:grid;gap:0.28rem;margin:0;">`
			+ rows.map(([label, value]) => (
				`<div style="display:grid;grid-template-columns:5.2rem minmax(0,1fr);gap:0.45rem;">`
				+ `<dt style="font-size:0.72rem;font-weight:800;letter-spacing:0.04em;text-transform:uppercase;opacity:0.75;padding-top:0.1rem;">${escapeCheckinHtml(label)}</dt>`
				+ `<dd style="margin:0;font-size:0.9rem;font-weight:700;">${escapeCheckinHtml(value)}</dd>`
				+ `</div>`
			)).join("")
			+ `</dl>`;
	}

	async function performTicketCheckin(code, resultEl) {
		const value = String(code || "").trim();
		if (!value) {
			paintCheckinResult(resultEl, false, "Enter an attendee email or ticket code to validate.");
			return null;
		}
		if (window.JodEventSessions && window.JodEventSessions.needsScanSession && window.JodEventSessions.needsScanSession()) {
			const blocked = { valid: false, error_code: "SESSION_REQUIRED", message: "Select a session before scanning." };
			paintCheckinResult(resultEl, false, blocked.message, false, "yellow", blocked);
			return blocked;
		}
		const selectedSession = window.JodEventSessions && window.JodEventSessions.scanSession
			? window.JodEventSessions.scanSession()
			: null;
		const selectedSessionId = (window.JodEventSessions && window.JodEventSessions.scanSessionId && window.JodEventSessions.scanSessionId()) || undefined;
		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/registrations/checkin`, {
				method: "POST",
				headers: Object.assign({ "Content-Type": "application/json" }, getAuthHeaders()),
				body: JSON.stringify({
					organizer_email: email,
					event_id: activeEventId,
					qr_token: value,
					attendee_email: value.includes("@") ? value : undefined,
					scan_method: "manual",
					status: "checked_in",
					notes: "Validated from organizer dashboard",
					session_id: selectedSessionId
				})
			});
			const data = await res.json().catch(() => ({}));
			if (data && data.error_code && data.error_code !== "ALREADY_CHECKED_IN") {
				const label = data.error_code === "SESSION_NOT_ELIGIBLE" ? "" : (data.session_name ? `${data.session_name}: ` : "");
				paintCheckinResult(resultEl, false, label + (data.message || "This ticket is not for this event."), false, data.result_tone, data);
				if (window.JodEventSessions) {
					window.JodEventSessions.refreshOverview();
				}
				return data;
			}
			const status = String(data.status || "").toLowerCase();
			const already = Boolean(
				data.already_checked_in
				|| data.duplicate
				|| status === "already_used"
				|| status === "duplicate"
				|| status === "already_checked_in"
				|| String(data.check_in_type || "").toLowerCase() === "duplicate"
			);
			const selectedName = selectedSession && selectedSession.session_name
				? String(selectedSession.session_name).trim().toLowerCase()
				: "";
			const returnedName = data && data.session_name ? String(data.session_name).trim().toLowerCase() : "";
			const sessionMismatch = Boolean(selectedName && returnedName && selectedName !== returnedName);
			const ok = res.ok && data.valid !== false && !already && status !== "cancelled" && !sessionMismatch;
			const detail = typeof data.detail === "string" ? data.detail : "";
			const name = checkinDisplayName(data);
			let message = data.message || detail || (ok ? `${name || value} checked in successfully.` : "Could not validate this ticket.");
			message = String(message).replace(/\s*\(Guest\)/gi, "").replace(/\s+—\s+Guest\b/gi, "").trim();
			if (sessionMismatch) {
				message = "This ticket is not for this event.";
				data.error_code = "SESSION_NOT_ELIGIBLE";
				data.valid = false;
			}
			if (ok && !/^new check-in/i.test(message)) {
				message = name ? `New check-in \u2014 ${name}` : `New check-in \u2014 ${message}`;
			}
			if (already && !/duplicate/i.test(message)) {
				message = name ? `Duplicate scan \u2014 ${name}` : `Duplicate scan \u2014 ${message}`;
			}
			paintCheckinResult(resultEl, ok, message.replace(/^\u2713\s*/, ""), already, sessionMismatch ? "red" : null, data);
			await loadDashboardData();
			await loadAttendanceData();
			if (window.JodEventSessions) {
				if (data && data.session_id && window.JodEventSessions.setScanSession && !window.JodEventSessions.scanSessionId()) {
					window.JodEventSessions.setScanSession(data.session_id);
				}
				window.JodEventSessions.refreshOverview();
			}
			return data;
		} catch (err) {
			console.warn("Could not validate QR/check-in:", err);
			paintCheckinResult(resultEl, false, "Could not reach the check-in service.");
			return null;
		}
	}

	// \u2500\u2500 Initializer: Load organizer state & apply initial tab \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
	(async function initDashboardStateAndTab() {
		await loadDashboardData();

		try {
			enforceAppShellLayout();
			window.addEventListener("resize", function () {
				try { enforceAppShellLayout(); } catch (_) {}
			});
		} catch (_) {}

		const initialTab = requestedInitialTab || 'overview';
		switchTab(initialTab);

		if (window.__pendingDashboardTab) {
			switchTab(window.__pendingDashboardTab);
			delete window.__pendingDashboardTab;
		}
		if (window.__pendingSidebarTab) {
			switchTab(window.__pendingSidebarTab);
			delete window.__pendingSidebarTab;
		}
	})();

	async function loadRegistrationModuleData() {
		if (!email) return;
		try {
			// Keep Manage/draft working event separate from Submissions display event.
			if (typeof window.loadFormSubmissionsData === "function") {
				window.loadFormSubmissionsData();
				return;
			}

			const res = await fetch(`${HOST_EVENTS_API_BASE}/registrations?email=${encodeURIComponent(email)}${activeEventId ? '&event_id=' + activeEventId : ''}`, {
				headers: getAuthHeaders()
			});
			if (!res.ok) return;
			const data = await res.json();
			if (data.customer_id) activeCustomerId = data.customer_id;
			if (data.host_id) activeHostId = data.host_id;

			const summary = data.summary || {};
			const total = summary.total_registrations || 0;
			const confirmed = summary.confirmed_registrations || 0;
			const completion = total > 0 ? `${Math.round((confirmed / total) * 100)}%` : "0%";
			const avgTime = total > 0 ? `${Math.max(1, Math.round(total / 2))}m` : "0m";

			const totalSubmissionsEl = document.getElementById("kpiTotalSubmissions");
			if (totalSubmissionsEl) totalSubmissionsEl.textContent = total.toLocaleString("en-IN");
			const completionRateEl = document.getElementById("kpiCompletionRate");
			if (completionRateEl) completionRateEl.textContent = completion;
			const avgTimeEl = document.getElementById("kpiAvgTime");
			if (avgTimeEl) avgTimeEl.textContent = avgTime;
		} catch (err) {
			console.warn("Could not load registration module data:", err);
		}
	}

	function formatInr(amount, withSign) {
		const value = Number(amount || 0);
		const formatted = `\u20b9${Math.abs(value).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
		if (!withSign) return formatted;
		if (value > 0) return `+${formatted}`;
		if (value < 0) return `-${formatted}`;
		return `-${formatted}`;
	}

	async function loadReportsData() {
		if (!email) return;
		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/reports?email=${encodeURIComponent(email)}${activeEventId ? '&event_id=' + activeEventId : ''}`, {
				headers: getAuthHeaders()
			});
			if (!res.ok) return;
			const data = await res.json();
			const gross = Number(data.gross_revenue || 0);
			const platformFee = Number(data.platform_fee != null ? data.platform_fee : gross * 0.05);
			const gstFee = Number(data.gst_fee != null ? data.gst_fee : platformFee * 0.18);
			const net = Number(data.net_earnings != null ? data.net_earnings : gross - platformFee - gstFee);
			const platformPct = Number(data.platform_fee_pct || 5);
			const gstPct = Number(data.gst_fee_pct != null ? data.gst_fee_pct : 18);

			const grossRevenueEl = document.getElementById("repGrossRevenue");
			const netEarningsEl = document.getElementById("repNetEarnings");
			const attendanceRateEl = document.getElementById("repAttendanceRate");
			const conversionRateEl = document.getElementById("repConversionRate");
			if (grossRevenueEl) grossRevenueEl.textContent = formatInr(gross);
			if (netEarningsEl) netEarningsEl.textContent = formatInr(net);
			if (attendanceRateEl) attendanceRateEl.textContent = `${Number(data.attendance_rate || 0).toFixed(1)}%`;
			if (conversionRateEl) conversionRateEl.textContent = `${Number(data.conversion_rate || 0).toFixed(1)}%`;

			const grossSalesEl = document.getElementById("repGrossSales");
			const platformFeeEl = document.getElementById("repPlatformFee");
			const gstFeeEl = document.getElementById("repGstFee");
			const netPayoutEl = document.getElementById("repNetPayout");
			const platformLabel = document.getElementById("repPlatformFeeLabel");
			const gstLabel = document.getElementById("repGstFeeLabel");
			if (grossSalesEl) grossSalesEl.textContent = formatInr(gross);
			if (platformFeeEl) platformFeeEl.textContent = formatInr(-platformFee, true);
			if (gstFeeEl) gstFeeEl.textContent = formatInr(-gstFee, true);
			if (netPayoutEl) netPayoutEl.textContent = formatInr(net);
			if (platformLabel) platformLabel.textContent = `Platform Service Fee (${platformPct}%)`;
			if (gstLabel) gstLabel.textContent = `GST on Platform Fee (${gstPct}%)`;

			const ticketRowsEl = document.getElementById("repTicketFeeRows");
			if (ticketRowsEl) {
				ticketRowsEl.style.display = "none";
				ticketRowsEl.innerHTML = "";
			}

			const citiesEl = document.getElementById("repTopCities");
			if (citiesEl) {
				const cities = Array.isArray(data.top_cities) ? data.top_cities : [];
				if (!cities.length) {
					citiesEl.innerHTML = `<div style="text-align: center; padding: 1.2rem 0.5rem; color: #94a3b8;">No attendee locations yet.</div>`;
				} else {
					citiesEl.innerHTML = cities.map((row, index) => {
						const isLast = index === cities.length - 1;
						const isOther = /other locations|location not shared/i.test(row.city || "");
						const wrapStyle = isLast
							? "display:flex;justify-content:space-between;padding-top:0.4rem;font-size:0.9rem;font-weight:700;"
							: "display:flex;justify-content:space-between;border-bottom:1px solid #f1f5f9;padding-bottom:0.5rem;";
						const countClass = isOther ? "dash-muted-text" : "dash-ink";
						return `<div class="dash-muted-text" style="${wrapStyle}"><span>${row.city || "Unknown"}</span><span class="${countClass}" style="${isOther ? "" : "font-weight:700;"}">${Number(row.count || 0).toLocaleString("en-IN")} (${Number(row.percent || 0)}%)</span></div>`;
					}).join("");
				}
			}
		} catch (err) {
			console.warn("Could not load reports data:", err);
		}
	}

	let historyEventsCache = [];
	let historySelectedId = null;
	let historyDetailCache = null;

	function formatHistoryDate(value) {
		if (!value) return "Date TBA";
		const text = String(value);
		if (/AM|PM/i.test(text) && text.indexOf("T") < 0) return text;
		const d = new Date(text);
		if (isNaN(d.getTime())) return text.slice(0, 10);
		return d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
	}

	function escapeHistoryText(value) {
		return String(value == null ? "" : value)
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	}

	function renderHistoryList(events) {
		const list = document.getElementById("historyEventList");
		const empty = document.getElementById("historyEmptyState");
		const detail = document.getElementById("historyDetailPanel");
		if (!list) return;
		historyEventsCache = Array.isArray(events) ? events : [];
		if (!historyEventsCache.length) {
			list.innerHTML = "";
			if (empty) empty.hidden = false;
			if (detail) detail.hidden = true;
			return;
		}
		if (empty) empty.hidden = true;
		list.innerHTML = historyEventsCache.map(function (ev) {
			const id = String(ev.event_id || "");
			const open = historySelectedId && String(historySelectedId) === id;
			const life = String(ev.lifecycle || "ended");
			const badgeClass = life === "cancelled" ? " is-cancelled" : "";
			return (
				'<button type="button" class="history-event-row' + (open ? " is-open" : "") + '" data-history-id="' + escapeHistoryText(id) + '" role="listitem">' +
					'<span class="history-event-row-title">' + escapeHistoryText(ev.event_title || "Untitled event") + "</span>" +
					'<span class="history-event-row-meta">' + escapeHistoryText(formatHistoryDate(ev.event_start_date)) + " · " + escapeHistoryText(ev.venue || "Venue TBD") + "</span>" +
					'<span class="history-event-row-badge' + badgeClass + '">' + escapeHistoryText(life) + "</span>" +
					'<span class="history-event-row-rev">' + formatInr(ev.gross_revenue) + "</span>" +
				"</button>"
			);
		}).join("");
	}

	function fillHistoryReport(data) {
		const gross = Number(data.gross_revenue || 0);
		const platformFee = Number(data.platform_fee != null ? data.platform_fee : gross * 0.05);
		const gstFee = Number(data.gst_fee != null ? data.gst_fee : platformFee * 0.18);
		const net = Number(data.net_earnings != null ? data.net_earnings : gross - platformFee - gstFee);
		const platformPct = Number(data.platform_fee_pct || 5);
		const gstPct = Number(data.gst_fee_pct != null ? data.gst_fee_pct : 18);
		const setText = function (id, value) {
			const el = document.getElementById(id);
			if (el) el.textContent = value;
		};
		setText("historyDetailTitle", data.event_title || "Untitled event");
		setText("historyDetailMeta", [formatHistoryDate(data.event_start_date), data.venue || "Venue TBD", data.lifecycle || "ended"].filter(Boolean).join(" · "));
		setText("histGrossRevenue", formatInr(gross));
		setText("histNetEarnings", formatInr(net));
		setText("histAttendanceRate", Number(data.attendance_rate || 0).toFixed(1) + "%");
		setText("histConversionRate", Number(data.conversion_rate || 0).toFixed(1) + "%");
		setText("histGrossSales", formatInr(gross));
		setText("histPlatformFee", formatInr(-platformFee, true));
		setText("histGstFee", formatInr(-gstFee, true));
		setText("histNetPayout", formatInr(net));
		const platformLabel = document.getElementById("histPlatformFeeLabel");
		const gstLabel = document.getElementById("histGstFeeLabel");
		if (platformLabel) platformLabel.textContent = "Platform Service Fee (" + platformPct + "%)";
		if (gstLabel) gstLabel.textContent = "GST on Platform Fee (" + gstPct + "%)";
		const citiesEl = document.getElementById("histTopCities");
		if (citiesEl) {
			const cities = Array.isArray(data.top_cities) ? data.top_cities : [];
			if (!cities.length) {
				citiesEl.innerHTML = '<div class="history-cities-empty">No attendee locations recorded.</div>';
			} else {
				citiesEl.innerHTML = cities.map(function (row) {
					return '<div class="history-city-row"><span>' + escapeHistoryText(row.city || "Unknown") + "</span><strong>" + Number(row.count || 0).toLocaleString("en-IN") + " (" + Number(row.percent || 0) + "%)</strong></div>";
				}).join("");
			}
		}
		const sold = Number(data.tickets_sold || 0);
		const pending = Number(data.pending_registrations || 0);
		const avail = Number(data.tickets_available || 0);
		const checked = Number(data.checked_in != null ? data.checked_in : data.checkins_count || 0);
		const yet = Number(data.yet_to_checkin || 0);
		paintCanvasPie("historyRegsPieCanvas", [
			{ label: "Sold", value: sold, color: "#6366f1" },
			{ label: "Pending", value: pending, color: "#f59e0b" },
			{ label: "Available", value: avail, color: "#10b981" }
		], "No tickets recorded", "tickets");
		paintCanvasPie("historyCheckinPieCanvas", [
			{ label: "Checked-in", value: checked, color: "#10b981" },
			{ label: "Yet to check-in", value: yet, color: "#f59e0b" }
		], "No attendance recorded", "attendees");
	}

	async function downloadHistoryReport() {
		const id = historySelectedId || (historyDetailCache && historyDetailCache.event_id);
		if (!email || !id) {
			showNotification("Open a past event first.");
			return;
		}
		const btn = document.getElementById("historyDownloadBtn");
		if (btn) btn.disabled = true;
		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/history/${encodeURIComponent(id)}/pdf?email=${encodeURIComponent(email)}`, {
				headers: getAuthHeaders()
			});
			if (!res.ok) {
				const data = (res.headers.get("content-type") || "").includes("json")
					? await res.json().catch(() => ({}))
					: {};
				showNotification(apiErrorMessage(data, "Could not download the PDF."));
				return;
			}
			const blob = await res.blob();
			const header = res.headers.get("Content-Disposition") || "";
			const named = /filename="([^"]+)"/.exec(header);
			const safeName = String((historyDetailCache && historyDetailCache.event_title) || "event")
				.replace(/[^\w\-]+/g, "-")
				.slice(0, 40);
			const a = document.createElement("a");
			a.href = URL.createObjectURL(blob);
			a.download = (named && named[1]) || ("JOD-Event-History-" + safeName + ".pdf");
			document.body.appendChild(a);
			a.click();
			a.remove();
			setTimeout(function () { URL.revokeObjectURL(a.href); }, 500);
		} catch (err) {
			showNotification("Could not download the PDF.");
		} finally {
			if (btn) btn.disabled = false;
		}
	}

	async function openHistoryEvent(eventId) {
		if (!email || !eventId) return;
		historySelectedId = eventId;
		renderHistoryList(historyEventsCache);
		const detail = document.getElementById("historyDetailPanel");
		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/history/${encodeURIComponent(eventId)}?email=${encodeURIComponent(email)}`, {
				headers: getAuthHeaders()
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				showNotification(apiErrorMessage(data, "Could not load this past event."));
				return;
			}
			historyDetailCache = data;
			if (detail) detail.hidden = false;
			fillHistoryReport(data);
		} catch (err) {
			console.warn("Could not load history detail:", err);
			showNotification("Could not load this past event.");
		}
	}

	async function loadHistoryList() {
		if (!email) return;
		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/history?email=${encodeURIComponent(email)}`, {
				headers: getAuthHeaders()
			});
			if (!res.ok) return;
			const data = await res.json();
			renderHistoryList(data.events || []);
			if (historySelectedId) {
				const stillThere = (data.events || []).some(function (ev) { return String(ev.event_id) === String(historySelectedId); });
				if (stillThere) openHistoryEvent(historySelectedId);
			}
		} catch (err) {
			console.warn("Could not load event history:", err);
		}
	}

	const historyListEl = document.getElementById("historyEventList");
	if (historyListEl && !historyListEl._wired) {
		historyListEl._wired = true;
		historyListEl.addEventListener("click", function (e) {
			const row = e.target && e.target.closest ? e.target.closest("[data-history-id]") : null;
			if (!row) return;
			openHistoryEvent(row.getAttribute("data-history-id"));
		});
	}
	const historyDownloadBtn = document.getElementById("historyDownloadBtn");
	if (historyDownloadBtn && !historyDownloadBtn._wired) {
		historyDownloadBtn._wired = true;
		historyDownloadBtn.addEventListener("click", downloadHistoryReport);
	}

	let cachedCommAudienceOptions = [];

	function renderCommAudienceOptions(options, selectedValue) {
		const audienceSelect = document.getElementById("commAudienceSelect");
		if (!audienceSelect) return;
		cachedCommAudienceOptions = Array.isArray(options) ? options : [];
		const prev = selectedValue || audienceSelect.value;
		if (!cachedCommAudienceOptions.length) {
			audienceSelect.innerHTML = `<option value="all_tickets">All Ticket Holders (0)</option>`;
			return;
		}
		audienceSelect.innerHTML = cachedCommAudienceOptions.map((opt) => {
			const label = escapeVolunteerHtml(opt.label || "Ticket");
			const count = Number(opt.count || 0);
			const value = escapeVolunteerHtml(opt.value || "all_tickets");
			return `<option value="${value}">${label} (${count})</option>`;
		}).join("");
		if (prev && [...audienceSelect.options].some((o) => o.value === prev)) {
			audienceSelect.value = prev;
		}
	}

	function commAudienceLabel(value) {
		const match = cachedCommAudienceOptions.find((opt) => opt.value === value);
		if (match) return `${match.label} (${match.count})`;
		if (value === "all_tickets" || value === "all_attendees") return "All Ticket Holders";
		if (value && value.startsWith("ticket_type:")) {
			return value.replace("ticket_type:", "").replace(/_/g, " ");
		}
		return value || "All Ticket Holders";
	}

	async function loadCommunicationsData() {
		if (!email) return;
		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/communications?email=${encodeURIComponent(email)}${activeEventId ? '&event_id=' + activeEventId : ''}`, {
				headers: getAuthHeaders()
			});
			if (!res.ok) return;
			const data = await res.json();
			const communications = data.communications || [];
			renderCommAudienceOptions(data.audience_options || []);

			const commHistoryContainer = document.getElementById("commHistoryContainer");
			if (commHistoryContainer) {
				if (communications.length === 0) {
					commHistoryContainer.innerHTML = `
						<div style="text-align: center; padding: 2.5rem 1rem; color: #94a3b8; border: 2px dashed #e2e8f0; border-radius: 8px;">
							<div style="font-size: 1.5rem; margin-bottom: 0.4rem;">\ud83d\udce2</div>
							<div style="font-weight: 700; color: #475569;">No Communications Sent Yet</div>
							<div style="font-size: 0.82rem; margin-top: 0.2rem;">Use the composer above to broadcast updates to ticket holders by pass type.</div>
						</div>
					`;
				} else {
					commHistoryContainer.innerHTML = communications.map(c => `
						<div class="dash-surface" style="border: 1px solid #e2e8f0; border-radius: 8px; padding: 1rem; margin-bottom: 0.8rem; display: flex; justify-content: space-between; align-items: center;">
							<div>
								<div class="dash-ink" style="font-weight: 700; font-size: 0.95rem;">${escapeVolunteerHtml(c.subject || 'Broadcast Message')}</div>
								<div class="dash-muted-text" style="font-size: 0.82rem; margin-top: 0.2rem;">Channel: ${escapeVolunteerHtml(c.channel || 'Email')} | Audience: ${escapeVolunteerHtml(commAudienceLabel(c.audience))}</div>
							</div>
							<span style="background: #f0fdf4; border: 1px solid #bbf7d0; color: #166534; padding: 0.2rem 0.6rem; border-radius: 12px; font-size: 0.75rem; font-weight: 700;">Sent</span>
						</div>
					`).join('');
				}
			}
		} catch (err) {
			console.warn("Could not load communications:", err);
		}
	}

	// \u2500\u2500 Exhibitors Dynamic Table & Modal Handler \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
	let cachedExhibitors = [];

	async function loadExhibitors() {
		if (!email) return;
		const tableBody = document.getElementById("exhibitorTableBody");
		if (!tableBody) return;

		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/exhibitors?email=${encodeURIComponent(email)}${activeEventId ? '&event_id=' + activeEventId : ''}`, {
				headers: getAuthHeaders()
			});
			if (res.ok) {
				const data = await res.json();
				cachedExhibitors = data.exhibitors || [];

				const exKpiTotal = document.getElementById("exKpiTotal");
				const exKpiConfirmed = document.getElementById("exKpiConfirmed");
				const exKpiPending = document.getElementById("exKpiPending");

				if (exKpiTotal) exKpiTotal.textContent = data.total || 0;
				if (exKpiConfirmed) exKpiConfirmed.textContent = data.confirmed || 0;
				if (exKpiPending) exKpiPending.textContent = data.pending || 0;

				renderExhibitorsTable(cachedExhibitors);
			} else {
				renderExhibitorsTable([]);
			}
		} catch (err) {
			console.warn("Could not load exhibitors:", err);
			renderExhibitorsTable([]);
		}
	}

	function renderExhibitorsTable(list) {
		const tableBody = document.getElementById("exhibitorTableBody");
		if (!tableBody) return;

		if (!list || list.length === 0) {
			tableBody.innerHTML = `
				<tr class="exh-empty-row">
					<td colspan="5" style="text-align: center; padding: 2.5rem 1rem; color: #94a3b8;">
						<div style="font-size: 1.5rem; margin-bottom: 0.4rem;">\ud83c\udfaa</div>
						<div style="font-weight: 700; color: #475569;">No Exhibitors Added Yet</div>
						<div style="font-size: 0.82rem; margin-top: 0.2rem;">Click "+ Add New Exhibitor" above to add booth vendors and partners.</div>
					</td>
				</tr>
			`;
			return;
		}

		tableBody.innerHTML = list.map(ex => `
			<tr class="exh-row" style="border-bottom: 1px solid #f1f5f9;">
				<td class="dash-ink exh-company" style="padding: 0.85rem 1.2rem; font-weight: 700;">${escapeVolunteerHtml(ex.company_name)}</td>
				<td class="dash-muted-text exh-category" style="padding: 0.85rem 1.2rem;">${escapeVolunteerHtml(ex.category)}</td>
				<td class="dash-muted-text exh-contact" style="padding: 0.85rem 1.2rem;">${escapeVolunteerHtml(ex.contact_name)} <br/><span class="dash-muted-text" style="font-size: 0.78rem;">${escapeVolunteerHtml(ex.contact_email)}</span></td>
				<td class="exh-status" style="padding: 0.85rem 1.2rem;">
					<span style="background: ${ex.status === 'confirmed' ? '#f0fdf4' : '#fffbe6'}; border: 1px solid ${ex.status === 'confirmed' ? '#bbf7d0' : '#ffe58f'}; color: ${ex.status === 'confirmed' ? '#166534' : '#873800'}; padding: 0.15rem 0.6rem; border-radius: 12px; font-size: 0.75rem; font-weight: 700;">
						${ex.status === 'confirmed' ? 'Confirmed' : 'Pending Approval'}
					</span>
				</td>
				<td class="exh-action" style="padding: 0.85rem 1.2rem; text-align: right;">
					<button type="button" class="btn-delete-exhibitor" data-id="${escapeVolunteerHtml(ex.exhibitor_id)}" style="background: #fef2f2; border: 1px solid #fecaca; color: #dc2626; padding: 0.25rem 0.65rem; border-radius: 6px; font-size: 0.78rem; font-weight: 700; cursor: pointer;">Remove</button>
				</td>
			</tr>
		`).join('');

		tableBody.querySelectorAll(".btn-delete-exhibitor").forEach(btn => {
			btn.addEventListener("click", async (e) => {
				const exId = btn.getAttribute("data-id");
				if (confirm("Remove this exhibitor?")) {
					try {
						await fetch(`${HOST_EVENTS_API_BASE}/exhibitors/${exId}`, { method: "DELETE" });
						loadExhibitors();
						showNotification("Exhibitor removed successfully.");
					} catch (err) {
						console.warn("Could not delete exhibitor:", err);
					}
				}
			});
		});
	}

	// Add Exhibitor Modal Listeners
	const btnAddExhibitorModalBtn = document.getElementById("btnAddExhibitorModalBtn");
	const addExhibitorModal = document.getElementById("addExhibitorModal");
	const btnCloseExhibitorModal = document.getElementById("btnCloseExhibitorModal");
	const btnCancelExhibitorModal = document.getElementById("btnCancelExhibitorModal");
	const addExhibitorForm = document.getElementById("addExhibitorForm");

	function openExhibitorModal() {
		if (addExhibitorModal) addExhibitorModal.style.display = "flex";
	}
	function closeExhibitorModal() {
		if (addExhibitorModal) addExhibitorModal.style.display = "none";
		if (addExhibitorForm) addExhibitorForm.reset();
	}

	if (btnAddExhibitorModalBtn) btnAddExhibitorModalBtn.addEventListener("click", openExhibitorModal);
	if (btnCloseExhibitorModal) btnCloseExhibitorModal.addEventListener("click", closeExhibitorModal);
	if (btnCancelExhibitorModal) btnCancelExhibitorModal.addEventListener("click", closeExhibitorModal);

	if (addExhibitorForm) {
		addExhibitorForm.addEventListener("submit", async (e) => {
			e.preventDefault();
			const payload = {
				organizer_email: email,
				event_id: activeEventId,
				company_name: document.getElementById("exCompanyInput").value.trim(),
				contact_name: document.getElementById("exContactNameInput").value.trim(),
				contact_email: document.getElementById("exContactEmailInput").value.trim(),
				category: document.getElementById("exCategorySelect").value,
				status: document.getElementById("exStatusSelect").value
			};

			try {
				const res = await fetch(`${HOST_EVENTS_API_BASE}/exhibitors`, {
					method: "POST",
					headers: Object.assign({ "Content-Type": "application/json" }, getAuthHeaders()),
					body: JSON.stringify(payload)
				});
				if (res.ok) {
					closeExhibitorModal();
					loadExhibitors();
					showNotification("\u2713 Exhibitor added successfully!");
				}
			} catch (err) {
				console.warn("Could not save exhibitor:", err);
			}
		});
	}

	// \u2500\u2500 Gate Management & Scanner Access Logic \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
	let cachedGates = [];
	let cachedScanners = [];

	const gateForm = document.getElementById("gateForm");
	const gateIdInput = document.getElementById("gateIdInput");
	const gateNameInput = document.getElementById("gateNameInput");
	const gateCodeInput = document.getElementById("gateCodeInput");
	const gateDescInput = document.getElementById("gateDescInput");
	const btnCancelGateEdit = document.getElementById("btnCancelGateEdit");
	const gatesTableBody = document.getElementById("gatesTableBody");
	const volunteerGateSelect = document.getElementById("volunteerGateSelect");

	async function loadGates() {
		if (!email) return;
		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/gates?organizer_email=${encodeURIComponent(email)}${activeEventId ? '&event_id=' + activeEventId : ''}`, {
				headers: getAuthHeaders()
			});
			if (res.ok) {
				const data = await res.json();
				cachedGates = data.gates || [];
				renderGatesTable(cachedGates);
				populateGateDropdown(cachedGates);
			}
		} catch (err) {
			console.warn("Could not load gates:", err);
		}
	}

	function renderGatesTable(gates) {
		if (!gatesTableBody) return;
		if (!gates || gates.length === 0) {
			gatesTableBody.innerHTML = `
				<tr>
					<td colspan="5" style="text-align: center; padding: 1.5rem; color: #94a3b8;">
						No gates configured for this event yet. Add a gate above to get started.
					</td>
				</tr>
			`;
			return;
		}

		gatesTableBody.innerHTML = gates.map(g => `
			<tr style="border-bottom: 1px solid #f1f5f9;">
				<td class="dash-ink" style="padding: 0.75rem 1rem; font-weight: 700;">${escapeVolunteerHtml(g.gate_name)}</td>
				<td class="dash-muted-text" style="padding: 0.75rem 1rem;">${escapeVolunteerHtml(g.gate_code || '\u2014')}</td>
				<td class="dash-muted-text" style="padding: 0.75rem 1rem;">${escapeVolunteerHtml(g.gate_description || '\u2014')}</td>
				<td style="padding: 0.75rem 1rem;">
					<span style="background: ${g.status === 'Active' ? '#f0fdf4' : '#fee2e2'}; border: 1px solid ${g.status === 'Active' ? '#bbf7d0' : '#fecaca'}; color: ${g.status === 'Active' ? '#166534' : '#991b1b'}; padding: 0.15rem 0.6rem; border-radius: 12px; font-size: 0.75rem; font-weight: 700; cursor: pointer;" class="btn-toggle-gate-status" data-id="${escapeVolunteerHtml(g.gate_id)}" data-status="${escapeVolunteerHtml(g.status)}">
						${escapeVolunteerHtml(g.status)}
					</span>
				</td>
				<td style="padding: 0.75rem 1rem; text-align: right; display: flex; gap: 0.4rem; justify-content: flex-end;">
					<button type="button" class="btn-edit-gate" data-id="${escapeVolunteerHtml(g.gate_id)}" style="background: #ffffff; border: 1px solid #cbd5e1; color: #2563eb; padding: 0.25rem 0.65rem; border-radius: 6px; font-size: 0.78rem; font-weight: 700; cursor: pointer;">Edit</button>
					<button type="button" class="btn-delete-gate" data-id="${escapeVolunteerHtml(g.gate_id)}" style="background: #fef2f2; border: 1px solid #fecaca; color: #dc2626; padding: 0.25rem 0.65rem; border-radius: 6px; font-size: 0.78rem; font-weight: 700; cursor: pointer;">Delete</button>
				</td>
			</tr>
		`).join('');

		// Attach listeners to Toggle Status
		gatesTableBody.querySelectorAll(".btn-toggle-gate-status").forEach(btn => {
			btn.addEventListener("click", async () => {
				const gateId = btn.getAttribute("data-id");
				const currentStatus = btn.getAttribute("data-status");
				const targetStatus = currentStatus === "Active" ? "Inactive" : "Active";
				const gateObj = cachedGates.find(x => x.gate_id === gateId);
				if (!gateObj) return;

				try {
					const res = await fetch(`${HOST_EVENTS_API_BASE}/gates`, {
						method: "POST",
						headers: Object.assign({ "Content-Type": "application/json" }, getAuthHeaders()),
						body: JSON.stringify({
							gate_id: gateId,
							event_id: activeEventId,
							organizer_email: email,
							gate_name: gateObj.gate_name,
							gate_code: gateObj.gate_code,
							gate_description: gateObj.gate_description,
							status: targetStatus
						})
					});
					if (res.ok) {
						loadGates();
						showNotification(`Gate is now ${targetStatus}.`);
					} else {
						const errData = await res.json();
						alert(errData.detail || "Could not toggle gate status.");
					}
				} catch (err) {
					console.warn(err);
				}
			});
		});

		// Attach listeners to Edit
		gatesTableBody.querySelectorAll(".btn-edit-gate").forEach(btn => {
			btn.addEventListener("click", () => {
				const gateId = btn.getAttribute("data-id");
				const gObj = cachedGates.find(x => x.gate_id === gateId);
				if (gObj) {
					if (gateIdInput) gateIdInput.value = gObj.gate_id;
					if (gateNameInput) gateNameInput.value = gObj.gate_name;
					if (gateCodeInput) gateCodeInput.value = gObj.gate_code;
					if (gateDescInput) gateDescInput.value = gObj.gate_description;
					if (btnCancelGateEdit) btnCancelGateEdit.style.display = "inline-block";
					window.scrollTo({ top: gateForm.offsetTop - 100, behavior: "smooth" });
				}
			});
		});

		// Attach listeners to Delete
		gatesTableBody.querySelectorAll(".btn-delete-gate").forEach(btn => {
			btn.addEventListener("click", async () => {
				const gateId = btn.getAttribute("data-id");
				if (confirm("Are you sure you want to delete this gate?")) {
					try {
						const res = await fetch(`${HOST_EVENTS_API_BASE}/gates/${gateId}`, {
							method: "DELETE",
							headers: getAuthHeaders()
						});
						if (res.ok) {
							loadGates();
							showNotification("Gate deleted successfully.");
						} else {
							const errData = await res.json();
							alert(errData.detail || "Could not delete gate.");
						}
					} catch (err) {
						console.warn(err);
					}
				}
			});
		});
	}

	function populateGateDropdown(gates) {
		const volunteerGateSelect = document.getElementById("volunteerGateSelect");
		const volunteerGateField = document.getElementById("volunteerGateField");
		const volunteerGateHint = document.getElementById("volunteerGateHint");
		const inviteBtn = document.getElementById("btnInviteVolunteer");
		const activeGates = (gates || []).filter((g) => String(g.status || "Active").toLowerCase() === "active");
		const hasGates = activeGates.length > 0;
		if (volunteerGateField) volunteerGateField.style.display = hasGates ? "block" : "none";
		if (volunteerGateHint) volunteerGateHint.style.display = hasGates ? "none" : "block";
		if (inviteBtn) inviteBtn.disabled = !hasGates;
		if (!volunteerGateSelect) return;
		if (!hasGates) {
			volunteerGateSelect.innerHTML = `<option value="" disabled selected>Save a gate first</option>`;
			return;
		}
		volunteerGateSelect.innerHTML = `<option value="" disabled selected>Select a saved gate</option>` + activeGates.map((g) => {
			const code = g.gate_code ? ` (${escapeVolunteerHtml(g.gate_code)})` : "";
			return `<option value="${escapeVolunteerHtml(g.gate_id)}">${escapeVolunteerHtml(g.gate_name)}${code}</option>`;
		}).join("");
	}

	// Gate Form Submit Listener
	if (gateForm) {
		gateForm.addEventListener("submit", async (e) => {
			e.preventDefault();
			const payload = {
				gate_id: gateIdInput.value || null,
				event_id: activeEventId,
				organizer_email: email,
				gate_name: gateNameInput.value.trim(),
				gate_code: gateCodeInput.value.trim() || null,
				gate_description: gateDescInput.value.trim() || null,
				status: "Active"
			};

			try {
				const res = await fetch(`${HOST_EVENTS_API_BASE}/gates`, {
					method: "POST",
					headers: Object.assign({ "Content-Type": "application/json" }, getAuthHeaders()),
					body: JSON.stringify(payload)
				});
				if (res.ok) {
					gateForm.reset();
					if (gateIdInput) gateIdInput.value = "";
					if (btnCancelGateEdit) btnCancelGateEdit.style.display = "none";
					loadGates();
					showNotification("\u2713 Gate saved successfully!");
				} else {
					const errData = await res.json();
					alert(errData.detail || "Could not save gate.");
				}
			} catch (err) {
				console.warn("Could not save gate:", err);
			}
		});
	}

	if (btnCancelGateEdit) {
		btnCancelGateEdit.addEventListener("click", () => {
			gateForm.reset();
			if (gateIdInput) gateIdInput.value = "";
			btnCancelGateEdit.style.display = "none";
		});
	}

	async function loadVolunteers() {
		const tableBody = document.getElementById("volunteerTableBody");
		if (!tableBody) return;

		try {
			const qs = activeEventId ? `?event_id=${encodeURIComponent(activeEventId)}` : "";
			const res = await fetch(`${VOLUNTEERS_API}${qs}`, {
				headers: getAuthHeaders()
			});
			if (res.ok) {
				const data = await res.json();
				cachedScanners = data.volunteers || [];
				renderVolunteersTable(cachedScanners);
			} else if (res.status === 401) {
				tableBody.innerHTML = `<tr><td colspan="6" style="text-align: center; padding: 1.5rem; color: #94a3b8;">Sign in to manage volunteers.</td></tr>`;
			}
		} catch (err) {
			console.warn("Could not load volunteers:", err);
		}
	}

	function loadScanners() {
		return loadVolunteers();
	}

	function volunteerStatusStyle(status) {
		const s = String(status || "").toUpperCase();
		if (s === "ACTIVE") return { bg: "#f0fdf4", border: "#bbf7d0", color: "#166534", label: "Active" };
		if (s === "PENDING") return { bg: "#fff7ed", border: "#fed7aa", color: "#c2410c", label: "Pending" };
		if (s === "REVOKED") return { bg: "#fef2f2", border: "#fecaca", color: "#dc2626", label: "Revoked" };
		if (s === "EXPIRED") return { bg: "#f8fafc", border: "#e2e8f0", color: "#64748b", label: "Expired" };
		return { bg: "#f8fafc", border: "#e2e8f0", color: "#475569", label: s || "Unknown" };
	}

	function escapeVolunteerHtml(value) {
		return String(value == null ? "" : value)
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	}

	function renderVolunteersTable(volunteers) {
		const tableBody = document.getElementById("volunteerTableBody");
		if (!tableBody) return;

		if (!volunteers || volunteers.length === 0) {
			tableBody.innerHTML = `
				<tr>
					<td colspan="6" style="text-align: center; padding: 1.5rem; color: #94a3b8;">
						No volunteers invited yet. Save a gate, then add a volunteer email above.
					</td>
				</tr>
			`;
			return;
		}

		tableBody.innerHTML = volunteers.map((row) => {
			const st = volunteerStatusStyle(row.status);
			const roleLabel = (row.role || "SCANNER").toUpperCase() === "SCANNER" ? "Scanner" : escapeVolunteerHtml(row.role);
			const gateLabel = row.gate_name || "\u2014";
			const canResend = String(row.status || "").toUpperCase() === "PENDING";
			const canRevoke = ["PENDING", "ACTIVE"].includes(String(row.status || "").toUpperCase());
			const actions = [];
			if (canResend) {
				actions.push(`<button type="button" class="btn-resend-volunteer" data-id="${escapeVolunteerHtml(row.id)}" data-name="${escapeVolunteerHtml(row.name)}" style="background: #eff6ff; border: 1px solid #bfdbfe; color: #1d4ed8; padding: 0.25rem 0.65rem; border-radius: 6px; font-size: 0.78rem; font-weight: 700; cursor: pointer; margin-left: 0.35rem;">Resend</button>`);
			}
			if (canRevoke) {
				actions.push(`<button type="button" class="btn-revoke-volunteer" data-id="${escapeVolunteerHtml(row.id)}" style="background: #fef2f2; border: 1px solid #fecaca; color: #dc2626; padding: 0.25rem 0.65rem; border-radius: 6px; font-size: 0.78rem; font-weight: 700; cursor: pointer; margin-left: 0.35rem;">Revoke</button>`);
			}
			return `
			<tr style="border-bottom: 1px solid #f1f5f9;">
				<td class="dash-ink" style="padding: 0.8rem 1rem; font-weight: 700;">${escapeVolunteerHtml(row.name)}</td>
				<td class="dash-muted-text" style="padding: 0.8rem 1rem;">${escapeVolunteerHtml(row.email)}</td>
				<td class="dash-muted-text" style="padding: 0.8rem 1rem;">${escapeVolunteerHtml(gateLabel)}</td>
				<td class="dash-muted-text" style="padding: 0.8rem 1rem;">${roleLabel}</td>
				<td style="padding: 0.8rem 1rem;"><span style="background: ${st.bg}; border: 1px solid ${st.border}; color: ${st.color}; padding: 0.15rem 0.6rem; border-radius: 12px; font-size: 0.75rem; font-weight: 700;">${st.label}</span></td>
				<td style="padding: 0.8rem 1rem; text-align: right;">${actions.join("") || "\u2014"}</td>
			</tr>`;
		}).join("");

		tableBody.querySelectorAll(".btn-revoke-volunteer").forEach((btn) => {
			btn.addEventListener("click", async () => {
				const volunteerId = btn.getAttribute("data-id");
				if (!confirm("Revoke this volunteer's scanner access?")) return;
					try {
					const res = await fetch(`${VOLUNTEERS_API}/${volunteerId}/revoke`, {
						method: "POST",
							headers: getAuthHeaders()
						});
						if (res.ok) {
						loadVolunteers();
						loadEventDayVolunteerStats();
						showNotification("Volunteer access revoked.");
						} else {
						const err = await res.json().catch(() => ({}));
						alert(apiErrorMessage(err, "Could not revoke volunteer."));
						}
					} catch (err) {
						console.warn(err);
					}
			});
		});

		tableBody.querySelectorAll(".btn-resend-volunteer").forEach((btn) => {
			btn.addEventListener("click", async () => {
				const volunteerId = btn.getAttribute("data-id");
				const volunteerName = btn.getAttribute("data-name") || "";
				hideVolunteerInviteLink();
				try {
					const res = await fetch(`${VOLUNTEERS_API}/${volunteerId}/resend`, {
						method: "POST",
						headers: getAuthHeaders()
					});
					const data = await res.json().catch(() => ({}));
					if (res.ok) {
						showVolunteerInviteLink(data.invite_url, volunteerName, data.email_sent);
						loadVolunteers();
						showNotification(data.email_sent === false
							? "Invitation link ready. Email could not be sent \u2014 copy the live link."
							: "Invitation resent.");
					} else {
						alert(apiErrorMessage(data, "Could not resend invitation."));
					}
				} catch (err) {
					console.warn(err);
				}
			});
		});
	}

	function hideVolunteerInviteLink() {
		const generatedLinkContainer = document.getElementById("generatedLinkContainer");
		const volunteerPortalUrl = document.getElementById("volunteerPortalUrl");
		const volunteerLinkLabel = document.getElementById("volunteerLinkLabel");
		if (volunteerPortalUrl) volunteerPortalUrl.value = "";
		if (volunteerLinkLabel) volunteerLinkLabel.textContent = "Invitation link (also emailed):";
		if (generatedLinkContainer) generatedLinkContainer.style.display = "none";
	}

	function publicVolunteerInviteUrl(url) {
		if (!url) return "";
		try {
			const parsed = new URL(url, window.location.origin);
			const host = (parsed.hostname || "").toLowerCase();
			if (host === "localhost" || host === "127.0.0.1" || host === "0.0.0.0") {
				parsed.protocol = window.location.protocol;
				parsed.host = window.location.host;
			}
			return parsed.toString();
		} catch (_) {
			return String(url);
		}
	}

	function showVolunteerInviteLink(url, volunteerName, emailSent) {
		const generatedLinkContainer = document.getElementById("generatedLinkContainer");
		const volunteerPortalUrl = document.getElementById("volunteerPortalUrl");
		const volunteerLinkLabel = document.getElementById("volunteerLinkLabel");
		if (!generatedLinkContainer || !volunteerPortalUrl || !url) return;
		const liveUrl = publicVolunteerInviteUrl(url);
		volunteerPortalUrl.value = liveUrl;
		if (volunteerLinkLabel) {
			const emailed = emailSent !== false;
			if (volunteerName && emailed) {
				volunteerLinkLabel.textContent = `Invitation link for ${volunteerName} (also emailed):`;
			} else if (volunteerName) {
				volunteerLinkLabel.textContent = `Invitation link for ${volunteerName} (copy and send this live link):`;
			} else if (emailed) {
				volunteerLinkLabel.textContent = "Invitation link (also emailed):";
			} else {
				volunteerLinkLabel.textContent = "Invitation link (copy and send this live link):";
			}
		}
		generatedLinkContainer.style.display = "block";
	}

	function parseHostScheduleMs(raw) {
		const text = String(raw || "").trim();
		if (!text) return null;
		let value = text;
		if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) value += ":00+05:30";
		else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value) && !/[zZ]|[+-]\d{2}:\d{2}$/.test(value)) value += "+05:30";
		const ms = new Date(value).getTime();
		return Number.isFinite(ms) ? ms : null;
	}

	function hostEventIsLiveNow(schedule, lifecycle, nowMs) {
		const status = String((schedule && schedule.status) || "").toLowerCase();
		const life = String(lifecycle || "").toLowerCase();
		if (status === "cancelled" || status === "unpublished" || status === "draft") return false;
		if (life === "cancelled" || life === "unpublished" || life === "draft" || life === "ready_to_publish") return false;
		const start = parseHostScheduleMs(schedule && schedule.start);
		const end = parseHostScheduleMs(schedule && schedule.end);
		const now = Number.isFinite(nowMs) ? nowMs : Date.now();
		if (start) {
			if (now < start) return false;
			if (end && end > start && now >= end) return false;
			return status === "published" || life === "live" || life === "published";
		}
		return life === "live";
	}

	function syncEventLiveNowBadge() {
		const badge = document.getElementById("eventLiveNowBadge");
		if (!badge) return;
		const show = hostEventIsLiveNow(activeEventSchedule, currentLifecycle);
		badge.hidden = !show;
		badge.style.display = show ? "inline-flex" : "none";
	}

	function rememberEventSchedule(source) {
		if (!source) {
			activeEventSchedule = { status: "", start: "", end: "" };
		} else {
			const nextStatus = source.event_status || source.status || "";
			const life = String(source.lifecycle || currentLifecycle || "").toLowerCase();
			activeEventSchedule = {
				status: String(nextStatus || activeEventSchedule.status || (["live", "published", "ended"].includes(life) ? "published" : "")).toLowerCase(),
				start: source.event_start_date || source.event_start_date_local || activeEventSchedule.start || "",
				end: source.event_end_date || source.event_end_date_local || activeEventSchedule.end || ""
			};
		}
		syncEventLiveNowBadge();
	}

	setInterval(syncEventLiveNowBadge, 30000);

	function formatEventDayTime(iso) {
		if (!iso) return "";
		const date = new Date(iso);
		if (Number.isNaN(date.getTime())) return "";
		return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
	}

	async function loadEventDayVolunteerStats() {
		try {
			const qs = activeEventId ? `?event_id=${encodeURIComponent(activeEventId)}` : "";
			const res = await fetch(`${VOLUNTEERS_API}/event-day-stats${qs}`, {
				headers: getAuthHeaders()
			});
			if (!res.ok) return;
			const data = await res.json();
			const totalEl = document.getElementById("evTotalTickets");
			const checkedEl = document.getElementById("evCheckedIn");
			const notEl = document.getElementById("evNotCheckedIn");
			const rateEl = document.getElementById("evCheckinRate");
			const activeEl = document.getElementById("evActiveVolunteers");
			if (totalEl) totalEl.textContent = Number(data.total_tickets || 0).toLocaleString();
			if (checkedEl) checkedEl.textContent = Number(data.checked_in || 0).toLocaleString();
			if (notEl) notEl.textContent = Number(data.not_checked_in || 0).toLocaleString();
			if (rateEl) rateEl.textContent = `${Number(data.checkin_rate || 0)}%`;
			if (activeEl) activeEl.textContent = Number(data.active_volunteers || 0).toLocaleString();
		} catch (err) {
			console.warn("Could not load event day volunteer stats:", err);
		}
	}

	// Quick Action Buttons Listener
	document.querySelectorAll(".qa-btn").forEach(btn => {
		btn.addEventListener("click", () => {
			const targetTab = btn.getAttribute("data-tab");
			if (targetTab) switchTab(targetTab);
		});
	});

	const btnGoToRegs = document.getElementById("btnGoToRegs");
	if (btnGoToRegs) {
		btnGoToRegs.addEventListener("click", () => switchTab("registrations"));
	}

	const btnSendBroadcast = document.getElementById("btnSendBroadcast");
	if (btnSendBroadcast) {
		btnSendBroadcast.addEventListener("click", async () => {
			const subject = document.getElementById("commSubjectInput")?.value.trim();
			const message = document.getElementById("commBodyInput")?.value.trim();
			const audience = document.getElementById("commAudienceSelect")?.value || "all_tickets";
			const channel = document.getElementById("commChannelSelect")?.value || "email";
			if (!subject || !message) {
				alert("Please enter both a subject and a message before sending.");
				return;
			}
			try {
				const res = await fetch(`${HOST_EVENTS_API_BASE}/communications`, {
					method: "POST",
					headers: Object.assign({"Content-Type": "application/json"}, getAuthHeaders()),
					body: JSON.stringify({
						organizer_email: email,
						event_id: activeEventId,
						audience,
						channel,
						subject,
						message,
						status: "sent",
						delivery_status: "sent"
					})
				});
				if (res.ok) {
					showNotification("Broadcast saved and queued for delivery.");
					loadCommunicationsData();
				} else {
					const errData = await res.json().catch(() => ({}));
					alert(errData.detail || "Could not send broadcast.");
				}
			} catch (err) {
				console.warn("Broadcast save failed:", err);
			}
		});
	}

	const btnSaveTemplate = document.getElementById("btnSaveTemplate");
	if (btnSaveTemplate) {
		btnSaveTemplate.addEventListener("click", async () => {
			const subject = document.getElementById("commSubjectInput")?.value.trim();
			const message = document.getElementById("commBodyInput")?.value.trim();
			if (!subject || !message) {
				alert("Please enter a subject and message before saving a template.");
				return;
			}
			try {
				const res = await fetch(`${HOST_EVENTS_API_BASE}/communications`, {
					method: "POST",
					headers: Object.assign({"Content-Type": "application/json"}, getAuthHeaders()),
					body: JSON.stringify({
						organizer_email: email,
						event_id: activeEventId,
						audience: document.getElementById("commAudienceSelect")?.value || "all_tickets",
						channel: document.getElementById("commChannelSelect")?.value || "email",
						subject,
						message,
						status: "draft",
						delivery_status: "pending"
					})
				});
				if (res.ok) {
					showNotification("Template saved successfully.");
				}
			} catch (err) {
				console.warn("Template save failed:", err);
			}
		});
	}

	const btnValidateQr = document.getElementById("btnValidateQr");
	const liveQrInput = document.getElementById("liveQrInput");
	const qrScanResult = document.getElementById("qrScanResult");
	if (btnValidateQr) {
		btnValidateQr.addEventListener("click", async () => {
			const value = liveQrInput ? liveQrInput.value.trim() : "";
			await performTicketCheckin(value, qrScanResult);
		});
	}
	if (liveQrInput) {
		liveQrInput.addEventListener("keydown", (e) => {
			if (e.key === "Enter") {
				e.preventDefault();
				btnValidateQr && btnValidateQr.click();
			}
		});
	}

	const btnRefreshAttendance = document.getElementById("btnRefreshAttendance");
	if (btnRefreshAttendance) {
		btnRefreshAttendance.addEventListener("click", () => {
			loadDashboardData();
			loadAttendanceData();
		});
	}

	document.addEventListener("visibilitychange", () => {
		if (document.visibilityState === "visible" && normalizeTab(new URLSearchParams(window.location.search).get("tab") || "") === "attendance") {
			loadAttendanceData();
		}
	});
	window.addEventListener("focus", () => {
		if (normalizeTab(new URLSearchParams(window.location.search).get("tab") || "") === "attendance") {
			loadAttendanceData();
		}
	});

	function applySectionActionLabels() {
		const published = isPublishedLifecycle();
		const btnManage = document.getElementById("btnManageNext");
		const btnDesign = document.getElementById("btnSaveDesign");
		const btnForm = document.getElementById("btnSaveDraftForm");
		if (btnManage) {
			btnManage.innerHTML = published
				? "<span>Update Manage</span>"
				: "<span>Save &amp; Next: Design</span> \u2192";
			delete btnManage.dataset.originalLabel;
		}
		if (btnDesign) {
			btnDesign.innerHTML = published
				? "<span>Update Design</span>"
				: "<span>Save &amp; Next: Registration Form</span> \u2192";
			delete btnDesign.dataset.originalLabel;
		}
		if (btnForm) {
			btnForm.textContent = published ? "Update Registration Form" : "Save & Next: Ticket Design";
		}
		const btnPublish = document.getElementById("btnPublishForm");
		if (btnPublish) {
			/* OTP publish lives on Ticket Design; keep this hidden unless already live for "Update Event". */
			if (published) {
				btnPublish.style.display = "";
				btnPublish.innerHTML = "Update Event";
				btnPublish.title = "Save every section and update the live event page. No OTP needed.";
			} else {
				btnPublish.style.display = "none";
				btnPublish.innerHTML = "Publish Form";
			}
		}
		const btnTicketPublishEvent = document.getElementById("btnPublishEventFromTicket");
		if (btnTicketPublishEvent) {
			if (published) {
				btnTicketPublishEvent.style.display = "none";
			} else {
				btnTicketPublishEvent.style.display = "";
				btnTicketPublishEvent.innerHTML = "Publish Event";
				btnTicketPublishEvent.title = "Verify with OTP and publish the event.";
			}
		}
		const btnTop = document.getElementById("btnTopPublish");
		if (btnTop) {
			if (published) {
				btnTop.innerHTML = "Update Event";
				btnTop.title = "Save every section and update the live event page. No OTP needed.";
			} else {
				btnTop.innerHTML = "Publish Event";
				btnTop.title = "Verify with OTP and publish the event.";
			}
		}
	}

	function updateLifecycleBanners() {
		const endedBanner = document.getElementById("endedEventBanner");
		const blockBanner = document.getElementById("activeEventBlockBanner");
		const showEnded = currentLifecycle === "ended" || isEndedOverviewActive();
		if (endedBanner) {
			endedBanner.style.display = showEnded ? "block" : "none";
		}
		if (showEnded) {
			loadHistoryList();
		}
		if (blockBanner) {
			const showBlock = isPublishedLifecycle() && !canPublishNew;
			blockBanner.style.display = showBlock ? "block" : "none";
		}
	}

	function applyLifecycleStatusBadge() {
		if (!dashEventStatus) return;
		const map = {
			draft: { text: "Draft", bg: "#f1f5f9", color: "#64748b", border: "#cbd5e1" },
			ready_to_publish: { text: "Ready to publish", bg: "#eff6ff", color: "#1d4ed8", border: "#bfdbfe" },
			published: { text: "Published", bg: "#10b98122", color: "#10b981", border: "#10b98166" },
			live: { text: "Live", bg: "#dcfce7", color: "#166534", border: "#86efac" },
			ended: { text: "Ended", bg: "#fff7ed", color: "#c2410c", border: "#fdba74" },
			cancelled: { text: "Cancelled", bg: "#fef2f2", color: "#b91c1c", border: "#fecaca" }
		};
		const overviewEnded = isEndedOverviewActive();
		const key = overviewEnded
			? "ended"
			: (hasEvent ? (currentLifecycle || "published") : "draft");
		const s = map[key] || map.draft;
		if (!hasEvent && !overviewEnded) {
			dashEventStatus.textContent = "No Event";
			dashEventStatus.style.background = map.draft.bg;
			dashEventStatus.style.color = map.draft.color;
			dashEventStatus.style.borderColor = map.draft.border;
			return;
		}
		dashEventStatus.textContent = s.text;
		dashEventStatus.className = "status-badge-published";
		dashEventStatus.style.background = s.bg;
		dashEventStatus.style.color = s.color;
		dashEventStatus.style.borderColor = s.border;
	}

	// var: renderOverviewState can run during init, before this line is reached.
	var lastDashboardSummary;

	function eventPageUrl() {
		if (window.JodUrls && typeof window.JodUrls.eventHref === "function") {
			return window.JodUrls.eventHref({ slug: activeEventSlug, id: activeEventId, event_id: activeEventId });
		}
		return activeEventId ? `event-details.html?id=${encodeURIComponent(activeEventId)}` : "";
	}

	function shareableEventUrl(accessKey) {
		if (window.JodUrls && typeof window.JodUrls.eventHref === "function") {
			return window.JodUrls.eventHref(
				{ slug: activeEventSlug, id: activeEventId, event_id: activeEventId },
				{ origin: true, access: accessKey || "" }
			);
		}
		if (!activeEventId) return "";
		const base = `${window.location.origin}/event-details?id=${encodeURIComponent(activeEventId)}`;
		return accessKey ? `${base}&access=${encodeURIComponent(accessKey)}` : base;
	}

	function readIsPrivate() {
		const picked = document.querySelector('input[name="eventVisibility"]:checked');
		return !!(picked && picked.value === "private");
	}

	function setVisibilityUi(isPrivate) {
		const value = isPrivate ? "private" : "public";
		document.querySelectorAll('input[name="eventVisibility"]').forEach((input) => {
			input.checked = input.value === value;
		});
		const badge = document.getElementById("liveEventPrivate");
		if (badge) badge.hidden = !isPrivate;
		syncPrivateTicketOptions();
	}

	// A private event's own link already limits who can book, so members-only offers don't apply there.
	function syncPrivateTicketOptions() {
		document.body.classList.toggle("event-is-private", readIsPrivate());
		renderMembersLinkPanel();
	}

	async function copyEventLink() {
		const link = shareableEventUrl();
		if (!link) return;
		try {
			await navigator.clipboard.writeText(link);
		} catch (_) {
			window.prompt("Copy this event link:", link);
			return;
		}
		showNotification(readIsPrivate()
			? "Private event link copied. Only people you share it with can open and book."
			: "Event link copied.");
	}

	document.addEventListener("click", (e) => {
		if (e.target.closest && e.target.closest("#liveEventCopyLink")) copyEventLink();
	});

	// var: init code can hydrate the link before this line runs.
	var activeLinkedEventId = "";
	var activeLinkStatus = "";
	var activeLinkedEvent = null;
	var linkableEventsLoaded = false;
	var linkableEventsLoading = false;

	function linkedEventOptionLabel(ev) {
		const when = ev.event_start_date ? formatLocalStamp(ev.event_start_date) : "";
		const parts = [ev.event_title || "Untitled event", when, ev.venue, ev.organizer_name ? `by ${ev.organizer_name}` : ""];
		return parts.filter(Boolean).join(" \u00b7 ");
	}

	function applyEventLink(event) {
		if (!event) return;
		activeLinkedEventId = event.linked_event_id || "";
		activeLinkStatus = event.link_status || "";
		activeLinkedEvent = event.linked_event || null;
		const select = document.getElementById("linkedEventSelect");
		if (select && linkableEventsLoaded) {
			ensureLinkedOption(select);
			select.value = activeLinkedEventId;
		}
		paintLinkedEventPanel();
	}

	function ensureLinkedOption(select) {
		if (!activeLinkedEventId || [...select.options].some((o) => o.value === activeLinkedEventId)) return;
		const opt = document.createElement("option");
		opt.value = activeLinkedEventId;
		opt.textContent = activeLinkedEvent ? linkedEventOptionLabel(activeLinkedEvent) : "Connected event";
		select.appendChild(opt);
	}

	async function loadLinkableEvents() {
		if (linkableEventsLoading || !email) return;
		linkableEventsLoading = true;
		const select = document.getElementById("linkedEventSelect");
		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/linkable-events?email=${encodeURIComponent(email)}`, {
				headers: getAuthHeaders(),
				credentials: "include"
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(apiErrorMessage(data, "Could not load public events."));
			if (!select) return;
			const events = Array.isArray(data.events) ? data.events : [];
			select.innerHTML = `<option value="">Not connected</option>` + events
				.map((ev) => `<option value="${attrEscape(ev.event_id)}">${escapeHtmlText(linkedEventOptionLabel(ev))}</option>`)
				.join("");
			linkableEventsLoaded = true;
			ensureLinkedOption(select);
			select.value = activeLinkedEventId;
			if (!events.length && !activeLinkedEventId) {
				select.options[0].textContent = "No live public events right now";
			}
		} catch (err) {
			console.warn("Linkable events:", err);
		} finally {
			linkableEventsLoading = false;
		}
	}

	function readLinkedEventId() {
		if (!readIsPrivate() || !linkableEventsLoaded) return undefined;
		const select = document.getElementById("linkedEventSelect");
		return select ? select.value : undefined;
	}

	function paintLinkedEventPanel() {
		const panel = document.getElementById("linkedEventPanel");
		if (!panel) return;
		const show = readIsPrivate();
		panel.hidden = !show;
		if (!show) return;
		if (!linkableEventsLoaded) loadLinkableEvents();
		const statusEl = document.getElementById("linkedEventStatus");
		if (!statusEl) return;
		const title = (activeLinkedEvent && activeLinkedEvent.event_title) || "the selected event";
		const messages = {
			pending: `Request sent. Waiting for the host of ${title} to approve. Your QR tickets will work at their check-in once approved.`,
			approved: `Connected \u2713 Your attendees' QR tickets also work at ${title} check-in.`,
			rejected: `The host of ${title} declined this connection. Pick another event or leave it unconnected.`
		};
		const text = activeLinkedEventId ? messages[activeLinkStatus] || "" : "";
		statusEl.hidden = !text;
		statusEl.textContent = text;
		statusEl.className = `linked-event-status${activeLinkStatus ? ` is-${activeLinkStatus}` : ""}`;
	}

	document.addEventListener("change", async (e) => {
		const target = e.target;
		if (!target) return;
		if (target.name === "eventVisibility") {
			paintLinkedEventPanel();
			syncPrivateTicketOptions();
			return;
		}
		if (target.id !== "linkedEventSelect") return;
		e.stopPropagation();
		clearTimeout(autoSaveTimer);
		const ok = await autoSaveManageEvent(true);
		if (!ok) {
			target.value = activeLinkedEventId;
			return;
		}
		if (activeLinkStatus === "pending") showNotification("Connection request sent. The public event's host needs to approve it.");
		else if (!activeLinkedEventId) showNotification("Event is no longer connected.");
	}, true);

	function linkRequestRowHtml(req) {
		const status = req.link_status || "pending";
		const when = req.private_event_start_date ? formatLocalStamp(req.private_event_start_date) : "";
		const who = [req.organizer_name, req.organizer_email].filter(Boolean).join(" \u00b7 ");
		const buttons = status === "pending"
			? `<button type="button" class="link-req-btn is-approve" data-link-decide="approve">Approve</button><button type="button" class="link-req-btn" data-link-decide="reject">Decline</button>`
			: status === "approved"
				? `<button type="button" class="link-req-btn" data-link-decide="reject">Disconnect</button>`
				: `<button type="button" class="link-req-btn is-approve" data-link-decide="approve">Approve</button>`;
		const chip = { pending: "Waiting for you", approved: "Connected", rejected: "Declined" }[status] || status;
		return `<div class="link-req-row" data-private-event="${attrEscape(req.private_event_id)}">
			<div class="link-req-info">
				<strong>${escapeHtmlText(req.private_event_title || "Private event")}</strong>
				<small>${escapeHtmlText([when, who].filter(Boolean).join(" \u00b7 "))}</small>
				<small>Wants its QR tickets to work at <b>${escapeHtmlText(req.target_event_title || "your event")}</b> check-in.</small>
			</div>
			<span class="link-req-chip is-${attrEscape(status)}">${escapeHtmlText(chip)}</span>
			<div class="link-req-actions">${buttons}</div>
		</div>`;
	}

	var linkRequestsNotified = false;

	async function loadLinkRequests() {
		const panel = document.getElementById("linkRequestsPanel");
		if (!panel || !email) return;
		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/link-requests?email=${encodeURIComponent(email)}`, {
				headers: getAuthHeaders(),
				credentials: "include"
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(apiErrorMessage(data, "Could not load link requests."));
			const rows = Array.isArray(data.requests) ? data.requests : [];
			panel.hidden = !rows.length;
			if (!rows.length) {
				panel.innerHTML = "";
				return;
			}
			panel.innerHTML = `<strong class="link-req-title">Private events connected to your event</strong>
				<p class="link-req-help">Approve only organisers you trust. Approved events' QR tickets are accepted at your check-in, each once.</p>
				${rows.map(linkRequestRowHtml).join("")}`;
			const pending = rows.filter((r) => r.link_status === "pending").length;
			if (pending && !linkRequestsNotified) {
				linkRequestsNotified = true;
				showNotification(`${pending} private event${pending > 1 ? "s want" : " wants"} to connect to your event. Review it in Manage.`);
			}
		} catch (err) {
			console.warn("Link requests:", err);
		}
	}

	document.addEventListener("click", async (e) => {
		const btn = e.target.closest && e.target.closest("[data-link-decide]");
		if (!btn) return;
		const row = btn.closest("[data-private-event]");
		if (!row) return;
		const approve = btn.getAttribute("data-link-decide") === "approve";
		btn.disabled = true;
		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/link-requests/${encodeURIComponent(row.getAttribute("data-private-event"))}/decision`, {
				method: "POST",
				headers: Object.assign({ "Content-Type": "application/json" }, getAuthHeaders()),
				credentials: "include",
				body: JSON.stringify({ organizer_email: email, approve: approve })
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(apiErrorMessage(data, "Could not update this connection."));
			showNotification(approve
				? "Connected. Their QR tickets now work at your check-in."
				: "Connection removed. Their QR tickets no longer work at your check-in.");
			await loadLinkRequests();
		} catch (err) {
			showNotification((err && err.message) || "Could not update this connection.");
			btn.disabled = false;
		}
	});

	// var: init code can call renderMembersLinkPanel before this line runs.
	var activeMembersKey = "";

	function membersLinkUrl() {
		if (!activeEventId || !activeMembersKey) return "";
		return shareableEventUrl(activeMembersKey);
	}

	function renderMembersLinkPanel() {
		const rows = document.getElementById("ticketTiersRows");
		if (!rows) return;
		let panel = document.getElementById("membersLinkPanel");
		if (!panel) {
			panel = document.createElement("div");
			panel.id = "membersLinkPanel";
			panel.className = "members-link-panel";
			rows.insertAdjacentElement("afterend", panel);
			panel.addEventListener("click", async (e) => {
				if (!e.target.closest("[data-members-copy]")) return;
				const link = membersLinkUrl();
				if (!link) return;
				try {
					await navigator.clipboard.writeText(link);
					showNotification("Members link copied. Share it only with your members.");
				} catch (_) {
					window.prompt("Copy the members booking link:", link);
				}
			});
		}
		const show = !readIsPrivate() && !!document.querySelector("#ticketTiersRows .ticket-members-input:checked");
		panel.hidden = !show;
		if (!show) return;
		const link = membersLinkUrl();
		panel.innerHTML = `<strong>Members booking link</strong>
			<p>Members-only tickets are hidden on the public event page. Share this link only with your members so they can book them.</p>
			${link
				? `<div class="members-link-row"><input type="text" class="setup-input" readonly value="${attrEscape(link)}" aria-label="Members booking link" /><button type="button" class="members-link-copy" data-members-copy>Copy link</button></div>`
				: `<p class="members-link-wait">Saving\u2026 your members link will appear here in a moment.</p>`}`;
	}

	document.addEventListener("change", (e) => {
		if (e.target && e.target.classList && e.target.classList.contains("ticket-members-input")) renderMembersLinkPanel();
	});

	function formatLocalStamp(value) {
		const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(value || ""));
		if (!m) return "";
		const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
		return d.toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
	}

	function paintLiveEventCard(d) {
		const setText = (id, value) => {
			const el = document.getElementById(id);
			if (el) el.textContent = value;
		};
		const life = String((d && (d.lifecycle || d.event_status)) || currentLifecycle || "").toLowerCase();
		const ended = life === "ended" || isEndedOverviewActive();
		const live = !ended && currentLifecycle === "live";
		const badge = document.getElementById("liveEventBadge");
		if (badge) {
			badge.textContent = ended ? "Ended" : (live ? "Live now" : "Published \u00b7 upcoming");
			badge.classList.toggle("is-upcoming", !live && !ended);
		}
		const cat = document.getElementById("liveEventCategory");
		if (cat) {
			cat.textContent = (d && d.event_category) || "";
			cat.hidden = !(d && d.event_category);
		}
		setText("liveEventTitle", (d && d.event_title) || (dashEventTitle && dashEventTitle.textContent) || "Your event");
		const startLocal = (d && (d.event_start_local || d.event_start_date_local || d.event_start_date)) || "";
		const endLocal = (d && (d.event_end_local || d.event_end_date_local || d.event_end_date)) || "";
		setText("liveEventStart", formatLocalStamp(startLocal) || "\u2014");
		setText("liveEventEnd", formatLocalStamp(endLocal) || "\u2014");
		const venue = [d && d.venue, d && d.address].filter((v, i, all) => v && v !== "Venue TBD" && all.indexOf(v) === i).join(", ");
		setText("liveEventVenue", venue || "Venue TBD");
		const banner = document.getElementById("liveEventBanner");
		if (banner) {
			const src = (d && (d.details_banner_image || d.banner_image || d.image_url))
				|| detailsBannerImageUrl
				|| bannerImageUrl
				|| "";
			if (src) {
				banner.src = resolveUploadUrl(src);
				banner.alt = `${(d && d.event_title) || "Event"} banner`;
			}
			banner.parentElement.hidden = !src;
		}
		const ticketsHost = document.getElementById("liveEventTickets");
		if (ticketsHost) {
			const tiers = (Array.isArray(d && d.tickets) ? d.tickets : [])
				.filter((t) => t && (t.name || t.ticket_name) && (!t.ticket_kind || t.ticket_kind === "main") && t.is_active !== false);
			ticketsHost.innerHTML = tiers.length
				? tiers.map((t) => {
					const price = Number(t.unit_price != null ? t.unit_price : t.price) || 0;
					const label = price > 0 ? `\u20b9${price.toLocaleString("en-IN")}` : "Free";
					const qty = Number(t.qty || t.quantity || 0);
					return `<span class="live-event-ticket"><strong>${escapeHtmlText(t.name || t.ticket_name)}</strong> ${label}${qty ? ` \u00b7 ${qty} seats` : ""}</span>`;
				}).join("")
				: "";
			ticketsHost.hidden = !tiers.length;
		}
		const view = document.getElementById("liveEventViewPage");
		if (view) {
			const eid = (ended && endedOverview && endedOverview.eventId) || activeEventId;
			const slug = (ended && endedOverview && endedOverview.slug) || (d && d.slug) || activeEventSlug;
			if (eid || slug) {
				view.href = (window.JodUrls && typeof window.JodUrls.eventHref === "function")
					? window.JodUrls.eventHref({ slug, id: eid, event_id: eid })
					: `event-details.html?id=${encodeURIComponent(eid)}`;
			}
		}
		const privateBadge = document.getElementById("liveEventPrivate");
		if (privateBadge) privateBadge.hidden = !(d && typeof d.is_private === "boolean" ? d.is_private : readIsPrivate());
	}

	function applyLiveOverview(d) {
		if (d) lastDashboardSummary = d;
		const endedActive = isEndedOverviewActive();
		const live = Boolean(hasEvent && activeEventId && isPublishedLifecycle());
		const showCard = live || (hasEvent && endedActive);
		const hostHome = document.querySelector("#sectionOverview .host-home");
		if (hostHome) hostHome.hidden = showCard;
		const card = document.getElementById("liveEventDetails");
		if (card) card.hidden = !showCard;
		const viewLink = document.getElementById("topViewPageLink");
		if (viewLink) {
			viewLink.hidden = !live;
			if (live) viewLink.href = eventPageUrl();
		}
		if (showCard) {
			const summary = d || lastDashboardSummary || {};
			if (endedActive && endedOverview) {
				paintLiveEventCard(Object.assign({}, summary, {
					event_id: endedOverview.eventId,
					event_title: endedOverview.title,
					venue: endedOverview.venue || summary.venue,
					banner_image: endedOverview.banner_image || summary.banner_image,
					event_category: endedOverview.category || summary.event_category,
					is_private: endedOverview.is_private,
					event_start_date: endedOverview.event_start_date || summary.event_start_date,
					event_end_date: endedOverview.event_end_date || summary.event_end_date,
					lifecycle: "ended",
					event_status: "ended",
				}));
			} else {
				paintLiveEventCard(summary);
			}
		}
	}

	function escapeHtmlText(v) {
		return String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
	}

	function renderOverviewState() {
		if (window.__renderingOverview) return;
		window.__renderingOverview = true;
		try {
			if (!hasEvent) {
				if (emptyStateCard) emptyStateCard.style.display = "flex";
				if (populatedOverviewGrid) populatedOverviewGrid.style.display = "none";
			} else {
				if (emptyStateCard) emptyStateCard.style.display = "none";
				if (populatedOverviewGrid) populatedOverviewGrid.style.display = "flex";
				loadDashboardData();
				setTimeout(() => {
					drawTrendChart();
					if (window.JodPieChart) window.JodPieChart.redrawAll();
				}, 100);
			}
			applyLifecycleStatusBadge();
			updateLifecycleBanners();
			applySectionActionLabels();
			applyLiveOverview();
		} finally {
			window.__renderingOverview = false;
		}
	}

	// Sidebar listeners: idempotent (safe double-bind) via permanent init guard flags
	try {
		if (typeof window.__sidebarPermanentInit !== 'undefined') {
			window.__sidebarPermanentInit = true;
		}
	} catch (_) {}

	const sidebarItems = document.querySelectorAll(".sidebar-item[data-tab]");
	try {
		console.debug && console.debug("Dashboard scope sidebar re-sync, count:", sidebarItems.length);
	} catch (e) {}

	sidebarItems.forEach((item) => {
		if (item.dataset.dashboardBound === '1') return;
		item.dataset.dashboardBound = '1';
		item.addEventListener("click", (e) => {
			const tab = item.getAttribute("data-tab");
			if (!tab) return;
			try { switchTab(tab); } catch (err) { console.error("switchTab error:", err); }
		});
	});

	const emptyIconOrBtn = document.getElementById("emptyStateIcon");
	if (emptyIconOrBtn) {
		emptyIconOrBtn.addEventListener("click", (e) => {
			e.preventDefault();
			switchTab("manage");
		});
	}

	// Direct button listeners for explicit triggers
	if (btnManageYourEvent) {
		btnManageYourEvent.addEventListener("click", (e) => {
			e.preventDefault();
			switchTab("manage");
		});
	}

	document.querySelectorAll(".host-home [data-tab], .live-event-card [data-tab], #btnTopSupport").forEach((btn) => {
		if (btn.dataset.hostHomeBound === "1") return;
		btn.dataset.hostHomeBound = "1";
		btn.addEventListener("click", (e) => {
			e.preventDefault();
			const tab = btn.getAttribute("data-tab");
			if (tab) switchTab(tab);
		});
	});
	(function bindHostFeeCalculator() {
		const priceEl = document.getElementById("hostFeePrice");
		const ticketEl = document.getElementById("hostFeeTicket");
		const platformEl = document.getElementById("hostFeePlatform");
		const gstEl = document.getElementById("hostFeeGstAmt");
		const deductEl = document.getElementById("hostFeeDeductions");
		const payoutEl = document.getElementById("hostFeePayout");
		const guestEl = document.getElementById("hostFeeGuest");
		const guestTicketEl = document.getElementById("hostFeeGuestTicket");
		const moreBtn = document.getElementById("hostSeeFeatures");
		if (!priceEl || priceEl.dataset.bound === "1") return;
		priceEl.dataset.bound = "1";
		const money = (n) => (Math.round((Number(n) || 0) * 100) / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
		const paint = () => {
			const price = Math.max(0, Number(priceEl.value) || 0);
			const platform = Math.round(price * 5) / 100;
			const gst = Math.round(platform * 18) / 100;
			const deductions = Math.round((platform + gst) * 100) / 100;
			const payout = Math.round((price - deductions) * 100) / 100;
			if (ticketEl) ticketEl.textContent = money(price);
			if (platformEl) platformEl.textContent = money(platform);
			if (gstEl) gstEl.textContent = money(gst);
			if (deductEl) deductEl.textContent = money(deductions);
			if (payoutEl) payoutEl.textContent = "INR " + money(payout);
			if (guestEl) guestEl.textContent = money(price);
			if (guestTicketEl) guestTicketEl.textContent = money(price);
		};
		priceEl.addEventListener("input", paint);
		if (moreBtn) {
			moreBtn.addEventListener("click", () => {
				const features = document.getElementById("hostFeatures");
				if (features) features.scrollIntoView({ behavior: "smooth", block: "start" });
			});
		}
		paint();
	})();

	["qaBtnUpdate", "qaBtnManage", "qaBtnDesign", "qaBtnRegForm"].forEach((id) => {
		const btn = document.getElementById(id);
		if (!btn) return;
		btn.addEventListener("click", (e) => {
			e.preventDefault();
			switchTab(btn.getAttribute("data-tab"));
		});
	});

	const btnOpenFormStudio = document.getElementById("btnOpenFormStudio");
	if (btnOpenFormStudio) {
		btnOpenFormStudio.addEventListener("click", () => {
			switchTab("registrations");
		});
	}

	function updateManageQuestionsPreview() {
		const container = document.getElementById("manageWizardQuestionsPreview");
		if (!container) return;
		container.innerHTML = `
			<div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #f1f5f9; padding-bottom:0.4rem; font-size:0.85rem; font-weight:700; color:#334155;">
				<span>Full Name (Required)</span>
				<span style="background:#eff6ff; color:#2563eb; padding:0.15rem 0.5rem; border-radius:4px; font-size:0.75rem;">Short Answer</span>
			</div>
			<div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #f1f5f9; padding-bottom:0.4rem; font-size:0.85rem; font-weight:700; color:#334155;">
				<span>Email Address (Required)</span>
				<span style="background:#eff6ff; color:#2563eb; padding:0.15rem 0.5rem; border-radius:4px; font-size:0.75rem;">Email</span>
			</div>
			<div style="display:flex; justify-content:space-between; align-items:center; border-bottom:1px solid #f1f5f9; padding-bottom:0.4rem; font-size:0.85rem; font-weight:700; color:#334155;">
				<span>Mobile Phone Number (Required)</span>
				<span style="background:#eff6ff; color:#2563eb; padding:0.15rem 0.5rem; border-radius:4px; font-size:0.75rem;">Phone</span>
			</div>
			<div style="display:flex; justify-content:space-between; align-items:center; font-size:0.85rem; font-weight:700; color:#334155;">
				<span>Dietary Preference</span>
				<span style="background:#eff6ff; color:#2563eb; padding:0.15rem 0.5rem; border-radius:4px; font-size:0.75rem;">Radio Choices</span>
			</div>
		`;
	}
	updateManageQuestionsPreview();

	function paintCanvasPie(canvasId, slices, emptyText, valueNoun) {
		const canvas = document.getElementById(canvasId);
		if (!canvas || !window.JodPieChart) return;
		window.JodPieChart.draw(canvas, slices, {
			emptyText: emptyText || "No data yet",
			valueNoun: valueNoun || ""
		});
	}

	function paintRegsPie(sold, pending, avail) {
		paintCanvasPie("regsPieCanvas", [
			{ label: "Sold", value: sold, color: "#6366f1" },
			{ label: "Pending", value: pending, color: "#f59e0b" },
			{ label: "Available", value: avail, color: "#10b981" }
		], "No tickets yet", "tickets");
	}

	function paintCheckinPie(checked, yetCheck) {
		paintCanvasPie("checkinPieCanvas", [
			{ label: "Checked-in", value: checked, color: "#10b981" },
			{ label: "Yet to check-in", value: yetCheck, color: "#f59e0b" }
		], "No attendance yet", "attendees");
	}

	let lastTrendData = [];
	let lastTrendPoints = [];
	let trendHoverIndex = -1;
	let trendChartEventsBound = false;

	function trendTheme() {
		const dark = document.documentElement.getAttribute("data-theme") === "dark";
		return {
			grid: dark ? "#3a322a" : "#e2e8f0",
			axis: dark ? "#c8bfb4" : "#94a3b8",
			label: dark ? "#e2e8f0" : "#64748b",
			line: "#3b82f6",
			fillTop: "rgba(59, 130, 246, 0.35)",
			fillBottom: "rgba(59, 130, 246, 0.0)",
			hoverRing: dark ? "#1e293b" : "#ffffff"
		};
	}

	function showTrendTooltip(point, canvas, mx, my) {
		const tip = document.getElementById("trendChartTooltip");
		if (!tip || !point || !canvas) return;
		const count = Number(point.value) || 0;
		const label = count === 1 ? "registration" : "registrations";
		const rect = canvas.getBoundingClientRect();
		tip.innerHTML = `
			<div class="tip-date">${escapeVolunteerHtml(point.date)}</div>
			<div class="tip-count">${count.toLocaleString("en-IN")} ${label}</div>
		`;
		tip.style.left = `${rect.left + mx}px`;
		tip.style.top = `${rect.top + my}px`;
		tip.classList.add("is-visible");
	}

	function hideTrendTooltip() {
		const tip = document.getElementById("trendChartTooltip");
		if (!tip) return;
		tip.classList.remove("is-visible");
	}

	function onTrendChartMouseLeave() {
		trendHoverIndex = -1;
		hideTrendTooltip();
		const canvas = document.getElementById("trendChartCanvas");
		if (canvas) canvas.style.cursor = "default";
		drawTrendChart();
	}

	function onTrendChartMouseMove(e) {
		const canvas = document.getElementById("trendChartCanvas");
		if (!canvas || !lastTrendPoints.length) return;
		const rect = canvas.getBoundingClientRect();
		const mx = e.clientX - rect.left;
		const my = e.clientY - rect.top;
		const hitRadius = 14;
		let found = -1;
		let bestDist = Infinity;
		lastTrendPoints.forEach((p, i) => {
			const dx = mx - p.x;
			const dy = my - p.y;
			const dist = Math.sqrt(dx * dx + dy * dy);
			if (dist <= hitRadius && dist < bestDist) {
				bestDist = dist;
				found = i;
			}
		});
		if (found !== trendHoverIndex) {
			trendHoverIndex = found;
			drawTrendChart();
		}
		if (found >= 0) {
			showTrendTooltip(lastTrendPoints[found], canvas, mx, my);
			canvas.style.cursor = "pointer";
		} else {
			hideTrendTooltip();
			canvas.style.cursor = "default";
		}
	}

	function bindTrendChartEvents() {
		const canvas = document.getElementById("trendChartCanvas");
		if (!canvas || trendChartEventsBound) return;
		trendChartEventsBound = true;
		canvas.addEventListener("mousemove", onTrendChartMouseMove);
		canvas.addEventListener("mouseleave", onTrendChartMouseLeave);
		window.addEventListener("jod-theme-change", function () {
			drawTrendChart();
		});
	}

	function drawTrendChart(incoming) {
		const canvas = document.getElementById("trendChartCanvas");
		if (!canvas) return;
		const ctx = canvas.getContext("2d");
		const rect = canvas.getBoundingClientRect();
		if (rect.width === 0 || rect.height === 0) return;

		const dpr = window.devicePixelRatio || 1;
		const targetW = Math.round(rect.width * dpr);
		const targetH = Math.round(rect.height * dpr);
		if (canvas.width !== targetW || canvas.height !== targetH) {
			canvas.width = targetW;
			canvas.height = targetH;
			ctx.setTransform(1, 0, 0, 1, 0, 0);
			ctx.scale(dpr, dpr);
		}

		const width = rect.width;
		const height = rect.height;
		const theme = trendTheme();
		ctx.clearRect(0, 0, width, height);

		if (Array.isArray(incoming)) {
			lastTrendData = incoming.map((row) => ({
				date: row.date || "Now",
				value: Number(row.value) || 0
			}));
		}
		const trendData = lastTrendData.length
			? lastTrendData
			: [{ date: "Now", value: 0 }];

		const paddingX = 35;
		const paddingY = 25;
		const chartW = width - paddingX * 2;
		const chartH = height - paddingY * 2;
		const rawMax = Math.max(1, ...trendData.map((d) => d.value));
		const maxVal = Math.max(4, Math.ceil(rawMax / 4) * 4);
		const gridStep = maxVal / 4;
		const denom = Math.max(1, trendData.length - 1);
		const points = trendData.map((d, i) => {
			const x = paddingX + (i / denom) * chartW;
			const y = height - paddingY - (d.value / maxVal) * chartH;
			return { x, y, date: d.date, value: d.value };
		});
		lastTrendPoints = points;

		ctx.strokeStyle = theme.grid;
		ctx.lineWidth = 1;
		ctx.setLineDash([4, 4]);
		for (let i = 0; i <= 4; i++) {
			const val = Math.round(gridStep * i);
			const y = height - paddingY - (val / maxVal) * chartH;
			ctx.beginPath();
			ctx.moveTo(paddingX, y);
			ctx.lineTo(width - paddingX, y);
			ctx.stroke();
			ctx.fillStyle = theme.axis;
			ctx.font = "10px sans-serif";
			ctx.textAlign = "right";
			ctx.fillText(String(val), paddingX - 6, y + 3);
		}
		ctx.setLineDash([]);

		const grad = ctx.createLinearGradient(0, 0, 0, height);
		grad.addColorStop(0, theme.fillTop);
		grad.addColorStop(1, theme.fillBottom);
		ctx.beginPath();
		ctx.moveTo(points[0].x, points[0].y);
		for (let i = 0; i < points.length - 1; i++) {
			const xc = (points[i].x + points[i + 1].x) / 2;
			const yc = (points[i].y + points[i + 1].y) / 2;
			ctx.quadraticCurveTo(points[i].x, points[i].y, xc, yc);
		}
		ctx.lineTo(points[points.length - 1].x, points[points.length - 1].y);
		ctx.lineTo(points[points.length - 1].x, height - paddingY);
		ctx.lineTo(points[0].x, height - paddingY);
		ctx.closePath();
		ctx.fillStyle = grad;
		ctx.fill();

		ctx.beginPath();
		ctx.moveTo(points[0].x, points[0].y);
		for (let i = 0; i < points.length - 1; i++) {
			const xc = (points[i].x + points[i + 1].x) / 2;
			const yc = (points[i].y + points[i + 1].y) / 2;
			ctx.quadraticCurveTo(points[i].x, points[i].y, xc, yc);
		}
		ctx.lineTo(points[points.length - 1].x, points[points.length - 1].y);
		ctx.strokeStyle = theme.line;
		ctx.lineWidth = 3;
		ctx.stroke();

		points.forEach((p, i) => {
			const hovered = i === trendHoverIndex;
			ctx.fillStyle = hovered ? "#1d4ed8" : theme.line;
			ctx.beginPath();
			ctx.arc(p.x, p.y, hovered ? 6 : 4, 0, Math.PI * 2);
			ctx.fill();
			if (hovered) {
				ctx.strokeStyle = theme.hoverRing;
				ctx.lineWidth = 2;
				ctx.stroke();
			}
			ctx.fillStyle = theme.label;
			ctx.font = "10px sans-serif";
			ctx.textAlign = "center";
			ctx.fillText(p.date, p.x, height - 6);
		});

		bindTrendChartEvents();
	}

	// Fetch Current Host Event, Customer ID, & Host ID from API
	try {
		const storedEventId = sessionStorage.getItem(`active_event_id_${email}`) || "";
		const currentQs = new URLSearchParams({ email });
		if (storedEventId) currentQs.set("event_id", storedEventId);
		const hostRes = await fetch(`${HOST_EVENTS_API_BASE}/current?${currentQs.toString()}`, {
			headers: getAuthHeaders()
		});
		if (hostRes.ok) {
			const hostData = await hostRes.json();
			const badgeCustomerId = document.getElementById("badgeCustomerId");
			const badgeHostId = document.getElementById("badgeHostId");

			if (hostData.customer_id) {
				activeCustomerId = hostData.customer_id;
				if (badgeCustomerId) badgeCustomerId.textContent = `CUST: ${hostData.customer_id}`;
			}
			if (hostData.host_id) {
				activeHostId = hostData.host_id;
				if (badgeHostId) badgeHostId.textContent = `HOST: ${hostData.host_id}`;
			}

			restoreEndedOverview();
			if (hostData.has_event && hostData.event) {
				currentLifecycle = hostData.lifecycle || hostData.event.lifecycle || hostData.event.event_status || "draft";
				if (currentLifecycle === "cancelled" || currentLifecycle === "unpublished") {
					pendingManageEvent = null;
					pendingHostDesignData = null;
					pendingRegistrationForm = null;
					paintEmptyHostDashboard();
				} else if (String(currentLifecycle).toLowerCase() === "ended") {
					/* Overview stays 24h; Manage/Design/Reg/Ticket clear for a new event. */
					prepareWorkspaceAfterEnded(Object.assign({}, hostData, {
						event_end_datetime_utc: hostData.event_end_datetime_utc || hostData.event.event_end_datetime_utc,
					}));
				} else {
				activeEventId = hostData.event.event_id;
				sessionStorage.setItem(`active_event_id_${email}`, String(activeEventId));
				rememberEventSchedule(hostData.event);
				canPublishNew = hostData.can_publish_new !== false;
				canCreateNew = hostData.can_create_new !== false;
				pendingManageEvent = hostData.event;
				if (hostData.event.event_title && eventTitleInput) {
					eventTitleInput.value = hostData.event.event_title;
					setPublishedHeaderTitle(hostData.event.event_title);
				}
				if (hostData.event.event_category) {
					applyEventCategory(hostData.event.event_category);
				}
				setVisibilityUi(!!hostData.event.is_private);
				activeMembersKey = hostData.event.members_key || "";
				applyEventLink(hostData.event);
				const durationInput = document.getElementById("eventDurationInput");
				if (durationInput) durationInput.value = hostData.event.duration || "";
				if (hostData.event.policies) {
					populatePoliciesFromJson(hostData.event.policies);
				}
				if (hostData.event.event_status === "published" || currentLifecycle === "published" || currentLifecycle === "live") {
					hasEvent = true;
					sessionStorage.setItem(`has_event_${email}`, "true");
					/* A live/published event replaces any leftover ended-overview snapshot. */
					endedOverview = null;
					persistEndedOverview();
					clearEndedOverviewTimer();
					renderOverviewState();
					loadDashboardData();
				} else {
					hasEvent = isEndedOverviewActive();
					if (hasEvent) {
						sessionStorage.setItem(`has_event_${email}`, "true");
						if (dashEventTitle && endedOverview.title) dashEventTitle.textContent = endedOverview.title;
					} else {
					sessionStorage.removeItem(`has_event_${email}`);
					}
					renderOverviewState();
					if (hasEvent) loadDashboardData();
				}
				}
			} else {
				pendingManageEvent = null;
				pendingHostDesignData = null;
				pendingRegistrationForm = null;
				rememberEventSchedule(null);
				if (isEndedOverviewActive()) {
					hasEvent = true;
					currentLifecycle = "draft";
					activeEventId = null;
					canPublishNew = true;
					canCreateNew = true;
					clearHostWorkspaceForms();
					sessionStorage.removeItem(`active_event_id_${email}`);
					sessionStorage.setItem(`has_event_${email}`, "true");
					if (dashEventTitle && endedOverview.title) dashEventTitle.textContent = endedOverview.title;
					renderOverviewState();
					loadDashboardData();
			} else {
				hasEvent = false;
				activeEventId = null;
				currentLifecycle = "draft";
				canPublishNew = true;
				canCreateNew = true;
				sessionStorage.removeItem(`has_event_${email}`);
				sessionStorage.removeItem(`active_event_id_${email}`);
				paintEmptyHostDashboard();
			}
			}
			hostIsPremium = !!(hostData.is_premium);
			if (Array.isArray(hostData.ticket_templates) && hostData.ticket_templates.length) {
				ticketTemplatesCatalog = hostData.ticket_templates;
			}
			const hostLife = String(
				hostData.lifecycle
				|| (hostData.event && (hostData.event.lifecycle || hostData.event.event_status))
				|| ""
			).toLowerCase();
			if (
				hostData.has_event
				&& hostLife
				&& hostLife !== "cancelled"
				&& hostLife !== "unpublished"
				&& hostLife !== "ended"
			) {
			/* Draft / published / live — hydrate editors. Ended uses a blank workspace. */
			if (hostData.design) {
				pendingHostDesignData = hostData.design;
				hydrateTicketLayoutFromDesign(hostData.design, hostData.event && hostData.event.event_id);
				if (hostData.design.about_event) {
					writeAboutEventHtml(hostData.design.about_event);
				}
			} else if (hostData.event && hostData.event.event_id) {
				hydrateTicketLayoutFromDesign({}, hostData.event.event_id);
			}
			if (hostData.registration_form) {
				pendingRegistrationForm = hostData.registration_form;
				if (window.JodFormBuilder && typeof window.JodFormBuilder.loadFromHost === "function") {
					window.JodFormBuilder.loadFromHost(hostData.registration_form);
				}
			}
			}
			applySectionActionLabels();
			updateLifecycleBanners();
			paintLinkedEventPanel();
			loadLinkRequests();
		}
	} catch (err) {
		console.warn("Could not fetch current host event:", err);
	}

	// \u2500\u2500 Live Auto-Save / UPSERT Synchronization \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
	let autoSaveTimer = null;

	async function autoSaveManageEvent(notifyError = false, syncLive = false) {
		if (!email) return false;
		if (window.__jodA360StudioActive && !notifyError) return false;
		if (hostEventCancelled && !notifyError) return false;
		if (hostEventCancelled && notifyError) hostEventCancelled = false;
		const dateInput = document.getElementById("eventDateInput");
		const endDateInput = document.getElementById("eventEndDateInput");
		const event_start_date = toIstIsoFromDatetimeLocal(dateInput && dateInput.value);
		const event_end_date = toIstIsoFromDatetimeLocal(endDateInput && endDateInput.value);
		const categoryValue = collectEventCategory();
		const payload = {
			event_id: activeEventId,
			organizer_email: email,
			event_title: eventTitleInput ? eventTitleInput.value.trim() : "",
			event_category: categoryValue || undefined,
			event_mode: document.getElementById("eventFormatInput") ? document.getElementById("eventFormatInput").value : "Hybrid",
			venue: document.getElementById("eventLocationInput") ? document.getElementById("eventLocationInput").value : "",
			address: document.getElementById("eventLocationInput") ? document.getElementById("eventLocationInput").value : "",
			latitude: readVenueCoord("eventVenueLat"),
			longitude: readVenueCoord("eventVenueLon"),
			place_id: (document.getElementById("eventVenuePlaceId") || {}).value || null,
			event_start_date: event_start_date,
			event_end_date: event_end_date,
			event_start_time: timeFromDatetimeLocal(dateInput && dateInput.value),
			event_end_time: timeFromDatetimeLocal(endDateInput && endDateInput.value),
			duration: (document.getElementById("eventDurationInput")?.value || "").trim().slice(0, 20),
			tickets_json: collectTicketsJson(),
			agenda_json: collectAgendaJson(),
			policies_json: collectPoliciesJson(),
			about_event: readAboutEventHtml() || undefined,
			is_private: readIsPrivate(),
			linked_event_id: readLinkedEventId(),
			sync_live: syncLive ? true : undefined
		};
		if (isAdminEmbed && isAdminUser) {
			payload.event_type = "admin_hosting";
		}

		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/manage`, {
				method: "POST",
				headers: Object.assign({ "Content-Type": "application/json" }, getAuthHeaders()),
				credentials: "include",
				body: JSON.stringify(payload)
			});
			const data = await res.json().catch(() => ({}));
			if (res.ok) {
				if (data.event_id) {
					activeEventId = data.event_id;
					sessionStorage.setItem(`active_event_id_${email}`, String(activeEventId));
				}
				if (data.event && data.event.members_key) {
					activeMembersKey = data.event.members_key;
					renderMembersLinkPanel();
				}
				if (data.event && "link_status" in data.event) applyEventLink(data.event);
				if (data.lifecycle) currentLifecycle = data.lifecycle;
				rememberEventSchedule(data);
				if (typeof data.can_publish_new === "boolean") canPublishNew = data.can_publish_new;
				if (typeof data.can_create_new === "boolean") canCreateNew = data.can_create_new;
				if (data.customer_id) {
					activeCustomerId = data.customer_id;
					const el = document.getElementById("badgeCustomerId");
					if (el) el.textContent = `CUST: ${data.customer_id}`;
				}
				if (data.host_id) {
					activeHostId = data.host_id;
					const el = document.getElementById("badgeHostId");
					if (el) el.textContent = `HOST: ${data.host_id}`;
				}
				if (isPublishedLifecycle() && data.catalog_synced === false) {
					const syncMsg = data.catalog_sync_error
						? `Saved, but public page sync failed: ${data.catalog_sync_error}`
						: "Saved, but public page sync failed. Retry Save.";
					if (notifyError) showNotification(syncMsg);
					else console.warn(syncMsg);
					return false;
				}
				if (window.JodEventSessions) window.JodEventSessions.save(Boolean(notifyError));
				return true;
			}
			const errMsg = apiErrorMessage(data, "Could not save Manage details.");
			if (notifyError) showNotification(errMsg);
			else console.warn("Manage save failed:", errMsg);
		} catch (e) {
			console.warn("Manage live auto-save warning:", e);
			if (notifyError) {
				showNotification((e && e.message) || "Could not save event details. Check your connection and try again.");
			}
		}
		return false;
	}


	function cloneTicketLayout(src) {
		if (window.JodTicketCanvas && typeof window.JodTicketCanvas.cloneLayout === "function") {
			return window.JodTicketCanvas.cloneLayout(src);
		}
		try {
			return JSON.parse(JSON.stringify(src || {}));
		} catch (_) {
			return Object.assign({}, src || {});
		}
	}

	function resetTicketCanvasDom() {
		ticketCanvasCtrl = null;
		const ticketStudio = document.getElementById("ticketDesignStudioHost");
		if (ticketStudio) ticketStudio.innerHTML = "";
	}

	function resetTicketLayoutState() {
		ticketLayoutState = null;
		ticketPublishedLayoutState = null;
		ticketLayoutEventId = null;
		ticketA360ClubSeeded = {};
		ticketDraftDirty = false;
		if (ticketDraftSaveTimer) {
			clearTimeout(ticketDraftSaveTimer);
			ticketDraftSaveTimer = null;
		}
		resetTicketCanvasDom();
	}

	function sameTicketEvent(a, b) {
		const left = String(a || "").replace(/-/g, "").trim().toLowerCase();
		const right = String(b || "").replace(/-/g, "").trim().toLowerCase();
		return !!(left && right && left === right);
	}

	function layoutBoundEventId(layout) {
		return String((layout && (layout.event_id || layout.eventId)) || "").trim();
	}

	function layoutBelongsToEvent(layout, eventId) {
		const stamped = layoutBoundEventId(layout);
		if (!stamped || !eventId) return true;
		return sameTicketEvent(stamped, eventId);
	}

	function stampTicketLayout(layout, eventId) {
		const out = cloneTicketLayout(layout || {});
		if (eventId) out.event_id = String(eventId);
		return out;
	}

	function hydrateTicketLayoutFromDesign(d, eventId) {
		const eid = eventId || activeEventId || null;
		if (ticketLayoutEventId && eid && !sameTicketEvent(ticketLayoutEventId, eid)) {
			resetTicketCanvasDom();
		}
		ticketLayoutEventId = eid;
		const published = (d && d.ticket_layout_json && typeof d.ticket_layout_json === "object")
			? d.ticket_layout_json
			: null;
		const draft = (d && d.ticket_layout_draft_json && typeof d.ticket_layout_draft_json === "object")
			? d.ticket_layout_draft_json
			: null;
		let source = draft || published || {};
		if (source && !layoutBelongsToEvent(source, eid)) {
			if (published && layoutBelongsToEvent(published, eid)) source = published;
			else if (draft && layoutBelongsToEvent(draft, eid)) source = draft;
			else source = {};
		}
		const tid = (d && d.ticket_template_id) || source.template_id || "classic";
		ticketLayoutState = stampTicketLayout(Object.assign({}, source, { template_id: tid }), eid);
		ticketPublishedLayoutState = published && layoutBelongsToEvent(published, eid)
			? stampTicketLayout(Object.assign({}, published, { template_id: published.template_id || tid }), eid)
			: null;
		ticketDraftDirty = !!(draft && published && JSON.stringify(draft) !== JSON.stringify(published));
		if (draft && !published) ticketDraftDirty = true;
		if (!draft && !published) ticketDraftDirty = false;
		ticketSeedBlankDraft = !draft && !published;
		updateTicketPublishUi();
	}

	function setTicketSaveStatus(text, mode) {
		const el = document.getElementById("ticketSaveStatus");
		if (!el) return;
		el.textContent = text;
		el.classList.remove("is-saving", "is-saved", "is-dirty");
		if (mode) el.classList.add(mode);
	}

	function updateTicketPublishUi() {
		const btn = document.getElementById("ticketPublishBtn");
		if (btn) {
			btn.disabled = !ticketDraftDirty;
			btn.textContent = ticketDraftDirty ? "Update tickets" : "Tickets up to date";
		}
		if (ticketDraftDirty) setTicketSaveStatus("Draft saved", "is-dirty");
		else setTicketSaveStatus("Tickets up to date", "is-saved");
	}

	function collectTicketLayoutPayload() {
		if (ticketCanvasCtrl && typeof ticketCanvasCtrl.getLayout === "function") {
			ticketLayoutState = cloneTicketLayout(ticketCanvasCtrl.getLayout());
		}
		if (!ticketLayoutState && window.JodTicketCanvas) {
			ticketLayoutState = cloneTicketLayout(window.JodTicketCanvas.DEFAULT_LAYOUT);
		}
		const layout = ticketLayoutState || { template_id: "classic", show_jod_logo: true };
		return stampTicketLayout(layout, activeEventId || ticketLayoutEventId);
	}

	function action360TicketQuestions() {
		return [
			{ id: "a360_club", title: "Club", type: "text" },
			{ id: "a360_position", title: "Position", type: "text" },
			{ id: "a360_food", title: "Food preference", type: "text" }
		];
	}

	function isAction360TicketContext() {
		const title = ((eventTitleInput && eventTitleInput.value) || "").trim();
		return /action\s*360/i.test(title);
	}

	function action360SampleAnswers() {
		return {
			a360_club: "Rotary Club of Panaji",
			Club: "Rotary Club of Panaji",
			club: "Rotary Club of Panaji",
			a360_position: "Rotarian",
			Position: "Rotarian",
			a360_food: "Veg",
			"Food preference": "Veg"
		};
	}

	function collectHostFormQuestions() {
		let questions = [];
		try {
			if (window.JodFormBuilder && typeof window.JodFormBuilder.getFlatQuestions === "function") {
				questions = window.JodFormBuilder.getFlatQuestions() || [];
			} else if (window.JodFormBuilder && typeof window.JodFormBuilder.getSchema === "function") {
				questions = window.JodFormBuilder.getSchema() || [];
			}
		} catch (_) {}
		if ((!Array.isArray(questions) || !questions.length) && pendingRegistrationForm) {
			const raw = pendingRegistrationForm.questions_json || pendingRegistrationForm.form_json;
			if (window.JodFormSchema && typeof window.JodFormSchema.flattenQuestions === "function") {
				questions = window.JodFormSchema.flattenQuestions(raw) || [];
			} else if (Array.isArray(raw)) questions = raw;
			else if (raw && Array.isArray(raw.sections)) {
				questions = [];
				raw.sections.forEach((sec) => {
					(sec.questions || []).forEach((q) => questions.push(q));
				});
			} else if (raw && Array.isArray(raw.questions)) questions = raw.questions;
			else if (raw && Array.isArray(raw.fields)) questions = raw.fields;
			else if (raw && Array.isArray(raw.schema)) questions = raw.schema;
		}
		return Array.isArray(questions) ? questions : [];
	}

	function detectHostFormIdentityFields() {
		const found = { name: false, email: false, phone: false, questions: [] };
		const questions = collectHostFormQuestions();
		found.questions = questions;
		(questions || []).forEach(function (q) {
			if (!q) return;
			const type = String(q.type || "").toLowerCase();
			const id = String(q.id || "").toLowerCase();
			const label = String(q.label || q.title || q.name || "").toLowerCase();
			const blob = id + " " + label;
			if (type === "email" || blob.includes("email")) found.email = true;
			if (type === "phone" || blob.includes("phone") || blob.includes("mobile") || blob.includes("whatsapp")) found.phone = true;
			if (
				type === "name"
				|| id === "q_name"
				|| ((type === "text" || type === "short_text" || !type) && (blob.includes("full name") || blob.includes("your name") || /(^|\s)name(\s|$)/.test(blob)))
			) {
				found.name = true;
			}
		});
		if (isAction360TicketContext()) {
			found.name = true;
			found.email = true;
			found.phone = true;
			const seen = {};
			(found.questions || []).forEach(function (q) {
				seen[String((q && q.id) || "")] = true;
			});
			action360TicketQuestions().forEach(function (q) {
				if (!seen[q.id]) found.questions.push(q);
			});
		}
		return found;
	}

	function seedAction360ClubOnCanvas() {
		if (!ticketCanvasCtrl || !isAction360TicketContext()) return;
		const eventKey = String(activeEventId || ticketLayoutEventId || "a360");
		if (ticketA360ClubSeeded[eventKey]) return;
		ticketA360ClubSeeded[eventKey] = true;
		const meta = {
			kind: "custom",
			formQuestionId: "a360_club",
			key: "a360_club",
			label: "Club"
		};
		if (typeof ticketCanvasCtrl.hasFormQuestionElement === "function" && ticketCanvasCtrl.hasFormQuestionElement(meta)) {
			return;
		}
		if (typeof ticketCanvasCtrl.toggleFormQuestionElement !== "function") return;
		ticketCanvasCtrl.toggleFormQuestionElement(meta, true);
		const els = (ticketCanvasCtrl.layout && ticketCanvasCtrl.layout.canvas_elements) || [];
		const nameEl = els.find(function (el) { return el && el.type === "name"; });
		const clubEl = els.find(function (el) { return el && String(el.form_question_id || "") === "a360_club"; });
		if (nameEl && clubEl) {
			clubEl.x = nameEl.x;
			clubEl.y = Math.min(92, Number(nameEl.y || 0) + Number(nameEl.h || 5) + 1.6);
			clubEl.w = nameEl.w;
			clubEl.h = Math.max(4, Number(nameEl.h || 5));
			clubEl.align = nameEl.align || "left";
			clubEl.showLabel = true;
		}
		if (typeof ticketCanvasCtrl.renderPreview === "function") ticketCanvasCtrl.renderPreview();
		if (typeof ticketCanvasCtrl.syncFormFieldToggles === "function") ticketCanvasCtrl.syncFormFieldToggles();
		if (typeof ticketCanvasCtrl.emitChange === "function") ticketCanvasCtrl.emitChange();
	}

	function formatTicketCanvasWhen(datetimeLocal) {
		const raw = String(datetimeLocal || "").trim();
		const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(raw);
		if (!m) {
			return { date: "Sat, Apr 18, 2026, 6:30 PM", time: "6:30 PM" };
		}
		const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
		const datePart = d.toLocaleDateString("en-US", {
			weekday: "short",
			month: "short",
			day: "numeric",
			year: "numeric"
		});
		const timePart = d.toLocaleTimeString("en-US", {
			hour: "numeric",
			minute: "2-digit",
			hour12: true
		});
		return { date: datePart + ", " + timePart, time: timePart };
	}

	function ensureTicketCanvas() {
		const host = document.getElementById("ticketDesignStudioHost");
		if (!host || !window.JodTicketCanvas) return;
		if (ticketLayoutEventId && activeEventId && !sameTicketEvent(ticketLayoutEventId, activeEventId)) {
			resetTicketCanvasDom();
			ticketLayoutState = cloneTicketLayout(window.JodTicketCanvas.DEFAULT_LAYOUT);
			ticketPublishedLayoutState = null;
			ticketDraftDirty = false;
			ticketLayoutEventId = activeEventId;
		} else if (!ticketLayoutEventId && activeEventId) {
			ticketLayoutEventId = activeEventId;
		}
		const sampleTitle = (eventTitleInput && eventTitleInput.value.trim()) || "Your Event Title";
		let sampleVenue = (document.getElementById("eventLocationInput") && document.getElementById("eventLocationInput").value.trim()) || "Venue TBA";
		if (sampleVenue.length > 90) sampleVenue = sampleVenue.slice(0, 87).trim() + "…";
		const sampleWhen = formatTicketCanvasWhen(
			document.getElementById("eventDateInput") && document.getElementById("eventDateInput").value
		);
		const samplePayload = {
			title: sampleTitle,
			venue: sampleVenue,
			date: sampleWhen.date,
			time: sampleWhen.time
		};
		const formFields = detectHostFormIdentityFields();
		if (!ticketCanvasCtrl) {
			ticketCanvasCtrl = window.JodTicketCanvas.create({
				root: host,
				isPremium: hostIsPremium,
				templates: ticketTemplatesCatalog,
				layout: ticketLayoutState,
				formFields: formFields,
				formAnswers: isAction360TicketContext() ? action360SampleAnswers() : {},
				sample: samplePayload,
				onUploadImage: function (file, meta) {
					meta = meta || {};
					if (meta.purpose === "background") {
						return uploadDesignAsset(file, "ticket_bg", {
							ticketBgOrientation: meta.orientation === "portrait" ? "portrait" : "landscape"
						});
					}
					return uploadDesignAsset(file, "ticket");
				},
				onChange: function (layout) {
					if (ticketLayoutEventId && activeEventId && !sameTicketEvent(ticketLayoutEventId, activeEventId)) {
						return;
					}
					if (layout && !layoutBelongsToEvent(layout, activeEventId || ticketLayoutEventId)) {
						return;
					}
					ticketLayoutState = stampTicketLayout(layout, activeEventId || ticketLayoutEventId);
					ticketDraftDirty = true;
					updateTicketPublishUi();
					setTicketSaveStatus("Saving draft…", "is-saving");
					try {
						if (ticketDraftSaveTimer) clearTimeout(ticketDraftSaveTimer);
						ticketDraftSaveTimer = setTimeout(function () { autoSaveTicketDraft(false); }, 900);
					} catch (_) {}
				}
			});
		} else {
			ticketCanvasCtrl.setPremium(hostIsPremium);
			ticketCanvasCtrl.setTemplates(ticketTemplatesCatalog);
			ticketCanvasCtrl.setFormFields(formFields);
			if (ticketLayoutState) ticketCanvasCtrl.setLayout(ticketLayoutState);
			ticketCanvasCtrl.setSample(samplePayload);
		}
		if (isAction360TicketContext() && ticketCanvasCtrl && typeof ticketCanvasCtrl.setFormAnswers === "function") {
			ticketCanvasCtrl.setFormAnswers(action360SampleAnswers());
		}
		const formHint = host.querySelector("#ticketFormFieldsHint");
		if (formHint && isAction360TicketContext()) {
			formHint.textContent = "Action 360 registration fields. Club is placed on the ticket by default.";
		}
		seedAction360ClubOnCanvas();
		const resetBtn = document.getElementById("ticketStudioResetBtn");
		if (resetBtn && !resetBtn._wired) {
			resetBtn._wired = true;
			resetBtn.addEventListener("click", function () {
				const inner = document.getElementById("ticketResetLayout");
				if (inner) inner.click();
			});
		}
		const publishBtn = document.getElementById("ticketPublishBtn");
		if (publishBtn && !publishBtn._wired) {
			publishBtn._wired = true;
			publishBtn.addEventListener("click", function () { publishTicketLayout(true); });
		}
		const openBtn = document.getElementById("btnOpenTicketStudio");
		if (openBtn && !openBtn._wired) {
			openBtn._wired = true;
			openBtn.addEventListener("click", function () {
				if (typeof switchTab === "function") switchTab("ticket");
			});
		}
		const editPricesBtn = document.getElementById("btnEditTicketPrices");
		if (editPricesBtn && !editPricesBtn._wired) {
			editPricesBtn._wired = true;
			editPricesBtn.addEventListener("click", function () {
				if (typeof switchTab === "function") switchTab("manage");
				setTimeout(function () {
					const host = document.getElementById("ticketTiersContainer") || document.getElementById("ticketTiersRows");
					if (host && typeof host.scrollIntoView === "function") {
						host.scrollIntoView({ behavior: "smooth", block: "start" });
					}
					document.querySelectorAll("#ticketTiersRows .ticket-tier-row").forEach((row) => {
						setTicketTierExpanded(row, true);
						refreshTicketTierSummary(row);
					});
				}, 80);
			});
		}
		updateTicketPublishUi();
		if (ticketSeedBlankDraft && activeEventId && ticketCanvasCtrl) {
			ticketSeedBlankDraft = false;
			autoSaveTicketDraft(false);
		}
	}

	async function autoSaveTicketDraft(notifyError) {
		if (!email) return false;
		if (hostEventCancelled && !notifyError) return false;
		if (!activeEventId) {
			const manageSaved = await autoSaveManageEvent(notifyError);
			if (!manageSaved || !activeEventId) return false;
		}
		if (ticketLayoutEventId && !sameTicketEvent(ticketLayoutEventId, activeEventId)) {
			setTicketSaveStatus("Draft not saved — switch to this event first", "is-dirty");
			return false;
		}
		ticketLayoutEventId = activeEventId;
		const ticketLayout = collectTicketLayoutPayload();
		const saveEventId = activeEventId;
		setTicketSaveStatus("Saving draft…", "is-saving");
		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/design`, {
				method: "POST",
				headers: Object.assign({ "Content-Type": "application/json" }, getAuthHeaders()),
				body: JSON.stringify({
					event_id: saveEventId,
					organizer_email: email,
					ticket_template_id: (ticketLayout && ticketLayout.template_id) || "classic",
					ticket_layout_draft_json: ticketLayout || undefined
				})
			});
			const data = await res.json().catch(() => ({}));
			if (res.ok) {
				if (data.event_id && !sameTicketEvent(data.event_id, saveEventId)) {
					setTicketSaveStatus("Draft save blocked — event mismatch", "is-dirty");
					return false;
				}
				ticketLayoutEventId = saveEventId;
				ticketDraftDirty = true;
				updateTicketPublishUi();
				setTicketSaveStatus("Draft saved", "is-dirty");
				return true;
			}
			setTicketSaveStatus("Save failed", "is-dirty");
			if (notifyError) showNotification(apiErrorMessage(data, "Could not save ticket draft."));
			return false;
		} catch (e) {
			console.warn("Ticket draft auto-save warning:", e);
			setTicketSaveStatus("Save failed", "is-dirty");
			return false;
		}
	}

	async function publishTicketLayout(notifyError) {
		if (!email) return false;
		if (!activeEventId) {
			const manageSaved = await autoSaveManageEvent(true);
			if (!manageSaved || !activeEventId) return false;
		}
		if (ticketLayoutEventId && !sameTicketEvent(ticketLayoutEventId, activeEventId)) {
			if (notifyError) showNotification("Open this event's ticket studio before updating live tickets.");
			return false;
		}
		ticketLayoutEventId = activeEventId;
		await autoSaveTicketDraft(false);
		const ticketLayout = collectTicketLayoutPayload();
		const publishEventId = activeEventId;
		const btn = document.getElementById("ticketPublishBtn");
		if (btn) btn.disabled = true;
		setTicketSaveStatus("Updating attendee tickets…", "is-saving");
		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/design`, {
				method: "POST",
				headers: Object.assign({ "Content-Type": "application/json" }, getAuthHeaders()),
				body: JSON.stringify({
					event_id: publishEventId,
					organizer_email: email,
					ticket_template_id: (ticketLayout && ticketLayout.template_id) || "classic",
					ticket_layout_draft_json: ticketLayout || undefined,
					publish_ticket_layout: true
				})
			});
			const data = await res.json().catch(() => ({}));
			if (res.ok) {
				if (data.event_id && !sameTicketEvent(data.event_id, publishEventId)) {
					updateTicketPublishUi();
					if (notifyError) showNotification("Live update blocked — this design belongs to a different event.");
					return false;
				}
				ticketLayoutEventId = publishEventId;
				ticketPublishedLayoutState = cloneTicketLayout(ticketLayout);
				ticketDraftDirty = false;
				updateTicketPublishUi();
				setTicketSaveStatus("Tickets up to date", "is-saved");
				if (notifyError) showNotification("Ticket layout updated for attendees of this event only.");
				return true;
			}
			updateTicketPublishUi();
			if (notifyError) showNotification(apiErrorMessage(data, "Could not update attendee tickets."));
			return false;
		} catch (e) {
			updateTicketPublishUi();
			if (notifyError) showNotification("Could not update attendee tickets.");
			return false;
		}
	}

	async function autoSaveEventDesign(notifyError = false, syncLive = false) {
		if (!email) return false;
		if (hostEventCancelled && !notifyError) return false;
		if (!activeEventId) {
			const manageSaved = await autoSaveManageEvent(notifyError);
			if (!manageSaved || !activeEventId) return false;
		}
		const payload = {
			event_id: activeEventId,
			organizer_email: email,
			theme_color: "#2563eb",
			font: "Grift",
			banner_image: bannerImageUrl || undefined,
			details_banner_image: detailsBannerImageUrl || "",
			card_image: cardImageUrl || "",
			gallery_images: Array.isArray(galleryImageUrls) ? galleryImageUrls : [],
			sponsor_details: collectSponsorDetails(),
			speaker_details: collectSpeakerDetails(),
			performers_title: collectPerformersTitle(),
			about_event: readAboutEventHtml() || undefined,
			sync_live: syncLive ? true : undefined
		};
		// Only send ad_items after Design ads UI has hydrated; otherwise empty []
		// from early autosave wipes previously saved Spotlight creatives.
		if (adsReady) {
			payload.ad_items = Array.isArray(adItems) ? adItems : [];
		}

		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/design`, {
				method: "POST",
				headers: Object.assign({ "Content-Type": "application/json" }, getAuthHeaders()),
				body: JSON.stringify(payload)
			});
			const data = await res.json().catch(() => ({}));
			if (res.ok) {
				if (data.event_id) activeEventId = data.event_id;
				if (isPublishedLifecycle() && data.catalog_synced === false) {
					const syncMsg = data.catalog_sync_error
						? `Design saved, but public page sync failed: ${data.catalog_sync_error}`
						: "Design saved, but public page sync failed. Retry Save.";
					if (notifyError) showNotification(syncMsg);
					else console.warn(syncMsg);
					return false;
				}
				return true;
			}
			if (notifyError) showNotification(apiErrorMessage(data, "Could not save Design details."));
			return false;
		} catch (e) {
			console.warn("Design live auto-save warning:", e);
			return false;
		}
	}

	async function saveFullEventDesign(notifyError = false, syncLive = false) {
		return autoSaveEventDesign(notifyError, syncLive);
	}

	function isLiveForUpdates() {
		/* Ended events leave the editors blank for a new draft — never "Update" the ended one. */
		return isPublishedLifecycle();
	}

	/* Published events: save every section and refresh the public page. No OTP — that is only for the first publish. */
	async function updateLiveEvent() {
		if (!validateManageWizardStep()) {
			switchTab("manage");
			return false;
		}
		const buttons = [document.getElementById("btnPublishForm"), document.getElementById("btnTopPublish")];
		buttons.forEach((b) => setWizardNavBusy(b, true, "<span>Updating\u2026</span>"));
		try {
			const manageOk = await autoSaveManageEvent(true, true);
			if (!manageOk) return false;
			const designOk = await saveFullEventDesign(true, true);
			if (!designOk) return false;
			if (window.JodFormBuilder && typeof window.JodFormBuilder.saveDraft === "function") {
				const formOk = await window.JodFormBuilder.saveDraft();
				if (formOk === false) return false;
			}
			if (ticketDraftDirty) {
				const ticketsOk = await publishTicketLayout(true);
				if (!ticketsOk) return false;
			}
			showNotification("\u2713 Event updated. Manage, Design, Tickets and Registration Form changes are live \u2014 no OTP needed.");
			renderOverviewState();
			return true;
		} finally {
			buttons.forEach((b) => setWizardNavBusy(b, false));
			applySectionActionLabels();
		}
	}

	function validateManageWizardStep() {
		const title = eventTitleInput ? eventTitleInput.value.trim() : "";
		if (!title) {
			showNotification("Please enter an event title before continuing to Design.");
			if (eventTitleInput) eventTitleInput.focus();
			return false;
		}
		const categoryEl = document.getElementById("eventCategorySelect");
		const categoryValue = collectEventCategory();
		if (!categoryValue) {
			const pickingOther = categoryEl && categoryEl.value === EVENT_CATEGORY_OTHERS;
			showNotification(pickingOther
				? "Please type your custom event category before continuing to Design."
				: "Please select an event category before continuing to Design.");
			const customEl = document.getElementById("eventCategoryCustom");
			if (pickingOther && customEl) customEl.focus();
			else if (categoryEl) categoryEl.focus();
			return false;
		}
		const dateInput = document.getElementById("eventDateInput");
		if (!dateInput || !dateInput.value) {
			showNotification("Please select an event date and time before continuing to Design.");
			if (dateInput) dateInput.focus();
			return false;
		}
		const locationInput = document.getElementById("eventLocationInput");
		if (!locationInput || !locationInput.value.trim()) {
			showNotification("Please enter a venue / location before continuing to Design.");
			if (locationInput) locationInput.focus();
			return false;
		}
		const endDateInput = document.getElementById("eventEndDateInput");
		if (!endDateInput || !endDateInput.value) {
			showNotification("Please select an event end date and time before continuing.");
			if (endDateInput) endDateInput.focus();
			return false;
		}
		if (endIsBeforeStart()) {
			showNotification("Event end date & time must be after the start. The event is not ended until after it starts.");
			endDateInput.focus();
			return false;
		}
		const ticketProblem = validateTicketTypes();
		if (ticketProblem) {
			showNotification(ticketProblem.msg);
			if (ticketProblem.el) ticketProblem.el.focus();
			return false;
		}
		return true;
	}

	function syncManageWizardPreview() {
		const title = eventTitleInput && eventTitleInput.value.trim()
			? eventTitleInput.value.trim()
			: "My New Event 2026";
		const formatEl = document.getElementById("eventFormatInput");
		const format = formatEl ? formatEl.value : "Hybrid";
		const dateInput = document.getElementById("eventDateInput");
		const locationInput = document.getElementById("eventLocationInput");
		let metaText = format;
		if (dateInput && dateInput.value) {
			try {
				const dt = new Date(dateInput.value);
				metaText = `${dt.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })} \u2022 ${format}`;
			} catch (_) {
				metaText = format;
			}
		}
		if (locationInput && locationInput.value.trim()) {
			metaText += ` \u2022 ${locationInput.value.trim()}`;
		}

		setPublishedHeaderTitle(title);
		if (dashEventMeta && isOverviewLifecycle()) dashEventMeta.textContent = metaText;

		updateEventPagePreview({
			event_id: activeEventId,
			event_title: title,
			venue: locationInput && locationInput.value.trim() ? locationInput.value.trim() : "Venue TBD",
			event_status: isPublishedLifecycle() ? "published" : "draft",
			banner_image: detailsBannerImageUrl || bannerImageUrl || undefined
		});
	}

	function setWizardNavBusy(button, busy, busyLabel) {
		if (!button) return;
		if (busy) {
			if (!button.dataset.originalLabel) {
				button.dataset.originalLabel = button.innerHTML;
			}
			button.disabled = true;
			button.style.opacity = "0.75";
			button.style.pointerEvents = "none";
			if (busyLabel) button.innerHTML = busyLabel;
		} else {
			button.disabled = false;
			button.style.opacity = "";
			button.style.pointerEvents = "";
			if (button.dataset.originalLabel) {
				button.innerHTML = button.dataset.originalLabel;
			}
		}
	}

	async function advanceManageToDesign() {
		if (!validateManageWizardStep()) return;
		const btn = document.getElementById("btnManageNext");
		setWizardNavBusy(btn, true, "<span>Saving\u2026</span>");
		try {
			const saved = await autoSaveManageEvent(true, isLiveForUpdates());
			syncManageWizardPreview();
			if (!saved) {
				// autoSaveManageEvent(true) already shows the real API/network error.
				return;
			}
			if (isPublishedLifecycle()) {
				showNotification("\u2713 Manage section updated successfully");
				return;
			}
			showNotification("Step 1 of 4 complete: Event details saved. Continuing to Design\u2026");
			switchTab("design");
		} finally {
			setWizardNavBusy(btn, false);
		}
	}

	async function advanceDesignToRegistrations() {
		const btn = document.getElementById("btnSaveDesign");
		setWizardNavBusy(btn, true, "<span>Saving\u2026</span>");
		try {
			const saved = await saveFullEventDesign(true, isLiveForUpdates());
			if (!saved) {
				showNotification("Could not save Design details. Stay on this section and try again.");
				return;
			}
			if (isPublishedLifecycle()) {
				showNotification("\u2713 Design section updated successfully");
				return;
			}
			showNotification("Step 2 of 4 complete: Design assets saved. Continuing to Registration Form\u2026");
			switchTab("registrations");
		} catch (err) {
			showNotification(err.message || "Failed to save design assets.");
		} finally {
			setWizardNavBusy(btn, false);
		}
	}

	async function advanceFormToTicket() {
		if (isPublishedLifecycle()) {
			return true;
		}
		showNotification("Step 3 of 4 complete: Registration form saved. Continuing to Ticket Design\u2026");
		switchTab("ticket");
		try { ensureTicketCanvas(); } catch (_) {}
		return true;
	}

	let designSaveTimer = null;

	function triggerManageAutoSave() {
		clearTimeout(autoSaveTimer);
		autoSaveTimer = setTimeout(() => { autoSaveManageEvent(); }, 800);
	}

	function triggerDesignAutoSave() {
		clearTimeout(designSaveTimer);
		designSaveTimer = setTimeout(() => { autoSaveEventDesign(); }, 800);
	}

	function triggerLiveAutoSave() {
		triggerDesignAutoSave();
	}

	if (createEventForm) {
		createEventForm.addEventListener("input", triggerManageAutoSave);
		createEventForm.addEventListener("change", triggerManageAutoSave);
	}
	["policyEventInput", "policyCancellationInput", "policyRefundInput", "policyTermsInput", "policyPrivacyInput", "policyAgeInput"].forEach((id) => {
		const el = document.getElementById(id);
		if (el) {
			el.addEventListener("input", triggerManageAutoSave);
		}
	});

	// Interactive Format Pills
	const formatPills = document.querySelectorAll("#formatPillsGroup .format-pill");
	const eventFormatInput = document.getElementById("eventFormatInput");
	formatPills.forEach(pill => {
		pill.addEventListener("click", () => {
			formatPills.forEach(p => p.classList.remove("active"));
			pill.classList.add("active");
			if (eventFormatInput) eventFormatInput.value = pill.getAttribute("data-value");
			updateVenueMapVisibility();
			triggerManageAutoSave();
		});
	});

	document.querySelectorAll("#ticketModePills .ticket-mode-pill").forEach((pill) => {
		pill.addEventListener("click", () => {
			applyTicketPurchaseMode(pill.getAttribute("data-ticket-mode") || "single");
			triggerManageAutoSave();
		});
	});
	const ticketLimitInput = document.getElementById("ticketPerPersonLimitInput");
	if (ticketLimitInput) {
		ticketLimitInput.addEventListener("change", () => {
			let n = Number(ticketLimitInput.value);
			if (!Number.isFinite(n) || n < 2) n = 2;
			if (n > 20) n = 20;
			ticketLimitInput.value = String(Math.round(n));
			document.querySelectorAll("#bulkOfferRows .bulk-offer-tickets").forEach((input) => {
				input.max = String(n);
			});
			renderBulkOfferPreview();
			triggerManageAutoSave();
		});
	}
	const bulkOfferRows = document.getElementById("bulkOfferRows");
	const btnAddBulkOffer = document.getElementById("btnAddBulkOffer");
	if (bulkOfferRows && !bulkOfferRows.dataset.bound) {
		bulkOfferRows.dataset.bound = "1";
		bulkOfferRows.addEventListener("click", (e) => {
			const btn = e.target.closest(".bulk-offer-remove");
			if (!btn) return;
			const row = btn.closest(".bulk-offer-row");
			if (row) row.remove();
			renderBulkOfferPreview();
			triggerManageAutoSave();
		});
		bulkOfferRows.addEventListener("input", () => {
			if (bulkOfferRendering) return;
			renderBulkOfferPreview();
		});
		bulkOfferRows.addEventListener("change", () => {
			if (bulkOfferRendering) return;
			renderBulkOfferPreview();
			triggerManageAutoSave();
		});
	}
	if (btnAddBulkOffer && !btnAddBulkOffer.dataset.bound) {
		btnAddBulkOffer.dataset.bound = "1";
		btnAddBulkOffer.addEventListener("click", () => {
			const limit = currentPerPersonLimit();
			const current = readBulkOfferInputs();
			if (current.length >= 5) return;
			const used = new Set(current.map((offer) => offer.tickets));
			let tickets = Math.min(3, limit);
			while (used.has(tickets) && tickets < limit) tickets += 1;
			if (used.has(tickets)) return;
			const host = document.getElementById("bulkOfferRows");
			if (!host) return;
			host.insertAdjacentHTML("beforeend", bulkOfferRowHtml({ tickets: tickets, percent: 10 }, limit));
			renderBulkOfferPreview();
			triggerManageAutoSave();
		});
	}
	const ticketTiersForBulk = document.getElementById("ticketTiersRows");
	if (ticketTiersForBulk && !ticketTiersForBulk.dataset.bulkBound) {
		ticketTiersForBulk.dataset.bulkBound = "1";
		ticketTiersForBulk.addEventListener("input", () => renderBulkOfferPreview());
	}

	function readVenueCoord(id) {
		const el = document.getElementById(id);
		const n = el ? parseFloat(el.value) : NaN;
		return Number.isFinite(n) ? n : null;
	}

	function writeVenuePlaceId(placeId) {
		const el = document.getElementById("eventVenuePlaceId");
		if (el) el.value = placeId ? String(placeId) : "";
	}

	function writeVenueCoords(lat, lon, placeId) {
		const latEl = document.getElementById("eventVenueLat");
		const lonEl = document.getElementById("eventVenueLon");
		if (latEl) latEl.value = lat != null ? String(lat) : "";
		if (lonEl) lonEl.value = lon != null ? String(lon) : "";
		if (arguments.length >= 3) writeVenuePlaceId(placeId);
	}

	function setVenueHint(text, isAddress) {
		const el = document.getElementById("venueMapHint");
		if (!el) return;
		el.textContent = text || "";
		el.classList.toggle("is-address", Boolean(isAddress));
	}

	function setVenueStatus(text) {
		const el = document.getElementById("venueMapStatus");
		if (el) el.textContent = text || "";
	}

	function updateVenueMapVisibility() {
		const panel = document.getElementById("venueMapPanel") || ensureVenueMapMarkup();
		const modeEl = document.getElementById("eventFormatInput");
		const mode = (modeEl && modeEl.value) || "";
		const hide = mode === "Online";
		if (panel) {
			panel.classList.toggle("is-hidden", hide);
			panel.style.display = hide ? "none" : "block";
		}
		if (!hide) setTimeout(() => invalidateVenueMap(), 80);
	}

	function invalidateVenueMap() {
		if (!venueMap || !window.google || !window.google.maps) return;
		window.google.maps.event.trigger(venueMap, "resize");
		if (venueMarker && venueMarker.getPosition()) {
			venueMap.setCenter(venueMarker.getPosition());
		}
	}

	const CHENNAI_CENTER = { lat: 13.0827, lng: 80.2707 };

	function ensureVenueMapMarkup() {
		const input = document.getElementById("eventLocationInput");
		if (!input || !input.parentNode) return null;

		input.setAttribute("autocomplete", "off");
		input.setAttribute("placeholder", "Search venue or enter address");
		input.classList.add("venue-search-input");
		if (input.parentNode && !input.parentNode.classList.contains("venue-search-wrap") && !input.parentNode.querySelector(".venue-search-wrap")) {
			const wrap = document.createElement("div");
			wrap.className = "venue-search-wrap";
			input.parentNode.insertBefore(wrap, input);
			wrap.appendChild(input);
			const icon = document.createElement("span");
			icon.className = "venue-search-icon";
			icon.setAttribute("aria-hidden", "true");
			icon.textContent = "\ud83d\udd0d";
			wrap.insertBefore(icon, input);
		}

		let latEl = document.getElementById("eventVenueLat");
		if (!latEl) {
			latEl = document.createElement("input");
			latEl.type = "hidden";
			latEl.id = "eventVenueLat";
			input.parentNode.insertAdjacentElement("afterend", latEl);
		}
		let lonEl = document.getElementById("eventVenueLon");
		if (!lonEl) {
			lonEl = document.createElement("input");
			lonEl.type = "hidden";
			lonEl.id = "eventVenueLon";
			latEl.insertAdjacentElement("afterend", lonEl);
		}
		let placeEl = document.getElementById("eventVenuePlaceId");
		if (!placeEl) {
			placeEl = document.createElement("input");
			placeEl.type = "hidden";
			placeEl.id = "eventVenuePlaceId";
			lonEl.insertAdjacentElement("afterend", placeEl);
		}

		let panel = document.getElementById("venueMapPanel");
		if (!panel) {
			panel = document.createElement("div");
			panel.className = "venue-map-panel";
			panel.id = "venueMapPanel";
			panel.innerHTML = `
				<div class="venue-map" id="venueMap" role="application" aria-label="Venue map"></div>
				<p class="venue-map-hint" id="venueMapHint">Search a venue or address. The map moves automatically when you select a result.</p>
				<div class="venue-map-actions">
					<p class="venue-map-status" id="venueMapStatus"></p>
					<button type="button" class="venue-adjust-btn" id="btnAdjustVenue">Adjust Location</button>
				</div>
			`;
			placeEl.insertAdjacentElement("afterend", panel);
		} else if (!document.getElementById("btnAdjustVenue")) {
			const actions = document.createElement("div");
			actions.className = "venue-map-actions";
			actions.innerHTML = '<p class="venue-map-status" id="venueMapStatus"></p><button type="button" class="venue-adjust-btn" id="btnAdjustVenue">Adjust Location</button>';
			panel.appendChild(actions);
		}
		return panel;
	}

	function fillVenueAddress(text, opts) {
		opts = opts || {};
		const input = document.getElementById("eventLocationInput");
		if (!input || !text) return;
		venueFillingFromMap = true;
		input.value = text;
		venueFillingFromMap = false;
		setVenueHint(opts.hint || ("Location detected automatically"), Boolean(opts.detected));
		if (opts.status !== undefined) setVenueStatus(opts.status);
		if (opts.save !== false) triggerManageAutoSave();
	}

	function ensureVenueMap() {
		ensureVenueMapMarkup();
		if (!window.google || !window.google.maps || typeof window.google.maps.Map !== "function") return null;
		const el = document.getElementById("venueMap");
		if (!el) return null;
		if (!venueMap) {
			venueMap = new window.google.maps.Map(el, {
				center: CHENNAI_CENTER,
				zoom: 12,
				mapTypeControl: false,
				streetViewControl: false,
				fullscreenControl: false,
				clickableIcons: false,
				gestureHandling: "greedy",
			});
		}
		setTimeout(() => invalidateVenueMap(), 60);
		return venueMap;
	}

	function plotVenuePin(lat, lon, opts) {
		opts = opts || {};
		if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
		if (!ensureVenueMap()) return;
		writeVenueCoords(lat, lon, opts.placeId);
		const position = { lat: lat, lng: lon };
		if (venueMarker) {
			venueMarker.setPosition(position);
		} else {
			venueMarker = new window.google.maps.Marker({
				map: venueMap,
				position: position,
				draggable: true,
				animation: window.google.maps.Animation.DROP,
				title: "Drag to adjust the exact venue",
			});
			venueMarker.addListener("dragstart", () => {
				venueAdjustMode = true;
				setVenueHint("Drag the marker to adjust the exact venue location.");
				setVenueStatus("");
			});
			venueMarker.addListener("dragend", () => {
				const pos = venueMarker.getPosition();
				if (!pos) return;
				writeVenueCoords(pos.lat(), pos.lng(), "");
				reverseGeocodeVenue(pos.lat(), pos.lng());
			});
		}
		if (opts.fly !== false) {
			const zoom = Math.max(venueMap.getZoom() || 12, 16);
			venueMap.panTo(position);
			venueMap.setZoom(zoom);
		}
		if (opts.reverse) reverseGeocodeVenue(lat, lon);
		else setTimeout(() => invalidateVenueMap(), 80);
	}

	function reverseGeocodeVenue(lat, lon) {
		if (!window.google || !window.google.maps || !window.google.maps.Geocoder) {
			setVenueHint("Location updated. Save to keep this pin.");
			triggerManageAutoSave();
			return;
		}
		setVenueHint("Updating the exact venue location\u2026");
		const geocoder = new window.google.maps.Geocoder();
		geocoder.geocode({ location: { lat: lat, lng: lon } }, (results, status) => {
			if (status === "OK" && results && results[0]) {
				const hit = results[0];
				fillVenueAddress(hit.formatted_address || "", {
					detected: true,
					hint: "Drag the marker to adjust the exact venue location.",
					status: "Location updated",
				});
				if (hit.place_id) writeVenuePlaceId(hit.place_id);
			} else {
				setVenueHint("Location updated. You can still edit the address above.");
				triggerManageAutoSave();
			}
		});
	}

	function geocodeVenueQuery(query) {
		const q = String(query || "").trim();
		if (q.length < 3 || !window.google || !window.google.maps || !window.google.maps.Geocoder) return;
		setVenueHint("Finding this venue on the map\u2026");
		const geocoder = new window.google.maps.Geocoder();
		geocoder.geocode({ address: q, componentRestrictions: { country: "IN" } }, (results, status) => {
			if (status === "ZERO_RESULTS" || !results || !results.length) {
				setVenueHint("No matching locations found. Try entering a more complete address.");
				setVenueStatus("");
				return;
			}
			if (status !== "OK") {
				setVenueHint("Unable to find the location. Please try again.");
					return;
				}
				const hit = results[0];
			const loc = hit.geometry && hit.geometry.location;
			if (!loc) {
				setVenueHint("Unable to find the location. Please try again.");
				return;
			}
			plotVenuePin(loc.lat(), loc.lng(), { fly: true, reverse: false, placeId: hit.place_id || "" });
			fillVenueAddress(hit.formatted_address || q, {
				detected: true,
				hint: "Location detected automatically",
				status: "Location detected automatically",
			});
		});
	}

	function bindVenueAutocomplete(input) {
		if (!input || venueAutocomplete || !window.google || !window.google.maps || !window.google.maps.places) return;
		venueAutocomplete = new window.google.maps.places.Autocomplete(input, {
			fields: ["place_id", "formatted_address", "name", "geometry"],
			componentRestrictions: { country: "in" },
		});
		if (venueMap) venueAutocomplete.bindTo("bounds", venueMap);
		venueAutocomplete.addListener("place_changed", () => {
			const place = venueAutocomplete.getPlace();
			if (!place || !place.geometry || !place.geometry.location) {
				setVenueHint("Select a suggestion to set the venue location.");
				setVenueStatus("");
				return;
			}
			const loc = place.geometry.location;
			const label = place.formatted_address || place.name || input.value;
			plotVenuePin(loc.lat(), loc.lng(), { fly: true, reverse: false, placeId: place.place_id || "" });
			fillVenueAddress(label, {
				detected: true,
				hint: "Location detected automatically",
				status: "Location detected automatically",
			});
		});
	}

	let venueInputBound = false;

	async function initVenueMapPicker() {
		ensureVenueMapMarkup();
		updateVenueMapVisibility();
		setVenueHint("Loading the map\u2026");
		if (!window.JodGoogleMaps || typeof window.JodGoogleMaps.load !== "function") {
			setVenueHint("Unable to find the location. Please try again.");
			return;
		}
		try {
			await window.JodGoogleMaps.load("places");
		} catch (err) {
			if (err && err.code === "MAPS_DISABLED") {
				setVenueHint("Unable to find the location. Please try again.");
			} else {
				setVenueHint("Unable to find the location. Please try again.");
			}
			return;
		}
		if (!ensureVenueMap()) {
			setVenueHint("Unable to find the location. Please try again.");
			return;
		}

		const input = document.getElementById("eventLocationInput");
		bindVenueAutocomplete(input);
		if (input && !venueInputBound) {
			venueInputBound = true;
			input.addEventListener("keydown", (e) => {
				if (e.key === "Enter") e.preventDefault();
			});
			const adjustBtn = document.getElementById("btnAdjustVenue");
			if (adjustBtn) {
				adjustBtn.addEventListener("click", () => {
					if (!venueMarker) {
						setVenueHint("Select a venue from the suggestions first.");
						if (input) input.focus();
						return;
					}
					venueAdjustMode = true;
					setVenueHint("Drag the marker to adjust the exact venue location.");
					setVenueStatus("");
					invalidateVenueMap();
					if (venueMarker.getPosition()) venueMap.panTo(venueMarker.getPosition());
				});
			}
		}

		const lat = readVenueCoord("eventVenueLat");
		const lon = readVenueCoord("eventVenueLon");
		if (lat != null && lon != null) {
			plotVenuePin(lat, lon, { fly: true, reverse: false, placeId: (document.getElementById("eventVenuePlaceId") || {}).value || "" });
			setVenueHint("Location detected automatically", true);
			setVenueStatus("Location detected automatically");
		} else if (input && input.value.trim().length >= 3) {
			geocodeVenueQuery(input.value.trim());
		} else {
			setVenueHint("Search a venue or address. The map moves automatically when you select a result.");
			setVenueStatus("");
		}
		setTimeout(() => invalidateVenueMap(), 120);
		setTimeout(() => invalidateVenueMap(), 400);
	}

	initVenueMapPicker();

	// Dynamic Ticket Tier Rows Adder
	const ticketTiersRows = document.getElementById("ticketTiersRows");
	const btnAddTicketTier = document.getElementById("btnAddTicketTier");

	function refreshTicketTierSummary(row) {
		if (!row) return;
		const title = row.querySelector(".ticket-tier-summary-title");
		const meta = row.querySelector(".ticket-tier-summary-meta");
		if (!title || !meta) return;
		title.textContent = rowMainName(row) || "New ticket offer";
		const bits = [];
		const price = rowMainPrice(row);
		if (price !== null) bits.push(formatTicketRupees(price) + " / person");
		const typeCount = row.querySelectorAll(".ticket-subtype-list > .ticket-subtype-card").length;
		if (typeCount) bits.push(typeCount + (typeCount === 1 ? " ticket type" : " ticket types"));
		const subCount = row.querySelectorAll(".ticket-subticket-list > .ticket-subtype-card").length;
		if (subCount) bits.push(subCount + (subCount === 1 ? " sub-ticket" : " sub-tickets"));
		meta.textContent = bits.length ? bits.join(" \u00b7 ") : "Tap to edit offer details";
	}

	function setTicketTierExpanded(row, expanded) {
		if (!row) return;
		row.classList.toggle("is-expanded", !!expanded);
		const btn = row.querySelector(".ticket-tier-summary");
		if (btn) btn.setAttribute("aria-expanded", expanded ? "true" : "false");
	}

	function collapseOtherTicketTiers(keep) {
		document.querySelectorAll("#ticketTiersRows .ticket-tier-row").forEach((row) => {
			if (row !== keep) setTicketTierExpanded(row, false);
		});
	}

	function createTicketTierRowHtml(type = "", price = "", qty = "", offerStart = "", offerEnd = "", offer = {}) {
		const saved = offer || {};
		const subs = Array.isArray(saved.subs) ? saved.subs.slice() : [];
		if (Array.isArray(saved.packages) && saved.packages.length) {
			subs.push({ kind: "group", data: { lines: saved.packages.map((item) => ({
				offer_id: item.offer_id || "",
				people: item.package_quantity != null ? item.package_quantity : "",
				price: item.package_price != null ? item.package_price : ""
			})) } });
		}
		const maxOrder = saved.max_per_order != null && saved.max_per_order !== "" ? saved.max_per_order : "";
		const membersOnly = saved.members_only === true ? "checked" : "";
		const div = document.createElement("div");
		div.className = "ticket-tier-row is-expanded";
		div.dataset.sectionId = saved.section_id || newTicketSectionId();
		div.dataset.offerId = saved.offer_id ? String(saved.offer_id) : newTicketSectionId();
		div.innerHTML = `
			<button type="button" class="ticket-tier-summary" aria-expanded="true">
				<span class="ticket-tier-summary-text">
					<span class="ticket-tier-summary-title">${attrEscape(type || "New ticket offer")}</span>
					<span class="ticket-tier-summary-meta">Tap to edit offer details</span>
				</span>
				<span class="ticket-tier-chevron" aria-hidden="true"></span>
			</button>
			<div class="ticket-tier-body">
			<div class="setup-grid-3 ticket-tier-main">
			<div class="setup-form-group">
				<label>Offer name <span style="color: #ef4444;">*</span></label>
				<div class="input-icon-wrap">
					<span class="input-icon">&#127915;</span>
						<input type="text" class="setup-input ticket-type-input" placeholder="e.g. General Pass" required value="${attrEscape(type)}" />
				</div>
			</div>
			<div class="setup-form-group">
				<label>Price per person (\u20b9)</label>
				<div class="input-icon-wrap">
					<span class="input-icon">&#8377;</span>
					<input type="number" class="setup-input ticket-price-input" placeholder="e.g. 599" min="0" step="0.01" value="${attrEscape(price)}" />
				</div>
			</div>
			<div class="setup-form-group">
				<label>Capacity</label>
				<div style="display: flex; gap: 0.5rem;">
					<div class="input-icon-wrap" style="flex: 1;">
						<span class="input-icon">&#128101;</span>
							<input type="number" class="setup-input ticket-qty-input" placeholder="Blank = no cap" min="0" value="${attrEscape(qty)}" />
					</div>
					<button type="button" class="btn-remove-ticket" title="Remove Ticket" style="background: #fef2f2; border: 1px solid #fecaca; color: #dc2626; border-radius: 8px; padding: 0 0.8rem; cursor: pointer; font-weight: 700; height: 44px;">&times;</button>
				</div>
			</div>
			</div>
			<div class="setup-grid-2">
				<div class="setup-form-group">
					<label>Max per order</label>
					<input type="number" class="setup-input ticket-max-input" placeholder="Blank = no limit" min="1" value="${attrEscape(maxOrder)}" />
					<p class="ticket-offer-hint">Leave this blank and buyers can purchase any quantity.</p>
				</div>
				<div class="setup-form-group ticket-members-group">
					<label>Who can book</label>
					<label class="ticket-active-label"><input type="checkbox" class="ticket-members-input" ${membersOnly} /> Members only (private link)</label>
					<p class="ticket-offer-hint">Hidden on the public page. Only people with your members link can book it.</p>
			</div>
			</div>
			<div class="setup-grid-2 ticket-tier-offer">
				<div class="setup-form-group">
					<label>Offer starts</label>
					<input type="datetime-local" class="setup-input ticket-offer-start-input" value="${attrEscape(offerStart)}" />
				</div>
				<div class="setup-form-group">
					<label>Offer ends</label>
					<input type="datetime-local" class="setup-input ticket-offer-end-input" value="${attrEscape(offerEnd)}" />
					<p class="ticket-offer-hint">Leave the end blank for ongoing sales. Sales stop at the time you set (India time).</p>
				</div>
			</div>
			<div class="ticket-package-block ticket-subtype-block">
				<div class="ticket-package-head">
					<label>Ticket types</label>
					<button type="button" class="btn-add-package btn-add-subtype">+ Add ticket type</button>
				</div>
				<p class="ticket-offer-hint">Add an Early Bird, Group, Coupon, or another ticket. On an Add ticket card, use Add Sub-ticket for Early Bird / Coupon off that price.</p>
				<div class="ticket-subtype-list"></div>
			</div>
			<p class="ticket-offer-preview"></p>
			</div>
		`;
		const list = div.querySelector(".ticket-subtype-list");
		subs.forEach((item) => list.appendChild(createSubtypeCard(item.kind, item.data || {})));
		div.querySelector(".ticket-tier-summary").addEventListener("click", () => {
			const open = !div.classList.contains("is-expanded");
			if (open) collapseOtherTicketTiers(div);
			setTicketTierExpanded(div, open);
		});
		div.querySelector(".btn-add-subtype").addEventListener("click", () => {
			setTicketTierExpanded(div, true);
			collapseOtherTicketTiers(div);
			const card = createSubtypeCard("", {});
			list.appendChild(card);
			const select = card.querySelector(".subtype-kind-select");
			if (select) select.focus();
			updateTicketOfferPreview(div);
		});
		div.addEventListener("input", () => updateTicketOfferPreview(div));
		div.addEventListener("change", () => updateTicketOfferPreview(div));
		const removeBtn = div.querySelector(".btn-remove-ticket");
		removeBtn.addEventListener("click", () => {
			if (ticketTiersRows.children.length > 1) {
				div.remove();
				updateTicketOfferPreview(null);
			} else {
				clearTicketTierRow(div);
			}
		});
		setTimeout(() => updateTicketOfferPreview(div), 0);
		return div;
	}

	if (btnAddTicketTier) {
		btnAddTicketTier.addEventListener("click", () => {
			const row = createTicketTierRowHtml("", "", "");
			collapseOtherTicketTiers(row);
			ticketTiersRows.appendChild(row);
			row.scrollIntoView({ behavior: "smooth", block: "nearest" });
		});
	}

	if (ticketTiersRows) {
		const initialRemoveBtn = ticketTiersRows.querySelector(".btn-remove-ticket");
		if (initialRemoveBtn) {
			initialRemoveBtn.addEventListener("click", (e) => {
				const row = e.target.closest(".ticket-tier-row");
				if (ticketTiersRows.children.length > 1) {
					row.remove();
				} else {
					clearTicketTierRow(row);
				}
			});
		}
	}

	// Dynamic Agenda Session Rows Adder
	const agendaRows = document.getElementById("agendaRows");
	const btnAddAgendaSession = document.getElementById("btnAddAgendaSession");

	function createAgendaRowHtml(time = "", title = "", speaker = "") {
		const div = document.createElement("div");
		div.className = "setup-grid-3 agenda-row";
		div.style.alignItems = "flex-end";
		div.style.marginBottom = "0.8rem";
		div.innerHTML = `
			<div class="setup-form-group">
				<label>Time Slot <span style="color: #ef4444;">*</span></label>
				<div class="input-icon-wrap">
					<span class="input-icon">&#9200;</span>
					<input type="text" class="setup-input agenda-time-input" placeholder="e.g. 09:00 AM - 10:00 AM" required value="${time}" />
				</div>
			</div>
			<div class="setup-form-group">
				<label>Session Title / Topic <span style="color: #ef4444;">*</span></label>
				<div class="input-icon-wrap">
					<span class="input-icon">&#128187;</span>
					<input type="text" class="setup-input agenda-title-input" placeholder="e.g. Panel Discussion" required value="${title}" />
				</div>
			</div>
			<div class="setup-form-group">
				<label>Speaker / Host Name</label>
				<div style="display: flex; gap: 0.5rem;">
					<div class="input-icon-wrap" style="flex: 1;">
						<span class="input-icon">&#128587;</span>
						<input type="text" class="setup-input agenda-speaker-input" placeholder="e.g. Speaker Name" value="${speaker}" />
					</div>
					<button type="button" class="btn-remove-agenda" title="Remove Session" style="background: #fef2f2; border: 1px solid #fecaca; color: #dc2626; border-radius: 8px; padding: 0 0.8rem; cursor: pointer; font-weight: 700; height: 44px;">&times;</button>
				</div>
			</div>
		`;

		const removeBtn = div.querySelector(".btn-remove-agenda");
		removeBtn.addEventListener("click", () => {
			if (agendaRows.children.length > 1) {
				div.remove();
			} else {
				div.querySelector(".agenda-time-input").value = "";
				div.querySelector(".agenda-title-input").value = "";
				div.querySelector(".agenda-speaker-input").value = "";
			}
		});

		return div;
	}

	if (btnAddAgendaSession) {
		btnAddAgendaSession.addEventListener("click", () => {
			agendaRows.appendChild(createAgendaRowHtml("", "", ""));
		});
	}

	if (agendaRows) {
		const initialAgendaRemoveBtn = agendaRows.querySelector(".btn-remove-agenda");
		if (initialAgendaRemoveBtn) {
			initialAgendaRemoveBtn.addEventListener("click", (e) => {
				const row = e.target.closest(".agenda-row");
				if (agendaRows.children.length > 1) {
					row.remove();
				} else {
					row.querySelector(".agenda-time-input").value = "";
					row.querySelector(".agenda-title-input").value = "";
					row.querySelector(".agenda-speaker-input").value = "";
				}
			});
		}
	}

	function populateManageForm(event) {
		if (!event) return;
		if (eventTitleInput && event.event_title) {
			eventTitleInput.value = event.event_title;
			setPublishedHeaderTitle(event.event_title);
		}
		if (event.event_category) applyEventCategory(event.event_category);
		if (typeof event.is_private === "boolean") setVisibilityUi(event.is_private);
		if ("link_status" in event) applyEventLink(event);
		else paintLinkedEventPanel();
		const formatInput = document.getElementById("eventFormatInput");
		const mode = event.event_mode || "Hybrid";
		if (formatInput) formatInput.value = mode;
		document.querySelectorAll("#formatPillsGroup .format-pill").forEach((pill) => {
			pill.classList.toggle("active", pill.getAttribute("data-value") === mode);
		});
		const dateInput = document.getElementById("eventDateInput");
		if (dateInput && (event.event_start_date_local || event.event_start_date)) {
			dateInput.value = isoToDatetimeLocal(event.event_start_date_local || event.event_start_date);
		}
		const endDateInput = document.getElementById("eventEndDateInput");
		if (endDateInput && (event.event_end_date_local || event.event_end_date)) {
			endDateInput.value = isoToDatetimeLocal(event.event_end_date_local || event.event_end_date);
		}
		const durationInput = document.getElementById("eventDurationInput");
		if (durationInput) durationInput.value = event.duration || "";
		const locationInput = document.getElementById("eventLocationInput");
		if (locationInput) locationInput.value = event.venue || event.address || "";
		const latEl = document.getElementById("eventVenueLat");
		const lonEl = document.getElementById("eventVenueLon");
		const placeEl = document.getElementById("eventVenuePlaceId");
		if (latEl) latEl.value = event.latitude != null ? String(event.latitude) : "";
		if (lonEl) lonEl.value = event.longitude != null ? String(event.longitude) : "";
		if (placeEl) placeEl.value = event.place_id || "";
		setTimeout(() => {
			updateVenueMapVisibility();
			if (event.latitude != null && event.longitude != null) {
				plotVenuePin(Number(event.latitude), Number(event.longitude), { fly: true, reverse: false, placeId: event.place_id || "" });
			} else if (locationInput && locationInput.value.trim()) {
				geocodeVenueQuery(locationInput.value.trim());
			} else {
				invalidateVenueMap();
			}
		}, 250);
		if (event.policies) populatePoliciesFromJson(event.policies);
		const purchase = (event.policies && event.policies._ticket_purchase) || event.ticket_purchase || {};
		applyTicketPurchaseMode(purchase.mode || "single", purchase.per_person_limit, purchase.price_note || "", purchase.bulk_offers || []);
		if (ticketTiersRows && Array.isArray(event.tickets) && event.tickets.length) {
			ticketTiersRows.innerHTML = "";
			groupSavedTicketSections(event.tickets).forEach((section, idx) => {
				const row = createTicketTierRowHtml(
					section.name || "",
					section.price != null ? section.price : "",
					section.qty != null ? section.qty : "",
					isoToDatetimeLocal(section.start || ""),
					isoToDatetimeLocal(section.end || ""),
					section.offer
				);
				ticketTiersRows.appendChild(row);
				// Keep every offer expanded so price / capacity stay editable after publish.
				setTicketTierExpanded(row, true);
				refreshTicketTierSummary(row);
			});
		} else if (ticketTiersRows && !ticketTiersRows.querySelector(".ticket-tier-body")) {
			// Replace legacy static markup (no .ticket-tier-body) so prices are not stuck collapsed.
			ticketTiersRows.innerHTML = "";
			ticketTiersRows.appendChild(createTicketTierRowHtml("Guest Pass", "1", "500"));
		}
		if (ticketTiersRows) {
			const coupons = event.policies && Array.isArray(event.policies._coupons) ? event.policies._coupons : [];
			placeSavedCoupons(coupons);
		}
		if (event.members_key) activeMembersKey = event.members_key;
		renderMembersLinkPanel();
		if (agendaRows && Array.isArray(event.agenda) && event.agenda.length) {
			agendaRows.innerHTML = "";
			event.agenda.forEach((a) => {
				agendaRows.appendChild(createAgendaRowHtml(
					a.time || a.time_slot || "",
					a.title || a.session || "",
					a.speaker || a.host || ""
				));
			});
		}
		syncManageWizardPreview();
		if (window.JodEventSessions) window.JodEventSessions.load(event.event_id || activeEventId);
	}

	if (ticketTiersRows) {
		const staleRows = [...ticketTiersRows.querySelectorAll(".ticket-tier-row")].filter((row) => !row.querySelector(".ticket-subtype-list") || !row.querySelector(".ticket-tier-summary"));
		if (staleRows.length) {
			const savedRows = staleRows.map((row) => ({
				name: row.querySelector(".ticket-type-input")?.value || "",
				price: row.querySelector(".ticket-price-input")?.value || "",
				qty: row.querySelector(".ticket-qty-input")?.value || "",
				start: row.querySelector(".ticket-offer-start-input")?.value || "",
				end: row.querySelector(".ticket-offer-end-input")?.value || ""
			}));
			ticketTiersRows.innerHTML = "";
			savedRows.forEach((item) => {
				ticketTiersRows.appendChild(createTicketTierRowHtml(item.name, item.price, item.qty, item.start, item.end));
			});
		}
	}

	if (pendingManageEvent) {
		populateManageForm(pendingManageEvent);
		pendingManageEvent = null;
	}

	const btnCreateNewEvent = document.getElementById("btnCreateNewEvent");
	if (btnCreateNewEvent) {
		btnCreateNewEvent.addEventListener("click", () => {
			if (!canCreateNew && isPublishedLifecycle()) {
				showNotification("You already have an active event. You can create and publish a new event only after your current event has ended.");
				return;
			}
			hostEventCancelled = false;
			clearHostWorkspaceForms();
			activeEventId = null;
			currentLifecycle = "draft";
			rememberEventSchedule(null);
			sessionStorage.removeItem(`active_event_id_${email}`);
			hasEvent = isEndedOverviewActive();
			if (hasEvent) {
				sessionStorage.setItem(`has_event_${email}`, "true");
				if (dashEventTitle && endedOverview && endedOverview.title) {
					dashEventTitle.textContent = endedOverview.title;
				}
			} else {
			sessionStorage.removeItem(`has_event_${email}`);
				if (dashEventTitle) dashEventTitle.textContent = "My Events Dashboard";
			}
			applySectionActionLabels();
			updateLifecycleBanners();
			applyLifecycleStatusBadge();
			renderOverviewState();
			switchTab("manage");
			showNotification(
				hasEvent
					? "Editors cleared for a new event. Overview keeps the ended event for 24 hours."
					: "Start a new event. Save each section to create the new draft."
			);
		});
	}

	// Step 1: Manage Form Handler -> Save and move to Design (Step 2)
	const btnManageNext = document.getElementById("btnManageNext");
	if (btnManageNext) {
		btnManageNext.addEventListener("click", (e) => {
			e.preventDefault();
			advanceManageToDesign();
		});
	}
	if (createEventForm) {
		createEventForm.addEventListener("submit", (e) => {
			e.preventDefault();
			advanceManageToDesign();
		});
	}

	function hostProfileInitials() {
		if (window.JodProfile && typeof window.JodProfile.getInitials === "function") {
			const initials = window.JodProfile.getInitials();
			if (initials) return initials;
		}
		const nameEl = document.getElementById("profileHeaderName");
		const name = (nameEl && nameEl.textContent) || "";
		const parts = name.trim().split(/\s+/).filter(Boolean);
		if (parts.length >= 2) return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
		if (parts.length === 1) return parts[0].substring(0, 2).toUpperCase();
		return "?";
	}

	function renderHostSettingsAvatar() {
		const img = document.getElementById("profileAvatarImg");
		const initialsEl = document.getElementById("profileAvatarInitials");
		const saved = (window.JodProfile && typeof window.JodProfile.getSavedAvatar === "function")
			? window.JodProfile.getSavedAvatar()
			: null;
		if (saved && img) {
			img.onload = () => {
				img.style.display = "block";
				if (initialsEl) initialsEl.style.display = "none";
			};
			img.onerror = () => {
				img.style.display = "none";
				if (initialsEl) {
					initialsEl.style.display = "flex";
					initialsEl.textContent = hostProfileInitials();
				}
			};
			img.src = saved;
			img.alt = "Organizer avatar";
			return;
		}
		if (img) {
			img.removeAttribute("src");
			img.style.display = "none";
		}
		if (initialsEl) {
			initialsEl.style.display = "flex";
			initialsEl.textContent = hostProfileInitials();
		}
	}

	function applyHostAvatarDataUrl(dataUrl) {
		if (window.JodProfile && typeof window.JodProfile.setProfilePicture === "function") {
			window.JodProfile.setProfilePicture(dataUrl);
		} else if (window.JodAuth && typeof window.JodAuth.avatarCacheKey === "function") {
			const key = window.JodAuth.avatarCacheKey();
			if (key) localStorage.setItem(key, dataUrl);
		}
		renderHostSettingsAvatar();
	}

	function bindHostSettingsAvatar() {
		const fileInput = document.getElementById("hostSettingsPhotoInput");
		const uploadBtn = document.getElementById("btnUploadHostAvatar");
		const changeBtn = document.getElementById("btnChangeHostAvatar");
		const deleteBtn = document.getElementById("btnDeleteHostAvatar");
		if (!fileInput || fileInput.dataset.bound === "1") return;
		fileInput.dataset.bound = "1";

		const openPicker = () => fileInput.click();
		if (uploadBtn) uploadBtn.addEventListener("click", openPicker);
		if (changeBtn) changeBtn.addEventListener("click", openPicker);

		fileInput.addEventListener("change", (e) => {
			const file = e.target.files && e.target.files[0];
			e.target.value = "";
			if (!file) return;
			if (!String(file.type || "").startsWith("image/")) {
				showNotification("Please choose a JPG, PNG, or WEBP image.");
				return;
			}
			const profileLimit = imageFileLimit("profile");
			const profileSizeMsg = imageFileSizeMessage(file.size, profileLimit);
			if (profileSizeMsg) {
				showNotification(profileSizeMsg);
				return;
			}
			if (window.JodCropModal && typeof window.JodCropModal.open === "function") {
				window.JodCropModal.open(file, () => {
					renderHostSettingsAvatar();
					showNotification("\u2713 Profile photo updated.");
				});
				return;
			}
			const reader = new FileReader();
			reader.onload = (ev) => {
				applyHostAvatarDataUrl(ev.target.result);
				showNotification("\u2713 Profile photo updated.");
			};
			reader.readAsDataURL(file);
		});

		if (deleteBtn) {
			deleteBtn.addEventListener("click", () => {
				if (window.JodProfile && typeof window.JodProfile.removeProfilePicture === "function") {
					window.JodProfile.removeProfilePicture();
				} else if (window.JodAuth && typeof window.JodAuth.avatarCacheKey === "function") {
					const key = window.JodAuth.avatarCacheKey();
					if (key) localStorage.removeItem(key);
				}
				renderHostSettingsAvatar();
				showNotification("Profile photo removed.");
			});
		}
	}

	bindHostSettingsAvatar();
	renderHostSettingsAvatar();

	// Load Profile & Bank Details for Settings Tab (status-aware: only lock when VERIFIED)
	function renderAgreementRecordCard(container, record) {
		if (!container) return;
		let card = document.getElementById("settingsAgreementRecord");
		if (!record || !record.accepted) {
			if (card) card.remove();
			return;
		}
		if (!card) {
			card = document.createElement("div");
			card.id = "settingsAgreementRecord";
			card.className = "dash-card";
			card.style.cssText = "padding:1rem 1.25rem; margin-bottom:1.5rem; display:flex; align-items:center; justify-content:space-between; gap:1rem; flex-wrap:wrap;";
			const banner = document.getElementById("settingsVerificationBanner");
			if (banner && banner.parentNode === container) {
				container.insertBefore(card, banner.nextSibling);
			} else {
				container.insertBefore(card, container.firstChild ? container.firstChild.nextSibling : null);
			}
		}
		const when = (record.approved_at_utc || record.accepted_at_utc) ? new Date(record.approved_at_utc || record.accepted_at_utc) : null;
		const whenText = when && !isNaN(when.getTime())
			? when.toLocaleString("en-IN", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" })
			: "";
		const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
		card.innerHTML = `
			<div>
				<div style="font-weight:800; font-size:0.98rem; margin-bottom:0.15rem;">Host &amp; Ticketing Agreement ${record.approved ? "approved" : "accepted"}</div>
				<div style="font-size:0.86rem; line-height:1.5; opacity:0.85;">Version ${esc(record.agreement_version)}${whenText ? " &middot; " + esc(whenText) : ""}${record.acceptance_reference ? " &middot; Ref " + esc(record.acceptance_reference) : ""}</div>
			</div>
			<button type="button" id="btnDownloadAgreementRecord" style="background:#1e40af; color:#fff; padding:0.5rem 1.05rem; border:none; border-radius:8px; font-weight:700; font-size:0.85rem; cursor:pointer; white-space:nowrap;">Download acceptance record</button>
		`;
		const btn = document.getElementById("btnDownloadAgreementRecord");
		if (btn) btn.addEventListener("click", () => downloadAgreementRecordPdf(btn));
	}

	async function downloadAgreementRecordPdf(btn) {
		const label = btn ? btn.textContent : "";
		if (btn) { btn.disabled = true; btn.textContent = "Preparing PDF..."; }
		try {
			const res = await fetch(`${API_BASE}/agreement-record/pdf`, { headers: getAuthHeaders(), credentials: "include" });
			if (!res.ok) {
				let detail = "Could not download the acceptance record.";
				try { const body = await res.json(); if (body && typeof body.detail === "string") detail = body.detail; } catch (_) {}
				alert(detail);
				return;
			}
			const blob = await res.blob();
			const disposition = res.headers.get("Content-Disposition") || "";
			const match = disposition.match(/filename="([^"]+)"/);
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = match ? match[1] : "JOD-Host-Agreement-Acceptance.pdf";
			document.body.appendChild(a);
			a.click();
			a.remove();
			setTimeout(() => URL.revokeObjectURL(url), 2000);
		} catch (_) {
			alert("Could not reach the server. Try again.");
		} finally {
			if (btn) { btn.disabled = false; btn.textContent = label; }
		}
	}

	async function loadProfileAndBankDetails() {
		const profEmail = document.getElementById("profEmail");
		if (profEmail) profEmail.value = email;
		renderHostSettingsAvatar();

		// Use current verification info if available; otherwise fetch account-setup
		let vs = "NOT_SUBMITTED";
		let rejection = null;
		if (currentVerificationInfo && currentVerificationInfo.verification_status) {
			vs = currentVerificationInfo.verification_status;
			rejection = currentVerificationInfo.rejection_reason;
		}

		// Inject status banner + CTA into settings tab (hidden until Admin Portal KYC)
		const sectionSettings = document.getElementById("sectionSettings");
		if (sectionSettings && VERIFICATION_UI_ENABLED) {
			let existingBanner = document.getElementById("settingsVerificationBanner");
			if (!existingBanner) {
				existingBanner = document.createElement("div");
				existingBanner.id = "settingsVerificationBanner";
				sectionSettings.insertBefore(existingBanner, sectionSettings.firstChild.nextSibling);
			}
			let bannerBg = "#f8fafc", bannerBorder = "#e2e8f0", bannerColor = "#475569", bannerTitle = "Verification Status", bannerIcon = "\u25cb", bannerSub = "", ctaLabel = null, ctaAction = null;

			if (vs === "VERIFIED") {
				bannerBg = "#f0fdf4"; bannerBorder = "#bbf7d0"; bannerColor = "#166534";
				bannerIcon = "\u2713"; bannerTitle = "Organizer Verified";
				bannerSub = "Your verification has been approved. Bank details are locked for payout security.";
			} else if (vs === "PENDING") {
				bannerBg = "#fffbeb"; bannerBorder = "#fde68a"; bannerColor = "#92400e";
				bannerIcon = "\u25f7"; bannerTitle = "Verification Under Review";
				bannerSub = "Your KYC documents have been submitted and are under review. You can publish events after approval.";
			} else if (vs === "REJECTED") {
				bannerBg = "#fef2f2"; bannerBorder = "#fecaca"; bannerColor = "#991b1b";
				bannerIcon = "\u2717"; bannerTitle = "Verification Rejected";
				bannerSub = rejection ? `Reason: ${rejection}. Please update your details and resubmit.` : "Your verification was rejected. Please update your details and resubmit.";
				ctaLabel = "Update & Resubmit Verification";
				ctaAction = () => window.openOrganizerVerificationPanel && window.openOrganizerVerificationPanel();
			} else {
				bannerBg = "#eff6ff"; bannerBorder = "#bfdbfe"; bannerColor = "#1e40af";
				bannerIcon = "!"; bannerTitle = "KYC Required to Publish Events";
				bannerSub = "Complete your organizer verification (bank details, PAN card, and cancelled cheque) to enable publishing and payouts.";
				ctaLabel = "Complete Verification";
				ctaAction = () => window.openOrganizerVerificationPanel && window.openOrganizerVerificationPanel();
			}

			existingBanner.style.cssText = `background:${bannerBg}; border:1.5px solid ${bannerBorder}; color:${bannerColor}; padding:1rem 1.25rem; border-radius:12px; margin-bottom:1.5rem; display:flex; align-items:flex-start; justify-content:space-between; gap:1rem;`;
			existingBanner.innerHTML = `
				<div style="display:flex; gap:0.85rem; align-items:flex-start;">
					<div style="width:36px; height:36px; border-radius:10px; background:rgba(255,255,255,0.65); border:1.5px solid ${bannerBorder}; display:flex; align-items:center; justify-content:center; font-weight:800; font-size:1rem; flex-shrink:0;">${bannerIcon}</div>
					<div>
						<div style="font-weight:800; font-size:0.98rem; margin-bottom:0.15rem;">${bannerTitle}</div>
						<div style="font-size:0.86rem; line-height:1.5; font-weight:500; opacity:0.95;">${bannerSub}</div>
					</div>
				</div>
				${ctaLabel ? `<button id="settingsVerificationBannerCta" type="button" style="background:${bannerColor}; color:#fff; padding:0.5rem 1.05rem; border:none; border-radius:8px; font-weight:700; font-size:0.85rem; cursor:pointer; white-space:nowrap;">${ctaLabel}</button>` : ''}
			`;
			const ctaBtn = document.getElementById("settingsVerificationBannerCta");
			if (ctaBtn && ctaAction) ctaBtn.addEventListener("click", ctaAction);
		} else if (sectionSettings) {
			const existingBanner = document.getElementById("settingsVerificationBanner");
			if (existingBanner) existingBanner.remove();
		}

		try {
			const res = await fetch(`${API_BASE}/account-setup?email=${encodeURIComponent(email)}`, {
				headers: getAuthHeaders()
			});
			if (res.ok) {
				const data = await res.json();
				renderAgreementRecordCard(sectionSettings, data.agreement_record);
				if (data.account) {
					const acc = data.account;
					const profFirstName = document.getElementById("profFirstName");
					const profLastName = document.getElementById("profLastName");
					const profMobile = document.getElementById("profMobile");
					const profGstin = document.getElementById("profGstin");
					const profPan = document.getElementById("profPan");
					const profAddress = document.getElementById("profAddress");
					const profileHeaderName = document.getElementById("profileHeaderName");

					if (acc.contact_full_name) {
						const parts = acc.contact_full_name.split(' ');
						if (profFirstName) profFirstName.value = parts[0] || "";
						if (profLastName) profLastName.value = parts.slice(1).join(' ') || "";
						if (profileHeaderName) profileHeaderName.textContent = acc.contact_full_name;
					}
					renderHostSettingsAvatar();
					if (acc.contact_mobile && profMobile) profMobile.value = acc.contact_mobile;
					if (acc.gstin_number && profGstin) profGstin.value = acc.gstin_number;
					if (acc.pan_number && profPan) profPan.value = acc.pan_number;
					if (acc.org_address && profAddress) profAddress.value = acc.org_address;

					// Bank Details stay locked for payout security \u2014 changes go through support.
					const profBankBeneficiary = document.getElementById("profBankBeneficiary");
					const profBankName = document.getElementById("profBankName");
					const profBankAccountType = document.getElementById("profBankAccountType");
					const profBankAccountNumber = document.getElementById("profBankAccountNumber");
					const profBankIfsc = document.getElementById("profBankIfsc");

					[profBankBeneficiary, profBankName, profBankAccountType, profBankAccountNumber, profBankIfsc].forEach(inp => {
						if (!inp) return;
							inp.setAttribute("readonly", "readonly");
							inp.setAttribute("disabled", "disabled");
						inp.setAttribute("tabindex", "-1");
							inp.style.backgroundColor = "#f1f5f9";
							inp.style.cursor = "not-allowed";
							inp.style.color = "#334155";
							inp.style.fontWeight = "700";
					});

					if (acc.beneficiary_name && profBankBeneficiary) profBankBeneficiary.value = acc.beneficiary_name;
					if (acc.bank_name && profBankName) profBankName.value = acc.bank_name;
					if (acc.account_type && profBankAccountType) profBankAccountType.value = acc.account_type.toUpperCase();
					if (acc.account_number && profBankAccountNumber) {
						const rawAcc = String(acc.account_number);
						profBankAccountNumber.value = rawAcc.length > 4
							? `\u2022\u2022\u2022\u2022 \u2022\u2022\u2022\u2022 ${rawAcc.slice(-4)}`
							: rawAcc;
					}
					if (acc.bank_ifsc && profBankIfsc) profBankIfsc.value = acc.bank_ifsc;

					// Documents Links
					const profPanDocLink = document.getElementById("profPanDocLink");
					const profChequeDocLink = document.getElementById("profChequeDocLink");
					if (acc.pan_card_url && profPanDocLink) bindPrivateDocumentLink(profPanDocLink, acc.pan_card_url);
					if (acc.cancelled_cheque_url && profChequeDocLink) bindPrivateDocumentLink(profChequeDocLink, acc.cancelled_cheque_url);
				}
			}
		} catch (e) {
			console.log("Could not load account details for settings.");
		}
	}

	const profileForm = document.getElementById("profileForm");
	if (profileForm) {
		profileForm.addEventListener("submit", (e) => {
			e.preventDefault();
			showNotification("\u2713 Profile details updated successfully. Bank payout information remains locked for security.");
		});
	}

	async function openCancellationRequest() {
		switchTab("support");
		if (!window.JodHostSupport) return;
		window.JodHostSupport.openCategory("event_cancellation");
		const gate = await window.JodHostSupport.refreshCancelState();
		const state = gate && gate.state;
		if (state === "pending") {
			showNotification(`Your cancellation request ${gate.ticket_code || ""} is waiting for admin approval.`);
		} else if (state === "approved") {
			showNotification("An admin approved your cancellation. Use \u201cCancel event now\u201d to finish.");
		} else {
			showNotification("Send an Event cancellation request to the admin. You can cancel once it is approved.");
			const msg = document.getElementById("hostSupportMessage");
			if (msg) setTimeout(() => msg.focus(), 60);
		}
	}

	// Only reachable from Help & Support after an admin approves; the server enforces the same rule.
	async function runApprovedEventCancel() {
		if (activeEventId && (isPublishedLifecycle() || currentLifecycle === "ended") && window.JodHostSupport) {
			const gate = await window.JodHostSupport.refreshCancelState();
			if (!gate || gate.state !== "approved") {
				openCancellationRequest();
				return;
			}
		}
			const cancelOtpOpts = {
				badge: "Verify to Cancel",
				title: "Confirm event cancellation",
				purpose: "cancel this event and remove it from Home, Category, and Event Details",
				verifyLabel: "Verify & Cancel Event",
				headerBg: "linear-gradient(135deg, #dc2626 0%, #991b1b 100%)",
				verifyBg: "linear-gradient(135deg, #dc2626 0%, #991b1b 100%)",
				otpIntent: "cancel_event"
			};
			const introOk = await showHostActionIntroModal({
				badge: "Cancel event",
				title: "Cancel this event?",
				headerBg: "linear-gradient(135deg, #dc2626 0%, #991b1b 100%)",
				confirmBg: "linear-gradient(135deg, #dc2626 0%, #991b1b 100%)",
				confirmLabel: "Send OTP to email",
				bodyHtml: `
					<p style="margin:0 0 0.75rem;">Cancelling removes this event from Home, Category, and Event Details. Tickets already issued will show as cancelled.</p>
					<ul style="margin:0;padding-left:1.15rem;">
						<li>A 6-digit OTP will be sent to your registered organizer email.</li>
						<li>Enter that code to confirm you want to cancel.</li>
						<li>This cannot be undone from the host dashboard.</li>
					</ul>`
			});
			if (!introOk) return;
			const confirmed = await showPublishAuthOtpModal(cancelOtpOpts);
			if (!confirmed) return;
			try {
				const qs = new URLSearchParams({ email });
				if (activeEventId) qs.set("event_id", String(activeEventId));
				const res = await fetch(`${HOST_EVENTS_API_BASE}/clear?${qs.toString()}`, {
					method: "DELETE",
					headers: getAuthHeaders()
				});
				const data = await res.json().catch(() => ({}));
				if (!res.ok) {
					if (isPublishAuthError(apiErrorMessage(data, ""))) {
						const authed = await showPublishAuthOtpModal(cancelOtpOpts);
						if (!authed) return;
						const retry = await fetch(`${HOST_EVENTS_API_BASE}/clear?${qs.toString()}`, {
							method: "DELETE",
							headers: getAuthHeaders()
						});
						const retryData = await retry.json().catch(() => ({}));
						if (!retry.ok) throw new Error(apiErrorMessage(retryData, "Could not cancel event."));
					} else {
						throw new Error(apiErrorMessage(data, "Could not cancel event."));
					}
				}
					sessionStorage.removeItem(`has_event_${email}`);
				sessionStorage.removeItem(`active_event_id_${email}`);
				hostEventCancelled = true;
					hasEvent = false;
					activeEventId = null;
				currentLifecycle = "draft";
				canPublishNew = true;
				canCreateNew = true;
				if (autoSaveTimer) clearTimeout(autoSaveTimer);
				if (designSaveTimer) clearTimeout(designSaveTimer);
				clearHostWorkspaceForms();
				paintEmptyHostDashboard();
				if (window.JodHostSupport) window.JodHostSupport.load();
				try { window.dispatchEvent(new Event("jod:inbox-refresh")); } catch (_) {}
				showNotification("Event cancelled. It is no longer listed on Home, Category, or Event Details.");
					switchTab("overview");
				} catch (err) {
				console.warn("Could not cancel event:", err);
				showNotification((err && err.message) || "Could not cancel event. Please try again.");
			}
	}
	window.__jodRunApprovedEventCancel = runApprovedEventCancel;

	const btnClearEventData = document.getElementById("btnClearEventData");
	if (btnClearEventData) {
		btnClearEventData.addEventListener("click", (e) => {
			e.preventDefault();
			openCancellationRequest();
		});
	}

	// \u2500\u2500 DESIGN & MEDIA ASSETS HANDLERS \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500

	// Hero Banner Upload
	const bannerDropzone = document.getElementById("bannerDropzone");
	const bannerFileInput = document.getElementById("bannerFileInput");
	const bannerDropzoneContent = document.getElementById("bannerDropzoneContent");
	const bannerPreviewBox = document.getElementById("bannerPreviewBox");
	const bannerPreviewImg = document.getElementById("bannerPreviewImg");
	const btnClearBanner = document.getElementById("btnClearBanner");

	function bindImageDropzone(dropzone, fileInput, skipIds) {
		if (!dropzone || !fileInput) return;
		const skip = skipIds || [];
		dropzone.addEventListener("dragover", (event) => {
			event.preventDefault();
			dropzone.style.borderColor = "#2563eb";
		});
		dropzone.addEventListener("dragleave", () => {
			dropzone.style.borderColor = "";
		});
		dropzone.addEventListener("drop", (event) => {
			event.preventDefault();
			dropzone.style.borderColor = "";
			const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
			if (!file) return;
			try {
				const dt = new DataTransfer();
				dt.items.add(file);
				fileInput.files = dt.files;
			} catch (_) {
				return;
			}
			fileInput.dispatchEvent(new Event("change", { bubbles: true }));
		});
		dropzone.addEventListener("click", (e) => {
			if (skip.includes(e.target && e.target.id)) return;
			fileInput.click();
		});
	}

	function showLocalThenRemotePreview(imgEl, file, remoteUrl) {
		if (!imgEl) return resolveUploadUrl(remoteUrl);
		let localUrl = "";
		if (file) {
			try {
				localUrl = URL.createObjectURL(file);
				imgEl.src = localUrl;
			} catch (_) {}
		}
		const resolved = resolveUploadUrl(remoteUrl);
		if (resolved) {
			imgEl.onload = function onPreviewLoad() {
				imgEl.onload = null;
				if (localUrl) {
					try { URL.revokeObjectURL(localUrl); } catch (_) {}
				}
			};
			imgEl.src = resolved;
		}
		return resolved;
	}

	if (bannerDropzone && bannerFileInput) {
		bindImageDropzone(bannerDropzone, bannerFileInput, ["btnClearBanner"]);
		bannerFileInput.addEventListener("change", async (e) => {
			const file = e.target.files && e.target.files[0];
			if (!file) return;
			const host = document.getElementById("bannerUploadHost");
			setInlineUploadError(host, "");
			try {
				bannerDropzoneContent.style.opacity = "0.6";
				if (bannerPreviewImg && file) {
					bannerPreviewImg.src = URL.createObjectURL(file);
					bannerDropzoneContent.style.display = "none";
					bannerPreviewBox.style.display = "block";
				}
				const url = await uploadDesignAsset(file, "banner");
				bannerImageUrl = url;
				showLocalThenRemotePreview(bannerPreviewImg, null, url);
				bannerDropzoneContent.style.display = "none";
				bannerPreviewBox.style.display = "block";
				updateEventPagePreview({
					event_id: activeEventId,
					banner_image: detailsBannerImageUrl || url
				});
				triggerLiveAutoSave();
			} catch (err) {
				setInlineUploadError(host, formatDesignUploadError(err));
			} finally {
				bannerDropzoneContent.style.opacity = "1";
				bannerFileInput.value = "";
			}
		});

		if (btnClearBanner) {
			btnClearBanner.addEventListener("click", (e) => {
				e.stopPropagation();
				bannerFileInput.value = "";
				bannerImageUrl = null;
				bannerDropzoneContent.style.display = "flex";
				bannerPreviewBox.style.display = "none";
				triggerLiveAutoSave();
			});
		}
	}

	// Event Details Hero Banner Upload (same size / file limits as home banner)
	const detailsBannerDropzone = document.getElementById("detailsBannerDropzone");
	const detailsBannerFileInput = document.getElementById("detailsBannerFileInput");
	const detailsBannerDropzoneContent = document.getElementById("detailsBannerDropzoneContent");
	const detailsBannerPreviewBox = document.getElementById("detailsBannerPreviewBox");
	const detailsBannerPreviewImg = document.getElementById("detailsBannerPreviewImg");
	const btnClearDetailsBanner = document.getElementById("btnClearDetailsBanner");

	if (detailsBannerDropzone && detailsBannerFileInput) {
		bindImageDropzone(detailsBannerDropzone, detailsBannerFileInput, ["btnClearDetailsBanner"]);
		detailsBannerFileInput.addEventListener("change", async (e) => {
			const file = e.target.files && e.target.files[0];
			if (!file) return;
			const host = document.getElementById("detailsBannerUploadHost");
			setInlineUploadError(host, "");
			try {
				detailsBannerDropzoneContent.style.opacity = "0.6";
				if (detailsBannerPreviewImg && file) {
					detailsBannerPreviewImg.src = URL.createObjectURL(file);
					detailsBannerDropzoneContent.style.display = "none";
					detailsBannerPreviewBox.style.display = "block";
				}
				const url = await uploadDesignAsset(file, "details_banner");
				detailsBannerImageUrl = url;
				showLocalThenRemotePreview(detailsBannerPreviewImg, null, url);
				detailsBannerDropzoneContent.style.display = "none";
				detailsBannerPreviewBox.style.display = "block";
				updateEventPagePreview({
					event_id: activeEventId,
					banner_image: url,
					details_banner_image: url
				});
				triggerLiveAutoSave();
			} catch (err) {
				setInlineUploadError(host, formatDesignUploadError(err));
			} finally {
				detailsBannerDropzoneContent.style.opacity = "1";
				detailsBannerFileInput.value = "";
			}
		});

		if (btnClearDetailsBanner) {
			btnClearDetailsBanner.addEventListener("click", (e) => {
				e.stopPropagation();
				detailsBannerFileInput.value = "";
				detailsBannerImageUrl = null;
				detailsBannerDropzoneContent.style.display = "flex";
				detailsBannerPreviewBox.style.display = "none";
				updateEventPagePreview({
					event_id: activeEventId,
					banner_image: bannerImageUrl || undefined,
					details_banner_image: ""
				});
				triggerLiveAutoSave();
			});
		}
	}

	function readImageDimensions(file) {
		return new Promise((resolve) => {
			const url = URL.createObjectURL(file);
			const img = new Image();
			img.onload = () => {
				URL.revokeObjectURL(url);
				resolve({ width: img.naturalWidth || img.width, height: img.naturalHeight || img.height });
			};
			img.onerror = () => {
				URL.revokeObjectURL(url);
				resolve(null);
			};
			img.src = url;
		});
	}

	// Card Image Upload (Home / Category / Ticket thumbnail)
	const cardImageDropzone = document.getElementById("cardImageDropzone");
	const cardImageFileInput = document.getElementById("cardImageFileInput");
	const cardImageDropzoneContent = document.getElementById("cardImageDropzoneContent");
	const cardImagePreviewBox = document.getElementById("cardImagePreviewBox");
	const cardImagePreviewImg = document.getElementById("cardImagePreviewImg");
	const btnClearCardImage = document.getElementById("btnClearCardImage");

	if (cardImageDropzone && cardImageFileInput) {
		bindImageDropzone(cardImageDropzone, cardImageFileInput, ["btnClearCardImage"]);
		cardImageFileInput.addEventListener("change", async (e) => {
			const file = e.target.files && e.target.files[0];
			if (!file) return;
			const host = document.getElementById("cardImageUploadHost");
			setInlineUploadError(host, "");
			const dims = await readImageDimensions(file);
			if (dims && (dims.width < 300 || dims.height < 150)) {
				setInlineUploadError(host, `Card image is ${dims.width} \u00d7 ${dims.height}px. Minimum size is 300 \u00d7 150 px.`);
				cardImageFileInput.value = "";
				return;
			}
			try {
				cardImageDropzoneContent.style.opacity = "0.6";
				if (cardImagePreviewImg && file) {
					cardImagePreviewImg.src = URL.createObjectURL(file);
					cardImageDropzoneContent.style.display = "none";
					cardImagePreviewBox.style.display = "block";
				}
				const url = await uploadDesignAsset(file, "card_image");
				cardImageUrl = url;
				showLocalThenRemotePreview(cardImagePreviewImg, null, url);
				cardImageDropzoneContent.style.display = "none";
				cardImagePreviewBox.style.display = "block";
				triggerLiveAutoSave();
			} catch (err) {
				setInlineUploadError(host, formatDesignUploadError(err));
			} finally {
				cardImageDropzoneContent.style.opacity = "1";
				cardImageFileInput.value = "";
			}
		});
	}

	if (btnClearCardImage) {
		btnClearCardImage.addEventListener("click", (e) => {
			e.stopPropagation();
			cardImageUrl = null;
			if (cardImagePreviewImg) cardImagePreviewImg.src = "";
			if (cardImagePreviewBox) cardImagePreviewBox.style.display = "none";
			if (cardImageDropzoneContent) cardImageDropzoneContent.style.display = "flex";
			setInlineUploadError(document.getElementById("cardImageUploadHost"), "");
			triggerLiveAutoSave();
		});
	}

	// Dynamic Sponsor Row Adder
	const sponsorsRows = document.getElementById("sponsorsRows");
	const btnAddSponsor = document.getElementById("btnAddSponsor");

	function createSponsorRowHtml(name = "", tier = "Title Sponsor", logoUrl = "") {
		const div = document.createElement("div");
		div.className = "setup-grid-3 sponsor-row";
		if (logoUrl) div.dataset.logoUrl = logoUrl;
		const safeName = String(name).replace(/"/g, "&quot;");
		div.innerHTML = `
			<div class="setup-form-group">
				<label>Sponsor Name</label>
				<input type="text" class="setup-input sponsor-name-input" placeholder="e.g. Red Bull" value="${safeName}" />
			</div>
			<div class="setup-form-group">
				<label>Sponsor Category / Tier</label>
				<select class="setup-select sponsor-tier-select">
					<option value="Title Sponsor" ${tier === 'Title Sponsor' ? 'selected' : ''}>Title Sponsor</option>
					<option value="Powered By" ${tier === 'Powered By' ? 'selected' : ''}>Powered By</option>
					<option value="Associate Sponsor" ${tier === 'Associate Sponsor' ? 'selected' : ''}>Associate Sponsor</option>
					<option value="Media Partner" ${tier === 'Media Partner' ? 'selected' : ''}>Media Partner</option>
				</select>
			</div>
			<div class="setup-form-group">
				<label>Sponsor Logo</label>
				<div class="sponsor-logo-wrap" style="display:flex; flex-direction:column; gap:0.45rem;">
					<div style="display:flex; gap:0.5rem;">
						<input type="file" class="sponsor-file-input" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" style="display:none;" />
						<button type="button" class="btn-upload-sponsor-logo" style="background:#fff; border:1.5px solid #cbd5e1; color:#2563eb; font-weight:700; border-radius:8px; padding:0 0.8rem; flex:1; height:44px; font-size:0.85rem; cursor:pointer;">${logoUrl ? "Replace Logo" : "Upload Logo"}</button>
						<button type="button" class="btn-remove-sponsor" title="Remove Sponsor" style="background:#fef2f2; border:1px solid #fecaca; color:#dc2626; border-radius:8px; padding:0 0.8rem; cursor:pointer; font-weight:700; height:44px;">&times;</button>
					</div>
					<span style="font-size:0.74rem; color:#64748b;">JPG, JPEG, PNG, WEBP \u00b7 recommended 50\u2013200 KB, maximum 1 MB</span>
					${logoUrl ? `<img class="sponsor-preview-img" src="${resolveUploadUrl(logoUrl)}" alt="Sponsor logo" style="display:block; width:100%; max-width:180px; height:72px; object-fit:contain; border-radius:8px; border:1px solid #e2e8f0; background:#fff; padding:6px;" />` : ""}
				</div>
			</div>
		`;

		const removeBtn = div.querySelector(".btn-remove-sponsor");
		removeBtn.addEventListener("click", () => {
			if (sponsorsRows.children.length > 1) div.remove();
			else {
				div.querySelector(".sponsor-name-input").value = "";
				delete div.dataset.logoUrl;
				const prev = div.querySelector(".sponsor-preview-img");
				if (prev) prev.remove();
				div.querySelector(".btn-upload-sponsor-logo").textContent = "Upload Logo";
			}
			triggerLiveAutoSave();
		});

		const uploadBtn = div.querySelector(".btn-upload-sponsor-logo");
		const fileInput = div.querySelector(".sponsor-file-input");
		uploadBtn.addEventListener("click", () => fileInput.click());
		fileInput.addEventListener("change", async (e) => {
			const file = e.target.files && e.target.files[0];
			if (!file) return;
			const errorHost = div.querySelector(".sponsor-logo-wrap");
			setInlineUploadError(errorHost, "");
			try {
				uploadBtn.textContent = "Uploading\u2026";
				uploadBtn.disabled = true;
				const url = await uploadDesignAsset(file, "sponsor_logo");
				div.dataset.logoUrl = url;
				let prev = div.querySelector(".sponsor-preview-img");
				if (!prev) {
					prev = document.createElement("img");
					prev.className = "sponsor-preview-img";
					prev.alt = "Sponsor logo";
					prev.style.cssText = "display:block; width:100%; max-width:180px; height:72px; object-fit:contain; border-radius:8px; border:1px solid #e2e8f0; background:#fff; padding:6px;";
					div.querySelector(".sponsor-logo-wrap").appendChild(prev);
				}
				prev.src = resolveUploadUrl(url);
				uploadBtn.textContent = "Replace Logo";
				triggerLiveAutoSave();
			} catch (err) {
				setInlineUploadError(errorHost, formatDesignUploadError(err));
				uploadBtn.textContent = logoUrl ? "Replace Logo" : "Upload Logo";
			} finally {
				uploadBtn.disabled = false;
				fileInput.value = "";
			}
		});

		div.querySelector(".sponsor-name-input").addEventListener("input", triggerLiveAutoSave);
		div.querySelector(".sponsor-tier-select").addEventListener("change", triggerLiveAutoSave);
		return div;
	}

	if (btnAddSponsor && sponsorsRows) {
		btnAddSponsor.addEventListener("click", () => {
			sponsorsRows.appendChild(createSponsorRowHtml());
		});
		if (!sponsorsRows.children.length) {
			sponsorsRows.appendChild(createSponsorRowHtml());
		}
	}

	// Dynamic Artist Row Adder
	const artistsRows = document.getElementById("artistsRows");
	const btnAddArtist = document.getElementById("btnAddArtist");

	function createArtistRowHtml(name = "", role = "", photoUrl = "") {
		const div = document.createElement("div");
		div.className = "setup-grid-3 artist-row";
		if (photoUrl) div.dataset.photoUrl = photoUrl;
		const safeName = String(name).replace(/"/g, "&quot;");
		const safeRole = String(role).replace(/"/g, "&quot;");
		div.innerHTML = `
			<div class="setup-form-group">
				<label>Artist / Speaker Name</label>
				<input type="text" class="setup-input artist-name-input" placeholder="e.g. Artist / Speaker Name" value="${safeName}" />
			</div>
			<div class="setup-form-group">
				<label>Role / Category</label>
				<input type="text" class="setup-input artist-role-input" placeholder="e.g. Headliner / Keynote Speaker" value="${safeRole}" />
			</div>
			<div class="setup-form-group">
				<label>Photo / Headshot</label>
				<div class="artist-photo-wrap" style="display:flex; flex-direction:column; gap:0.45rem;">
					<div style="display:flex; gap:0.5rem;">
						<input type="file" class="artist-file-input" accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp" style="display:none;" />
						<button type="button" class="btn-upload-artist-photo" style="background:#fff; border:1.5px solid #cbd5e1; color:#2563eb; font-weight:700; border-radius:8px; padding:0 0.8rem; flex:1; height:44px; font-size:0.85rem; cursor:pointer;">${photoUrl ? "Replace Photo" : "Upload Photo"}</button>
						<button type="button" class="btn-remove-artist" title="Remove Artist" style="background:#fef2f2; border:1px solid #fecaca; color:#dc2626; border-radius:8px; padding:0 0.8rem; cursor:pointer; font-weight:700; height:44px;">&times;</button>
					</div>
					<span style="font-size:0.74rem; color:#64748b;">JPG, JPEG, PNG, WEBP \u00b7 recommended 200\u2013500 KB, maximum 2 MB</span>
					${photoUrl ? `<img class="artist-preview-img" src="${resolveUploadUrl(photoUrl)}" alt="Artist photo" style="display:block; width:72px; height:72px; object-fit:cover; border-radius:50%; border:1px solid #e2e8f0; background:#f8fafc;" />` : ""}
				</div>
			</div>
		`;

		const removeBtn = div.querySelector(".btn-remove-artist");
		removeBtn.addEventListener("click", () => {
			if (artistsRows.children.length > 1) div.remove();
			else {
				div.querySelector(".artist-name-input").value = "";
				div.querySelector(".artist-role-input").value = "";
				delete div.dataset.photoUrl;
				const prev = div.querySelector(".artist-preview-img");
				if (prev) prev.remove();
				div.querySelector(".btn-upload-artist-photo").textContent = "Upload Photo";
			}
			triggerLiveAutoSave();
		});

		const uploadBtn = div.querySelector(".btn-upload-artist-photo");
		const fileInput = div.querySelector(".artist-file-input");
		uploadBtn.addEventListener("click", () => fileInput.click());
		fileInput.addEventListener("change", async (e) => {
			const file = e.target.files && e.target.files[0];
			if (!file) return;
			const errorHost = div.querySelector(".artist-photo-wrap");
			setInlineUploadError(errorHost, "");
			try {
				uploadBtn.textContent = "Uploading\u2026";
				uploadBtn.disabled = true;
				const url = await uploadDesignAsset(file, "artist_photo");
				div.dataset.photoUrl = url;
				let prev = div.querySelector(".artist-preview-img");
				if (!prev) {
					prev = document.createElement("img");
					prev.className = "artist-preview-img";
					prev.alt = "Artist photo";
					prev.style.cssText = "display:block; width:72px; height:72px; object-fit:cover; border-radius:50%; border:1px solid #e2e8f0; background:#f8fafc;";
					div.querySelector(".artist-photo-wrap").appendChild(prev);
				}
				prev.src = resolveUploadUrl(url);
				uploadBtn.textContent = "Replace Photo";
				triggerLiveAutoSave();
			} catch (err) {
				setInlineUploadError(errorHost, formatDesignUploadError(err));
				uploadBtn.textContent = photoUrl ? "Replace Photo" : "Upload Photo";
			} finally {
				uploadBtn.disabled = false;
				fileInput.value = "";
			}
		});

		div.querySelector(".artist-name-input").addEventListener("input", triggerLiveAutoSave);
		div.querySelector(".artist-role-input").addEventListener("input", triggerLiveAutoSave);
		return div;
	}

	if (btnAddArtist && artistsRows) {
		btnAddArtist.addEventListener("click", () => {
			artistsRows.appendChild(createArtistRowHtml());
		});
		if (!artistsRows.children.length) {
			artistsRows.appendChild(createArtistRowHtml());
		}
	}

	const eventCategorySelect = document.getElementById("eventCategorySelect");
	const eventCategoryCustom = document.getElementById("eventCategoryCustom");
	if (eventCategorySelect) {
		eventCategorySelect.addEventListener("change", () => {
			syncEventCategoryCustomVisibility(true);
			if (eventCategorySelect.value !== EVENT_CATEGORY_OTHERS) triggerLiveAutoSave();
		});
	}
	if (eventCategoryCustom) {
		eventCategoryCustom.addEventListener("input", triggerLiveAutoSave);
		eventCategoryCustom.addEventListener("change", triggerLiveAutoSave);
	}

	const performersTitleSelect = document.getElementById("performersTitleSelect");
	const performersTitleCustom = document.getElementById("performersTitleCustom");
	if (performersTitleSelect) {
		performersTitleSelect.addEventListener("change", () => {
			syncPerformersTitleCustomVisibility();
			if (performersTitleSelect.value !== "__other__") triggerLiveAutoSave();
		});
	}
	if (performersTitleCustom) {
		performersTitleCustom.addEventListener("input", triggerLiveAutoSave);
		performersTitleCustom.addEventListener("change", triggerLiveAutoSave);
	}

	// Dynamic Event Gallery Photos
	const galleryDropzone = document.getElementById("galleryDropzone");
	const galleryFileInput = document.getElementById("galleryFileInput");
	const galleryThumbnailsGrid = document.getElementById("galleryThumbnailsGrid");

	if (galleryDropzone && galleryFileInput && galleryThumbnailsGrid) {
		const maxGalleryPhotos = 6;

		const galleryHintClass = 'gallery-empty-hint';

		const renderGalleryHint = () => {
			if (!galleryThumbnailsGrid.querySelector('.gallery-thumb-item')) {
				galleryThumbnailsGrid.innerHTML = `<div class="${galleryHintClass}" style="grid-column: 1 / -1; color: #64748b; font-size: 0.92rem; padding: 1rem; border: 1px dashed #cbd5e1; border-radius: 12px; text-align: center;">No gallery photos uploaded yet. Click or drag files to add up to 6 images.</div>`;
			}
		};

		const clearGalleryHint = () => {
			const hint = galleryThumbnailsGrid.querySelector(`.${galleryHintClass}`);
			if (hint) galleryThumbnailsGrid.removeChild(hint);
		};

		const addThumbnail = (src) => {
			clearGalleryHint();
			const thumbDiv = document.createElement('div');
			thumbDiv.className = 'gallery-thumb-item';
			thumbDiv.dataset.originalUrl = src;
			thumbDiv.style.position = 'relative';
			thumbDiv.style.height = '110px';
			thumbDiv.style.borderRadius = '8px';
			thumbDiv.style.overflow = 'hidden';
			thumbDiv.style.border = '1px solid #cbd5e1';
			thumbDiv.style.background = '#f8fafc';
			const img = document.createElement("img");
			img.alt = "Gallery photo";
			img.style.cssText = "width: 100%; height: 100%; object-fit: cover; display: block;";
			img.src = resolveUploadUrl(src);
			const removeBtn = document.createElement("button");
			removeBtn.type = "button";
			removeBtn.className = "btn-remove-thumb";
			removeBtn.innerHTML = "&times;";
			removeBtn.style.cssText = "position: absolute; top: 5px; right: 5px; background: rgba(220,38,38,0.85); color: #fff; border: none; width: 22px; height: 22px; border-radius: 50%; cursor: pointer; font-size: 0.8rem; font-weight: 800;";
			removeBtn.addEventListener('click', () => {
				const original = thumbDiv.dataset.originalUrl;
				if (original) {
					galleryImageUrls = galleryImageUrls.filter(u => u !== original);
				}
				thumbDiv.remove();
				if (!galleryThumbnailsGrid.querySelector('.gallery-thumb-item')) renderGalleryHint();
				triggerLiveAutoSave();
			});
			thumbDiv.appendChild(img);
			thumbDiv.appendChild(removeBtn);
			galleryThumbnailsGrid.appendChild(thumbDiv);
		};

		const handleGalleryFiles = async (files) => {
			const galleryHost = document.getElementById("galleryUploadHost");
			setInlineUploadError(galleryHost, "");
			const existingCount = galleryThumbnailsGrid.querySelectorAll('.gallery-thumb-item').length;
			const allowedCount = Math.max(0, maxGalleryPhotos - existingCount);
			if (allowedCount === 0) {
				setInlineUploadError(galleryHost, `You can upload up to ${maxGalleryPhotos} gallery photos.`);
				return;
			}

			const selectedFiles = Array.from(files).slice(0, allowedCount);
			for (const file of selectedFiles) {
				try {
					const url = await uploadDesignAsset(file, "gallery");
					galleryImageUrls.push(url);
					addThumbnail(url);
				} catch (err) {
					setInlineUploadError(galleryHost, formatDesignUploadError(err));
				}
			}
			triggerLiveAutoSave();
		};

		galleryDropzone.addEventListener('click', () => galleryFileInput.click());
		galleryDropzone.addEventListener('dragover', (event) => {
			event.preventDefault();
			galleryDropzone.style.borderColor = '#2563eb';
		});
		galleryDropzone.addEventListener('dragleave', () => {
			galleryDropzone.style.borderColor = '#cbd5e1';
		});
		galleryDropzone.addEventListener('drop', (event) => {
			event.preventDefault();
			galleryDropzone.style.borderColor = '#cbd5e1';
			if (event.dataTransfer?.files) {
				handleGalleryFiles(event.dataTransfer.files);
			}
		});

		galleryFileInput.addEventListener('change', (e) => {
			handleGalleryFiles(e.target.files);
			galleryFileInput.value = '';
		});
		renderGalleryHint();

		// Dynamic Ad Running media (images + videos)
		const adsDropzone = document.getElementById("adsDropzone");
		const adsFileInput = document.getElementById("adsFileInput");
		const adsThumbnailsGrid = document.getElementById("adsThumbnailsGrid");
		const maxAdItems = 6;
		const adsHintClass = "ads-empty-hint";

		const renderAdsHint = () => {
			if (!adsThumbnailsGrid) return;
			if (!adsThumbnailsGrid.querySelector(".ads-thumb-item")) {
				adsThumbnailsGrid.innerHTML = `<div class="${adsHintClass}" style="grid-column:1/-1;color:#64748b;font-size:0.92rem;padding:1rem;border:1px dashed #cbd5e1;border-radius:12px;text-align:center;">No ads yet. Upload images or short videos for the event details promo strip.</div>`;
			}
		};
		const clearAdsHint = () => {
			const hint = adsThumbnailsGrid && adsThumbnailsGrid.querySelector(`.${adsHintClass}`);
			if (hint) hint.remove();
		};
		const normalizeAdItem = (item) => {
			if (!item) return null;
			if (typeof item === "string") {
				const url = item.trim();
				if (!url) return null;
				const isVid = /\.(mp4|webm|mov)(\?|$)/i.test(url);
				return { type: isVid ? "video" : "image", url: url, title: "" };
			}
			if (typeof item === "object") {
				const url = String(item.url || item.src || item.image_url || "").trim();
				if (!url) return null;
				let type = String(item.type || "").toLowerCase();
				if (type !== "image" && type !== "video") {
					type = /\.(mp4|webm|mov)(\?|$)/i.test(url) ? "video" : "image";
				}
				return { type: type, url: url, title: String(item.title || "").trim() };
			}
			return null;
		};
		const renderAdThumbs = () => {
			if (!adsThumbnailsGrid) return;
			adsThumbnailsGrid.innerHTML = "";
			if (!adItems.length) {
				renderAdsHint();
				return;
			}
			adItems.forEach((raw, idx) => {
				const item = normalizeAdItem(raw);
				if (!item) return;
				const thumbDiv = document.createElement("div");
				thumbDiv.className = "ads-thumb-item";
				thumbDiv.dataset.idx = String(idx);
				thumbDiv.style.cssText = "position:relative;height:120px;border-radius:10px;overflow:hidden;border:1px solid #cbd5e1;background:#0f172a;";
				if (item.type === "video") {
					const vid = document.createElement("video");
					vid.src = resolveUploadUrl(item.url);
					vid.muted = true;
					vid.playsInline = true;
					vid.preload = "metadata";
					vid.style.cssText = "width:100%;height:100%;object-fit:cover;display:block;";
					thumbDiv.appendChild(vid);
					const badge = document.createElement("span");
					badge.textContent = "VIDEO";
					badge.style.cssText = "position:absolute;left:8px;bottom:8px;background:rgba(15,23,42,0.85);color:#fff;font-size:0.68rem;font-weight:800;padding:0.15rem 0.45rem;border-radius:999px;";
					thumbDiv.appendChild(badge);
				} else {
					const img = document.createElement("img");
					img.alt = item.title || "Ad image";
					img.src = resolveUploadUrl(item.url);
					img.style.cssText = "width:100%;height:100%;object-fit:cover;display:block;";
					thumbDiv.appendChild(img);
				}
				const removeBtn = document.createElement("button");
				removeBtn.type = "button";
				removeBtn.innerHTML = "&times;";
				removeBtn.style.cssText = "position:absolute;top:5px;right:5px;background:rgba(220,38,38,0.85);color:#fff;border:none;width:22px;height:22px;border-radius:50%;cursor:pointer;font-size:0.8rem;font-weight:800;";
				removeBtn.addEventListener("click", () => {
					adItems.splice(idx, 1);
					renderAdThumbs();
					triggerLiveAutoSave();
				});
				thumbDiv.appendChild(removeBtn);
				adsThumbnailsGrid.appendChild(thumbDiv);
			});
		};
		window.__jodApplyAdItems = (items) => {
			adItems = (Array.isArray(items) ? items : []).map(normalizeAdItem).filter(Boolean);
			adsReady = true;
			renderAdThumbs();
		};
		const handleAdFiles = async (files) => {
			const host = document.getElementById("adsUploadHost");
			setInlineUploadError(host, "");
			const room = Math.max(0, maxAdItems - adItems.length);
			if (!room) {
				setInlineUploadError(host, `You can upload up to ${maxAdItems} ads.`);
				return;
			}
			const selected = Array.from(files || []).slice(0, room);
			for (const file of selected) {
				try {
					const isVideo = String(file.type || "").startsWith("video/") || /\.(mp4|webm|mov)$/i.test(file.name || "");
					const url = await uploadDesignAsset(file, isVideo ? "ad_video" : "ad_image");
					adsReady = true;
					adItems.push({ type: isVideo ? "video" : "image", url: url, title: "" });
					renderAdThumbs();
				} catch (err) {
					setInlineUploadError(host, formatDesignUploadError(err));
				}
			}
			triggerLiveAutoSave();
		};
		if (adsDropzone && adsFileInput && adsThumbnailsGrid) {
			adsDropzone.addEventListener("click", () => adsFileInput.click());
			adsDropzone.addEventListener("dragover", (event) => {
				event.preventDefault();
				adsDropzone.style.borderColor = "#ea580c";
			});
			adsDropzone.addEventListener("dragleave", () => {
				adsDropzone.style.borderColor = "#cbd5e1";
			});
			adsDropzone.addEventListener("drop", (event) => {
				event.preventDefault();
				adsDropzone.style.borderColor = "#cbd5e1";
				if (event.dataTransfer && event.dataTransfer.files) handleAdFiles(event.dataTransfer.files);
			});
			adsFileInput.addEventListener("change", (e) => {
				handleAdFiles(e.target.files);
				adsFileInput.value = "";
			});
			renderAdsHint();
		}

		function applyPendingHostDesign() {
			if (!pendingHostDesignData) return;
			const d = pendingHostDesignData;
			if (d.about_event && aboutEventIsEmpty()) {
				writeAboutEventHtml(d.about_event);
			}
			if (d.card_image) {
				cardImageUrl = d.card_image;
				const cardPreviewImg = document.getElementById("cardImagePreviewImg");
				const cardDropzoneContent = document.getElementById("cardImageDropzoneContent");
				const cardPreviewBox = document.getElementById("cardImagePreviewBox");
				const cardSrc = resolveUploadUrl(d.card_image);
				if (cardPreviewImg && cardSrc) cardPreviewImg.src = cardSrc;
				if (cardDropzoneContent) cardDropzoneContent.style.display = "none";
				if (cardPreviewBox) cardPreviewBox.style.display = "block";
			}
			if (d.banner_image) {
				bannerImageUrl = d.banner_image;
				const bannerSrc = resolveUploadUrl(d.banner_image);
				if (bannerPreviewImg && bannerSrc) bannerPreviewImg.src = bannerSrc;
				if (bannerDropzoneContent) bannerDropzoneContent.style.display = "none";
				if (bannerPreviewBox) bannerPreviewBox.style.display = "block";
			}
			if (d.details_banner_image) {
				detailsBannerImageUrl = d.details_banner_image;
				const detailsSrc = resolveUploadUrl(d.details_banner_image);
				const detailsImg = document.getElementById("detailsBannerPreviewImg");
				const detailsContent = document.getElementById("detailsBannerDropzoneContent");
				const detailsBox = document.getElementById("detailsBannerPreviewBox");
				if (detailsImg && detailsSrc) detailsImg.src = detailsSrc;
				if (detailsContent) detailsContent.style.display = "none";
				if (detailsBox) detailsBox.style.display = "block";
			}
			updateEventPagePreview({
				event_id: activeEventId,
				banner_image: d.details_banner_image || d.banner_image,
				details_banner_image: d.details_banner_image || undefined
			});
			if (Array.isArray(d.gallery_images)) {
				galleryImageUrls = d.gallery_images.slice();
				galleryThumbnailsGrid.innerHTML = "";
				if (galleryImageUrls.length) {
					galleryImageUrls.forEach((url) => addThumbnail(url));
				} else {
					renderGalleryHint();
				}
			}
			if (typeof window.__jodApplyAdItems === "function") {
				window.__jodApplyAdItems(Array.isArray(d.ad_items) ? d.ad_items : (Array.isArray(d.custom_sections) ? d.custom_sections : []));
			}
			populateDesignRows(d.sponsor_details || [], d.speaker_details || []);
			applyPerformersTitle(d.performers_title || "");
			hydrateTicketLayoutFromDesign(d, activeEventId);
			pendingHostDesignData = null;
		}
		applyPendingHostDesign();
		if (typeof window.__jodApplyAdItems === "function" && !adsReady) {
			window.__jodApplyAdItems([]);
		}
		ensureTicketCanvas();
	} else if (pendingHostDesignData) {
		applyPerformersTitle(pendingHostDesignData.performers_title || "");
		populateDesignRows(
			pendingHostDesignData.sponsor_details || [],
			pendingHostDesignData.speaker_details || []
		);
		if (typeof window.__jodApplyAdItems === "function") {
			const d = pendingHostDesignData;
			window.__jodApplyAdItems(Array.isArray(d.ad_items) ? d.ad_items : (Array.isArray(d.custom_sections) ? d.custom_sections : []));
		}
		hydrateTicketLayoutFromDesign(pendingHostDesignData, activeEventId);
		pendingHostDesignData = null;
		if (typeof window.__jodApplyAdItems === "function" && !adsReady) {
			window.__jodApplyAdItems([]);
		}
		ensureTicketCanvas();
	} else {
		if (typeof window.__jodApplyAdItems === "function" && !adsReady) {
			window.__jodApplyAdItems([]);
		}
		ensureTicketCanvas();
	}


// \u2500\u2500 EVENT DAY LIVE QR SCANNER \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
	const cameraVideo          = document.getElementById("cameraVideo");
	const cameraCanvas         = document.getElementById("cameraCanvas");
	const cameraLoadingOverlay = document.getElementById("cameraLoadingOverlay");
	const cameraScanFrame      = document.getElementById("cameraScanFrame");
	const cameraStatusLabel    = document.getElementById("cameraStatusLabel");
	const cameraTargetBox      = document.getElementById("cameraTargetBox");
	const cameraErrorOverlay   = document.getElementById("cameraErrorOverlay");
	const cameraErrorTitle     = document.getElementById("cameraErrorTitle");
	const cameraErrorMessage   = document.getElementById("cameraErrorMessage");
	const btnRetryCamera       = document.getElementById("btnRetryCamera");

	let _cameraStream = null;
	let _scanRafId = null;
	let _lastDetectedCode = null;

	// Open Camera Modal \u2192 auto-start camera
	if (btnLaunchCameraScanner && cameraScannerModal) {
		btnLaunchCameraScanner.addEventListener("click", async () => {
			cameraScannerModal.style.display = "flex";
			if (modalScanResult) modalScanResult.style.display = "none";
			_lastDetectedCode = null;
			if (window.JodEventSessions && window.JodEventSessions.paintCameraSession) {
				window.JodEventSessions.paintCameraSession();
			}
			if (window.JodEventSessions && window.JodEventSessions.scanSessionId && window.JodEventSessions.setScanSession) {
				const openSession = window.JodEventSessions.scanSessionId();
				if (openSession) window.JodEventSessions.setScanSession(openSession);
			}
			await _startCamera();
		});
	}

	// Retry Camera Button
	if (btnRetryCamera) {
		btnRetryCamera.addEventListener("click", async () => {
			await _startCamera();
		});
	}

	function _showCameraError(title, message) {
		if (cameraLoadingOverlay) cameraLoadingOverlay.style.display = "none";
		if (cameraScanFrame) cameraScanFrame.style.display = "none";
		if (cameraVideo) cameraVideo.style.display = "none";
		if (cameraErrorTitle) cameraErrorTitle.textContent = title;
		if (cameraErrorMessage) cameraErrorMessage.textContent = message;
		if (cameraErrorOverlay) cameraErrorOverlay.style.display = "flex";
	}

	function _stopCamera() {
		if (_scanRafId) { cancelAnimationFrame(_scanRafId); _scanRafId = null; }
		if (_cameraStream) {
			_cameraStream.getTracks().forEach(t => t.stop());
			_cameraStream = null;
		}
		if (cameraVideo) {
			try { cameraVideo.pause(); } catch (e) {}
			cameraVideo.srcObject = null;
			cameraVideo.style.display = "none";
		}
		if (cameraScanFrame) cameraScanFrame.style.display = "none";
		if (cameraLoadingOverlay) cameraLoadingOverlay.style.display = "none";
		if (cameraErrorOverlay) cameraErrorOverlay.style.display = "none";
	}

	function _startScanLoop() {
		if (!cameraCanvas || !cameraVideo) return;
		const ctx = cameraCanvas.getContext("2d", { willReadFrequently: true });

		function tick() {
			if (!_cameraStream || cameraVideo.paused || cameraVideo.ended) return;

			if (cameraVideo.readyState >= cameraVideo.HAVE_ENOUGH_DATA) {
				cameraCanvas.width = cameraVideo.videoWidth || 640;
				cameraCanvas.height = cameraVideo.videoHeight || 480;
				ctx.drawImage(cameraVideo, 0, 0, cameraCanvas.width, cameraCanvas.height);

				const imageData = ctx.getImageData(0, 0, cameraCanvas.width, cameraCanvas.height);
				let codeData = null;

				if (typeof jsQR !== "undefined") {
					const code = jsQR(imageData.data, imageData.width, imageData.height, { inversionAttempts: "dontInvert" });
					if (code && code.data) {
						codeData = code.data;
					}
				}

				if (codeData && codeData !== _lastDetectedCode) {
					_lastDetectedCode = codeData;

					// Visual feedback on QR detection
					if (cameraTargetBox) cameraTargetBox.style.borderColor = "#34d399";
					if (cameraStatusLabel) {
						cameraStatusLabel.textContent = "QR Code Detected!";
						cameraStatusLabel.style.color = "#34d399";
					}

					// Auto-fill input field and trigger verification
					if (cameraQrInput) cameraQrInput.value = codeData;
					if (btnVerifyQr) btnVerifyQr.click();

					setTimeout(() => {
						if (cameraTargetBox) cameraTargetBox.style.borderColor = "#10b981";
						if (cameraStatusLabel) {
							cameraStatusLabel.textContent = "Scanning for QR code\u2026";
							cameraStatusLabel.style.color = "#10b981";
						}
					}, 1800);

					setTimeout(() => {
						if (_lastDetectedCode === codeData) {
							_lastDetectedCode = null;
						}
					}, 2500);
				}
			}

			_scanRafId = requestAnimationFrame(tick);
		}

		_scanRafId = requestAnimationFrame(tick);
	}

	async function _startCamera() {
		_stopCamera(); // Stop existing streams before initializing

		// Check secure context / mediaDevices support
		const isLocalhost = window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
		if (!window.isSecureContext && !isLocalhost) {
			_showCameraError(
				"Security Context Required",
				"Camera access requires a secure connection (HTTPS or localhost). Please open this site over HTTPS or from http://127.0.0.1."
			);
			return;
		}

		if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
			_showCameraError(
				"Browser Not Supported",
				"Your browser does not support camera access. Please use a modern browser such as Chrome, Edge, or Safari."
			);
			return;
		}

		if (cameraLoadingOverlay) cameraLoadingOverlay.style.display = "flex";
		if (cameraErrorOverlay) cameraErrorOverlay.style.display = "none";
		if (cameraScanFrame) cameraScanFrame.style.display = "none";

		let stream = null;

		// Strategy 1: Rear / Environment camera (ideal for mobile QR scanning)
		try {
			stream = await navigator.mediaDevices.getUserMedia({
				video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
				audio: false
			});
		} catch (err1) {
			// Strategy 2: Any video camera (for laptop / desktop webcams)
			try {
				stream = await navigator.mediaDevices.getUserMedia({
					video: true,
					audio: false
				});
			} catch (err2) {
				const err = err2 || err1;
				if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") {
					_showCameraError(
						"Camera Permission Denied",
						"Camera permission was denied. Please allow camera access in your browser settings and click Retry."
					);
				} else if (err.name === "NotFoundError" || err.name === "DevicesNotFoundError") {
					_showCameraError(
						"No Camera Detected",
						"No camera hardware was detected on this device. You can still type or paste QR codes manually below."
					);
				} else if (err.name === "NotReadableError" || err.name === "TrackStartError") {
					_showCameraError(
						"Camera In Use",
						"Unable to access camera because it is being used by another application or browser tab."
					);
				} else {
					_showCameraError(
						"Unable to Access Camera",
						`Unable to initialize camera stream: ${err.message || err.name}`
					);
				}
				return;
			}
		}

		if (!stream) {
			_showCameraError("Camera Failure", "Could not start camera stream.");
			return;
		}

		_cameraStream = stream;
		cameraVideo.srcObject = stream;
		cameraVideo.style.display = "block";

		try {
			await cameraVideo.play();
		} catch (playErr) {
			console.warn("Camera video play warning:", playErr);
		}

		if (cameraLoadingOverlay) cameraLoadingOverlay.style.display = "none";
		if (cameraScanFrame) cameraScanFrame.style.display = "flex";
		if (cameraStatusLabel) {
			cameraStatusLabel.textContent = "Scanning for QR code\u2026";
			cameraStatusLabel.style.color = "#10b981";
		}

		_startScanLoop();
	}


	// \u2500\u2500 CAMERA QR SCANNER \u2013 VERIFY BUTTON \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
	const cameraQrInput        = document.getElementById("cameraQrInput");
	const btnVerifyQr          = document.getElementById("btnVerifyQr");
	const scanHistoryWrap      = document.getElementById("scanHistoryWrap");
	const scanHistoryList      = document.getElementById("scanHistoryList");

	// Map: qrCode \u2192 { count, name, firstTime }
	const _scanRegistry = new Map();

	// Mock attendee data keyed by QR code prefix (in production replace with API call)
	function _mockLookup(code) {
		// Simple deterministic mock \u2013 in production this would call the backend
		const names = ["Ananya Sharma", "Karthik Raja", "Priya Nair", "Vikram S.", "Demo Attendee"];
		const types = ["VIP Access Pass", "General Admission", "Speaker Pass", "Press Pass", "Exhibitor Pass"];
		const gates = ["Gate 1", "Gate 2", "Gate A", "Main Entrance"];
		const h = [...code].reduce((a, c) => a + c.charCodeAt(0), 0);
		return {
			name: names[h % names.length],
			type: types[h % types.length],
			gate: gates[h % gates.length],
		};
	}

	function _addHistoryRow(code, status, data) {
		if (!scanHistoryWrap || !scanHistoryList) return;
		scanHistoryWrap.style.display = "block";
		const now = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
		const color = status === "valid" ? "#10b981" : (status === "invalid" ? "#f87171" : "#f59e0b");
		const label = status === "valid" ? "\u2714 Valid" : (status === "invalid" ? "\u2716 Invalid" : "\u26a0 Duplicate");
		const name = (data && checkinDisplayName(data)) || "Attendee";
		const eventTitle = (data && (data.event_title || data.linked_event_title)) || "";
		const sessionName = (data && data.session_name) || "";
		const when = (data && (data.session_start_display || data.event_start_display)) || "";
		const seat = (data && data.seat_number) || "";
		const ticketType = (data && data.ticket_type) || "";
		const meta = [sessionName, eventTitle, when, seat && seat !== "General Admission" ? `Seat ${seat}` : "", ticketType].filter(Boolean).join(" \u00b7 ");
		const row = document.createElement("div");
		row.style.cssText = "display:flex;flex-direction:column;gap:0.2rem;background:#1e293b;border-radius:8px;padding:0.55rem 0.75rem;font-size:0.8rem;";
		row.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:center;gap:0.5rem;">`
			+ `<span style="color:#f1f5f9;font-weight:700;">${escapeVolunteerHtml(name)}</span>`
			+ `<span style="color:${color};font-weight:700;white-space:nowrap;">${label}</span>`
			+ `</div>`
			+ (meta ? `<div style="color:#94a3b8;font-size:0.74rem;line-height:1.35;">${escapeVolunteerHtml(meta)}</div>` : "")
			+ `<div style="display:flex;justify-content:space-between;gap:0.5rem;color:#64748b;font-size:0.72rem;">`
			+ `<span>${escapeVolunteerHtml(String(code).slice(0, 22))}${String(code).length > 22 ? "\u2026" : ""}</span>`
			+ `<span>${escapeVolunteerHtml(now)}</span>`
			+ `</div>`;
		scanHistoryList.insertBefore(row, scanHistoryList.firstChild);
	}

	if (btnVerifyQr && modalScanResult && cameraQrInput) {
		btnVerifyQr.addEventListener("click", async () => {
			const code = cameraQrInput.value.trim();
			if (!code) {
				cameraQrInput.style.borderColor = "#ef4444";
				cameraQrInput.focus();
				setTimeout(() => (cameraQrInput.style.borderColor = "#334155"), 1500);
				return;
			}
			const data = await performTicketCheckin(code, modalScanResult);
			const status = String((data && data.status) || "").toLowerCase();
			if (data && (data.valid || status === "success")) {
				_addHistoryRow(code, "valid", data);
			} else if (data && (data.already_checked_in || data.duplicate || status === "already_used" || status === "duplicate")) {
				_addHistoryRow(code, "duplicate", data);
			} else {
				_addHistoryRow(code, "invalid", data || { attendee_name: "Attendee" });
			}
			cameraQrInput.value = "";
			cameraQrInput.focus();
		});

		// Allow pressing Enter to trigger Verify
		cameraQrInput.addEventListener("keydown", (e) => {
			if (e.key === "Enter") btnVerifyQr.click();
		});
	}

	// Close Camera Modal (Close Button or Backdrop Click)
	if (cameraScannerModal) {
		if (btnCloseCameraModal) {
			btnCloseCameraModal.addEventListener("click", () => {
				_stopCamera();
				cameraScannerModal.style.display = "none";
				if (modalScanResult) modalScanResult.style.display = "none";
				if (scanHistoryWrap) scanHistoryWrap.style.display = "none";
				if (scanHistoryList) scanHistoryList.innerHTML = "";
				if (cameraQrInput) cameraQrInput.value = "";
			});
		}
		cameraScannerModal.addEventListener("click", (e) => {
			if (e.target === cameraScannerModal) {
				_stopCamera();
				cameraScannerModal.style.display = "none";
				if (modalScanResult) modalScanResult.style.display = "none";
				if (scanHistoryWrap) scanHistoryWrap.style.display = "none";
				if (scanHistoryList) scanHistoryList.innerHTML = "";
				if (cameraQrInput) cameraQrInput.value = "";
			}
		});
	}

	const volunteerNameInput = document.getElementById("volunteerNameInput");
	const volunteerEmailInput = document.getElementById("volunteerEmailInput");
	const volunteerRoleSelect = document.getElementById("volunteerRoleSelect");
	const volunteerGateSelectEl = document.getElementById("volunteerGateSelect");
	const btnInviteVolunteer = document.getElementById("btnInviteVolunteer");
	const generatedLinkContainer = document.getElementById("generatedLinkContainer");
	const volunteerPortalUrl = document.getElementById("volunteerPortalUrl");
	const btnCopyVolunteerUrl = document.getElementById("btnCopyVolunteerUrl");

	if (btnInviteVolunteer) {
		btnInviteVolunteer.addEventListener("click", async () => {
			const name = (volunteerNameInput && volunteerNameInput.value.trim()) || "";
			const volunteerEmail = (volunteerEmailInput && volunteerEmailInput.value.trim()) || "";
			const role = (volunteerRoleSelect && volunteerRoleSelect.value) || "SCANNER";
			const gateId = (volunteerGateSelectEl && volunteerGateSelectEl.value) || "";
			if (!name) {
				alert("Enter the volunteer name.");
				return;
			}
			if (!volunteerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(volunteerEmail)) {
				alert("Enter a valid volunteer email address.");
				return;
			}
			if (!gateId) {
				alert("Save a gate first, then assign this volunteer to that gate.");
				return;
			}
			hideVolunteerInviteLink();
			try {
				const res = await fetch(VOLUNTEERS_API, {
					method: "POST",
					headers: Object.assign({ "Content-Type": "application/json" }, getAuthHeaders()),
					body: JSON.stringify({
						volunteer_name: name,
						email: volunteerEmail,
						role,
						gate_id: gateId,
						event_id: activeEventId,
						session_ids: window.JodEventSessions ? window.JodEventSessions.volunteerSessionIds() : undefined
					})
				});
				const data = await res.json().catch(() => ({}));
				if (res.ok) {
					showVolunteerInviteLink(data.invite_url, name, data.email_sent);
					if (volunteerNameInput) volunteerNameInput.value = "";
					if (volunteerEmailInput) volunteerEmailInput.value = "";
					if (volunteerGateSelectEl) volunteerGateSelectEl.selectedIndex = 0;
					loadVolunteers();
					loadEventDayVolunteerStats();
					if (data.email_sent === false) {
						showNotification(`Volunteer added. Email could not be sent \u2014 copy the live invitation link.`);
				} else {
						showNotification(`Invitation sent to ${volunteerEmail}.`);
					}
				} else {
					alert(apiErrorMessage(data, "Could not send volunteer invitation."));
				}
			} catch (err) {
				console.warn(err);
				alert("Could not send volunteer invitation.");
			}
		});
	}

	if (btnCopyVolunteerUrl && volunteerPortalUrl) {
		btnCopyVolunteerUrl.addEventListener("click", async () => {
			const url = (volunteerPortalUrl.value || "").trim();
			if (!url) return;
			try {
				if (navigator.clipboard && navigator.clipboard.writeText) {
					await navigator.clipboard.writeText(url);
				} else {
			volunteerPortalUrl.select();
					document.execCommand("copy");
				}
				showNotification("Invitation link copied.");
				hideVolunteerInviteLink();
			} catch (err) {
				console.warn(err);
				alert("Could not copy the invitation link.");
			}
		});
	}

	// Step 2: Design Form Submit -> Save and move to Registration (Step 3)
	const designAssetsForm = document.getElementById("designAssetsForm");
	const btnSaveDesign = document.getElementById("btnSaveDesign");
	if (btnSaveDesign) {
		btnSaveDesign.addEventListener("click", (e) => {
			e.preventDefault();
			advanceDesignToRegistrations();
		});
	}
	if (designAssetsForm) {
		designAssetsForm.addEventListener("submit", (e) => {
			e.preventDefault();
			advanceDesignToRegistrations();
		});
	}

	const btnDesignBack = document.getElementById("btnDesignBack");
	if (btnDesignBack) {
		btnDesignBack.addEventListener("click", () => {
			switchTab("manage");
		});
	}

	const btnRegBack = document.getElementById("btnRegBack");
	if (btnRegBack) {
		btnRegBack.addEventListener("click", () => {
			switchTab("design");
		});
	}

	// Final Step 4: Publish Event Handler (verification-gated)
	const btnPublishForm = document.getElementById("btnPublishForm");
	const btnTopPublish = document.getElementById("btnTopPublish");

	let _publishEventId = sessionStorage.getItem(`active_event_id_${email}`) || null;

	async function ensureCurrentEventExists() {
		// Gets (or creates) the current EventManagement draft for this organizer via the host-events API.
		try {
			const res = await fetch(`${HOST_EVENTS_API_BASE}/current?email=${encodeURIComponent(email)}`, {
				headers: getAuthHeaders()
			});
			if (res.ok) {
				const data = await res.json();
				if (data && data.event && data.event.event_id) {
					_publishEventId = data.event.event_id;
					sessionStorage.setItem(`active_event_id_${email}`, String(_publishEventId));
					return data.event;
				}
			}
		} catch (_) {}
		return null;
	}

	function collectManageEventPayload() {
		// Try to read Manage tab form inputs (if present) for validation.
		const titleInput = document.getElementById("eventTitleInput");
		const title = (titleInput && titleInput.value && titleInput.value.trim()) ||
			(dashEventTitle && dashEventTitle.textContent && dashEventTitle.textContent.trim()) ||
			"My Published Event";
		return {
			event_title: title,
			event_id: _publishEventId || null
		};
	}

	async function verifyCurrentEventIsValid(manageData) {
		const missing = [];
		if (!manageData.event_title || manageData.event_title === "My Published Event" || manageData.event_title.length < 3) {
			missing.push("Event title");
		}
		// Note: Further validation (dates, venue) could be added here; for now only require a title.
		return missing;
	}

	function showPublishGateModal(statusKey, rejectionReason) {
		let title = "";
		let message = "";
		let ctaLabel = "";
		let ctaAction = null;
		let colorCls = "";

		if (statusKey === "NOT_SUBMITTED") {
			title = "Complete Organizer Verification";
			message = "Please complete organizer verification before publishing an event. We need your bank details, PAN card, and a cancelled cheque to verify your identity and enable payouts.";
			ctaLabel = "Complete Verification";
			colorCls = "#2563eb";
			ctaAction = () => {
				closePublishGateModal();
				showVerificationOverlay();
				if (currentVerificationInfo) renderVerificationPanel(currentVerificationInfo);
			};
		} else if (statusKey === "PENDING") {
			title = "Verification Under Review";
			message = "Your organizer verification is currently under review. You can publish this event after verification is approved.";
			ctaLabel = "Close";
			colorCls = "#f59e0b";
			ctaAction = closePublishGateModal;
		} else if (statusKey === "REJECTED") {
			title = "Verification Was Rejected";
			message = rejectionReason
				? `Your organizer verification was rejected: ${rejectionReason}. Please update your verification details and resubmit.`
				: "Your organizer verification was rejected. Please update your verification details and resubmit.";
			ctaLabel = "Update & Resubmit Verification";
			colorCls = "#dc2626";
			ctaAction = () => {
				closePublishGateModal();
				showVerificationOverlay();
				if (currentVerificationInfo) renderVerificationPanel(currentVerificationInfo);
			};
		} else {
			title = "Verification Required";
			message = "You must complete organizer verification before you can publish events.";
			ctaLabel = "Start Verification";
			colorCls = "#2563eb";
			ctaAction = () => {
				closePublishGateModal();
				showVerificationOverlay();
			};
		}

		let modal = document.getElementById("publishGateModal");
		if (!modal) {
			modal = document.createElement("div");
			modal.id = "publishGateModal";
			modal.style.cssText = "position:fixed; inset:0; z-index:10000; background:rgba(15,23,42,0.7); backdrop-filter:blur(3px); display:flex; align-items:center; justify-content:center; padding:1.25rem;";
			document.body.appendChild(modal);
		}
		modal.style.display = "flex";
		modal.innerHTML = `
			<div style="background:#ffffff; border-radius:16px; max-width:520px; width:100%; box-shadow:0 25px 60px rgba(0,0,0,0.35); overflow:hidden;">
				<div style="padding:1.5rem 1.75rem; background:${colorCls}; color:#fff;">
					<div style="font-size:0.72rem; font-weight:700; opacity:0.9; letter-spacing:0.08em; text-transform:uppercase; margin-bottom:0.35rem;">Publish Blocked</div>
					<h3 style="margin:0; font-size:1.25rem; font-weight:800;">${title}</h3>
				</div>
				<div style="padding:1.5rem 1.75rem;">
					<p style="margin:0; color:#334155; line-height:1.55; font-size:0.95rem;">${message}</p>
				</div>
				<div style="display:flex; justify-content:flex-end; gap:0.65rem; padding:1rem 1.75rem 1.5rem; border-top:1px solid #e2e8f0; background:#f8fafc;">
					<button id="publishGateCancel" type="button" style="background:#ffffff; border:1.5px solid #cbd5e1; color:#475569; padding:0.55rem 1.15rem; border-radius:8px; font-weight:700; font-size:0.88rem; cursor:pointer;">Close</button>
					<button id="publishGateCta" type="button" style="background:linear-gradient(135deg, ${colorCls} 0%, ${colorCls} 100%); color:#fff; padding:0.55rem 1.25rem; border:none; border-radius:8px; font-weight:700; font-size:0.88rem; cursor:pointer;">${ctaLabel}</button>
				</div>
			</div>
		`;
		document.getElementById("publishGateCancel").addEventListener("click", closePublishGateModal);
		if (ctaAction) document.getElementById("publishGateCta").addEventListener("click", ctaAction);
	}

	function closePublishGateModal() {
		const m = document.getElementById("publishGateModal");
		if (m) {
			m.style.display = "none";
			m.innerHTML = "";
		}
	}

	function ensurePublishModal() {
		let modal = document.getElementById("publishGateModal");
		if (!modal) {
			modal = document.createElement("div");
			modal.id = "publishGateModal";
			modal.style.cssText = "position:fixed; inset:0; z-index:10000; background:rgba(15,23,42,0.7); backdrop-filter:blur(3px); display:flex; align-items:center; justify-content:center; padding:1.25rem;";
			document.body.appendChild(modal);
		}
		modal.style.display = "flex";
		return modal;
	}

	function storePublishAuthToken(_token) {
		return;
	}

	function hasPublishAuthToken() {
		return !!(window.JodAuth && typeof window.JodAuth.isLoggedIn === "function" && window.JodAuth.isLoggedIn());
	}

	function isPublishAuthError(msg) {
		return /authentication required|not authenticated|could not validate credentials|unauthorized/i.test(msg || "");
	}

	function getHostMobile() {
		const profMobile = document.getElementById("profMobile");
		if (profMobile && profMobile.value.trim()) return profMobile.value.trim();
		const acc = currentVerificationInfo && currentVerificationInfo.account;
		return (acc && acc.contact_mobile) ? String(acc.contact_mobile).trim() : "";
	}

	function maskHostMobile(phone) {
		const digits = String(phone || "").replace(/\D/g, "");
		if (digits.length < 4) return phone || "";
		return `${digits.slice(0, 2)}${"*".repeat(Math.max(0, digits.length - 4))}${digits.slice(-2)}`;
	}

	function showHostActionIntroModal(options) {
		const opts = Object.assign({
			badge: "Confirm action",
			title: "Please confirm",
			bodyHtml: "",
			confirmLabel: "Continue",
			headerBg: "linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)",
			confirmBg: "linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)"
		}, options || {});
		return new Promise((resolve) => {
			const modal = ensurePublishModal();
			modal.innerHTML = `
				<div style="background:#ffffff; border-radius:16px; max-width:520px; width:100%; box-shadow:0 25px 60px rgba(0,0,0,0.35); overflow:hidden;">
					<div style="padding:1.5rem 1.75rem; background:${opts.headerBg}; color:#fff;">
						<div style="font-size:0.72rem; font-weight:700; opacity:0.92; letter-spacing:0.08em; text-transform:uppercase; margin-bottom:0.35rem;">${opts.badge}</div>
						<h3 style="margin:0; font-size:1.25rem; font-weight:800;">${opts.title}</h3>
					</div>
					<div style="padding:1.5rem 1.75rem; color:#334155; font-size:0.95rem; line-height:1.55;">${opts.bodyHtml}</div>
					<div style="display:flex; justify-content:flex-end; gap:0.65rem; padding:1rem 1.75rem 1.5rem; border-top:1px solid #e2e8f0; background:#f8fafc;">
						<button id="hostIntroCancel" type="button" style="background:#ffffff; border:1.5px solid #cbd5e1; color:#475569; padding:0.55rem 1.15rem; border-radius:8px; font-weight:700; font-size:0.88rem; cursor:pointer;">Close</button>
						<button id="hostIntroContinue" type="button" style="background:${opts.confirmBg}; color:#fff; padding:0.55rem 1.25rem; border:none; border-radius:8px; font-weight:700; font-size:0.88rem; cursor:pointer;">${opts.confirmLabel}</button>
					</div>
				</div>`;
			document.getElementById("hostIntroCancel").addEventListener("click", () => {
				closePublishGateModal();
				resolve(false);
			});
			document.getElementById("hostIntroContinue").addEventListener("click", () => {
				closePublishGateModal();
				resolve(true);
			});
		});
	}

	async function localDevSkipsPublishOtp() {
		const host = window.location.hostname;
		if (host !== "127.0.0.1" && host !== "localhost") return false;
		try {
			const origin = HOST_EVENTS_API_BASE.replace(/\/api\/host-events\/?$/, "");
			const res = await fetch(origin + "/api/dev/local-flags", { cache: "no-store", headers: { Accept: "application/json" } });
			if (!res.ok) return false;
			const data = await res.json();
			return data && data.publish_otp_required === false;
		} catch (_) {
			return false;
		}
	}

	function showPublishAuthOtpModal(options) {
		const opts = Object.assign({
			badge: "Verify to Publish",
			title: "Confirm with OTP",
			purpose: "authenticate and publish this event",
			verifyLabel: "Verify & Publish",
			headerBg: "linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)",
			verifyBg: "linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)",
			otpIntent: "publish_event"
		}, options || {});
		return new Promise(async (resolve) => {
			const hostEmail = email || (window.JodAuth && window.JodAuth.getUser && window.JodAuth.getUser() && window.JodAuth.getUser().email) || "";
			const hostMobile = getHostMobile();
			const modal = ensurePublishModal();
			let settled = false;
			let verifying = false;
			let otpChannel = hostMobile ? "email" : "email";
			const finish = (ok) => {
				if (settled) return;
				settled = true;
				closePublishGateModal();
				resolve(ok);
			};
			modal.innerHTML = `
				<div style="background:#ffffff; border-radius:16px; max-width:480px; width:100%; box-shadow:0 25px 60px rgba(0,0,0,0.35); overflow:hidden;">
					<div style="padding:1.5rem 1.75rem; background:${opts.headerBg}; color:#fff;">
						<div style="font-size:0.72rem; font-weight:700; opacity:0.92; letter-spacing:0.08em; text-transform:uppercase; margin-bottom:0.35rem;"></div>
						<h3 style="margin:0; font-size:1.25rem; font-weight:800;"></h3>
					</div>
					<div style="padding:1.5rem 1.75rem;">
						<p style="margin:0 0 0.85rem; color:#334155; line-height:1.55; font-size:0.95rem;">
							Choose where we should send a 6-digit OTP, then enter the code to <span id="publishOtpPurpose"></span>.
						</p>
						<div style="display:flex; gap:0.5rem; margin-bottom:0.9rem;">
							<button type="button" id="otpChannelEmail" style="flex:1; border:1.5px solid #2563eb; background:#eff6ff; color:#1d4ed8; padding:0.5rem 0.6rem; border-radius:8px; font-weight:800; cursor:pointer;">Email</button>
							<button type="button" id="otpChannelPhone" style="flex:1; border:1.5px solid #cbd5e1; background:#ffffff; color:#475569; padding:0.5rem 0.6rem; border-radius:8px; font-weight:800; cursor:pointer;">Mobile</button>
						</div>
						<p style="margin:0 0 0.75rem; color:#334155; font-size:0.9rem;">
							Code will be sent to <strong id="publishOtpEmail" style="color:#0f172a;"></strong>.
						</p>
						<div id="publishOtpDevBanner" style="display:none; margin-bottom:0.85rem; background:#fffbeb; border:1px solid #fde68a; color:#92400e; border-radius:8px; padding:0.65rem 0.8rem; font-size:0.82rem; font-weight:600;">
							Dev OTP: <span id="publishOtpDevValue"></span>
						</div>
						<div id="publishOtpInputs" style="display:flex; gap:0.45rem; justify-content:center; margin:1rem 0 0.5rem;">
							<input class="publish-otp-field" maxlength="1" inputmode="numeric" pattern="[0-9]" style="width:42px; height:48px; text-align:center; font-size:1.25rem; font-weight:800; border:1.5px solid #cbd5e1; border-radius:8px;" />
							<input class="publish-otp-field" maxlength="1" inputmode="numeric" pattern="[0-9]" style="width:42px; height:48px; text-align:center; font-size:1.25rem; font-weight:800; border:1.5px solid #cbd5e1; border-radius:8px;" />
							<input class="publish-otp-field" maxlength="1" inputmode="numeric" pattern="[0-9]" style="width:42px; height:48px; text-align:center; font-size:1.25rem; font-weight:800; border:1.5px solid #cbd5e1; border-radius:8px;" />
							<input class="publish-otp-field" maxlength="1" inputmode="numeric" pattern="[0-9]" style="width:42px; height:48px; text-align:center; font-size:1.25rem; font-weight:800; border:1.5px solid #cbd5e1; border-radius:8px;" />
							<input class="publish-otp-field" maxlength="1" inputmode="numeric" pattern="[0-9]" style="width:42px; height:48px; text-align:center; font-size:1.25rem; font-weight:800; border:1.5px solid #cbd5e1; border-radius:8px;" />
							<input class="publish-otp-field" maxlength="1" inputmode="numeric" pattern="[0-9]" style="width:42px; height:48px; text-align:center; font-size:1.25rem; font-weight:800; border:1.5px solid #cbd5e1; border-radius:8px;" />
						</div>
						<p id="publishOtpStatus" style="min-height:1.2rem; margin:0.4rem 0 0; font-size:0.82rem; font-weight:600; color:#64748b; text-align:center;"></p>
					</div>
					<div style="display:flex; justify-content:space-between; gap:0.65rem; padding:1rem 1.75rem 1.5rem; border-top:1px solid #e2e8f0; background:#f8fafc;">
						<button id="publishOtpResend" type="button" style="background:#ffffff; border:1.5px solid #cbd5e1; color:#2563eb; padding:0.55rem 1.15rem; border-radius:8px; font-weight:700; font-size:0.88rem; cursor:pointer;">Resend OTP</button>
						<div style="display:flex; gap:0.65rem;">
							<button id="publishOtpCancel" type="button" style="background:#ffffff; border:1.5px solid #cbd5e1; color:#475569; padding:0.55rem 1.15rem; border-radius:8px; font-weight:700; font-size:0.88rem; cursor:pointer;">Close</button>
							<button id="publishOtpVerify" type="button" style="background:${opts.verifyBg}; color:#fff; padding:0.55rem 1.25rem; border:none; border-radius:8px; font-weight:700; font-size:0.88rem; cursor:pointer;"></button>
						</div>
					</div>
				</div>
			`;
			const badgeEl = modal.querySelector("div[style*='letter-spacing']");
			if (badgeEl) badgeEl.textContent = opts.badge;
			const titleEl = modal.querySelector("h3");
			if (titleEl) titleEl.textContent = opts.title;
			const emailEl = document.getElementById("publishOtpEmail");
			const btnEmail = document.getElementById("otpChannelEmail");
			const btnPhone = document.getElementById("otpChannelPhone");
			const purposeEl = document.getElementById("publishOtpPurpose");
			if (purposeEl) purposeEl.textContent = opts.purpose;
			const verifyBtn = document.getElementById("publishOtpVerify");
			if (verifyBtn) verifyBtn.textContent = opts.verifyLabel;

			function paintChannel() {
				const emailActive = otpChannel === "email";
				if (btnEmail) {
					btnEmail.style.border = emailActive ? "1.5px solid #2563eb" : "1.5px solid #cbd5e1";
					btnEmail.style.background = emailActive ? "#eff6ff" : "#ffffff";
					btnEmail.style.color = emailActive ? "#1d4ed8" : "#475569";
				}
				if (btnPhone) {
					btnPhone.style.border = !emailActive ? "1.5px solid #2563eb" : "1.5px solid #cbd5e1";
					btnPhone.style.background = !emailActive ? "#eff6ff" : "#ffffff";
					btnPhone.style.color = !emailActive ? "#1d4ed8" : "#475569";
				}
				if (emailEl) {
					emailEl.textContent = emailActive
						? (hostEmail || "your registered email")
						: (hostMobile ? maskHostMobile(hostMobile) : "your registered mobile");
				}
			}
			paintChannel();

			const statusEl = document.getElementById("publishOtpStatus");
			const fields = Array.from(modal.querySelectorAll(".publish-otp-field"));
			const setStatus = (msg, ok) => {
				if (!statusEl) return;
				statusEl.textContent = msg || "";
				statusEl.style.color = ok ? "#166534" : "#dc2626";
			};

			const readOtp = () => fields.map((f) => f.value).join("");

			async function sendPublishOtp() {
				if (!hostEmail) {
					setStatus("No organizer email found. Please log in again.");
					return;
				}
				if (otpChannel === "phone" && !hostMobile) {
					setStatus("No mobile number on your organizer account. Add it in Host Settings, or verify by email.");
					return;
				}
				setStatus("Sending OTP\u2026", true);
				try {
					const fetchFn = window.JodAuth && typeof window.JodAuth.fetchAuth === "function"
						? window.JodAuth.fetchAuth
						: fetch;
					const res = await fetchFn(`${API_BASE}/send-otp`, {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({
							email: hostEmail,
							channel: otpChannel,
							intent: opts.otpIntent || "publish_event",
						})
					});
					const data = await res.json().catch(() => ({}));
					if (!res.ok) throw new Error(apiErrorMessage(data, "Failed to send OTP."));
					const banner = document.getElementById("publishOtpDevBanner");
					if (banner) banner.style.display = "none";
					setStatus(data.message || `OTP sent to ${data.destination || hostEmail}.`, true);
					if (fields[0]) fields[0].focus();
				} catch (err) {
					setStatus(err.message || "Failed to send OTP.");
				}
			}

			async function verifyPublishOtp() {
				if (verifying || settled) return;
				const code = readOtp();
				if (code.length !== 6) {
					setStatus("Enter the 6-digit OTP we sent you.");
					return;
				}
				verifying = true;
				setStatus("Verifying\u2026", true);
				try {
					const fetchFn = window.JodAuth && typeof window.JodAuth.fetchAuth === "function"
						? window.JodAuth.fetchAuth
						: fetch;
					const res = await fetchFn(`${API_BASE}/verify-otp`, {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ email: hostEmail, otp_code: code })
					});
					const data = await res.json().catch(() => ({}));
					if (!res.ok) throw new Error(apiErrorMessage(data, "Invalid OTP."));
					if (!data.verified) {
						throw new Error("Could not verify OTP. Please try again.");
					}
					finish(true);
				} catch (err) {
					verifying = false;
					setStatus(err.message || "Could not verify OTP.");
				}
			}

			fields.forEach((field, index) => {
				field.addEventListener("input", (e) => {
					e.target.value = e.target.value.replace(/\D/g, "").slice(0, 1);
					if (e.target.value && index < fields.length - 1) fields[index + 1].focus();
					if (readOtp().length === 6) verifyPublishOtp();
				});
				field.addEventListener("keydown", (e) => {
					if (e.key === "Backspace" && !field.value && index > 0) fields[index - 1].focus();
				});
				field.addEventListener("paste", (e) => {
					e.preventDefault();
					const pasted = (e.clipboardData || window.clipboardData).getData("text").replace(/\D/g, "").slice(0, 6);
					pasted.split("").forEach((ch, i) => { if (fields[i]) fields[i].value = ch; });
					if (pasted.length === 6) verifyPublishOtp();
				});
			});

			document.getElementById("publishOtpCancel").addEventListener("click", () => {
				finish(false);
			});
			document.getElementById("publishOtpResend").addEventListener("click", sendPublishOtp);
			document.getElementById("publishOtpVerify").addEventListener("click", verifyPublishOtp);
			if (btnEmail) btnEmail.addEventListener("click", () => {
				otpChannel = "email";
				paintChannel();
				sendPublishOtp();
			});
			if (btnPhone) btnPhone.addEventListener("click", () => {
				otpChannel = "phone";
				paintChannel();
				sendPublishOtp();
			});

			await sendPublishOtp();
		});
	}

	function showPublishConfirm(manageData, onConfirm) {
		const readyNote = VERIFICATION_UI_ENABLED
			? `<div style="display:flex; gap:0.55rem; align-items:center; background:#f0fdf4; color:#166534; padding:0.75rem 1rem; border-radius:8px; border:1px solid #bbf7d0; font-size:0.85rem; font-weight:600;">
						<span style="font-size:1rem;">\u2713</span>
						<span>Organizer verification passed. Proceeding to publish.</span>
					</div>`
			: `<div style="display:flex; gap:0.55rem; align-items:center; background:#eff6ff; color:#1e40af; padding:0.75rem 1rem; border-radius:8px; border:1px solid #bfdbfe; font-size:0.85rem; font-weight:600;">
						<span style="font-size:1rem;">\u2139</span>
						<span>Your design, policies, and registration form will go live for attendees.</span>
					</div>`;
		let modal = document.getElementById("publishGateModal");
		if (!modal) {
			modal = document.createElement("div");
			modal.id = "publishGateModal";
			modal.style.cssText = "position:fixed; inset:0; z-index:10000; background:rgba(15,23,42,0.7); backdrop-filter:blur(3px); display:flex; align-items:center; justify-content:center; padding:1.25rem;";
			document.body.appendChild(modal);
		}
		modal.style.display = "flex";
		modal.innerHTML = `
			<div style="background:#ffffff; border-radius:16px; max-width:520px; width:100%; box-shadow:0 25px 60px rgba(0,0,0,0.35); overflow:hidden;">
				<div style="padding:1.5rem 1.75rem; background:linear-gradient(135deg, #059669 0%, #047857 100%); color:#fff;">
					<div style="font-size:0.72rem; font-weight:700; opacity:0.92; letter-spacing:0.08em; text-transform:uppercase; margin-bottom:0.35rem;">Ready to Go Live</div>
					<h3 style="margin:0; font-size:1.25rem; font-weight:800;">Publish this event?</h3>
				</div>
				<div style="padding:1.5rem 1.75rem;">
					<p style="margin:0 0 0.75rem; color:#334155; line-height:1.55; font-size:0.95rem;">
						You are about to publish <strong style="color:#0f172a;">${manageData.event_title || "your event"}</strong>.
						${readIsPrivate()
							? "This is a <strong style=\"color:#92400e;\">private (link-only)</strong> event: it will not appear on the home page, categories or search. Share the event link and attendees can open it and book."
							: "Once published, attendees can discover and register for it."}
					</p>
					${readyNote}
				</div>
				<div style="display:flex; justify-content:flex-end; gap:0.65rem; padding:1rem 1.75rem 1.5rem; border-top:1px solid #e2e8f0; background:#f8fafc;">
					<button id="publishConfirmCancel" type="button" style="background:#ffffff; border:1.5px solid #cbd5e1; color:#475569; padding:0.55rem 1.15rem; border-radius:8px; font-weight:700; font-size:0.88rem; cursor:pointer;">Cancel</button>
					<button id="publishConfirmOk" type="button" style="background:linear-gradient(135deg, #10b981 0%, #047857 100%); color:#fff; padding:0.55rem 1.25rem; border:none; border-radius:8px; font-weight:700; font-size:0.88rem; cursor:pointer;">\u2713 Publish Event Now</button>
				</div>
			</div>
		`;
		document.getElementById("publishConfirmCancel").addEventListener("click", closePublishGateModal);
		document.getElementById("publishConfirmOk").addEventListener("click", onConfirm);
	}

	async function handleFinalPublish() {
		if (_publishInFlight) return;
		if (isLiveForUpdates()) {
			_publishInFlight = true;
			try {
				await updateLiveEvent();
			} finally {
				_publishInFlight = false;
			}
			return;
		}
		if (VERIFICATION_UI_ENABLED && !(isAdminEmbed && isAdminUser)) {
		const info = await fetchVerificationStatus(true);
		const statusKey = info ? info.verification_status : "NOT_SUBMITTED";
		if (statusKey !== "VERIFIED") {
			showPublishGateModal(statusKey, info ? info.rejection_reason : null);
			return;
			}
		}

		if (!canPublishNew && !isPublishedLifecycle()) {
			showNotification("You already have an active event. You can create and publish a new event only after your current event has ended.");
			return;
		}
		if (endIsBeforeStart()) {
			showNotification("Event end date & time must be after the start. Fix the schedule in Manage, then publish again.");
			return;
		}

		_publishInFlight = true;
		const btnPublish = document.getElementById("btnPublishForm");
		const btnTop = document.getElementById("btnTopPublish");
		setWizardNavBusy(btnPublish, true, "<span>Publishing\u2026</span>");
		setWizardNavBusy(btnTop, true, "<span>Publishing\u2026</span>");

		try {
			const manageSaved = await autoSaveManageEvent();
			if (!manageSaved) {
				showNotification("Could not save Manage details. Publishing cancelled.");
				return;
			}
			await autoSaveEventDesign();
			if (window.JodFormBuilder && typeof window.JodFormBuilder.saveDraft === "function") {
				try {
					await window.JodFormBuilder.saveDraft();
				} catch (formErr) {
					console.warn("Registration form save warning:", formErr);
				}
			}

		const manageData = collectManageEventPayload();
		const missing = await verifyCurrentEventIsValid(manageData);
		if (missing && missing.length > 0) {
			alert("Please complete the following before publishing: " + missing.join(", "));
				if (missing.indexOf("Event title") >= 0) switchTab("manage");
			return;
		}

		showPublishConfirm(manageData, async () => {
			closePublishGateModal();
				_publishInFlight = true;
				setWizardNavBusy(btnPublish, true, "<span>Publishing\u2026</span>");
				setWizardNavBusy(btnTop, true, "<span>Publishing\u2026</span>");

				async function postPublishEvent() {
				const cur = await ensureCurrentEventExists();
					const event_id = activeEventId || (cur && cur.event_id) || _publishEventId || null;
					const dateInput = document.getElementById("eventDateInput");
					const endDateInput = document.getElementById("eventEndDateInput");
					const locationInput = document.getElementById("eventLocationInput");
					const formatInput = document.getElementById("eventFormatInput");

				const payload = {
					organizer_email: email,
					event_id: event_id || undefined,
					event_title: manageData.event_title,
						event_category: collectEventCategory() || undefined,
						event_mode: formatInput ? formatInput.value : undefined,
						venue: locationInput ? locationInput.value.trim() : undefined,
						address: locationInput ? locationInput.value.trim() : undefined,
						latitude: readVenueCoord("eventVenueLat"),
						longitude: readVenueCoord("eventVenueLon"),
						place_id: (document.getElementById("eventVenuePlaceId") || {}).value || null,
						event_start_date: toIstIsoFromDatetimeLocal(dateInput && dateInput.value),
						event_end_date: toIstIsoFromDatetimeLocal(endDateInput && endDateInput.value),
						event_start_time: timeFromDatetimeLocal(dateInput && dateInput.value),
						event_end_time: timeFromDatetimeLocal(endDateInput && endDateInput.value),
						duration: (document.getElementById("eventDurationInput")?.value || "").trim().slice(0, 20),
						event_status: "published",
						tickets_json: collectTicketsJson(),
						agenda_json: collectAgendaJson(),
						policies_json: collectPoliciesJson(),
						about_event: readAboutEventHtml() || undefined,
						is_private: readIsPrivate()
				};
				if (isAdminEmbed && isAdminUser) {
					payload.event_type = "admin_hosting";
				}

				const res = await fetch(`${HOST_EVENTS_API_BASE}/manage`, {
					method: "POST",
					headers: Object.assign({}, getAuthHeaders(), { "Content-Type": "application/json" }),
					body: JSON.stringify(payload)
				});
					const data = await res.json().catch(() => ({}));
					if (!res.ok) throw new Error(apiErrorMessage(data, "Publishing failed on the server."));

					if (data.catalog_synced === false) {
						throw new Error(
							data.catalog_sync_error ||
							"Event was saved but could not be published to the public catalog. Please try again."
						);
					}

				if (data.event_id) {
						activeEventId = data.event_id;
					_publishEventId = data.event_id;
					sessionStorage.setItem(`active_event_id_${email}`, String(data.event_id));
				}

					// Publish registration form so Buy Ticket can load published-form.html
					if (window.JodFormBuilder && typeof window.JodFormBuilder.saveAndPublishForEvent === "function") {
						try {
							await window.JodFormBuilder.saveAndPublishForEvent();
						} catch (formPublishErr) {
							console.warn("Registration form publish warning:", formPublishErr);
							showNotification("Event is live, but the registration form could not be published. Open Form Builder and publish the form.");
						}
					}

					currentLifecycle = data.lifecycle || "published";
				hasEvent = true;
				sessionStorage.setItem(`has_event_${email}`, "true");
				const title = manageData.event_title || "My Published Event";
				if (dashEventTitle) dashEventTitle.textContent = title;
					applySectionActionLabels();
					renderOverviewState();
					showNotification(`Event "${title}" is now live on Home, Category, and Event Details pages.`);
				if (typeof window.loadFormSubmissionsData === "function") {
					try { window.loadFormSubmissionsData(); } catch (_) {}
				}
				switchTab("overview");
				}

				async function authenticateThenPublish() {
					setWizardNavBusy(btnPublish, false);
					setWizardNavBusy(btnTop, false);
					const verified = await showPublishAuthOtpModal();
					if (!verified) return false;
					setWizardNavBusy(btnPublish, true, "<span>Publishing\u2026</span>");
					setWizardNavBusy(btnTop, true, "<span>Publishing\u2026</span>");
					await postPublishEvent();
					return true;
				}

				try {
					setWizardNavBusy(btnPublish, false);
					setWizardNavBusy(btnTop, false);
					const skipOtp = await localDevSkipsPublishOtp();
					if (!skipOtp) {
					const verified = await showPublishAuthOtpModal();
					if (!verified) return;
					}
					setWizardNavBusy(btnPublish, true, "<span>Publishing\u2026</span>");
					setWizardNavBusy(btnTop, true, "<span>Publishing\u2026</span>");
					await postPublishEvent();
			} catch (err) {
				const msg = err && err.message ? err.message : String(err || "");
					if (isPublishAuthError(msg)) {
						try {
							await authenticateThenPublish();
						} catch (retryErr) {
							showNotification((retryErr && retryErr.message) || "Failed to publish event. Please try again.");
						}
					} else if (/already have an active event/i.test(msg)) {
						showNotification("You already have an active event. You can create and publish a new event only after your current event has ended.");
					} else if (/verification|under review|rejected/i.test(msg)) {
					const refreshed = await fetchVerificationStatus(true);
					showPublishGateModal(
						refreshed ? refreshed.verification_status : "NOT_SUBMITTED",
						refreshed ? refreshed.rejection_reason : null
					);
				} else {
						showNotification(msg || "Failed to publish event. Please try again.");
				}
				} finally {
					_publishInFlight = false;
					setWizardNavBusy(btnPublish, false);
					setWizardNavBusy(btnTop, false);
			}
		});
		} finally {
			setWizardNavBusy(btnPublish, false);
			setWizardNavBusy(btnTop, false);
			_publishInFlight = false;
		}
	}

	if (btnPublishForm) {
		btnPublishForm.addEventListener("click", (e) => {
			if (e && typeof e.preventDefault === "function") e.preventDefault();
			if (e && typeof e.stopPropagation === "function") e.stopPropagation();
			handleFinalPublish();
		});
	}

	if (btnTopPublish) {
		btnTopPublish.addEventListener("click", (e) => {
			if (e && typeof e.preventDefault === "function") e.preventDefault();
			handleFinalPublish();
		});
	}

	// Expose active event id for form-builder and other modules
	window.JodOrganizer = {
		getActiveEventId: () => activeEventId,
		getOrganizerEmail: () => email,
		getLifecycle: () => currentLifecycle,
		advanceFormToTicket: advanceFormToTicket,
		isLiveForUpdates: isLiveForUpdates,
		refreshTicketFormFields: function () {
			try {
				if (ticketCanvasCtrl && typeof ticketCanvasCtrl.setFormFields === "function") {
					ticketCanvasCtrl.setFormFields(detectHostFormIdentityFields());
				}
			} catch (_) {}
		},
	};

	const btnPublishEventFromTicket = document.getElementById("btnPublishEventFromTicket");
	if (btnPublishEventFromTicket) {
		btnPublishEventFromTicket.addEventListener("click", (e) => {
			if (e && typeof e.preventDefault === "function") e.preventDefault();
			handleFinalPublish();
		});
	}

	// Expose verification controls globally (so Settings tab or other parts can open the panel)
	window.openOrganizerVerificationPanel = function () {
		if (!VERIFICATION_UI_ENABLED) return;
		showVerificationOverlay();
		fetchVerificationStatus(true).then(() => {
			renderVerificationPanel(currentVerificationInfo || { verification_status: "NOT_SUBMITTED" });
		});
	};

	// \u2500\u2500 Information Symbol 'i' Modal Logic \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
	const INFO_DETAILS_DATA = {
		"exhibitors-overview": {
			badge: "Exhibitors & Booth AI",
			title: "AI Booth Placement & Traffic Optimization",
			icon: "\ud83c\udfaa",
			description: "Our machine learning engine analyzes floor plans, attendee demographic interests, and entry gate traffic flows to suggest peak booth locations and dynamic pricing.",
			sections: [
				{
					heading: "How AI Optimization Works",
					content: "1. <strong>Heatmap Simulation:</strong> Maps predicted footfall vectors from main entrances to key stage halls.<br/>2. <strong>Category Balance:</strong> Distributes direct competitors across different aisle zones.<br/>3. <strong>Revenue Maximization:</strong> Adjusts booth tier pricing based on historical demand."
				},
				{
					heading: "\ud83d\ude80 Traffic Optimization",
					content: "<strong>Recommendation:</strong> Relocate TechCorp booth #B-12 to Hall A Entrance to boost footfall by +24%.<br/><br/>\u2022 <strong>+24% Footfall Surge:</strong> Positioning near Hall A Entrance increases attendee exposure.<br/>\u2022 <strong>Queue Reduction:</strong> Reduces choke points in secondary corridors.<br/>\u2022 <strong>Sponsor Value:</strong> High visibility increases booth lead captures."
				},
				{
					heading: "\ud83d\udc8e Sponsorship Pricing Suggestion",
					content: "High demand predicted for Hall C Premium booths. Suggest +15% package price surge for late registrations.<br/><br/>\u2022 <strong>Inventory Remaining:</strong> Only 22% of Hall C booths available.<br/>\u2022 <strong>Suggested Surge:</strong> +15% price increase.<br/>\u2022 <strong>Projected Extra Revenue:</strong> \u20b945,000."
				},
				{
					heading: "\ud83d\udcca Popular Booth Forecast",
					content: "Booths #A-01 to #A-05 are predicted to receive 65% of attendee check-in scans.<br/><br/>\u2022 <strong>Avg Dwell Time:</strong> 8.5 minutes per visitor.<br/>\u2022 <strong>Peak Traffic Hours:</strong> 11:30 AM & 02:30 PM.<br/>\u2022 <strong>Recommended Prep:</strong> Assign dedicated volunteer scanners and Wi-Fi repeaters to Hall A."
				},
				{
					heading: "Recommended Action Plan",
					content: "Review high-demand booths regularly and assign prime spots to key partners early to maximize booth sales ROI."
				}
			]
		},
		"traffic-opt": {
			badge: "Traffic Analytics",
			title: "Traffic Optimization Details",
			icon: "\ud83d\ude80",
			description: "Detailed analysis for relocating high-traffic exhibitors (e.g. TechCorp booth #B-12) to Hall A Entrance.",
			sections: [
				{
					heading: "Impact & Benefits",
					content: "\u2022 <strong>+24% Footfall Surge:</strong> Positioning near Hall A Entrance increases attendee exposure.<br/>\u2022 <strong>Queue Reduction:</strong> Reduces choke points in secondary corridors.<br/>\u2022 <strong>Sponsor Value:</strong> High visibility increases booth lead captures."
				},
				{
					heading: "Implementation",
					content: "Contact exhibitor to confirm booth relocation. Update gate digital maps automatically."
				}
			]
		},
		"sponsorship-pricing": {
			badge: "Pricing Intelligence",
			title: "Sponsorship Pricing & Dynamic Surge",
			icon: "\ud83d\udc8e",
			description: "Algorithmically calculated price surge model based on inventory scarcity and time remaining until event day.",
			sections: [
				{
					heading: "Current Metrics",
					content: "\u2022 <strong>Inventory Remaining:</strong> Only 22% of Hall C booths available.<br/>\u2022 <strong>Suggested Surge:</strong> +15% price increase.<br/>\u2022 <strong>Projected Extra Revenue:</strong> \u20b945,000."
				},
				{
					heading: "Best Practice",
					content: "Enable automated pricing tiers to capture high late-registration willingness-to-pay."
				}
			]
		},
		"booth-forecast": {
			badge: "Predictive Analytics",
			title: "Popular Booth Check-in Forecast",
			icon: "\ud83d\udcca",
			description: "Predicts attendee scan distribution across all booths based on ticket surveys and industry interests.",
			sections: [
				{
					heading: "Key Predictions",
					content: "\u2022 <strong>Top Zone:</strong> Booths #A-01 to #A-05 will attract 65% of total scans.<br/>\u2022 <strong>Avg Dwell Time:</strong> 8.5 minutes per visitor.<br/>\u2022 <strong>Peak Traffic Hours:</strong> 11:30 AM & 02:30 PM."
				},
				{
					heading: "Recommended Prep",
					content: "Ensure dedicated volunteer scanners and Wi-Fi repeaters are assigned to Hall A."
				}
			]
		},
		"communicate-overview": {
			badge: "Communication Hub",
			title: "Omnichannel Broadcast Studio Guide",
			icon: "\ud83d\udce2",
			description: "Centralized messaging studio to compose, schedule, and broadcast multi-channel announcements across Email, SMS, WhatsApp, and Mobile Push.",
			sections: [
				{
					heading: "\u2709\ufe0f Email Campaigns",
					content: "Send personalized broadcast emails, ticket confirmations, calendar invites, and automated event reminders.<br/><br/>\u2022 <strong>Delivery Rate:</strong> 99.4% inbox placement.<br/>\u2022 <strong>Avg Open Rate:</strong> 42.8% for event broadcasts.<br/>\u2022 <strong>Supported Media:</strong> PDF Tickets, Calendar Passes (.ics), Custom HTML.<br/>\u2022 <strong>Pro Tip:</strong> Schedule your primary reminder email 24 hours prior to door opening for maximum attendance turn-out."
				},
				{
					heading: "\ud83d\udcf1 SMS & Push Alerts",
					content: "Instant delivery channel for urgent notifications, parking updates, schedule shifts, and security alerts.<br/><br/>\u2022 <strong>Delivery Speed:</strong> Delivered within 3 seconds worldwide.<br/>\u2022 <strong>Open Rate:</strong> 98% read rate.<br/>\u2022 <strong>DLT Verification:</strong> Compliant with Indian telecom DLT regulations.<br/>\u2022 <strong>Usage:</strong> Reserve SMS for urgent gate check-in pass delivery and emergencies."
				},
				{
					heading: "\ud83d\udcac WhatsApp Integration",
					content: "Direct WhatsApp messaging with interactive buttons, green-tick verification, and instant QR pass delivery.<br/><br/>\u2022 <strong>Instant Ticket Delivery:</strong> Sends PDF tickets directly to attendee WhatsApp.<br/>\u2022 <strong>Read Rate:</strong> 95% within 5 minutes.<br/>\u2022 <strong>Interactive Buttons:</strong> 'View Venue Map', 'Add to Calendar', 'Ask Bot'.<br/>\u2022 <strong>Setup:</strong> Ensure WhatsApp template permissions are active prior to mass blasts."
				},
				{
					heading: "\ud83d\udce3 Announcement Center",
					content: "Broadcast live notices across attendee mobile web apps, hall digital signage screens, and stage audio.<br/><br/>\u2022 <strong>Screen Takeover:</strong> Push emergency or keynote alerts to hall screens.<br/>\u2022 <strong>Targeting:</strong> Select specific halls, VIP lounges, or all venue zones.<br/>\u2022 <strong>Auto-Translation:</strong> Instant translation into major regional languages.<br/>\u2022 <strong>Best Practice:</strong> Publish key session start alerts 10 minutes beforehand to direct crowd movement."
				},
				{
					heading: "Targeting & AI Copywriter",
					content: "1. Filter recipient audience by All Attendees, VIP Pass Holders, Exhibitors, or Keynote Speakers.<br/>2. Click <strong>Generate Message with AI</strong> to draft high-converting announcement copy instantly."
				}
			]
		},
		"email-campaigns": {
			badge: "Channel Details",
			title: "Email Campaigns & Automation Studio",
			icon: "\u2709\ufe0f",
			description: "Send personalized broadcast emails, ticket confirmations, calendar invites, and automated event reminders.",
			sections: [
				{
					heading: "Performance Standards",
					content: "\u2022 <strong>Delivery Rate:</strong> 99.4% inbox placement.<br/>\u2022 <strong>Avg Open Rate:</strong> 42.8% for event broadcasts.<br/>\u2022 <strong>Supported Media:</strong> PDF Tickets, Calendar Passes (.ics), Custom HTML."
				},
				{
					heading: "Pro Tips",
					content: "Schedule your primary reminder email 24 hours prior to door opening for maximum attendance turn-out."
				}
			]
		},
		"sms-push-alerts": {
			badge: "Channel Details",
			title: "SMS & Mobile Push Emergency Broadcasts",
			icon: "\ud83d\udcf1",
			description: "Instant delivery channel for urgent notifications, parking updates, schedule shifts, and security alerts.",
			sections: [
				{
					heading: "Key Specifications",
					content: "\u2022 <strong>Delivery Speed:</strong> Delivered within 3 seconds worldwide.<br/>\u2022 <strong>Open Rate:</strong> 98% read rate.<br/>\u2022 <strong>DLT Verification:</strong> Compliant with Indian telecom DLT regulations."
				},
				{
					heading: "Usage Recommendations",
					content: "Reserve SMS broadcasts for urgent updates and gate check-in pass delivery."
				}
			]
		},
		"whatsapp-integration": {
			badge: "Channel Details",
			title: "WhatsApp Official Business API",
			icon: "\ud83d\udcac",
			description: "Direct WhatsApp messaging with interactive buttons, green-tick verification, and instant QR pass delivery.",
			sections: [
				{
					heading: "Capabilities & Features",
					content: "\u2022 <strong>Instant Ticket Delivery:</strong> Sends PDF tickets directly to attendee WhatsApp.<br/>\u2022 <strong>Read Rate:</strong> 95% within 5 minutes.<br/>\u2022 <strong>Interactive Buttons:</strong> 'View Venue Map', 'Add to Calendar', 'Ask Bot'."
				},
				{
					heading: "Setup Guide",
					content: "Ensure WhatsApp template permissions are active prior to sending mass blasts."
				}
			]
		},
		"announcement-center": {
			badge: "Channel Details",
			title: "Announcement & Screen Broadcast Center",
			icon: "\ud83d\udce2",
			description: "Broadcast live notices across attendee mobile web apps, hall digital signage screens, and stage audio.",
			sections: [
				{
					heading: "Channel Functions",
					content: "\u2022 <strong>Screen Takeover:</strong> Push emergency or keynote alerts to hall screens.<br/>\u2022 <strong>Targeting:</strong> Select specific halls, VIP lounges, or all venue zones.<br/>\u2022 <strong>Auto-Translation:</strong> Instant translation into major regional languages."
				},
				{
					heading: "Best Practice",
					content: "Publish key session start alerts 10 minutes beforehand to direct crowd movement."
				}
			]
		},
		"reports-overview": {
			badge: "Executive Reports",
			title: "Reports & Financial Intelligence",
			icon: "\ud83d\udcc8",
			description: "Comprehensive financial intelligence breakdown including gross sales, platform fees, taxes, attendee demographics, and AI-powered executive insights.",
			sections: [
				{
					heading: "Financial Calculation Standard",
					content: "\u2022 <strong>Gross Revenue:</strong> Sum of all ticket tier transactions.<br/>\u2022 <strong>Platform Fee:</strong> 5% service fee on each ticket sale.<br/>\u2022 <strong>GST:</strong> 18% GST on that 5% platform fee only.<br/>\u2022 <strong>Net Payout:</strong> Transferred to verified bank account after reconciliation."
				},
				{
					heading: "\u26a1 Registration Trend & Velocity",
					content: "Real-time registration sales velocity, daily run-rate, and peak purchase window tracking.<br/><br/>\u2022 <strong>Peak Hours:</strong> 6:00 PM - 9:30 PM.<br/>\u2022 <strong>Weekly Velocity:</strong> +18% growth week-over-week.<br/>\u2022 <strong>Checkout Conversion:</strong> 94.2% completion rate.<br/>\u2022 <strong>Action Step:</strong> Trigger automated cart-abandonment emails for uncompleted registrations."
				},
				{
					heading: "\ud83c\udfaf Marketing Attribution & Source Tracking",
					content: "Multi-touch attribution to determine which marketing campaigns generate the highest ticket sales.<br/><br/>\u2022 <strong>Instagram Stories:</strong> 41% of total registrations.<br/>\u2022 <strong>LinkedIn Posts:</strong> Highest ticket value (\u20b91,250 avg).<br/>\u2022 <strong>Direct Referral:</strong> 22% organic word-of-mouth.<br/>\u2022 <strong>Optimization Tip:</strong> Reallocate budget towards top-converting Instagram and LinkedIn channels."
				},
				{
					heading: "\ud83c\udff7\ufe0f Ticket Tier Elasticity & Pricing Insights",
					content: "Monitors ticket tier sell-out velocity to recommend optimal tier caps and price points.<br/><br/>\u2022 <strong>General Pass:</strong> 82% sold.<br/>\u2022 <strong>VIP Pass:</strong> 3.5x higher profit margin per seat.<br/>\u2022 <strong>Dynamic Suggestion:</strong> Introduce 'Phase 2 Late Pass' tier.<br/>\u2022 <strong>Strategy:</strong> Close Early Bird tier early to create scarcity demand for standard passes."
				},
				{
					heading: "Audience Analytics",
					content: "Tracks registrant location by IP/address to display top city distribution."
				}
			]
		},
		"reg-trend-insight": {
			badge: "Sales Insights",
			title: "Registration Trend & Velocity",
			icon: "\u26a1",
			description: "Real-time registration sales velocity, daily run-rate, and peak purchase window tracking.",
			sections: [
				{
					heading: "Analytics Breakdown",
					content: "\u2022 <strong>Peak Hours:</strong> 6:00 PM - 9:30 PM.<br/>\u2022 <strong>Weekly Velocity:</strong> +18% growth week-over-week.<br/>\u2022 <strong>Checkout Conversion:</strong> 94.2% completion rate."
				},
				{
					heading: "Action Step",
					content: "Trigger automated cart-abandonment emails for uncompleted registrations."
				}
			]
		},
		"mktg-source-insight": {
			badge: "Marketing ROI",
			title: "Marketing Attribution & Source Tracking",
			icon: "\ud83c\udfaf",
			description: "Multi-touch attribution to determine which marketing campaigns generate the highest ticket sales.",
			sections: [
				{
					heading: "Top Performers",
					content: "\u2022 <strong>Instagram Stories:</strong> 41% of total registrations.<br/>\u2022 <strong>LinkedIn Posts:</strong> Highest ticket value (\u20b91,250 avg).<br/>\u2022 <strong>Direct Referral:</strong> 22% organic word-of-mouth."
				},
				{
					heading: "Optimization Tip",
					content: "Reallocate promotional budget towards top-converting Instagram and LinkedIn channels."
				}
			]
		},
		"pricing-insight": {
			badge: "Pricing Strategy",
			title: "Ticket Tier Elasticity & Pricing Insights",
			icon: "\ud83c\udff7\ufe0f",
			description: "Monitors ticket tier sell-out velocity to recommend optimal tier caps and price points.",
			sections: [
				{
					heading: "Current Metrics",
					content: "\u2022 <strong>General Pass:</strong> 82% sold.<br/>\u2022 <strong>VIP Pass:</strong> 3.5x higher profit margin per seat.<br/>\u2022 <strong>Dynamic Suggestion:</strong> Introduce 'Phase 2 Late Pass' tier."
				},
				{
					heading: "Strategy Recommendation",
					content: "Close Early Bird tier early to create scarcity demand for standard passes."
				}
			]
		},
		"eventday-crowd-alert": {
			badge: "Live Safety & Ops",
			title: "AI Crowd Density & Safety Monitoring",
			icon: "\ud83d\udea8",
			description: "Real-time gate scanner frequency monitoring and computer vision crowd density alerts.",
			sections: [
				{
					heading: "Live Safety Thresholds",
					content: "\u2022 <strong>Current Gate Flow:</strong> 42 check-ins/minute (Normal).<br/>\u2022 <strong>Max Safety Capacity:</strong> 80 check-ins/minute.<br/>\u2022 <strong>Average Queue Time:</strong> 1.2 minutes."
				},
				{
					heading: "Automated Bottleneck Protocol",
					content: "1. <strong>Reroute Alert:</strong> Directs overflow crowd to secondary gates.<br/>2. <strong>Staff Push:</strong> Dispatches additional volunteer scanners automatically.<br/>3. <strong>Security Alert:</strong> Notifies venue control if hall reaches 90% capacity."
				}
			]
		},
		"eventday-overview": {
			badge: "Live Operations",
			title: "Event Day Live Operations Guide",
			icon: "\ud83d\udea8",
			description: "Real-time command center for managing door check-ins, entry gate configurations, volunteer scanner passes, crowd safety alerts, and live incident management.",
			sections: [
				{
					heading: "Gate Operations",
					content: "\u2022 <strong>QR Ticket Validation:</strong> Use device camera or manual input to validate attendee ticket numbers instantly.<br/>\u2022 <strong>Gate Management:</strong> Create isolated entry gates (e.g. Gate 1, VIP Portal) specific to this event.<br/>\u2022 <strong>Staff Scanner Passes:</strong> Assign passcode credentials to gate volunteers to track live scan throughput."
				},
				{
					heading: "\ud83d\udea8 AI Crowd Density & Bottleneck Alert",
					content: "Real-time gate scanner frequency monitoring and computer vision crowd density alerts.<br/><br/>\u2022 <strong>Current Gate Flow:</strong> 42 check-ins/minute (Normal).<br/>\u2022 <strong>Max Safety Capacity:</strong> 80 check-ins/minute.<br/>\u2022 <strong>Average Queue Time:</strong> 1.2 minutes."
				},
				{
					heading: "Automated Bottleneck Protocol",
					content: "1. <strong>Reroute Alert:</strong> Directs overflow crowd to secondary gates.<br/>2. <strong>Staff Push:</strong> Dispatches additional volunteer scanners automatically.<br/>3. <strong>Security Alert:</strong> Notifies venue control if hall reaches 90% capacity."
				},
				{
					heading: "Crowd Control & Safety",
					content: "Real-time AI crowd density alerts notify control if hall occupancy or gate entry queues reach capacity limits."
				}
			]
		}
	};

	const infoModal = document.getElementById("infoDetailsModal");
	const infoModalIconBg = document.getElementById("infoModalIconBg");
	const infoModalBadge = document.getElementById("infoModalBadge");
	const infoModalTitle = document.getElementById("infoModalTitle");
	const infoModalBody = document.getElementById("infoModalBody");
	const btnCloseInfoModal = document.getElementById("btnCloseInfoModal");
	const btnGotItInfoModal = document.getElementById("btnGotItInfoModal");

	function openInfoModal(typeKey) {
		const data = INFO_DETAILS_DATA[typeKey] || {
			badge: "Information",
			title: "Details & Insights",
			icon: "\u2139\ufe0f",
			description: "Detailed information for this section.",
			sections: []
		};

		if (infoModalIconBg) infoModalIconBg.textContent = data.icon || "\u2139\ufe0f";
		if (infoModalBadge) infoModalBadge.textContent = data.badge || "MODULE INFO CARD";
		if (infoModalTitle) infoModalTitle.textContent = data.title || "Information Card";

		let html = `
			<div style="background: linear-gradient(135deg, #eff6ff 0%, #f0fdf4 100%); border: 1.5px solid #bfdbfe; border-left: 5px solid #2563eb; border-radius: 14px; padding: 1.1rem 1.25rem; margin-bottom: 1rem; box-shadow: 0 4px 12px rgba(37, 99, 235, 0.05);">
				<div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.4rem;">
					<span style="background: #2563eb; color: #ffffff; font-size: 0.72rem; font-weight: 800; padding: 0.2rem 0.65rem; border-radius: 12px; text-transform: uppercase; letter-spacing: 0.04em;">Module Summary</span>
					<span style="font-size: 0.75rem; font-weight: 700; color: #2563eb;">Information Card Format</span>
				</div>
				<p style="font-size: 0.9rem; color: #1e293b; line-height: 1.6; margin: 0; font-weight: 500;">${data.description}</p>
			</div>
		`;

		if (data.sections && data.sections.length > 0) {
			html += `<div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 1rem;">`;
			data.sections.forEach((sec, idx) => {
				html += `
					<div style="background: #ffffff; border: 1.5px solid #e2e8f0; border-radius: 14px; padding: 1.2rem; box-shadow: 0 4px 16px rgba(15, 23, 42, 0.04); display: flex; flex-direction: column; justify-content: space-between; transition: all 0.2s ease;">
						<div>
							<div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 0.65rem; border-bottom: 1px solid #f1f5f9; padding-bottom: 0.55rem;">
								<h4 style="font-size: 0.9rem; font-weight: 800; color: #0f172a; margin: 0; display: flex; align-items: center; gap: 0.4rem;">${sec.heading}</h4>
								<span style="background: #f8fafc; color: #475569; font-size: 0.7rem; font-weight: 800; padding: 0.15rem 0.5rem; border-radius: 8px; border: 1px solid #cbd5e1;">CARD ${idx + 1}</span>
							</div>
							<div style="font-size: 0.85rem; color: #334155; line-height: 1.6;">${sec.content}</div>
						</div>
					</div>
				`;
			});
			html += `</div>`;
		}

		if (infoModalBody) infoModalBody.innerHTML = html;
		if (infoModal) {
			infoModal.style.display = "flex";
		}
	}

	function closeInfoModal() {
		if (infoModal) infoModal.style.display = "none";
	}

	if (btnCloseInfoModal) btnCloseInfoModal.addEventListener("click", closeInfoModal);
	if (btnGotItInfoModal) btnGotItInfoModal.addEventListener("click", closeInfoModal);

	if (infoModal) {
		infoModal.addEventListener("click", (e) => {
			if (e.target === infoModal) closeInfoModal();
		});
	}

	// Attach click delegation for all info-details-btn elements
	document.addEventListener("click", (e) => {
		const btn = e.target.closest(".info-details-btn");
		if (btn) {
			e.preventDefault();
			e.stopPropagation();
			const infoType = btn.getAttribute("data-info-type");
			if (infoType) {
				openInfoModal(infoType);
			}
		}
	});

	// Expose functions to global window scope for tab switching
	window.loadRegistrationModuleData = loadRegistrationModuleData;
	window.loadCommunicationsData = loadCommunicationsData;
	window.loadReportsData = loadReportsData;
	window.loadExhibitors = loadExhibitors;
	window.loadGates = loadGates;
	window.loadVolunteers = loadVolunteers;
	window.loadScanners = loadVolunteers;
	window.renderOverviewState = renderOverviewState;

	// Hash change listener for URL routing (legacy support)
	function handleHashChange() {
		if (window.__updatingHash) return;
		const hash = window.location.hash.slice(1);
		if (hash && hash.trim() !== '' && hash !== 'overview') {
			switchTab(hash);
		}
	}

	window.addEventListener('hashchange', handleHashChange);
}

if (document.readyState === "loading") {
	document.addEventListener("DOMContentLoaded", initOrganizerDashboard);
} else {
	initOrganizerDashboard();
}

// Safety check: if no tab-section is active after init, restore URL tab or overview
setTimeout(() => {
	try {
		const sections = Array.from(document.querySelectorAll('.tab-section'));
		const anyActive = sections.some(s => s && s.classList.contains('active-tab'));
		if (!anyActive) {
			const fallbackTab = getInitialTabFromUrl() || 'overview';
			console.warn('No active tab section after init \u2014 falling back to:', fallbackTab);
			if (typeof window.switchTab === 'function') window.switchTab(fallbackTab);
		}
	} catch (e) { console.warn('Visibility fallback check failed', e); }
}, 800);
