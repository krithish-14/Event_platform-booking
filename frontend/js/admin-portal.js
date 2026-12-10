(() => {
	"use strict";

	function apiBase() {
		if (typeof window !== "undefined" && window.JodConfig && typeof window.JodConfig.getApiOrigin === "function") {
			const origin = window.JodConfig.getApiOrigin();
			if (origin) return String(origin).replace(/\/$/, "");
		}
		if (typeof window !== "undefined" && window.JodHealth && typeof window.JodHealth.getApiBaseUrl === "function") {
			const origin = window.JodHealth.getApiBaseUrl();
			if (origin) return String(origin).replace(/\/$/, "");
		}
		if (window.JOD_API_BASE_OVERRIDE) return String(window.JOD_API_BASE_OVERRIDE).replace(/\/$/, "");
		return "https://api.jodevents.com";
	}

	function token() {
		return window.JodAuth && typeof window.JodAuth.getToken === "function"
			? window.JodAuth.getToken()
			: null;
	}

	function user() {
		return window.JodAuth ? window.JodAuth.getUser() : null;
	}

	function escapeHtml(value) {
		return String(value || "")
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	}

	function compactEventId(value) {
		return String(value || "").replace(/-/g, "").toLowerCase().trim();
	}

	function formatWhen(iso) {
		if (!iso) return "\u2014";
		let raw = String(iso).trim();
		if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(raw) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(raw)) {
			raw = raw.replace(" ", "T") + "Z";
		}
		const d = new Date(raw);
		if (Number.isNaN(d.getTime())) return "\u2014";
		return d.toLocaleString("en-IN", {
			timeZone: "Asia/Kolkata",
			day: "2-digit",
			month: "short",
			year: "numeric",
			hour: "2-digit",
			minute: "2-digit"
		});
	}

	function authHeaders(extra) {
		const headers = Object.assign({}, extra || {});
		const tok = token();
		if (tok && tok !== "null" && tok !== "undefined") {
			headers.Authorization = "Bearer " + tok;
		}
		return headers;
	}

	async function adminFetch(url, options) {
		const opts = Object.assign({ credentials: "include" }, options || {});
		opts.headers = authHeaders(opts.headers);
		if (window.JodAuth && typeof window.JodAuth.fetchAuth === "function") {
			return window.JodAuth.fetchAuth(url, opts);
		}
		return fetch(url, opts);
	}

	async function requireAdmin() {
		const current = user();
		if (!token() && !(window.JodAuth && window.JodAuth.isLoggedIn && window.JodAuth.isLoggedIn()) && !current) {
			window.location.replace("login.html");
			return null;
		}
		try {
			const res = await adminFetch(`${apiBase()}/api/admin/me`);
			if (res.status === 403) {
				// Admin access was revoked: refresh the saved profile so login stops routing here.
				if (window.JodAuth && typeof window.JodAuth.validateSession === "function") {
					try { await window.JodAuth.validateSession(); } catch (_) {}
				}
				window.location.replace("/");
				return null;
			}
			if (!res.ok) {
				window.location.replace("login.html");
				return null;
			}
			const me = await res.json();
			window.__adminMe = me;
			const accessNav = document.getElementById("adminNavAccess");
			if (accessNav) accessNav.hidden = !me.is_super_admin;
			const email = me.email || (current && current.email) || "Admin";
			const label = document.getElementById("adminUserLabel");
			if (label) label.textContent = email;
			const labelMobile = document.getElementById("adminUserLabelMobile");
			if (labelMobile) labelMobile.textContent = email;
			return me;
		} catch (_) {
			window.location.replace("login.html");
			return null;
		}
	}

	async function loadRows(query) {
		const qs = query ? `?q=${encodeURIComponent(query)}` : "";
		const res = await adminFetch(`${apiBase()}/api/admin/submissions${qs}`);
		if (res.status === 401 || res.status === 403) {
			window.location.replace("login.html");
			return null;
		}
		if (!res.ok) {
			const data = await res.json().catch(() => ({}));
			const detail = data && data.detail;
			throw new Error(typeof detail === "string" ? detail : "Could not load submissions.");
		}
		return res.json();
	}

	function looksLikeName(value) {
		const t = String(value || "").trim();
		if (t.length < 2 || t.length > 80 || t.includes("@")) return false;
		if (/[%$&#*!?=^+]{2,}/.test(t) || /\d{5,}/.test(t)) return false;
		const letters = (t.match(/[A-Za-z]/g) || []).length;
		const digits = (t.match(/\d/g) || []).length;
		return letters >= 2 && letters >= digits;
	}

	function looksLikePhone(value) {
		const digits = String(value || "").replace(/\D/g, "");
		return digits.length >= 8 && digits.length <= 15;
	}

	function displayAttendee(row) {
		const answers = (row && row.answers) || {};
		const fromAnswers = (keys, { allowIncludes = false } = {}) => {
			const exact = [];
			const soft = [];
			for (const key of Object.keys(answers)) {
				const label = String(key || "").trim().toLowerCase();
				const val = String(answers[key] == null ? "" : answers[key]).trim();
				if (!val) continue;
				if (keys.some((k) => label === k)) exact.push(val);
				else if (allowIncludes && keys.some((k) => k.length > 4 && label.includes(k))) soft.push(val);
			}
			return exact[0] || soft[0] || "";
		};
		const formEmail = fromAnswers(["email", "e-mail", "mail id", "mailid", "email address"], { allowIncludes: true });
		const formName = fromAnswers(["full name", "attendee name", "your name", "participant name", "guest name", "name"]);
		const formPhone = fromAnswers(["phone", "mobile", "whatsapp", "contact number", "number"], { allowIncludes: true });
		const email = String(
			formEmail || (row && (row.user_email || row.attendee_email)) || ""
		).trim();
		const rawName = String(formName || (row && row.attendee_name) || "").trim();
		const name = looksLikeName(rawName)
			? rawName
			: (email.includes("@") ? email.split("@")[0].replace(/[._+-]+/g, " ") : "Guest");
		const phoneRaw = formPhone || (row && row.attendee_phone) || "";
		const phone = looksLikePhone(phoneRaw) ? String(phoneRaw).trim() : "";
		return { name, email, phone };
	}

	function attendeeCellHtml(row) {
		const person = displayAttendee(row);
		return `<div class="admin-name">${escapeHtml(person.name)}</div>
			${person.email ? `<div class="admin-muted">${escapeHtml(person.email)}</div>` : ""}
			${person.phone ? `<div class="admin-muted">${escapeHtml(person.phone)}</div>` : ""}`;
	}

	function rowHtml(row, options) {
		const kind = row.kind || "form";
		const recordId = row.id || row.submission_id || row.booking_id;
		if (kind === "cancel") {
			return `<tr data-id="${escapeHtml(recordId)}" data-kind="cancel">
				<td>${attendeeCellHtml(row)}</td>
				<td>
					<button type="button" class="admin-event-title" data-event-key="${escapeHtml(eventKey(row))}" title="Show only this event">${escapeHtml(eventDisplayTitle(row))}</button>
					<div class="admin-muted">${escapeHtml(row.event_venue || "")}</div>
				</td>
				<td>
					<div class="admin-ticket-title">${escapeHtml(row.ticket_type || "Ticket")}${isAdminHostingEvent(row) ? ' <span class="admin-badge web">web</span>' : ""}</div>
					<div class="admin-muted">\u20b9${Number(row.ticket_price || 0).toLocaleString("en-IN")}</div>
				</td>
				<td class="admin-submitted">${escapeHtml(formatWhen(row.submitted_at))}</td>
				<td><span class="admin-badge cancel">Cancellation requested</span></td>
				<td>
					<div class="admin-actions">
						<button type="button" class="admin-btn ghost" data-attendee-form="${escapeHtml(recordId)}">Attendees form</button>
						<button type="button" class="admin-btn ghost" data-payment-form="${escapeHtml(recordId)}">Payment form</button>
						<button type="button" class="admin-btn accept" data-accept-cancel="${escapeHtml(recordId)}">Accept request</button>
					</div>
				</td>
			</tr>`;
		}
		const ready = Boolean(row.has_qr);
		const checkoutPending = isPendingCheckoutRow(row);
		const statusClass = ready ? "ready" : "pending";
		const statusLabel = ready ? "QR ready" : (checkoutPending ? "Pending checkout" : "Pending");
		const showGenerate = Boolean(options && options.showGenerate);
		const generateLabel = ready ? "Resend QR" : "Generate QR";
		const showDownload = showGenerate && ready;
		return `<tr data-id="${recordId}" data-kind="${escapeHtml(kind)}">
			<td>${attendeeCellHtml(row)}</td>
			<td>
				<button type="button" class="admin-event-title" data-event-key="${escapeHtml(eventKey(row))}" title="Show only this event">${escapeHtml(eventDisplayTitle(row))}</button>
				<div class="admin-muted">${escapeHtml(row.event_venue || "")}</div>
			</td>
			<td>
				<div class="admin-ticket-title">${escapeHtml(row.ticket_type || "Ticket")}${isAdminHostingEvent(row) ? ' <span class="admin-badge web">web</span>' : ""}</div>
				<div class="admin-muted">\u20b9${Number(row.ticket_price || 0).toLocaleString("en-IN")}</div>
				${row.transaction_id ? `<div class="admin-muted">Txn ${escapeHtml(row.transaction_id)}</div>` : ""}
			</td>
			<td class="admin-submitted">${escapeHtml(formatWhen(row.submitted_at))}</td>
			<td><span class="admin-badge ${statusClass}">${statusLabel}</span></td>
			<td>
				<div class="admin-actions">
					${showGenerate ? `<button type="button" class="admin-btn" data-kind="${escapeHtml(kind)}" data-generate="${recordId}">${generateLabel}</button>` : ""}
					${showDownload ? `<button type="button" class="admin-btn ghost" data-kind="${escapeHtml(kind)}" data-download-ticket="${recordId}" title="Download staff ticket PDF (name + logo, no price)">Download</button>` : ""}
					<button type="button" class="admin-btn ghost" data-kind="${escapeHtml(kind)}" data-answers="${recordId}">View form</button>
				</div>
			</td>
		</tr>`;
	}

	const SECTION_KEY = "jod_admin_section";
	const VALID_SECTIONS = ["overview", "host", "payment", "cancel", "host-data", "hosting", "support", "access"];

	function hostingFrameSrc() {
		const frame = document.getElementById("adminHostingFrame");
		const raw = (frame && frame.getAttribute("data-src")) || "/organizer-dashboard.html?adminEmbed=1&v=190";
		if (/^https?:\/\//i.test(raw) || raw.charAt(0) === "/") return raw;
		return `/${raw.replace(/^\.\//, "")}`;
	}

	function ensureHostingFrame() {
		const frame = document.getElementById("adminHostingFrame");
		if (!frame) return;
		const src = hostingFrameSrc();
		const current = frame.getAttribute("src") || "";
		if (!current || current === "about:blank" || current.indexOf("adminEmbed=1") === -1) {
			frame.setAttribute("src", src);
		}
	}

	function canManageAccess() {
		return Boolean(window.__adminMe && window.__adminMe.is_super_admin);
	}

	function hasWebsiteStudio() {
		const me = window.__adminMe || {};
		if (me.website_studio || me.is_super_admin) return true;
		const email = String(me.email || "").trim().toLowerCase();
		return email === "developer.jodbs@gmail.com";
	}

	function currentSection() {
		const raw = window.__adminSection || sessionStorage.getItem(SECTION_KEY) || "overview";
		if (raw === "access" && !canManageAccess()) return "overview";
		return VALID_SECTIONS.includes(raw) ? raw : "overview";
	}

	function setNavOpen(open) {
		const shell = document.querySelector(".admin-shell");
		const toggle = document.getElementById("adminNavToggle");
		const backdrop = document.getElementById("adminSidebarBackdrop");
		if (shell) shell.classList.toggle("is-nav-open", Boolean(open));
		if (toggle) toggle.setAttribute("aria-expanded", open ? "true" : "false");
		if (backdrop) backdrop.hidden = !open;
	}

	function setSection(section, options) {
		let next = VALID_SECTIONS.includes(section) ? section : "overview";
		if (next === "access" && !canManageAccess()) next = "overview";
		window.__adminSection = next;
		window.__adminShowingNotifications = false;
		try { sessionStorage.setItem(SECTION_KEY, next); } catch (_) {}
		document.querySelectorAll(".admin-nav-item[data-section]").forEach((btn) => {
			const active = btn.getAttribute("data-section") === next;
			btn.classList.toggle("is-active", active);
			btn.setAttribute("aria-selected", active ? "true" : "false");
		});
		if (!(options && options.skipApply)) applySection(window.__adminData);
		if (!(options && options.keepNavOpen)) setNavOpen(false);
	}

	function paintAdminPies(stats) {
		const pie = window.JodPieChart;
		if (!pie) return;
		pie.draw(document.getElementById("adminWorkloadPie"), [
			{ label: "Attendees", value: stats.host, color: "#4F7CFF" },
			{ label: "Payments", value: stats.pay, color: "#F5D142" },
			{ label: "Cancels", value: stats.cancel, color: "#FF7A7A" },
			{ label: "Hosts pending", value: stats.hostPending || 0, color: "#C084FC" },
			{ label: "Help open", value: stats.supportOpen, color: "#34d399" }
		], { emptyText: "No workload yet", valueNoun: "records" });
		pie.draw(document.getElementById("adminQrPie"), [
			{ label: "QR sent", value: stats.ready, color: "#16a34a" },
			{ label: "Need QR", value: stats.pending, color: "#FF7508" }
		], { emptyText: "No payments yet", valueNoun: "payments" });
	}

	function updateOverview(stats) {
		paintAdminPies(stats);

		const totalPay = Math.max(0, Number(stats.pay) || 0);
		const ready = Math.max(0, Number(stats.ready) || 0);
		const pending = Math.max(0, Number(stats.pending) || 0);
		const setText = (id, value) => {
			const el = document.getElementById(id);
			if (el) el.textContent = String(value);
		};
		setText("adminDonutValue", totalPay);
		setText("adminDonutLabel", "payments");
		setText("legendReady", ready);
		setText("legendPending", pending);
		renderNotifications();
	}

	function renderNotifications() {
		const list = document.getElementById("adminNotifyList");
		const badge = document.getElementById("adminNotifyBadge");
		const tickets = Array.isArray(window.__supportTickets) ? window.__supportTickets.slice() : [];
		const openCount = tickets.filter((t) => (t.status || "open") !== "resolved").length;
		const badges = [badge, document.getElementById("adminNotifyBadgeMobile")].filter(Boolean);
		badges.forEach((el) => {
			if (openCount > 0) {
				el.hidden = false;
				el.textContent = openCount > 99 ? "99+" : String(openCount);
			} else {
				el.hidden = true;
			}
		});
		if (!list) return;
		if (!tickets.length) {
			list.innerHTML = `<div class="admin-notify-empty">No Help &amp; Support tickets yet.</div>`;
			return;
		}
		const sorted = tickets.slice().sort((a, b) => {
			const aOpen = (a.status || "open") !== "resolved" ? 0 : 1;
			const bOpen = (b.status || "open") !== "resolved" ? 0 : 1;
			if (aOpen !== bOpen) return aOpen - bOpen;
			return String(b.created_at || "").localeCompare(String(a.created_at || ""));
		});
		list.innerHTML = sorted.map((ticket) => {
			const status = ticket.status || "open";
			const preview = String(ticket.message || "").trim();
			return `<button type="button" class="admin-notify-card" data-notify-ticket="${escapeHtml(ticket.ticket_code)}">
				<div class="admin-notify-card-top">
					<span class="admin-notify-code">${escapeHtml(ticket.ticket_code)}</span>
					<span class="admin-badge ${escapeHtml(status)}">${escapeHtml(supportStatusLabel(status))}</span>
				</div>
				<strong class="admin-notify-subject">${escapeHtml(ticket.subject || "Support issue")}</strong>
				<p class="admin-notify-meta">${escapeHtml(ticket.name || "")} \u00b7 ${escapeHtml(ticket.category || "")} \u00b7 ${escapeHtml(formatWhen(ticket.created_at))}</p>
				<p class="admin-notify-preview">${escapeHtml(preview.slice(0, 140))}${preview.length > 140 ? "\u2026" : ""}</p>
			</button>`;
		}).join("");
	}

	function showNotificationsPage() {
		window.__adminShowingNotifications = true;
		const overviewPanel = document.getElementById("adminOverviewPanel");
		const dataPanel = document.getElementById("adminDataPanel");
		const notifyPanel = document.getElementById("adminNotificationsPanel");
		const pageTitle = document.getElementById("adminPageTitle");
		const hint = document.getElementById("adminSectionHint");
		const toolbar = document.getElementById("adminToolbar");
		const backBtn = document.getElementById("adminNotifyClose");
		const accessPanel = document.getElementById("adminAccessPanel");
		const hostingPanel = document.getElementById("adminHostingPanel");
		if (overviewPanel) overviewPanel.hidden = true;
		if (dataPanel) dataPanel.hidden = true;
		if (accessPanel) accessPanel.hidden = true;
		if (hostingPanel) hostingPanel.hidden = true;
		if (notifyPanel) notifyPanel.hidden = false;
		if (toolbar) toolbar.hidden = true;
		document.body.classList.remove("admin-hosting-active");
		const pageHead = document.querySelector(".admin-page-head");
		if (pageHead) pageHead.hidden = false;
		if (backBtn) backBtn.hidden = false;
		if (pageTitle) pageTitle.textContent = "Notifications";
		if (hint) hint.textContent = "Help & Support tickets only. Click a ticket to open it in Help & Support.";
		document.querySelectorAll(".admin-nav-item[data-section]").forEach((btn) => {
			btn.classList.remove("is-active");
			btn.setAttribute("aria-selected", "false");
		});
		renderNotifications();
		setNavOpen(false);
	}

	function hideNotificationsPage() {
		window.__adminShowingNotifications = false;
		const notifyPanel = document.getElementById("adminNotificationsPanel");
		const toolbar = document.getElementById("adminToolbar");
		const backBtn = document.getElementById("adminNotifyClose");
		if (notifyPanel) notifyPanel.hidden = true;
		if (toolbar) toolbar.hidden = false;
		if (backBtn) backBtn.hidden = true;
		setSection(currentSection() === "overview" ? "overview" : currentSection());
	}

	function openTicketFromNotification(code) {
		window.__adminShowingNotifications = false;
		const notifyPanel = document.getElementById("adminNotificationsPanel");
		const toolbar = document.getElementById("adminToolbar");
		const backBtn = document.getElementById("adminNotifyClose");
		if (notifyPanel) notifyPanel.hidden = true;
		if (toolbar) toolbar.hidden = false;
		if (backBtn) backBtn.hidden = true;
		setSection("support", { skipApply: true, keepNavOpen: true });
		applySection(window.__adminData);
		const row = findSupportTicket(code) || {};
		openSupportTicket(code, (row.status || "open") !== "resolved");
	}

	function isPendingCheckoutRow(row) {
		if (!row || row.has_qr) return false;
		const txn = String(row.transaction_id || "").trim().toLowerCase();
		const name = String(row.attendee_name || "").trim().toLowerCase();
		const status = String(row.status || "").trim().toLowerCase();
		return txn.startsWith("order_")
			|| name === "pending checkout"
			|| status === "checkout_reserved";
	}

	function rowStatusKey(row) {
		if (row && row.has_qr) return "qr_ready";
		if (isPendingCheckoutRow(row)) return "pending_checkout";
		return "pending";
	}

	function currentStatusFilter() {
		const select = document.getElementById("adminStatusFilter");
		return (select && select.value) || "all";
	}

	function persistStatusFilter(value) {
		try { sessionStorage.setItem("jod_admin_status_filter", value || "all"); } catch (_) {}
	}

	function readPersistedStatusFilter() {
		try { return sessionStorage.getItem("jod_admin_status_filter") || "all"; } catch (_) { return "all"; }
	}

	function syncStatusFilterOptions(section) {
		const wrap = document.getElementById("adminStatusFilterWrap");
		const select = document.getElementById("adminStatusFilter");
		if (!wrap || !select) return;
		const show = section === "payment" || section === "host";
		wrap.hidden = !show;
		if (!show) return;
		const prev = (select.dataset.bound === "1" ? select.value : readPersistedStatusFilter()) || "all";
		select.dataset.bound = "1";
		const options = section === "payment"
			? [
				["all", "All statuses"],
				["qr_ready", "QR ready"],
				["pending", "Pending"],
				["pending_checkout", "Pending checkout"],
			]
			: [
				["all", "All statuses"],
				["qr_ready", "QR ready"],
				["pending", "Pending"],
			];
		select.innerHTML = options
			.map(([value, label]) => `<option value="${value}">${label}</option>`)
			.join("");
		const valid = options.some(([value]) => value === prev);
		select.value = valid ? prev : "all";
		persistStatusFilter(select.value);
	}

	function rowsForStatus(rows, key) {
		if (!key || key === "all") return rows;
		if (key === "pending") {
			return rows.filter((row) => !row.has_qr);
		}
		return rows.filter((row) => rowStatusKey(row) === key);
	}

	function dedupeVisiblePaymentRows(rows) {
		const paidEmails = new Set();
		const paidEmailEvents = new Set();
		const coveredBookings = new Set();
		(rows || []).forEach((row) => {
			const txn = String(row.transaction_id || "").trim().toLowerCase();
			if (!txn.startsWith("pay_") && !(txn && row.has_qr && !txn.startsWith("order_"))) return;
			const email = String(row.user_email || row.attendee_email || "").trim().toLowerCase();
			const eventId = String(row.event_id || "").trim();
			const bid = String(row.booking_id || "").trim();
			if (bid) coveredBookings.add(bid);
			if (email) {
				paidEmails.add(email);
				if (eventId) paidEmailEvents.add(`${email}::${eventId}`);
			}
		});
		return (rows || []).filter((row) => {
			if (!isPendingCheckoutRow(row)) return true;
			const email = String(row.user_email || row.attendee_email || "").trim().toLowerCase();
			const eventId = String(row.event_id || "").trim();
			const bid = String(row.booking_id || "").trim();
			if (bid && coveredBookings.has(bid)) return false;
			if (email && paidEmailEvents.has(`${email}::${eventId}`)) return false;
			if (email && !eventId && paidEmails.has(email)) return false;
			return true;
		});
	}

	function applySection(data) {
		const payload = data || window.__adminData || { submissions: [] };
		const rows = payload.submissions || [];
		const hostedEvents = Array.isArray(payload.hosted_events) ? payload.hosted_events : [];
		const cancelRows = window.__cancelRequests || [];
		// Hosted/published events appear in the Event filter even before any form/payment rows exist.
		fillEventFilter(rows.concat(cancelRows, hostedEvents));
		const eventFilter = currentEventFilter();
		const scoped = rowsForEvent(rows, eventFilter);
		const scopedCancel = rowsForEvent(cancelRows, eventFilter);
		const hostRowsAll = scoped.filter((row) => {
			const kind = row.kind || "form";
			return kind !== "payment" && kind !== "hosted_event";
		});
		const payRowsAll = dedupeVisiblePaymentRows(scoped.filter((row) => row.kind === "payment"));
		const section = currentSection();
		syncStatusFilterOptions(section);
		const statusFilter = currentStatusFilter();
		const hostRows = rowsForStatus(hostRowsAll, statusFilter);
		const payRows = rowsForStatus(payRowsAll, statusFilter);
		const supportRows = window.__supportTickets || [];
		const supportOpen = (window.__supportMeta && window.__supportMeta.open)
			|| supportRows.filter((t) => (t.status || "open") !== "resolved").length;
		const hostDataRows = window.__hostDataRows || [];
		const hostPending = (window.__hostDataMeta && window.__hostDataMeta.pending)
			|| hostDataRows.filter((h) => ["pending", "submitted"].includes(String(h.status || "").toLowerCase())).length;
		const eventLabel = (() => {
			const select = document.getElementById("adminEventFilter");
			if (!select || select.value === "all") return "";
			const opt = select.options[select.selectedIndex];
			return opt ? opt.textContent.trim() : "";
		})();
		const setText = (id, value) => {
			const el = document.getElementById(id);
			if (el) el.textContent = String(value);
		};
		const payPending = payRowsAll.filter((row) => !row.has_qr).length;
		const payReady = payRowsAll.filter((row) => row.has_qr).length;
		setText("statHost", hostRowsAll.length);
		setText("statPay", payRowsAll.length);
		setText("statPending", payPending);
		setText("statReady", payReady);
		setText("statCancel", scopedCancel.length);
		setText("statSupport", supportOpen);
		setText("statHostData", hostPending);
		setText("navCountHost", hostRowsAll.length);
		setText("navCountPay", payRowsAll.length);
		setText("navCountCancel", scopedCancel.length);
		setText("navCountSupport", supportOpen);
		setText("navCountHostData", hostPending);

		const title = document.getElementById("adminSectionTitle");
		const pageTitle = document.getElementById("adminPageTitle");
		const copy = document.getElementById("adminSectionCopy");
		const hint = document.getElementById("adminSectionHint");
		const ticketCol = document.getElementById("ticketCol");
		const eventFilterWrap = document.getElementById("adminEventFilterWrap");
		const statusFilterWrap = document.getElementById("adminStatusFilterWrap");
		const searchInput = document.getElementById("adminSearch");
		const overviewPanel = document.getElementById("adminOverviewPanel");
		const dataPanel = document.getElementById("adminDataPanel");
		const notifyPanel = document.getElementById("adminNotificationsPanel");
		const backBtn = document.getElementById("adminNotifyClose");
		const eventNote = eventLabel ? ` for ${eventLabel}` : "";
		const showingOverview = section === "overview";
		const showingNotifications = Boolean(window.__adminShowingNotifications);

		const showingAccess = !showingNotifications && section === "access";
		const showingHosting = !showingNotifications && section === "hosting";
		const accessPanel = document.getElementById("adminAccessPanel");
		const hostingPanel = document.getElementById("adminHostingPanel");
		const pageHead = document.querySelector(".admin-page-head");
		if (notifyPanel) notifyPanel.hidden = !showingNotifications;
		if (overviewPanel) overviewPanel.hidden = showingNotifications || showingHosting || !showingOverview;
		if (dataPanel) dataPanel.hidden = showingNotifications || showingOverview || showingAccess || showingHosting;
		if (accessPanel) accessPanel.hidden = !showingAccess;
		if (hostingPanel) hostingPanel.hidden = !showingHosting;
		if (searchInput) searchInput.hidden = showingNotifications || showingOverview || showingAccess || showingHosting;
		if (eventFilterWrap) eventFilterWrap.hidden = showingNotifications || showingAccess || showingHosting || section === "support" || section === "host-data";
		if (statusFilterWrap) {
			statusFilterWrap.hidden = showingNotifications || showingAccess || showingHosting
				|| showingOverview || !(section === "payment" || section === "host");
		}
		const toolbar = document.getElementById("adminToolbar");
		if (toolbar) toolbar.hidden = showingNotifications || showingHosting;
		if (backBtn) backBtn.hidden = !showingNotifications;
		if (pageHead) pageHead.hidden = showingHosting;
		document.body.classList.toggle("admin-hosting-active", showingHosting);
		if (showingHosting) ensureHostingFrame();

		if (showingNotifications) {
			renderNotifications();
			if (pageTitle) pageTitle.textContent = "Notifications";
			if (hint) hint.textContent = "Help & Support tickets only. Click a ticket to open it in Help & Support.";
			document.querySelectorAll(".admin-nav-item[data-section]").forEach((btn) => {
				btn.classList.remove("is-active");
				btn.setAttribute("aria-selected", "false");
			});
			window.__adminData = payload;
			return;
		}

		updateOverview({
			host: hostRows.length,
			pay: payRows.length,
			cancel: scopedCancel.length,
			supportOpen,
			hostPending,
			ready: payReady,
			pending: payPending,
		});
		setTimeout(() => {
			if (window.JodPieChart) window.JodPieChart.redrawAll();
		}, 60);

		if (showingAccess) {
			if (pageTitle) pageTitle.textContent = "Admin Access";
			if (hint) hint.textContent = "Invite people by email to use this admin portal, and revoke access when it is no longer needed.";
			renderAdminAccess();
			if (!window.__adminAccess) loadAdminAccess();
			window.__adminData = payload;
			return;
		}

		if (showingHosting) {
			if (pageTitle) pageTitle.textContent = "Hosting";
			if (hint) {
				hint.textContent = hasWebsiteStudio()
					? (canManageAccess()
						? "This is your Action 360 website studio. The other admin Hosting login has a separate website and cannot edit this page."
						: "This is your website studio. It is separate from Action 360. Edit Hero, About slides, then Save draft or Publish to your live page.")
					: "This Hosting workspace is yours. Create and publish your own event website. It is separate from other admins' hosted events, including Action 360.";
			}
			window.__adminData = payload;
			return;
		}

		if (showingOverview) {
			if (pageTitle) pageTitle.textContent = "Overview";
			if (hint) hint.textContent = eventLabel
				? `Dashboard snapshot${eventNote}.`
				: "Snapshot of attendees, payments, cancellations, hosts, and help tickets.";
			window.__adminData = payload;
			return;
		}

		if (section === "host-data") {
			setText("sectionCount", hostDataRows.length);
			if (pageTitle) pageTitle.textContent = "Host Data";
			if (title) title.textContent = "Host Data";
			if (copy) copy.textContent = "Host application history. Each resubmit is a new entry. Accept, reject, restrict, or revoke restriction after review.";
			if (hint) hint.textContent = "Restricted hosts can raise a Help ticket; use Revoke restriction after you review it.";
			if (searchInput) searchInput.placeholder = "Search host email, org, name, or host ID";
			const head = document.querySelector("#adminTableWrap thead tr");
			if (head) {
				head.innerHTML = "<th>Host / Org</th><th>Contact</th><th>Submitted</th><th>Status</th><th>Action</th>";
			}
			fillHostDataTable(hostDataRows);
			window.__adminRows = hostDataRows;
		} else if (section === "support") {
			setText("sectionCount", supportRows.length);
			if (pageTitle) pageTitle.textContent = "Help & Support";
			if (title) title.textContent = "Help & Support";
			if (copy) copy.textContent = "Tickets raised from Help & Support (THP- IDs). Open an issue, then mark it solved to email the customer.";
			if (hint) hint.textContent = "Review customer issues from the Help page and mark them solved when fixed.";
			if (ticketCol) ticketCol.textContent = "Issue preview";
			if (searchInput) searchInput.placeholder = "Search THP- ID, name, email, phone, or subject";
			const head = document.querySelector("#adminTableWrap thead tr");
			if (head) {
				head.innerHTML = "<th>Ticket / Customer</th><th>Subject</th><th>Issue preview</th><th>Submitted</th><th>Status</th><th>Action</th>";
			}
			fillSupportTable(supportRows);
			window.__adminRows = supportRows;
		} else if (section === "cancel") {
			if (searchInput) searchInput.placeholder = "Search name, email, phone, or event";
			const head = document.querySelector("#adminTableWrap thead tr");
			if (head) {
				head.innerHTML = "<th>Attendee</th><th>Event</th><th id=\"ticketCol\">Ticket</th><th>Submitted</th><th>Status</th><th>Action</th>";
			}
			setText("sectionCount", scopedCancel.length);
			if (pageTitle) pageTitle.textContent = "Cancellation request";
			if (title) title.textContent = "Cancellation request";
			if (copy) copy.textContent = eventLabel
				? `Pending cancellation requests for ${eventLabel}. Review the attendee and payment forms, then accept.`
				: "Pending cancellation requests. Review the attendee form and payment form, then accept the request.";
			if (hint) hint.textContent = eventLabel
				? `Cancellation requests${eventNote}.`
				: "Select an event to view that event's cancellation requests, or keep All events.";
			if (ticketCol) ticketCol.textContent = "Ticket";
			fillTable(scopedCancel, eventLabel ? `No cancellation requests for ${eventLabel}.` : "No cancellation requests yet.", { showGenerate: false });
			window.__adminRows = scopedCancel;
		} else if (section === "payment") {
			if (searchInput) searchInput.placeholder = "Search name, email, phone, or event";
			const head = document.querySelector("#adminTableWrap thead tr");
			if (head) {
				head.innerHTML = "<th>Attendee</th><th>Event</th><th id=\"ticketCol\">Ticket / Txn</th><th>Submitted</th><th>Status</th><th>Action</th>";
			}
			setText("sectionCount", payRows.length);
			if (pageTitle) pageTitle.textContent = "Payment Data";
			if (title) title.textContent = "Payment Data";
			if (copy) copy.textContent = eventLabel
				? `Payment records for ${eventLabel}. QR is issued automatically after payment; use Resend QR if needed. Download saves the staff ticket PDF (name + logo, no prices).`
				: "Payment records. QR is issued automatically after payment; use Resend QR to email/WhatsApp again. Download saves the staff ticket PDF (name + logo, no prices).";
			if (hint) hint.textContent = eventLabel
				? `Payment data${eventNote}. Filter by QR ready or Pending checkout.`
				: "Select an event and status to filter payment data, or keep All.";
			if (ticketCol) ticketCol.textContent = "Ticket / Txn";
			const payEmpty = statusFilter !== "all"
				? `No ${statusFilter === "qr_ready" ? "QR ready" : statusFilter === "pending_checkout" ? "pending checkout" : "pending"} payments${eventLabel ? ` for ${eventLabel}` : ""}.`
				: (eventLabel ? `No payment data for ${eventLabel} yet.` : "No payment data yet.");
			fillTable(payRows, payEmpty, { showGenerate: true });
			window.__adminRows = payRows;
		} else {
			if (searchInput) searchInput.placeholder = "Search name, email, phone, or event";
			const head = document.querySelector("#adminTableWrap thead tr");
			if (head) {
				head.innerHTML = "<th>Attendee</th><th>Event</th><th id=\"ticketCol\">Ticket</th><th>Submitted</th><th>Status</th><th>Action</th>";
			}
			setText("sectionCount", hostRows.length);
			if (pageTitle) pageTitle.textContent = "Attendees Data";
			if (title) title.textContent = "Attendees Data";
			if (copy) copy.textContent = eventLabel
				? `Registered attendees for ${eventLabel}. Generate QR creates Payment Data and emails the host-form guest (not the login profile).`
				: "Host-form registrations. Generate QR creates a Payment Data row and sends the ticket to the name/email on the form.";
			if (hint) hint.textContent = eventLabel
				? `Attendee data${eventNote}. Filter by QR ready or Pending.`
				: "Select an event and status to filter attendee data, or keep All.";
			if (ticketCol) ticketCol.textContent = "Ticket";
			const hostEmpty = statusFilter !== "all"
				? `No ${statusFilter === "qr_ready" ? "QR ready" : "pending"} attendees${eventLabel ? ` for ${eventLabel}` : ""}.`
				: (eventLabel ? `No attendee data for ${eventLabel} yet.` : "No attendee data yet.");
			fillTable(hostRows, hostEmpty, { showGenerate: true });
			window.__adminRows = hostRows;
		}
		window.__adminData = payload;
	}
	function eventSource(row) {
		return String((row && row.source) || "").trim().toLowerCase();
	}

	function isAdminHostingEvent(row) {
		if (!row) return false;
		if (row.from_admin_hosting) return true;
		if (eventSource(row) === "web") return true;
		const title = String(row.event_title || "").trim().toLowerCase();
		return title.includes("action 360") || title.replace(/\s+/g, "").includes("action360");
	}

	function eventDisplayTitle(row) {
		const base = String((row && row.event_title) || "Event").trim() || "Event";
		if (!isAdminHostingEvent(row)) return base;
		return /\(web\)\s*$/i.test(base) ? base : `${base} (web)`;
	}

	function eventKey(row) {
		const compact = compactEventId(row && row.event_id);
		const suffix = isAdminHostingEvent(row) ? ":web" : "";
		if (compact) return `id:${compact}${suffix}`;
		const title = String((row && row.event_title) || "Event").trim() || "Event";
		return `title:${title.toLowerCase()}${suffix}`;
	}

	function currentEventFilter() {
		const select = document.getElementById("adminEventFilter");
		return (select && select.value) || "all";
	}

	function persistEventFilter(value) {
		try { sessionStorage.setItem("jod_admin_event_filter", value || "all"); } catch (_) {}
	}

	function readPersistedEventFilter() {
		try { return sessionStorage.getItem("jod_admin_event_filter") || "all"; } catch (_) { return "all"; }
	}

	function rowsForEvent(rows, key) {
		if (!key || key === "all") return rows;
		return rows.filter((row) => eventKey(row) === key);
	}

	function parseEventDate(value) {
		if (!value) return null;
		const d = new Date(value);
		return Number.isNaN(d.getTime()) ? null : d;
	}

	function monthBucketKey(date) {
		return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
	}

	function monthBucketLabel(date) {
		return date.toLocaleString("en-IN", { month: "long", year: "numeric" });
	}

	function shortMonthLabel(date) {
		return date.toLocaleString("en-IN", { month: "short", year: "numeric" });
	}

	function olderCutoffMonthKey(keepMonths) {
		const now = new Date();
		const d = new Date(now.getFullYear(), now.getMonth() - Math.max(0, keepMonths - 1), 1);
		return monthBucketKey(d);
	}

	function fillEventFilter(rows) {
		const select = document.getElementById("adminEventFilter");
		if (!select) return;
		const prev = (select.dataset.bound === "1" ? select.value : readPersistedEventFilter()) || "all";
		select.dataset.bound = "1";
		const seen = new Map();
		(rows || []).forEach((row) => {
			const key = eventKey(row);
			const title = eventDisplayTitle(row);
			// Hosted/published date — not the event day — drives month grouping.
			const published = parseEventDate(row.event_published_at);
			const activity = parseEventDate(row.submitted_at);
			const existing = seen.get(key);
			if (!existing) {
				seen.set(key, {
					key,
					title,
					publishedMs: published ? published.getTime() : null,
					// First registration/payment is the fallback "hosted" moment.
					firstActivityMs: activity ? activity.getTime() : null,
				});
				return;
			}
			if (published && (existing.publishedMs == null || published.getTime() < existing.publishedMs)) {
				existing.publishedMs = published.getTime();
			}
			if (activity && (existing.firstActivityMs == null || activity.getTime() < existing.firstActivityMs)) {
				existing.firstActivityMs = activity.getTime();
			}
			if (title && !/^\s*event\s*$/i.test(title)) existing.title = title;
		});

		const monthGroups = new Map();
		const olderItems = [];
		const undatedItems = [];
		const cutoffKey = olderCutoffMonthKey(6);

		Array.from(seen.values()).forEach((item) => {
			const sortMs = item.publishedMs != null ? item.publishedMs : item.firstActivityMs;
			const date = sortMs != null ? new Date(sortMs) : null;
			const enriched = {
				...item,
				sortMs: sortMs != null ? sortMs : -1,
				date,
				monthKey: date ? monthBucketKey(date) : null,
			};
			if (!date || !enriched.monthKey) {
				undatedItems.push(enriched);
				return;
			}
			// Keep the latest 6 hosted months as named groups; older hosted months fold under Older data.
			if (enriched.monthKey >= cutoffKey) {
				if (!monthGroups.has(enriched.monthKey)) monthGroups.set(enriched.monthKey, []);
				monthGroups.get(enriched.monthKey).push(enriched);
				return;
			}
			olderItems.push(enriched);
		});

		const byTitle = (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
		const byDateThenTitle = (a, b) => (b.sortMs - a.sortMs) || byTitle(a, b);
		olderItems.sort(byDateThenTitle);
		undatedItems.sort(byTitle);

		const optionHtml = (item, label) =>
			`<option value="${escapeHtml(item.key)}">${escapeHtml(label || item.title)}</option>`;

		const currentKey = monthBucketKey(new Date());
		const monthKeysNewestFirst = Array.from(monthGroups.keys()).sort((a, b) => b.localeCompare(a));

		let html = `<option value="all">All events</option>`;
		monthKeysNewestFirst.forEach((mk) => {
			const list = monthGroups.get(mk) || [];
			if (!list.length) return;
			list.sort(byTitle);
			const sample = list[0].date;
			const label = sample
				? (mk === currentKey ? `This month — ${monthBucketLabel(sample)}` : monthBucketLabel(sample))
				: mk;
			html += `<optgroup label="${escapeHtml(label)}">`
				+ list.map((item) => optionHtml(item)).join("")
				+ `</optgroup>`;
		});

		if (olderItems.length) {
			html += `<optgroup label="Older data">`
				+ olderItems.map((item) => {
					const prefix = item.date ? `${shortMonthLabel(item.date)} · ` : "";
					return optionHtml(item, `${prefix}${item.title}`);
				}).join("")
				+ `</optgroup>`;
		}
		if (undatedItems.length) {
			html += `<optgroup label="Undated / archived">`
				+ undatedItems.map((item) => optionHtml(item)).join("")
				+ `</optgroup>`;
		}

		select.innerHTML = html;
		const valid = prev === "all" || seen.has(prev);
		select.value = valid ? prev : "all";
		persistEventFilter(select.value);
	}

	function fillTable(rows, emptyText, options) {
		const body = document.getElementById("adminTableBody");
		const wrap = document.getElementById("adminTableWrap");
		const empty = document.getElementById("adminEmpty");
		if (!body) return;
		if (!rows.length) {
			body.innerHTML = "";
			if (empty) {
				empty.hidden = false;
				empty.textContent = emptyText;
			}
			if (wrap) wrap.hidden = true;
			return;
		}
		if (empty) empty.hidden = true;
		if (wrap) wrap.hidden = false;
		body.innerHTML = rows.map((row) => rowHtml(row, options)).join("");
	}

	function renderRows(data) {
		applySection(data);
	}

	function findRow(id, kind) {
		return (window.__adminRows || []).find((item) => {
			const itemId = String(item.id || item.submission_id || item.booking_id);
			const itemKind = item.kind || "form";
			return itemId === String(id) && itemKind === String(kind || itemKind);
		});
	}

	function pairsHtml(pairs) {
		const rows = (pairs || []).filter((row) => row && row[0] && row[1] != null && row[1] !== "");
		if (!rows.length) return "<p>No extra answers stored.</p>";
		return rows.map(([key, value]) => (
			`<dt>${escapeHtml(key)}</dt><dd>${escapeHtml(typeof value === "object" ? JSON.stringify(value) : value)}</dd>`
		)).join("");
	}

	function setAnswersTitle(title) {
		const heading = document.querySelector("#answersModal h2");
		if (heading) heading.textContent = title || "Form answers";
	}

	async function openLabeled(title, pairs, screenshotUrl) {
		const modal = document.getElementById("answersModal");
		const body = document.getElementById("answersBody");
		if (!modal || !body) return;
		setAnswersTitle(title);
		const shot = screenshotUrl || "";
		body.innerHTML = pairsHtml(pairs) +
			(shot ? `<dt>Screenshot</dt><dd><img id="proofShot" alt="Payment screenshot" style="max-width:100%;border-radius:10px;margin-top:0.4rem;display:none;" /></dd>` : "");
		modal.hidden = false;
		if (!shot) return;
		try {
			const res = await adminFetch(mediaUrl(shot));
			if (!res.ok) return;
			const blob = await res.blob();
			const img = body.querySelector("#proofShot");
			if (img) {
				img.src = URL.createObjectURL(blob);
				img.style.display = "block";
			}
		} catch (_) {}
	}

	function mediaUrl(path) {
		if (!path) return "";
		if (/^https?:\/\//i.test(path)) return path;
		return `${apiBase()}${path.startsWith("/") ? path : `/${path}`}`;
	}

	async function openAnswers(id, kind) {
		const row = findRow(id, kind);
		if (!row) return;
		const answers = row.answers || {};
		const keys = Object.keys(answers).filter((key) => String(key).toLowerCase() !== "screenshot");
		const shot = row.screenshot_url || answers.Screenshot;
		await openLabeled("Form answers", keys.map((key) => [key, answers[key]]), shot);
	}

	async function openCancelAttendeeForm(id) {
		const row = findRow(id, "cancel");
		if (!row) return;
		const answers = row.answers || {};
		const keys = Object.keys(answers).filter((key) => String(key).toLowerCase() !== "screenshot");
		await openLabeled(
			`Attendees form: ${displayAttendee(row).name}`,
			keys.map((key) => [key, answers[key]])
		);
	}

	async function openCancelPaymentForm(id) {
		const row = findRow(id, "cancel");
		if (!row) return;
		const answers = row.payment_answers || {};
		const keys = Object.keys(answers).filter((key) => String(key).toLowerCase() !== "screenshot");
		await openLabeled(
			`Payment form: ${displayAttendee(row).name}`,
			keys.map((key) => [key, answers[key]]),
			row.screenshot_url || answers.Screenshot
		);
	}

	function whatsappDeliveryLabel(d) {
		const channel = String(d.whatsapp_channel || "");
		const status = String(d.whatsapp_status || "").toLowerCase();
		const persisted = String(d.delivery_status || d.whatsapp_delivery_status || "").toUpperCase();
		if (persisted === "DELIVERED" || persisted === "READ") {
			return { text: persisted === "READ" ? "Read" : "Delivered", cls: "ok" };
		}
		if (persisted === "FAILED") {
			return { text: "Failed", cls: "warn" };
		}
		if (persisted === "SENT") {
			return { text: "Sent to Meta", cls: "warn" };
		}
		if (status === "queued" || persisted === "QUEUED" || (d.whatsapp_sent && channel.indexOf("interakt") >= 0)) {
			return { text: "Queued", cls: "warn" };
		}
		if (status === "skipped" || channel.indexOf("skipped-") === 0) {
			if (channel.indexOf("no-form-phone") >= 0) {
				return { text: "No form phone", cls: "warn" };
			}
			return { text: "Already queued", cls: "warn" };
		}
		if (d.whatsapp_sent) {
			return { text: "Sent", cls: "ok" };
		}
		if (d.whatsapp_url) {
			return { text: "Open chat to send", cls: "warn" };
		}
		return { text: "No phone", cls: "warn" };
	}

	function showQrResult(row) {
		const modal = document.getElementById("qrModal");
		const body = document.getElementById("qrBody");
		if (!modal || !body) return;
		const d = row.delivery || {};
		const wa = whatsappDeliveryLabel(d);
		const waBtn = d.whatsapp_url
			? `<a class="admin-btn" href="${escapeHtml(d.whatsapp_url)}" target="_blank" rel="noopener">Open WhatsApp</a>`
			: "";
		const queuedHint = wa.text === "Queued"
			? `<p class="delivery-note">Queued means Interakt accepted the message — it is not on the phone yet. Check Interakt dashboard / webhooks for Sent, Delivered, or Failed. Open WhatsApp on ${escapeHtml(d.whatsapp_to || "the form number")} including Message requests. Email: ${escapeHtml(d.email_to || "the form address")}.</p>`
			: "";
		const midLine = d.whatsapp_message_id
			? `<div class="delivery-item"><span>Provider message id</span><span>${escapeHtml(d.whatsapp_message_id)}</span></div>`
			: "";
		body.innerHTML = `
			<div class="qr-preview">
				<img src="${escapeHtml(d.qr_image_url || row.qr_image_url || "")}" alt="Generated QR" />
				<p><strong>${escapeHtml(row.attendee_name)}</strong><br/>${escapeHtml(row.event_title)}</p>
			</div>
			<div class="delivery-list">
				<div class="delivery-item"><span>Website ticket</span><span class="ok">Ready</span></div>
				<div class="delivery-item"><span>Email ${escapeHtml(d.email_to || "")}</span><span class="${d.email_sent ? "ok" : "warn"}">${d.email_sent ? "Sent" : "Logged (SMTP not configured)"}</span></div>
				<div class="delivery-item"><span>WhatsApp ${escapeHtml(d.whatsapp_to || "no number")}</span><span class="${wa.cls}">${escapeHtml(wa.text)}</span></div>
				${midLine}
				${queuedHint}
			</div>
			<div class="admin-actions">
				${row.ticket_url ? `<a class="admin-btn ghost" href="${escapeHtml(row.ticket_url)}" target="_blank" rel="noopener">View on website</a>` : ""}
				${waBtn}
			</div>
		`;
		modal.hidden = false;
	}

	async function generateQr(id, kind, btn) {
		const priorLabel = btn ? btn.textContent : "Generate QR";
		if (btn) {
			btn.disabled = true;
			btn.textContent = priorLabel.toLowerCase().includes("resend") ? "Resending\u2026" : "Generating\u2026";
		}
		try {
			const path = kind === "payment"
				? `/api/admin/payments/${id}/generate-qr`
				: `/api/admin/submissions/${id}/generate-qr`;
			const res = await adminFetch(`${apiBase()}${path}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ resend: true }),
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				const detail = data && data.detail;
				alert(typeof detail === "string" ? detail : "Could not generate QR.");
				return;
			}
			showQrResult(data);
			await refresh();
			if (data.delivery && data.delivery.whatsapp_url && !data.delivery.whatsapp_sent) {
				window.open(data.delivery.whatsapp_url, "_blank", "noopener");
			}
		} catch (err) {
			alert("Could not generate QR. Check that the backend is running.");
		} finally {
			if (btn) {
				btn.disabled = false;
				if (!btn.isConnected) return;
				btn.textContent = priorLabel.includes("Resend") || priorLabel.includes("Resending")
					? "Resend QR"
					: "Generate QR";
			}
		}
	}

	async function downloadAdminTicketPdf(recordId, btn, kind) {
		if (!recordId) return;
		const label = btn ? btn.textContent : "";
		if (btn) {
			btn.disabled = true;
			btn.textContent = "Downloading\u2026";
		}
		try {
			const path = (kind || "payment") === "payment"
				? `/api/admin/payments/${encodeURIComponent(recordId)}/ticket-pdf`
				: `/api/admin/submissions/${encodeURIComponent(recordId)}/ticket-pdf`;
			const res = await adminFetch(`${apiBase()}${path}`);
			if (!res.ok) {
				const data = await res.json().catch(() => ({}));
				const detail = data && data.detail;
				alert(typeof detail === "string" ? detail : "Could not download the ticket PDF.");
				return;
			}
			const blob = await res.blob();
			let filename = `JOD-Admin-Ticket-${recordId}.pdf`;
			const disposition = res.headers.get("Content-Disposition") || "";
			const match = disposition.match(/filename="?([^";]+)"?/i);
			if (match && match[1]) filename = match[1];
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = filename;
			document.body.appendChild(a);
			a.click();
			a.remove();
			URL.revokeObjectURL(url);
		} catch (_) {
			alert("Could not download the ticket PDF. Check that the backend is running.");
		} finally {
			if (btn && btn.isConnected) {
				btn.disabled = false;
				btn.textContent = label || "Download";
			}
		}
	}

	async function acceptCancellation(id, btn) {
		if (!id) return;
		if (!window.confirm("Accept this cancellation request? The ticket will be cancelled, the attendee can buy again, and this QR will stop working.")) {
			return;
		}
		if (btn) {
			btn.disabled = true;
			btn.textContent = "Accepting\u2026";
		}
		try {
			const res = await adminFetch(`${apiBase()}/api/admin/bookings/${encodeURIComponent(id)}/accept-cancellation`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				const detail = data && data.detail;
				alert(typeof detail === "string" ? detail : "Could not accept this cancellation request.");
				return;
			}
			await refresh();
		} catch (_) {
			alert("Could not accept this cancellation request. Check that the backend is running.");
		} finally {
			if (btn && btn.isConnected) {
				btn.disabled = false;
				btn.textContent = "Accept request";
			}
		}
	}

	async function loadCancelRequests(query) {
		const qs = query ? `?q=${encodeURIComponent(query)}` : "";
		const res = await adminFetch(`${apiBase()}/api/admin/cancellation-requests${qs}`);
		if (!res.ok) return { requests: [] };
		return res.json().catch(() => ({ requests: [] }));
	}

	async function loadSupportTickets(query) {
		const qs = query ? `?q=${encodeURIComponent(query)}` : "";
		const res = await adminFetch(`${apiBase()}/api/admin/support-tickets${qs}`);
		if (res.status === 401 || res.status === 403) {
			window.location.replace("login.html");
			return null;
		}
		if (!res.ok) {
			const data = await res.json().catch(() => ({}));
			const detail = data && data.detail;
			throw new Error(typeof detail === "string" ? detail : "Could not load support tickets.");
		}
		return res.json();
	}

	async function loadHostData(query) {
		const qs = query ? `?q=${encodeURIComponent(query)}` : "";
		const res = await adminFetch(`${apiBase()}/api/admin/hosts${qs}`);
		if (res.status === 401 || res.status === 403) {
			window.location.replace("login.html");
			return null;
		}
		if (!res.ok) {
			const data = await res.json().catch(() => ({}));
			const detail = data && data.detail;
			throw new Error(typeof detail === "string" ? detail : "Could not load host data.");
		}
		return res.json();
	}

	async function loadTheatreData(query) {
		const qs = query ? `?q=${encodeURIComponent(query)}` : "";
		try {
			const res = await adminFetch(`${apiBase()}/api/admin/theatres${qs}`);
			if (!res.ok) return { theatres: [], pending: 0 };
			return await res.json();
		} catch (_) {
			return { theatres: [], pending: 0 };
		}
	}

	function isTheatreRow(row) {
		return Boolean(row && row.kind === "theatre");
	}

	function hostStatusLabel(status) {
		const s = String(status || "").toLowerCase();
		if (s === "pending" || s === "submitted") return "Pending review";
		if (s === "approved" || s === "verified") return "Accepted";
		if (s === "rejected") return "Rejected";
		if (s === "restricted") return "Account restricted";
		if (s === "draft") return "Draft";
		return s || "Unknown";
	}

	function hostAppKey(row) {
		return row.application_id || row.id || row.email || "";
	}

	function hostDataRowHtml(row) {
		const status = String(row.status || "pending").toLowerCase();
		const org = row.org_name || "\u2014";
		const name = row.contact_full_name || row.email || "Host";
		const key = hostAppKey(row);
		const canApprove = Boolean(row.can_approve) || status === "pending";
		const canRestrict = Boolean(row.can_restrict) || status === "approved";
		const canUnrestrict = Boolean(row.can_unrestrict) || status === "restricted";
		const theatreTag = isTheatreRow(row)
			? ` <span class="admin-badge ready" title="Movie / theatre partner">Theatre</span>`
			: "";
		return `<tr data-id="${escapeHtml(key)}" data-kind="host-data">
			<td>
				<strong>${escapeHtml(name)}</strong>${theatreTag}
				<div class="admin-muted">${escapeHtml(org)}${isTheatreRow(row) && row.district ? ` \u00b7 ${escapeHtml(row.district)}, ${escapeHtml(row.state || "")}` : ""}</div>
				<div class="admin-muted">${escapeHtml(row.host_id || "")}</div>
			</td>
			<td>
				<div>${escapeHtml(row.email || "")}</div>
				<div class="admin-muted">${escapeHtml(row.contact_mobile || "")}</div>
			</td>
			<td>${escapeHtml(formatWhen(row.submitted_at || row.created_at))}</td>
			<td><span class="admin-badge ${escapeHtml(status)}">${escapeHtml(hostStatusLabel(status))}</span></td>
			<td class="admin-actions">
				<button type="button" class="admin-btn ghost" data-host-view="${escapeHtml(key)}">View</button>
				${canApprove ? `<button type="button" class="admin-btn accept" data-host-approve="${escapeHtml(key)}">Accept</button>` : ""}
				${canRestrict ? `<button type="button" class="admin-btn ghost" data-host-restrict="${escapeHtml(key)}">Restrict</button>` : ""}
				${canUnrestrict ? `<button type="button" class="admin-btn accept" data-host-unrestrict="${escapeHtml(key)}">Revoke restrict</button>` : ""}
			</td>
		</tr>`;
	}

	function fillHostDataTable(rows) {
		const empty = document.getElementById("adminEmpty");
		const wrap = document.getElementById("adminTableWrap");
		const body = document.getElementById("adminTableBody");
		if (!body) return;
		if (!rows.length) {
			if (empty) {
				empty.hidden = false;
				empty.textContent = "No host setups to review yet.";
			}
			if (wrap) wrap.hidden = true;
			body.innerHTML = "";
			return;
		}
		if (empty) empty.hidden = true;
		if (wrap) wrap.hidden = false;
		body.innerHTML = rows.map(hostDataRowHtml).join("");
	}

	function findHostRow(key) {
		const needle = String(key || "").toLowerCase();
		return (window.__hostDataRows || []).find((item) =>
			String(item.application_id || "").toLowerCase() === needle
			|| String(item.id || "").toLowerCase() === needle
			|| String(item.email || "").toLowerCase() === needle
			|| String(item.host_id || "").toLowerCase() === needle
		);
	}

	async function openHostData(key, focusReview) {
		const row = findHostRow(key);
		if (!row) return;
		const modal = document.getElementById("hostDataModal");
		const body = document.getElementById("hostDataBody");
		const title = document.getElementById("hostDataModalTitle");
		const reviewWrap = document.getElementById("hostDataReviewWrap");
		const reasonEl = document.getElementById("hostRejectReason");
		const reasonLabel = document.querySelector("label[for='hostRejectReason']");
		const approveBtn = document.getElementById("hostApproveBtn");
		const rejectBtn = document.getElementById("hostRejectBtn");
		const restrictBtn = document.getElementById("hostRestrictBtn");
		const unrestrictBtn = document.getElementById("hostUnrestrictBtn");
		const status = String(row.status || "pending").toLowerCase();
		const canApprove = Boolean(row.can_approve) || status === "pending";
		const canReject = Boolean(row.can_reject) || status === "pending";
		const canRestrict = Boolean(row.can_restrict) || status === "approved";
		const canUnrestrict = Boolean(row.can_unrestrict) || status === "restricted";
		const appKey = hostAppKey(row);
		if (title) title.textContent = row.org_name || row.contact_full_name || "Host application";
		const panLink = row.pan_card_url
			? `<button type="button" class="admin-btn ghost" data-host-doc="${escapeHtml(row.pan_card_url)}">View PAN card</button>`
			: "\u2014";
		const chequeLink = row.cancelled_cheque_url
			? `<button type="button" class="admin-btn ghost" data-host-doc="${escapeHtml(row.cancelled_cheque_url)}">View cancelled cheque</button>`
			: "\u2014";
		const reasonText = row.review_reason || row.rejection_reason || "";
		const theatre = isTheatreRow(row);
		const screens = theatre && Array.isArray(row.screens) ? row.screens : [];
		const licenceLink = theatre && row.licence_url
			? `<button type="button" class="admin-btn ghost" data-host-doc="${escapeHtml(row.licence_url)}">View cinema licence</button>`
			: "";
		const theatreRows = theatre ? `
			<dt>Type</dt><dd><span class="admin-badge ready">Movie / theatre partner</span></dd>
			<dt>Theatre</dt><dd>${escapeHtml(row.theatre_name || "\u2014")}${row.chain_name ? ` \u00b7 ${escapeHtml(row.chain_name)}` : ""}</dd>
			<dt>Theatre address</dt><dd>${escapeHtml(row.theatre_address || "\u2014")}<br>${escapeHtml([row.district, row.state, row.pincode].filter(Boolean).join(", "))}</dd>
			<dt>Screens</dt><dd>${screens.length ? screens.map((s) => `${escapeHtml(s.name)} \u00b7 ${escapeHtml(s.seats)} seats \u00b7 ${escapeHtml(s.format || "2D")}`).join("<br>") : "\u2014"}<br><strong>Total ${escapeHtml(row.total_seats || 0)} seats</strong></dd>
			<dt>Cinema licence</dt><dd>${escapeHtml(row.licence_number || "\u2014")} \u00b7 valid till ${escapeHtml(row.licence_valid_till || "\u2014")}</dd>
		` : "";
		const orgLabel = theatre ? (row.legal_name || row.org_name) : row.org_name;
		body.innerHTML = `
			<dt>Status</dt><dd><span class="admin-badge ${escapeHtml(status)}">${escapeHtml(hostStatusLabel(status))}</span></dd>${theatreRows}
			<dt>Application ID</dt><dd>${escapeHtml(appKey)}</dd>
			<dt>Host ID</dt><dd>${escapeHtml(row.host_id || "\u2014")}</dd>
			<dt>Email</dt><dd>${escapeHtml(row.email || "\u2014")}</dd>
			<dt>Contact</dt><dd>${escapeHtml(row.contact_full_name || "\u2014")} \u00b7 ${escapeHtml(row.contact_mobile || "\u2014")}</dd>
			<dt>${theatre ? "Business legal name" : "Organisation"}</dt><dd>${escapeHtml(orgLabel || "\u2014")}</dd>
			<dt>PAN</dt><dd>${escapeHtml(row.pan_number || "\u2014")}</dd>
			<dt>Address</dt><dd>${escapeHtml(row.org_address || "\u2014")}</dd>
			<dt>State</dt><dd>${escapeHtml(row.state || "\u2014")}</dd>
			<dt>GSTIN</dt><dd>${escapeHtml(row.has_gstin ? (row.gstin_number || "Yes") : "No")}</dd>
			<dt>Bank</dt><dd>${escapeHtml(row.bank_name || "\u2014")} \u00b7 ${escapeHtml(row.account_type || "")}</dd>
			<dt>Beneficiary</dt><dd>${escapeHtml(row.beneficiary_name || "\u2014")}</dd>
			<dt>Account</dt><dd>${escapeHtml(row.account_number || "\u2014")} / IFSC ${escapeHtml(row.bank_ifsc || "\u2014")}</dd>
			<dt>Documents</dt><dd><div class="admin-host-docs">${panLink} ${chequeLink} ${licenceLink}</div><div id="hostDocPreview"></div></dd>
			<dt>Submitted</dt><dd>${escapeHtml(formatWhen(row.submitted_at || row.created_at))}</dd>
			${row.reviewed_at ? `<dt>Reviewed</dt><dd>${escapeHtml(formatWhen(row.reviewed_at))}${row.reviewed_by ? ` \u00b7 ${escapeHtml(row.reviewed_by)}` : ""}</dd>` : ""}
			${reasonText ? `<dt>Reason</dt><dd>${escapeHtml(reasonText)}</dd>` : ""}
		`;
		body.querySelectorAll("[data-host-doc]").forEach((btn) => {
			btn.addEventListener("click", async () => {
				const preview = document.getElementById("hostDocPreview");
				if (preview) preview.innerHTML = "Loading\u2026";
				try {
					const res = await adminFetch(mediaUrl(btn.getAttribute("data-host-doc")));
					if (!res.ok) throw new Error("Could not open document.");
					const blob = await res.blob();
					const url = URL.createObjectURL(blob);
					if (preview) {
						if ((blob.type || "").startsWith("image/")) {
							preview.innerHTML = `<img alt="Host document" src="${url}" style="max-width:100%;border-radius:10px;margin-top:0.5rem;" />`;
						} else {
							preview.innerHTML = `<a class="admin-btn" href="${url}" target="_blank" rel="noopener">Open document</a>`;
						}
					}
				} catch (err) {
					if (preview) preview.textContent = err.message || "Could not open document.";
				}
			});
		});
		const showActions = canApprove || canReject || canRestrict || canUnrestrict;
		if (reviewWrap) reviewWrap.hidden = !showActions;
		if (reasonLabel) {
			if (canUnrestrict && !canApprove && !canRestrict) {
				reasonLabel.textContent = "Revoke note (optional)";
			} else if (canRestrict && !canApprove) {
				reasonLabel.textContent = "Restrict reason (required)";
			} else {
				reasonLabel.textContent = "Rejection / restrict reason (required to reject or restrict)";
			}
		}
		if (reasonEl) {
			reasonEl.value = "";
			reasonEl.placeholder = canUnrestrict && !canRestrict
				? "Optional note after reviewing the support ticket\u2026"
				: "e.g. PAN image unclear \u2014 please re-upload a sharper scan.";
		}
		if (approveBtn) {
			approveBtn.dataset.key = appKey;
			approveBtn.hidden = !canApprove;
			approveBtn.disabled = !canApprove;
			approveBtn.textContent = theatre ? "Accept theatre" : "Accept host";
		}
		if (rejectBtn) {
			rejectBtn.dataset.key = appKey;
			rejectBtn.hidden = !canReject;
			rejectBtn.disabled = !canReject;
			rejectBtn.textContent = "Reject";
		}
		if (restrictBtn) {
			restrictBtn.dataset.key = appKey;
			restrictBtn.hidden = !canRestrict;
			restrictBtn.disabled = !canRestrict;
			restrictBtn.textContent = "Restrict access";
		}
		if (unrestrictBtn) {
			unrestrictBtn.dataset.key = appKey;
			unrestrictBtn.hidden = !canUnrestrict;
			unrestrictBtn.disabled = !canUnrestrict;
			unrestrictBtn.textContent = "Revoke restriction";
		}
		modal.hidden = false;
		if (focusReview && reasonEl && showActions) reasonEl.focus();
	}

	async function reviewHost(key, action, btn) {
		const reasonEl = document.getElementById("hostRejectReason");
		const payload = { action };
		if (action === "reject" || action === "restrict") {
			const reason = ((reasonEl && reasonEl.value) || "").trim();
			if (!reason) {
				alert(action === "restrict"
					? "Add a restrict reason before continuing."
					: "Add a rejection reason before rejecting.");
				return;
			}
			payload.rejection_reason = reason;
		}
		if (action === "unrestrict") {
			const note = ((reasonEl && reasonEl.value) || "").trim();
			if (note) payload.rejection_reason = note;
		}
		const labels = {
			approve: ["Approving\u2026", "Accept host", "Host accepted."],
			reject: ["Rejecting\u2026", "Reject", "Host rejected."],
			restrict: ["Restricting\u2026", "Restrict access", "Host access restricted."],
			unrestrict: ["Revoking\u2026", "Revoke restriction", "Restriction revoked."],
		};
		const [busy, idle, okMsg] = labels[action] || ["Saving\u2026", "Save", "Saved."];
		if (btn) {
			btn.disabled = true;
			btn.textContent = busy;
		}
		const reviewed = findHostRow(key);
		const reviewUrl = isTheatreRow(reviewed)
			? `${apiBase()}/api/admin/theatres/${encodeURIComponent(reviewed.id)}`
			: `${apiBase()}/api/admin/hosts/${encodeURIComponent(key)}`;
		try {
			const res = await adminFetch(reviewUrl, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				const detail = data && data.detail;
				throw new Error(typeof detail === "string" ? detail : "Could not update host.");
			}
			alert(data.message || okMsg);
			document.getElementById("hostDataModal").hidden = true;
			await refresh();
		} catch (err) {
			alert(err.message || "Could not update host.");
			if (btn && btn.isConnected) {
				btn.disabled = false;
				btn.textContent = idle;
			}
		}
	}

	function supportStatusLabel(status) {
		if (status === "in_progress") return "In progress";
		if (status === "resolved") return "Resolved";
		return "Open";
	}

	function isPendingCancellation(row) {
		return row && row.category === "event_cancellation" && String(row.decision || "pending").toLowerCase() === "pending";
	}

	function supportBadge(row) {
		if (row.category === "event_cancellation") {
			const d = String(row.decision || "pending").toLowerCase();
			if (d === "approved") return `<span class="admin-badge ready">Cancellation approved</span>`;
			if (d === "rejected") return `<span class="admin-badge cancel">Cancellation rejected</span>`;
			return `<span class="admin-badge pending">Needs decision</span>`;
		}
		const status = row.status || "open";
		return `<span class="admin-badge ${escapeHtml(status)}">${escapeHtml(supportStatusLabel(status))}</span>`;
	}

	function supportRowHtml(row) {
		const status = row.status || "open";
		const pendingCancel = isPendingCancellation(row);
		const priority = row.priority || "normal";
		const preview = String(row.message || "");
		return `<tr data-id="${escapeHtml(row.ticket_code)}" data-kind="support">
			<td>
				<div class="admin-name">${escapeHtml(row.ticket_code)}</div>
				<div class="admin-muted">${escapeHtml(row.name || "")}</div>
				<div class="admin-muted">${escapeHtml(row.email || "")}</div>
				${row.phone ? `<div class="admin-muted"><a href="tel:${escapeHtml(row.phone)}" style="color:inherit;text-decoration:none;">📞 ${escapeHtml(row.phone)}</a></div>` : ""}
			</td>
			<td>
				<button type="button" class="admin-event-title" data-support-view="${escapeHtml(row.ticket_code)}" title="View issue">${escapeHtml(row.subject || "Support issue")}</button>
				<div class="admin-muted">${escapeHtml(row.category || "")} \u00b7 ${escapeHtml(priority)}</div>
				${row.event_title ? `<div class="admin-muted">Event: ${escapeHtml(row.event_title)}</div>` : ""}
			</td>
			<td>${escapeHtml(preview.slice(0, 90))}${preview.length > 90 ? "\u2026" : ""}</td>
			<td class="admin-submitted">${escapeHtml(formatWhen(row.created_at))}</td>
			<td>${supportBadge(row)}</td>
			<td>
				<div class="admin-actions">
					<button type="button" class="admin-btn ghost" data-support-view="${escapeHtml(row.ticket_code)}">View issue</button>
					${pendingCancel
						? `<button type="button" class="admin-btn accept" data-support-resolve="${escapeHtml(row.ticket_code)}">Review cancellation</button>`
						: (status !== "resolved" ? `<button type="button" class="admin-btn accept" data-support-resolve="${escapeHtml(row.ticket_code)}">Mark solved</button>` : "")}
				</div>
			</td>
		</tr>`;
	}

	function fillSupportTable(rows) {
		const body = document.getElementById("adminTableBody");
		const wrap = document.getElementById("adminTableWrap");
		const empty = document.getElementById("adminEmpty");
		if (!body) return;
		if (!rows.length) {
			body.innerHTML = "";
			if (empty) {
				empty.hidden = false;
				empty.textContent = "No Help & Support tickets yet.";
			}
			if (wrap) wrap.hidden = true;
			return;
		}
		if (empty) empty.hidden = true;
		if (wrap) wrap.hidden = false;
		body.innerHTML = rows.map(supportRowHtml).join("");
	}

	function findSupportTicket(code) {
		return (window.__supportTickets || []).find((item) => String(item.ticket_code) === String(code));
	}

	function openSupportTicket(code, preferResolve) {
		const row = findSupportTicket(code);
		const modal = document.getElementById("supportModal");
		const body = document.getElementById("supportBody");
		const title = document.getElementById("supportModalTitle");
		const resolveWrap = document.getElementById("supportResolveWrap");
		const noteEl = document.getElementById("supportResolveNote");
		const resolveBtn = document.getElementById("supportResolveBtn");
		if (!row || !modal || !body) return;
		if (title) title.textContent = row.ticket_code || "Support ticket";
		body.innerHTML = `
			<dt>Status</dt><dd>${supportBadge(row)}</dd>
			${row.event_title || row.event_id ? `<dt>Event</dt><dd>${escapeHtml(row.event_title || "Untitled event")}<br><span class="admin-muted">${escapeHtml(row.event_id || "")}</span></dd>` : ""}
			<dt>Customer</dt><dd>${escapeHtml(row.name || "")}<br>${escapeHtml(row.email || "")}${row.phone ? `<br><strong>Phone:</strong> <a href="tel:${escapeHtml(row.phone)}">${escapeHtml(row.phone)}</a>` : ""}</dd>
			<dt>Category / Priority</dt><dd>${escapeHtml(row.category || "")} \u00b7 ${escapeHtml(row.priority || "normal")}</dd>
			<dt>Subject</dt><dd>${escapeHtml(row.subject || "")}</dd>
			<dt>Issue details</dt><dd>${escapeHtml(row.message || "")}</dd>
			<dt>Submitted</dt><dd>${escapeHtml(formatWhen(row.created_at))}</dd>
			${row.resolution_note ? `<dt>Resolution note</dt><dd>${escapeHtml(row.resolution_note)}</dd>` : ""}
			${row.resolved_at ? `<dt>Resolved</dt><dd>${escapeHtml(formatWhen(row.resolved_at))}</dd>` : ""}
		`;
		const pendingCancel = isPendingCancellation(row);
		const canResolve = !pendingCancel && (row.status || "open") !== "resolved";
		if (resolveWrap) {
			resolveWrap.hidden = !canResolve;
			resolveWrap.style.display = canResolve ? "" : "none";
		}
		if (noteEl) noteEl.value = "";
		if (resolveBtn) {
			resolveBtn.dataset.code = row.ticket_code;
			resolveBtn.disabled = false;
			resolveBtn.textContent = "Mark as solved & notify";
		}
		const decisionWrap = document.getElementById("supportDecisionWrap");
		const decisionNote = document.getElementById("supportDecisionNote");
		if (decisionWrap) {
			decisionWrap.hidden = !pendingCancel;
			decisionWrap.style.display = pendingCancel ? "" : "none";
		}
		if (decisionNote) decisionNote.value = "";
		["supportApproveBtn", "supportRejectBtn"].forEach((id) => {
			const btn = document.getElementById(id);
			if (!btn) return;
			btn.dataset.code = row.ticket_code;
			btn.disabled = false;
			btn.textContent = id === "supportApproveBtn" ? "Approve cancellation" : "Reject";
		});
		modal.hidden = false;
		if (preferResolve && canResolve && noteEl) noteEl.focus();
		if (preferResolve && pendingCancel && decisionNote) decisionNote.focus();
	}

	async function decideCancellation(code, action, btn) {
		const noteEl = document.getElementById("supportDecisionNote");
		const note = noteEl ? noteEl.value.trim() : "";
		if (action === "reject" && !note) {
			alert("Add a short note so the host knows why the cancellation was rejected.");
			if (noteEl) noteEl.focus();
			return;
		}
		if (action === "approve" && !confirm("Approve this cancellation? The host will then be able to cancel the event and remove it from the site.")) return;
		const label = btn ? btn.textContent : "";
		if (btn) {
			btn.disabled = true;
			btn.textContent = "Saving\u2026";
		}
		const startedAt = Date.now();
		try {
			const res = await adminFetch(`${apiBase()}/api/admin/support-tickets/${encodeURIComponent(code)}/decision`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Accept: "application/json" },
				body: JSON.stringify({ action, note: note || null }),
			});
			const data = await res.json().catch(() => ({}));
			const elapsedMs = Date.now() - startedAt;
			try { console.info("[support-decision]", res.status, elapsedMs + "ms", data && data.deploy_marker); } catch (_) {}
			if (!res.ok) {
				const detail = data && data.detail;
				if (res.status === 429) {
					throw new Error("Too many admin requests. Wait a few seconds and try Approve again.");
				}
				throw new Error(typeof detail === "string" ? detail : "Could not save the decision.");
			}
			alert(data.message || "Decision saved.");
			document.getElementById("supportModal").hidden = true;
			await refresh();
		} catch (err) {
			const raw = (err && err.message) || "";
			const elapsedMs = Date.now() - startedAt;
			try { console.warn("[support-decision] failed after", elapsedMs + "ms", raw); } catch (_) {}
			let recovered = false;
			try {
				await refresh();
				const latest = (window.__supportTickets || []).find(function (row) {
					return String(row.ticket_code || "").toUpperCase() === String(code).toUpperCase();
				});
				const decision = String((latest && latest.decision) || "pending").toLowerCase();
				if (latest && decision !== "pending") {
					recovered = true;
					document.getElementById("supportModal").hidden = true;
					alert("Decision already saved (" + decision + ").");
				}
			} catch (_) {}
			if (!recovered) {
				const msg = /failed to fetch|networkerror|load failed|aborted|abort/i.test(raw)
					? ("Could not reach the API after " + Math.round(elapsedMs / 1000) + "s. On EC2 run: git reset --hard origin/krithish-feature && sudo systemctl restart event-platform.service — then hard-refresh and Approve once.")
					: (raw || "Could not save the decision.");
				alert(msg);
				if (btn && btn.isConnected) {
					btn.disabled = false;
					btn.textContent = label;
				}
			}
		}
	}

	async function resolveSupportTicket(code, btn) {
		const noteEl = document.getElementById("supportResolveNote");
		const note = noteEl ? noteEl.value.trim() : "";
		if (btn) {
			btn.disabled = true;
			btn.textContent = "Saving\u2026";
		}
		try {
			const res = await adminFetch(`${apiBase()}/api/admin/support-tickets/${encodeURIComponent(code)}`, {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ resolution_note: note || null }),
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				const detail = data && data.detail;
				throw new Error(typeof detail === "string" ? detail : "Could not mark ticket as solved.");
			}
			alert(data.message || "Ticket marked as solved.");
			document.getElementById("supportModal").hidden = true;
			await refresh();
		} catch (err) {
			const raw = (err && err.message) || "";
			const msg = /failed to fetch|networkerror|load failed/i.test(raw)
				? "Could not reach the server. Refresh Help & Support — the ticket may already be solved."
				: (raw || "Could not mark ticket as solved.");
			alert(msg);
			if (btn && btn.isConnected) {
				btn.disabled = false;
				btn.textContent = "Mark as solved & notify";
			}
			try { await refresh(); } catch (_) {}
		}
	}

	const ACCESS_STATUS = {
		ACTIVE: { label: "Active", badge: "ready" },
		PENDING: { label: "Invite sent", badge: "pending" },
		EXPIRED: { label: "Invite expired", badge: "cancel" },
		REVOKED: { label: "Revoked", badge: "cancel" },
	};

	function setAccessMessage(text, tone) {
		const el = document.getElementById("adminAccessMsg");
		if (!el) return;
		el.hidden = !text;
		el.className = "admin-access-msg" + (tone ? " is-" + tone : "");
		el.innerHTML = text || "";
	}

	function accessLinkHtml(url) {
		const safe = escapeHtml(url);
		return `<span class="admin-access-link">${safe}</span> <button type="button" class="admin-btn ghost" data-access-copy="${safe}">Copy link</button>`;
	}

	async function loadAdminAccess() {
		if (!canManageAccess()) return null;
		try {
			const res = await adminFetch(`${apiBase()}/api/admin/access`);
			if (res.status === 401) {
				window.location.replace("login.html");
				return null;
			}
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Could not load admin access.");
			window.__adminAccess = data;
			renderAdminAccess();
			return data;
		} catch (err) {
			setAccessMessage(escapeHtml(err.message || "Could not load admin access."), "error");
			return null;
		}
	}

	function renderAdminAccess() {
		const body = document.getElementById("adminAccessBody");
		const data = window.__adminAccess || { admins: [], super_admin: window.__adminMe || {} };
		const admins = Array.isArray(data.admins) ? data.admins : [];
		const active = admins.filter((row) => row.status === "ACTIVE").length;
		const countEl = document.getElementById("accessCount");
		if (countEl) countEl.textContent = String(active + 1);
		const navCount = document.getElementById("navCountAccess");
		if (navCount) navCount.textContent = String(active);
		if (!body) return;
		const owner = data.super_admin || {};
		const ownerRow = `<tr>
			<td><div class="admin-name">${escapeHtml(owner.name || "Super admin")}</div><div class="admin-muted">${escapeHtml(owner.email || "")}</div></td>
			<td><span class="admin-badge ready">Super admin</span></td>
			<td class="admin-submitted">—</td>
			<td class="admin-submitted">—</td>
			<td><span class="admin-muted">Full access, cannot be revoked</span></td>
		</tr>`;
		const links = window.__adminAccessLinks || {};
		const rows = admins.map((row) => {
			const state = ACCESS_STATUS[row.status] || ACCESS_STATUS.PENDING;
			const id = escapeHtml(row.id);
			const actions = [];
			if (row.status === "ACTIVE") {
				actions.push(`<button type="button" class="admin-btn ghost admin-btn-danger" data-access-revoke="${id}">Revoke access</button>`);
			} else if (row.status === "REVOKED") {
				actions.push(`<button type="button" class="admin-btn" data-access-resend="${id}">Invite again</button>`);
			} else {
				actions.push(`<button type="button" class="admin-btn" data-access-resend="${id}">Resend invite</button>`);
				if (links[row.id]) actions.push(`<button type="button" class="admin-btn ghost" data-access-copy="${escapeHtml(links[row.id])}">Copy link</button>`);
				actions.push(`<button type="button" class="admin-btn ghost admin-btn-danger" data-access-revoke="${id}">Cancel invite</button>`);
			}
			const endWhen = row.status === "REVOKED" ? row.revoked_at : row.accepted_at;
			const pendingNote = row.status === "PENDING" && row.expires_at
				? `<div class="admin-muted">Expires ${escapeHtml(formatWhen(row.expires_at))}</div>`
				: "";
			return `<tr>
				<td><div class="admin-name">${escapeHtml(row.name || row.email.split("@")[0])}</div><div class="admin-muted">${escapeHtml(row.email)}</div></td>
				<td><span class="admin-badge ${state.badge}">${state.label}</span>${pendingNote}</td>
				<td class="admin-submitted">${escapeHtml(formatWhen(row.invited_at))}</td>
				<td class="admin-submitted">${escapeHtml(formatWhen(endWhen))}</td>
				<td><div class="admin-actions">${actions.join("")}</div></td>
			</tr>`;
		}).join("");
		body.innerHTML = ownerRow + (rows || `<tr><td colspan="5" class="admin-muted" style="padding:1.2rem;">No other admins yet. Send an invite above.</td></tr>`);
	}

	function rememberAccessLink(result) {
		if (!result || !result.id || !result.invite_url) return;
		window.__adminAccessLinks = window.__adminAccessLinks || {};
		window.__adminAccessLinks[result.id] = result.invite_url;
	}

	function inviteResultMessage(result) {
		const email = escapeHtml(result.email || "");
		if (result.email_sent) {
			return `Invite emailed to <strong>${email}</strong>. It expires in 48 hours.`;
		}
		return `The invite email could not be sent to <strong>${email}</strong>. Copy the invite link and share it yourself. <button type="button" class="admin-btn ghost" data-access-copy="${escapeHtml(result.invite_url)}">Copy link</button>`;
	}

	async function accessAction(url, button, busyText) {
		const original = button ? button.textContent : "";
		if (button) {
			button.disabled = true;
			button.textContent = busyText;
		}
		try {
			const res = await adminFetch(url, { method: "POST", headers: { "Content-Type": "application/json" } });
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(typeof data.detail === "string" ? data.detail : "Request failed.");
			return data;
		} finally {
			if (button && button.isConnected) {
				button.disabled = false;
				button.textContent = original;
			}
		}
	}

	async function submitAdminInvite(event) {
		event.preventDefault();
		const emailEl = document.getElementById("adminAccessEmail");
		const nameEl = document.getElementById("adminAccessName");
		const btn = document.getElementById("adminAccessInviteBtn");
		const email = String((emailEl && emailEl.value) || "").trim().toLowerCase();
		if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
			setAccessMessage("Enter a valid email address.", "error");
			if (emailEl) emailEl.focus();
			return;
		}
		if (btn) {
			btn.disabled = true;
			btn.textContent = "Sending\u2026";
		}
		try {
			const res = await adminFetch(`${apiBase()}/api/admin/access`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ email, name: String((nameEl && nameEl.value) || "").trim() || null })
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) {
				const detail = Array.isArray(data.detail) ? "Enter a valid email address." : data.detail;
				throw new Error(typeof detail === "string" ? detail : "Could not send the invite.");
			}
			rememberAccessLink(data);
			if (emailEl) emailEl.value = "";
			if (nameEl) nameEl.value = "";
			setAccessMessage(inviteResultMessage(data), data.email_sent ? "ok" : "warn");
			await loadAdminAccess();
		} catch (err) {
			setAccessMessage(escapeHtml(err.message || "Could not send the invite."), "error");
		} finally {
			if (btn) {
				btn.disabled = false;
				btn.textContent = "Send admin invite";
			}
		}
	}

	async function handleAccessClick(event) {
		const copyBtn = event.target.closest("[data-access-copy]");
		if (copyBtn) {
			const link = copyBtn.getAttribute("data-access-copy") || "";
			try {
				await navigator.clipboard.writeText(link);
				copyBtn.textContent = "Copied";
			} catch (_) {
				window.prompt("Copy this invite link:", link);
			}
			setTimeout(() => { if (copyBtn.isConnected) copyBtn.textContent = "Copy link"; }, 1600);
			return;
		}
		const resendBtn = event.target.closest("[data-access-resend]");
		if (resendBtn) {
			try {
				const data = await accessAction(`${apiBase()}/api/admin/access/${encodeURIComponent(resendBtn.getAttribute("data-access-resend"))}/resend`, resendBtn, "Sending\u2026");
				rememberAccessLink(data);
				setAccessMessage(inviteResultMessage(data), data.email_sent ? "ok" : "warn");
				await loadAdminAccess();
			} catch (err) {
				setAccessMessage(escapeHtml(err.message || "Could not resend the invite."), "error");
			}
			return;
		}
		const revokeBtn = event.target.closest("[data-access-revoke]");
		if (revokeBtn) {
			const id = revokeBtn.getAttribute("data-access-revoke");
			const row = ((window.__adminAccess && window.__adminAccess.admins) || []).find((item) => item.id === id) || {};
			const pending = row.status !== "ACTIVE";
			const question = pending
				? `Cancel the admin invite for ${row.email || "this email"}? The link will stop working.`
				: `Revoke admin access for ${row.email || "this admin"}? They will lose access to the admin portal immediately.`;
			if (!window.confirm(question)) return;
			try {
				await accessAction(`${apiBase()}/api/admin/access/${encodeURIComponent(id)}/revoke`, revokeBtn, pending ? "Cancelling\u2026" : "Revoking\u2026");
				setAccessMessage(escapeHtml(pending ? `Invite for ${row.email} cancelled.` : `Admin access revoked for ${row.email}.`), "ok");
				await loadAdminAccess();
			} catch (err) {
				setAccessMessage(escapeHtml(err.message || "Could not revoke access."), "error");
			}
		}
	}

	async function refresh() {
		const query = (document.getElementById("adminSearch") || {}).value || "";
		if (canManageAccess()) loadAdminAccess();
		try {
			const [data, cancelData, supportData, hostData, theatreData] = await Promise.all([
				loadRows(query.trim()),
				loadCancelRequests(query.trim()),
				loadSupportTickets(query.trim()),
				loadHostData(query.trim()),
				loadTheatreData(query.trim()),
			]);
			window.__cancelRequests = Array.isArray(cancelData && cancelData.requests) ? cancelData.requests : [];
			window.__supportTickets = Array.isArray(supportData && supportData.tickets) ? supportData.tickets : [];
			window.__supportMeta = supportData || { open: 0, total: 0 };
			const hostRows = Array.isArray(hostData && hostData.hosts) ? hostData.hosts : [];
			const theatreRows = Array.isArray(theatreData && theatreData.theatres) ? theatreData.theatres : [];
			window.__hostDataRows = hostRows.concat(theatreRows).sort((a, b) =>
				String(b.submitted_at || b.created_at || "").localeCompare(String(a.submitted_at || a.created_at || "")));
			window.__hostDataMeta = {
				pending: Number((hostData && hostData.pending) || 0) + Number((theatreData && theatreData.pending) || 0),
				total: window.__hostDataRows.length,
			};
			if (data) renderRows(data);
			else applySection(window.__adminData);
		} catch (err) {
			const empty = document.getElementById("adminEmpty");
			if (empty) {
				empty.hidden = false;
				empty.textContent = err.message || "Could not load forms.";
			}
		}
	}

	document.addEventListener("DOMContentLoaded", async () => {
		if (!(await requireAdmin())) return;
		setSection(currentSection(), { skipApply: true, keepNavOpen: true });
		const doLogout = async () => {
			if (window.JodAuth && typeof window.JodAuth.logout === "function") {
				await window.JodAuth.logout();
			}
			window.location.replace("login.html");
		};
		document.getElementById("adminLogout")?.addEventListener("click", doLogout);
		document.getElementById("adminLogoutMobile")?.addEventListener("click", doLogout);
		document.getElementById("adminRefresh")?.addEventListener("click", refresh);
		document.getElementById("adminNavToggle")?.addEventListener("click", () => {
			const shell = document.querySelector(".admin-shell");
			setNavOpen(!(shell && shell.classList.contains("is-nav-open")));
		});
		document.getElementById("adminSidebarBackdrop")?.addEventListener("click", () => setNavOpen(false));
		document.querySelectorAll(".admin-nav-item[data-section]").forEach((btn) => {
			btn.addEventListener("click", () => setSection(btn.getAttribute("data-section")));
		});
		document.getElementById("adminAccessForm")?.addEventListener("submit", submitAdminInvite);
		document.getElementById("adminAccessPanel")?.addEventListener("click", handleAccessClick);
		const openNotifications = () => {
			setNavOpen(false);
			showNotificationsPage();
		};
		document.getElementById("adminNotifyBtn")?.addEventListener("click", openNotifications);
		document.getElementById("adminNotifyBtnMobile")?.addEventListener("click", openNotifications);
		document.getElementById("adminNotifyClose")?.addEventListener("click", hideNotificationsPage);
		document.getElementById("adminNotifyList")?.addEventListener("click", (event) => {
			const card = event.target.closest("[data-notify-ticket]");
			if (!card) return;
			openTicketFromNotification(card.getAttribute("data-notify-ticket"));
		});
		document.getElementById("adminEventFilter")?.addEventListener("change", () => {
			persistEventFilter(currentEventFilter());
			applySection(window.__adminData);
		});
		document.getElementById("adminStatusFilter")?.addEventListener("change", () => {
			persistStatusFilter(currentStatusFilter());
			applySection(window.__adminData);
		});
		let searchTimer = null;
		document.getElementById("adminSearch")?.addEventListener("input", () => {
			clearTimeout(searchTimer);
			searchTimer = setTimeout(refresh, 250);
		});
		document.querySelector(".admin-main")?.addEventListener("click", (event) => {
			const generateBtn = event.target.closest("[data-generate]");
			if (generateBtn) {
				generateQr(generateBtn.getAttribute("data-generate"), generateBtn.getAttribute("data-kind") || "form", generateBtn);
				return;
			}
			const downloadBtn = event.target.closest("[data-download-ticket]");
			if (downloadBtn) {
				const kind = downloadBtn.getAttribute("data-kind")
					|| (downloadBtn.closest("tr") && downloadBtn.closest("tr").getAttribute("data-kind"))
					|| "payment";
				downloadAdminTicketPdf(downloadBtn.getAttribute("data-download-ticket"), downloadBtn, kind);
				return;
			}
			const answersBtn = event.target.closest("[data-answers]");
			if (answersBtn) {
				openAnswers(answersBtn.getAttribute("data-answers"), answersBtn.getAttribute("data-kind") || "form");
				return;
			}
			const attendeeFormBtn = event.target.closest("[data-attendee-form]");
			if (attendeeFormBtn) {
				openCancelAttendeeForm(attendeeFormBtn.getAttribute("data-attendee-form"));
				return;
			}
			const paymentFormBtn = event.target.closest("[data-payment-form]");
			if (paymentFormBtn) {
				openCancelPaymentForm(paymentFormBtn.getAttribute("data-payment-form"));
				return;
			}
			const acceptBtn = event.target.closest("[data-accept-cancel]");
			if (acceptBtn) {
				acceptCancellation(acceptBtn.getAttribute("data-accept-cancel"), acceptBtn);
				return;
			}
			const supportViewBtn = event.target.closest("[data-support-view]");
			if (supportViewBtn) {
				const code = supportViewBtn.getAttribute("data-support-view");
				if (currentSection() !== "support") setSection("support", { skipApply: true, keepNavOpen: true });
				applySection(window.__adminData);
				openSupportTicket(code, false);
				return;
			}
			const supportResolveBtn = event.target.closest("[data-support-resolve]");
			if (supportResolveBtn) {
				openSupportTicket(supportResolveBtn.getAttribute("data-support-resolve"), true);
				return;
			}
			const hostViewBtn = event.target.closest("[data-host-view]");
			if (hostViewBtn) {
				const key = hostViewBtn.getAttribute("data-host-view");
				if (currentSection() !== "host-data") setSection("host-data", { skipApply: true, keepNavOpen: true });
				applySection(window.__adminData);
				openHostData(key, false);
				return;
			}
			const hostApproveBtn = event.target.closest("[data-host-approve]");
			if (hostApproveBtn) {
				openHostData(hostApproveBtn.getAttribute("data-host-approve"), false);
				return;
			}
			const hostRestrictBtn = event.target.closest("[data-host-restrict]");
			if (hostRestrictBtn) {
				openHostData(hostRestrictBtn.getAttribute("data-host-restrict"), true);
				return;
			}
			const hostUnrestrictBtn = event.target.closest("[data-host-unrestrict]");
			if (hostUnrestrictBtn) {
				openHostData(hostUnrestrictBtn.getAttribute("data-host-unrestrict"), true);
				return;
			}
			const eventBtn = event.target.closest("[data-event-key]");
			if (eventBtn) {
				const key = eventBtn.getAttribute("data-event-key");
				const select = document.getElementById("adminEventFilter");
				if (select && key) {
					select.value = key;
					persistEventFilter(key);
					applySection(window.__adminData);
				}
			}
		});
		document.getElementById("closeAnswersModal")?.addEventListener("click", () => {
			document.getElementById("answersModal").hidden = true;
		});
		document.getElementById("closeQrModal")?.addEventListener("click", () => {
			document.getElementById("qrModal").hidden = true;
		});
		document.getElementById("closeSupportModal")?.addEventListener("click", () => {
			document.getElementById("supportModal").hidden = true;
		});
		document.getElementById("closeHostDataModal")?.addEventListener("click", () => {
			document.getElementById("hostDataModal").hidden = true;
		});
		document.getElementById("supportResolveBtn")?.addEventListener("click", (event) => {
			const btn = event.currentTarget;
			const code = btn && btn.dataset ? btn.dataset.code : "";
			if (code) resolveSupportTicket(code, btn);
		});
		document.getElementById("supportApproveBtn")?.addEventListener("click", (event) => {
			const btn = event.currentTarget;
			if (btn.dataset.code) decideCancellation(btn.dataset.code, "approve", btn);
		});
		document.getElementById("supportRejectBtn")?.addEventListener("click", (event) => {
			const btn = event.currentTarget;
			if (btn.dataset.code) decideCancellation(btn.dataset.code, "reject", btn);
		});
		document.getElementById("hostApproveBtn")?.addEventListener("click", (event) => {
			const btn = event.currentTarget;
			const key = btn && btn.dataset ? btn.dataset.key : "";
			if (key) reviewHost(key, "approve", btn);
		});
		document.getElementById("hostRejectBtn")?.addEventListener("click", (event) => {
			const btn = event.currentTarget;
			const key = btn && btn.dataset ? btn.dataset.key : "";
			if (key) reviewHost(key, "reject", btn);
		});
		document.getElementById("hostRestrictBtn")?.addEventListener("click", (event) => {
			const btn = event.currentTarget;
			const key = btn && btn.dataset ? btn.dataset.key : "";
			if (key) reviewHost(key, "restrict", btn);
		});
		document.getElementById("hostUnrestrictBtn")?.addEventListener("click", (event) => {
			const btn = event.currentTarget;
			const key = btn && btn.dataset ? btn.dataset.key : "";
			if (key) reviewHost(key, "unrestrict", btn);
		});
		document.getElementById("answersModal")?.addEventListener("click", (event) => {
			if (event.target.id === "answersModal") event.currentTarget.hidden = true;
		});
		document.getElementById("qrModal")?.addEventListener("click", (event) => {
			if (event.target.id === "qrModal") event.currentTarget.hidden = true;
		});
		document.getElementById("supportModal")?.addEventListener("click", (event) => {
			if (event.target.id === "supportModal") event.currentTarget.hidden = true;
		});
		document.getElementById("hostDataModal")?.addEventListener("click", (event) => {
			if (event.target.id === "hostDataModal") event.currentTarget.hidden = true;
		});
		await refresh();
	});
})();
