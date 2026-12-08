/**
 * JOD Events — E-Ticket & Invoice Controller
 * Dynamic data rendering, QR code generation, collapsible details toggle, print/download, and ticket cancellation.
 */

(function initTicketDetailsPage() {
	"use strict";

	function getApiBase() {
 if (typeof window !== "undefined" && window.JodConfig && typeof window.JodConfig.getApiOrigin === "function") {
 return window.JodConfig.getApiOrigin();
 }
 if (typeof window !== "undefined" && window.JodHealth && typeof window.JodHealth.getApiBaseUrl === "function") {
 return window.JodHealth.getApiBaseUrl();
 }
 if (window.JOD_API_BASE_OVERRIDE) return String(window.JOD_API_BASE_OVERRIDE).replace(/\/$/, "");
 return "";
	}

	function getQueryParam(name) {
 const params = new URLSearchParams(window.location.search);
 return params.get(name) || "";
	}

	function getLocalBookingsCache() {
 try {
 const key = window.JodAuth && typeof window.JodAuth.bookingsCacheKey === "function"
 ? window.JodAuth.bookingsCacheKey()
 : null;
 if (!key) return [];
 const raw = localStorage.getItem(key);
 return raw ? JSON.parse(raw) : [];
 } catch (_) {
 return [];
 }
	}

	function saveLocalBookingCache(booking) {
 if (!booking || !booking.booking_id) return;
 try {
 const key = window.JodAuth && typeof window.JodAuth.bookingsCacheKey === "function"
 ? window.JodAuth.bookingsCacheKey()
 : null;
 if (!key) return;
 const cache = getLocalBookingsCache();
 const idx = cache.findIndex(b => b.booking_id === booking.booking_id);
 if (idx >= 0) {
 cache[idx] = { ...cache[idx], ...booking };
 } else {
 cache.unshift(booking);
 }
 localStorage.setItem(key, JSON.stringify(cache));
 } catch (_) {}
	}

	function parseTicketDate(dateStr) {
 if (!dateStr) return null;
 if (dateStr instanceof Date) return isNaN(dateStr.getTime()) ? null : dateStr;
 const text = String(dateStr).trim();
 if (!text) return null;
 if (/AM|PM/i.test(text) && text.indexOf("T") < 0) return null;
 const naiveIso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(text) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(text);
 const d = new Date(naiveIso ? text + "Z" : text);
 return isNaN(d.getTime()) ? null : d;
	}

	function formatInIst(dateObj) {
 return dateObj.toLocaleString("en-US", {
 timeZone: "Asia/Kolkata",
 weekday: "short",
 month: "short",
 day: "numeric",
 year: "numeric",
 hour: "2-digit",
 minute: "2-digit"
 });
	}

	function formatHostDateTime(dateStr, timeStr) {
 if (typeof dateStr === "string" && /AM|PM/i.test(dateStr) && dateStr.indexOf("T") < 0) {
 return dateStr.trim();
 }
 const clock = String(timeStr || "").trim();
 const d = parseTicketDate(dateStr);
 if (clock && d) {
 const datePart = d.toLocaleDateString("en-US", {
 timeZone: "Asia/Kolkata",
 weekday: "short",
 month: "short",
 day: "numeric",
 year: "numeric"
 });
 return datePart + ", " + clock;
 }
 if (clock && !d) return clock;
 if (d) return formatInIst(d);
 return "Date TBA";
	}

	function formatEventWhen(data, which) {
 const key = which === "end" ? "end" : "start";
 if (data && data["event_" + key + "_display"]) {
 return String(data["event_" + key + "_display"]);
 }
 return formatHostDateTime(
 data && data["event_" + key + "_date"],
 data && data["event_" + key + "_time"]
 );
	}

	function formatDateFull(dateStr) {
 if (!dateStr) return "Date TBA";
 if (typeof dateStr === "string" && /AM|PM/i.test(dateStr) && dateStr.indexOf("T") < 0) {
 return dateStr.trim();
 }
 try {
 const d = parseTicketDate(dateStr);
 if (!d) return "Date TBA";
 return formatInIst(d);
 } catch (_) {
 return "Date TBA";
 }
	}

	function formatRupees(amount, fractionDigits) {
 const n = Number(amount);
 const safe = Number.isFinite(n) ? n : 0;
 let digits = fractionDigits;
 if (digits == null) {
 digits = Math.abs(safe - Math.round(safe)) < 0.005 ? 0 : 2;
 }
 return "Rs. " + safe.toLocaleString("en-IN", {
 minimumFractionDigits: digits,
 maximumFractionDigits: digits
 });
	}

	function authFetch(url, options) {
 const opts = Object.assign({ cache: "no-store", credentials: "include" }, options || {});
 if (window.JodAuth && typeof window.JodAuth.fetchAuth === "function") {
 return window.JodAuth.fetchAuth(url, opts);
 }
 return fetch(url, opts);
	}

	async function readyAuthSession() {
 if (window.JodAuth && typeof window.JodAuth.ensureSession === "function") {
 try { await window.JodAuth.ensureSession(); } catch (_) {}
 } else if (window.JodAuth && typeof window.JodAuth.validateSession === "function") {
 try { await window.JodAuth.validateSession(); } catch (_) {}
 }
	}

	function isLoggedIn() {
 return Boolean(window.JodAuth && typeof window.JodAuth.isLoggedIn === "function" && window.JodAuth.isLoggedIn());
	}

	function sameId(a, b) {
 const x = String(a || "").trim().toLowerCase().replace(/-/g, "");
 const y = String(b || "").trim().toLowerCase().replace(/-/g, "");
 return Boolean(x && y && x === y);
	}

	async function fetchMyBookings() {
 try {
 const res = await authFetch(`${getApiBase()}/api/bookings/my-bookings`, { allowGuest: true });
 if (!res.ok) return [];
 const rows = await res.json();
 return Array.isArray(rows) ? rows : [];
 } catch (_) {
 return [];
 }
	}

	function pickIssuedBooking(rows, bookingId, qrToken, eventId) {
 const issued = (rows || []).filter((row) => row && (row.qr_token || row.ticket_id) && row.booking_id);
 if (!issued.length) return null;
 if (bookingId) {
 const byId = issued.find((row) => sameId(row.booking_id, bookingId));
 if (byId) return byId;
 }
 if (qrToken) {
 const byToken = issued.find((row) => String(row.qr_token || "") === String(qrToken));
 if (byToken) return byToken;
 }
 if (eventId) {
 const byEvent = issued.find((row) => sameId(row.event_id, eventId));
 if (byEvent) return byEvent;
 }
 return issued[0];
	}

	async function loadBookingData(bookingId, preferredToken) {
 await readyAuthSession();
 const apiBase = getApiBase();
 const qrToken = preferredToken || getQueryParam("token") || getQueryParam("qr");
 const eventId = getQueryParam("event") || getQueryParam("eventId") || getQueryParam("event_id");

 if (qrToken) {
 try {
 const res = await fetch(`${apiBase}/api/tickets/public/${encodeURIComponent(qrToken)}`, {
 cache: "no-store",
 credentials: "include",
 });
 if (res.ok) {
 const data = await attachAction360HostCanvas(await res.json());
 saveLocalBookingCache(data);
 return data;
 }
 } catch (_) {}
 }

 if (bookingId) {
 try {
 const res = await authFetch(`${apiBase}/api/bookings/${encodeURIComponent(bookingId)}`, {
 allowGuest: true,
 headers: { Accept: "application/json" },
 });
 if (res.ok) {
 const data = await attachAction360HostCanvas(await res.json());
 if (!data.qr_token) return { _error: "pending" };
 saveLocalBookingCache(data);
 return data;
 }
 if (res.status === 403) return { _error: "forbidden" };
 } catch (_) {}
 }

 const mine = isLoggedIn() ? await fetchMyBookings() : [];
 const fromMine = pickIssuedBooking(mine, bookingId, qrToken, eventId);
 if (fromMine) {
 if (!fromMine.qr_token) return { _error: "pending" };
 const data = await attachAction360HostCanvas(fromMine);
 saveLocalBookingCache(data);
 return data;
 }

 const cached = getLocalBookingsCache();
 const fromCache = pickIssuedBooking(cached, bookingId, qrToken, eventId);
 if (fromCache && fromCache.qr_token) {
 return attachAction360HostCanvas(fromCache);
 }

 if (qrToken && !bookingId) return { _error: "notfound" };
 if (isLoggedIn()) return { _error: bookingId ? "notfound" : "notfound" };
 return { _error: "signin" };
	}

	function setDownloadActionsVisible(visible) {
 const bar = document.getElementById("ticketActionsBar") || document.querySelector(".ticket-actions-bar");
 if (bar) bar.hidden = !visible;
	}

	function showTicketUnavailable(kind) {
 setDownloadActionsVisible(false);
 const messages = {
 signin: "Please sign in to view this ticket.",
 forbidden: "This ticket belongs to another account.",
 notfound: "This ticket could not be found.",
 pending: "Your QR ticket is not ready yet. If you just paid, wait a moment and refresh, or open Your Orders. Contact support if it still does not appear.",
 unavailable: "This ticket is not available."
 };
 const area = document.getElementById("printableTicketArea");
 if (area) {
 area.innerHTML = `<div style="padding:2.75rem 1.5rem;text-align:center;">
 <h2 style="margin:0 0 .75rem;font-size:1.25rem;">Ticket unavailable</h2>
 <p style="margin:0 0 1.25rem;color:var(--muted);">${messages[kind] || messages.unavailable}</p>
 <a class="button button-primary button-sm" href="orders.html">Back to your orders</a>
 </div>`;
 }
	}

	function resolveTicketImage(url) {
 if (!url) return "";
 if (url.startsWith("http://") || url.startsWith("https://") || url.startsWith("blob:") || url.startsWith("data:")) return url;
 if (url.startsWith("/api/media") || url.startsWith("/uploads/") || url.startsWith("uploads/")) {
 const base = getApiBase().replace(/\/$/, "");
 return `${base}/${url.replace(/^\//, "")}`;
 }
 if (url.startsWith("images/") || url.startsWith("./images/") || url.startsWith("/images/")) {
 if (window.JodConfig && typeof window.JodConfig.assetUrl === "function") {
 return window.JodConfig.assetUrl(url);
 }
 return "https://assets.jodevents.com/images/" + url.replace(/^(\.\/)?\/?images\//, "");
 }
 return url;
	}

	function heroFallback() {
 if (window.JodConfig && typeof window.JodConfig.assetUrl === "function") {
 return window.JodConfig.assetUrl("images/hero-event.jpg");
 }
 return "https://assets.jodevents.com/images/hero-event.jpg";
	}

	function ticketCountLabel(data) {
 const bookingQty = max(1, data.booking_quantity || data.quantity || 1);
 const tickets = Array.isArray(data.tickets) ? data.tickets : [];
 const isMulti = tickets.length > 1 || bookingQty > 1;
 const shownQty = isMulti ? max(1, data.quantity || 1) : bookingQty;
 return shownQty === 1 ? "1 Ticket" : `${shownQty} Tickets`;
	}

 function pdfFilenameForTicket(data, kind, options) {
 const short = String((options && options.bookingId) || (data && data.booking_id) || "ticket").replace(/-/g, "").slice(0, 8).toUpperCase() || "TICKET";
 if (kind === "invoice") return `JOD-Invoice-${short}.pdf`;
 const type = String((options && options.ticketType) || "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
 const guest = String((options && options.attendeeName) || (data && data.guest_label) || "").replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "");
 const bits = ["JOD-Ticket", short];
 if (type) bits.push(type);
 if (guest) bits.push(guest);
 return bits.join("-") + ".pdf";
 }

 function ensureTicketAttendeeBlock() {
 const seating = document.querySelector(".mticket-seating-block");
 if (!seating) return;
 let block = document.getElementById("ticketAttendeeBlock");
 if (!block) {
 block = document.createElement("div");
 block.id = "ticketAttendeeBlock";
 block.className = "mticket-attendee-block";
 seating.insertAdjacentElement("afterend", block);
 }
 if (!document.getElementById("ticketAttendeePhone")) {
 block.innerHTML = '<div class="mticket-attendee-row"><span>Name</span><strong id="ticketAttendeeName">Guest Customer</strong></div><div class="mticket-attendee-row"><span>Phone</span><strong id="ticketAttendeePhone">+91 98765 43210</strong></div><div class="mticket-attendee-row"><span>Email</span><strong id="ticketAttendeeEmail">customer@jodevents.com</strong></div>';
 }
	}

	function renderTicketMultiNav(data, onSelect) {
 let nav = document.getElementById("ticketMultiNav");
 const tickets = Array.isArray(data.tickets) ? data.tickets.filter((t) => t && t.qr_token) : [];
 const bookingQty = Math.max(tickets.length, max(1, data.booking_quantity || data.quantity || 1));
 if (tickets.length <= 1 && bookingQty <= 1) {
 if (nav) nav.hidden = true;
 return;
 }
 if (!nav) {
 nav = document.createElement("div");
 nav.id = "ticketMultiNav";
 nav.className = "ticket-multi-nav";
 const wrapper = document.querySelector(".ticket-mticket-wrapper");
 if (wrapper && wrapper.parentNode) wrapper.parentNode.insertBefore(nav, wrapper);
 }
 nav.hidden = false;
 nav.innerHTML = `<p class="ticket-multi-nav-title">${tickets.length} tickets in this order — select one to view or download</p><div class="ticket-multi-nav-buttons"></div>`;
 const buttons = nav.querySelector(".ticket-multi-nav-buttons");
 tickets.forEach((ticket, index) => {
 const who = ticket.attendee_name || data.attendee_name || (index === 0 ? (data.receiver_name || "Ticket 1") : `Ticket ${index + 1}`);
 const label = ticket.ticket_type ? `${ticket.ticket_type} · ${who}` : who;
 const btn = document.createElement("button");
 btn.type = "button";
 btn.className = "ticket-multi-nav-btn" + (String(data.qr_token || "") === String(ticket.qr_token || "") ? " is-active" : "");
 btn.textContent = label;
 btn.addEventListener("click", () => {
 if (typeof onSelect === "function") onSelect(ticket, index);
 });
 buttons.appendChild(btn);
 });
	}

	let designedTicketCtrl = null;

	function formatBookingCode(bookingId) {
		const shortId = String(bookingId || "00000000").replace(/-/g, "").substring(0, 8).toUpperCase();
		return "JOD-" + shortId;
	}

	function setDefaultMticketVisible(show) {
		const wrapper = document.querySelector(".ticket-mticket-wrapper");
		if (wrapper) wrapper.hidden = !show;
	}

	function mountAgendaBack(designed) {
		const card = document.getElementById("ticketAgendaCard");
		const target = document.getElementById(designed ? "ticketDesignedFaceBack" : "ticketDefaultFaceBack");
		if (!card || !target) return;
		if (card.parentElement !== target) target.appendChild(card);
		const designedInner = document.getElementById("ticketDesignedFlipInner");
		const defaultInner = document.getElementById("ticketFlipInner");
		if (designed) {
			if (designedInner) designedInner.classList.remove("is-flipped");
			const hint = document.getElementById("ticketDesignedFlipHint");
			if (hint) hint.textContent = "Tap ticket to view agenda";
		} else {
			if (defaultInner) defaultInner.classList.remove("is-flipped");
			const hint = document.getElementById("ticketFlipHint");
			if (hint) hint.textContent = "Tap ticket to view agenda";
		}
	}

	function hasHostCanvasLayout(layout) {
		if (!layout || typeof layout !== "object") return false;
		const elements = Array.isArray(layout.canvas_elements) ? layout.canvas_elements : [];
		const placed = elements.filter(function (el) {
			return el && String(el.type || "").toLowerCase() !== "jod_logo";
		});
		if (placed.length < 1) return false;
		const mode = String(layout.canvas_mode || "").toLowerCase();
		const version = Number(layout.layout_version) || 0;
		return mode === "custom" || mode === "legacy" || version >= 11 || placed.length >= 2;
	}

	function isAction360Event(data) {
		const title = String((data && (data.event_title || data.title)) || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
		return title.indexOf("action360") >= 0;
	}

	function compactBrandText(value) {
		return String(value || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
	}

	function layoutLooksLikeAction360(layout) {
		if (!layout || typeof layout !== "object") return false;
		const els = Array.isArray(layout.canvas_elements) ? layout.canvas_elements : [];
		if (els.some(function (el) {
			if (!el) return false;
			const blob = [
				el.form_question_id, el.formQuestionId, el.id, el.form_label, el.formLabel
			].map(function (v) { return String(v || "").toLowerCase(); }).join(" ");
			return blob.indexOf("a360_club") >= 0 || blob.indexOf("a360_position") >= 0;
		})) return true;
		const branded = [
			layout.background_image, layout.backgroundImage, layout.template_id, layout.name, layout.title
		];
		els.forEach(function (el) {
			if (!el) return;
			branded.push(el.text, el.label, el.form_label, el.formLabel);
		});
		return branded.some(function (value) {
			return compactBrandText(value).indexOf("action360") >= 0;
		});
	}

	function canvasForEvent(data) {
		const layout = data && data.ticket_layout && typeof data.ticket_layout === "object"
			? data.ticket_layout
			: null;
		if (!layout) return null;
		if (!isAction360Event(data) && layoutLooksLikeAction360(layout)) return null;
		return layout;
	}

	async function attachAction360HostCanvas(data) {
		if (!data || !isAction360Event(data)) {
			if (data && !isAction360Event(data) && layoutLooksLikeAction360(data.ticket_layout)) {
				delete data.ticket_layout;
			}
			return data;
		}
		try {
			const eid = encodeURIComponent(String((data && (data.event_id || data.eventId)) || "").trim());
			const res = await fetch(getApiBase() + "/api/landing/action-360/ticket-layout" + (eid ? ("?event_id=" + eid) : ""), {
				cache: "no-store",
				credentials: "include",
				headers: { Accept: "application/json" }
			});
			if (!res.ok) return data;
			const json = await res.json();
			if (hasHostCanvasLayout(json && json.ticket_layout)) {
				data.ticket_layout = json.ticket_layout;
			}
		} catch (_) {}
		return data;
	}

	function coerceAnswerValue(value) {
		if (value == null) return "";
		if (Array.isArray(value)) {
			return value.map(coerceAnswerValue).filter(Boolean).join(", ");
		}
		if (typeof value === "object") {
			const nested = value.value != null ? value.value
				: (value.answer != null ? value.answer
					: (value.text != null ? value.text
						: (value.label != null ? value.label : value.name)));
			return coerceAnswerValue(nested);
		}
		const text = String(value).trim();
		if (!text || text.toLowerCase() === "none" || text.toLowerCase() === "null" || text === "[object Object]") {
			return "";
		}
		if (text === "__other__") return "";
		return text;
	}

	function normalizeAnswerKey(value) {
		return String(value || "").trim().toLowerCase().replace(/[^a-z0-9]+/g, "");
	}

	function isPlaceholderAnswer(value) {
		const text = String(value || "").trim().toLowerCase();
		return !text
			|| text === "sample"
			|| text === "your text"
			|| text === "field"
			|| text === "attendee name"
			|| text === "n/a"
			|| text === "-";
	}

	function labelLookupVariants(label) {
		const raw = String(label || "").trim();
		if (!raw) return [];
		const out = [raw, raw.toLowerCase(), normalizeAnswerKey(raw)];
		const noParen = raw.replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
		if (noParen && noParen !== raw) {
			out.push(noParen, noParen.toLowerCase(), normalizeAnswerKey(noParen));
		}
		const beforeColon = raw.split(":")[0].trim();
		if (beforeColon && beforeColon !== raw) {
			out.push(beforeColon, beforeColon.toLowerCase(), normalizeAnswerKey(beforeColon));
		}
		return out.filter(Boolean);
	}

	function softKeyMatch(a, b) {
		if (!a || !b) return false;
		if (a === b) return true;
		if (a.length >= 5 && b.indexOf(a) === 0) return true;
		if (b.length >= 5 && a.indexOf(b) === 0) return true;
		return false;
	}

	function formQuestionIdFromElement(el) {
		if (!el) return "";
		const explicit = String(el.form_question_id || el.formQuestionId || "").trim();
		if (explicit) return explicit;
		const id = String(el.id || "").trim();
		const m = /^form_(.+)$/i.exec(id);
		return m ? String(m[1] || "").trim() : "";
	}

	function answerForFormField(answers, el) {
		if (!answers || typeof answers !== "object" || !el) return "";
		const qid = formQuestionIdFromElement(el);
		const label = String(el.form_label || el.formLabel || "").trim();
		const labelVariants = labelLookupVariants(label);
		const keys = [];
		if (qid) {
			keys.push(qid, qid.replace(/^q_/, ""), "q_" + qid.replace(/^q_/, ""), normalizeAnswerKey(qid));
		}
		labelVariants.forEach(function (k) { keys.push(k); });
		for (let i = 0; i < keys.length; i++) {
			const key = keys[i];
			if (!key) continue;
			const hit = coerceAnswerValue(answers[key]);
			if (hit && !isPlaceholderAnswer(hit)) return hit;
		}
		const labelNorms = labelVariants.map(normalizeAnswerKey).filter(Boolean);
		const entries = Object.keys(answers);
		for (let i = 0; i < entries.length; i++) {
			const key = entries[i];
			if (key.charAt(0) === "_") continue;
			const hit = coerceAnswerValue(answers[key]);
			if (!hit || isPlaceholderAnswer(hit)) continue;
			const keyNorm = normalizeAnswerKey(key);
			if (qid && String(key).replace(/^q_/, "") === qid.replace(/^q_/, "")) return hit;
			if (qid && softKeyMatch(keyNorm, normalizeAnswerKey(qid))) return hit;
			for (let j = 0; j < labelNorms.length; j++) {
				if (softKeyMatch(keyNorm, labelNorms[j])) return hit;
			}
		}
		return semanticAnswerForField(answers, el);
	}

	function semanticAnswerForField(answers, el) {
		if (!answers || typeof answers !== "object" || !el) return "";
		const blob = normalizeAnswerKey([
			formQuestionIdFromElement(el),
			el.form_label || el.formLabel || "",
			el.id || "",
			el.text || ""
		].join(" "));
		const groups = [
			{ token: "club", keys: ["a360_club", "Club", "Club Name", "Club Name (Club ID)", "club", "Rotary Club", "District and Club"] },
			{ token: "position", keys: ["a360_position", "Position", "Designation"] },
			{ token: "food", keys: ["a360_food", "Food preference", "Food", "Meal"] },
			{ token: "name", keys: ["a360_name", "Name", "Attendee Name", "Full Name", "Member Full Name"] },
			{ token: "tickettype", keys: ["_ticket_type", "Ticket Type", "ticket_type"] }
		];
		for (let i = 0; i < groups.length; i++) {
			if (blob.indexOf(groups[i].token) < 0) continue;
			for (let j = 0; j < groups[i].keys.length; j++) {
				const hit = coerceAnswerValue(answers[groups[i].keys[j]]);
				if (hit && !isPlaceholderAnswer(hit)) return hit;
			}
		}
		return "";
	}

	function enrichLiveTicketAnswers(data) {
		const answers = Object.assign(
			{},
			(data && data.form_answers && typeof data.form_answers === "object") ? data.form_answers : {}
		);
		const name = String(
			(data && (data.attendee_name || data.receiver_name || data.user_name)) || ""
		).trim();
		const club = String(answers.a360_club || answers.Club || answers.club || answers["Club Name"] || "").trim();
		const ticketType = String((data && data.ticket_type) || answers._ticket_type || "").trim();
		const email = String((data && (data.attendee_email || data.receiver_email)) || "").trim();
		const phone = String((data && (data.attendee_phone || data.receiver_phone)) || "").trim();
		function put(keys, value) {
			if (!value) return;
			keys.forEach(function (key) {
				if (key && !String(answers[key] || "").trim()) answers[key] = value;
			});
		}
		put(["a360_name", "Name", "name", "Attendee Name", "Member Full Name", "Full Name"], name);
		put(["a360_club", "Club", "club", "Club Name", "Club Name (Club ID)"], club);
		put(["_ticket_type", "Ticket Type", "ticket_type"], ticketType);
		put(["a360_email", "Email"], email);
		put(["a360_phone", "Phone"], phone);
		return answers;
	}

	function hydrateTicketLayout(layout, data) {
		if (!layout || typeof layout !== "object") return layout;
		let out;
		try {
			out = JSON.parse(JSON.stringify(layout));
		} catch (_) {
			out = layout;
		}
		const answers = enrichLiveTicketAnswers(data);
		(out.canvas_elements || []).forEach(function (el) {
			if (!el || (el.type !== "text" && el.type !== "name" && el.type !== "ticket_type")) return;
			const qid = formQuestionIdFromElement(el);
			if (qid) el.form_question_id = qid;
			const answered = answerForFormField(answers, el);
			if (answered) el.text = answered;
		});
		return out;
	}

	function activeTicketRow(data) {
		const rows = (data && Array.isArray(data.tickets)) ? data.tickets : [];
		const token = String((data && data.qr_token) || "").trim();
		if (token) {
			for (let i = 0; i < rows.length; i++) {
				if (rows[i] && String(rows[i].qr_token || "").trim() === token) return rows[i];
			}
		}
		return rows[0] || null;
	}

	function renderDesignedTicket(data) {
		const wrap = document.getElementById("ticketDesignedWrap");
		const host = document.getElementById("ticketDesignedHost");
		if (!wrap || !host) return;
		const rawLayout = canvasForEvent(data);
		const layout = hydrateTicketLayout(rawLayout, data);
		const custom = hasHostCanvasLayout(layout);
		if (!custom || !window.JodTicketCanvas) {
			wrap.hidden = true;
			delete wrap.dataset.orient;
			host.innerHTML = "";
			designedTicketCtrl = null;
			mountAgendaBack(false);
			setDefaultMticketVisible(true);
			return;
		}
		wrap.hidden = false;
		wrap.dataset.orient = (layout.orientation === "portrait") ? "portrait" : "landscape";
		const shortCode = formatBookingCode(data.booking_id);
		const formAnswers = enrichLiveTicketAnswers(data);
		const seat = activeTicketRow(data) || {};
		const sample = {
			title: data.event_title || "Event",
			date: formatEventWhen(data, "start") || "Date TBA",
			time: data.event_start_time || "",
			venue: data.event_venue || "Venue TBA",
			ticketType: seat.ticket_type || data.ticket_type || formAnswers._ticket_type || formAnswers["Ticket Type"] || "General Admission",
			seat: data.seat_number || "General Admission",
			qty: ticketCountLabel(data),
			price: formatRupees(Number(data.total_price || 0)),
			bookingId: shortCode,
			ticketId: shortCode,
			organizer: "JOD Events",
			attendeeName: seat.attendee_name || data.attendee_name || data.receiver_name || data.user_name || formAnswers.Name || formAnswers.a360_name || "Guest",
			attendeeEmail: seat.attendee_email || data.receiver_email || data.receiver_email_masked || "",
			attendeePhone: seat.attendee_phone || data.receiver_phone || data.receiver_phone_masked || "",
			qrToken: data.qr_token || "",
		};
		try {
			if (designedTicketCtrl && typeof designedTicketCtrl.setLayout === "function") {
				designedTicketCtrl.setLayout(layout);
				designedTicketCtrl.setSample(sample);
				if (typeof designedTicketCtrl.setFormAnswers === "function") {
					designedTicketCtrl.setFormAnswers(formAnswers);
				}
			} else {
				host.innerHTML = "";
				designedTicketCtrl = window.JodTicketCanvas.create({
					root: host,
					layout: layout,
					sample: sample,
					formAnswers: formAnswers,
					readOnly: true,
					isPremium: true,
				});
			}
			if (!host.querySelector("#ticketLiveCard")) {
				throw new Error("ticket canvas did not mount");
			}
			if (typeof designedTicketCtrl.fitCardToStage === "function") {
				designedTicketCtrl.fitCardToStage();
			}
			mountAgendaBack(true);
			setDefaultMticketVisible(false);
			bindDesignedTicketFlip();
			window.requestAnimationFrame(syncDesignedFlipHeight);
		} catch (_) {
			wrap.hidden = true;
			host.innerHTML = "";
			designedTicketCtrl = null;
			mountAgendaBack(false);
			setDefaultMticketVisible(true);
		}
	}

	function renderTicketDOM(data) {
 if (!data) return;
 ensureTicketAttendeeBlock();
 renderDesignedTicket(data);

 const isCancelled = (data.status || "").toUpperCase() === "CANCELLED";
 const isCheckedIn = !isCancelled && String(data.ticket_status || "").toUpperCase() === "USED";
 const ticketCard = document.getElementById("printableTicketArea");
 if (ticketCard) {
 ticketCard.classList.toggle("is-cancelled", isCancelled);
 ticketCard.classList.toggle("is-checked-in", isCheckedIn);
 }
 const cancelLabel = document.getElementById("ticketCancelledLabel");
 if (cancelLabel) cancelLabel.hidden = !isCancelled;

 // Status Badge & Header ID
 const statusBadge = document.getElementById("ticketStatusBadge");
 const orderIdCode = document.getElementById("ticketOrderIdCode");
 const statusVal = document.getElementById("ticketStatusVal");

 const shortId = (data.booking_id || "00000000").substring(0, 8).toUpperCase();
 if (orderIdCode) orderIdCode.textContent = `#JOD-${shortId}`;

 if (statusBadge) {
 if (isCancelled) {
 statusBadge.textContent = "CANCELLED";
 statusBadge.className = "status-badge badge-cancelled";
 } else if (isCheckedIn) {
 statusBadge.textContent = "CHECKED IN";
 statusBadge.className = "status-badge badge-checkedin";
 } else {
 statusBadge.textContent = "CONFIRMED";
 statusBadge.className = "status-badge badge-confirmed";
 }
 }

 if (statusVal) {
 if (isCancelled) {
 statusVal.textContent = "Cancelled / Refund Processed";
 statusVal.className = "info-val status-text-cancelled";
 } else if (isCheckedIn) {
 statusVal.textContent = "Checked in at the venue";
 statusVal.className = "info-val status-text-checkedin";
 } else {
 statusVal.textContent = "Active / Valid for Entry";
 statusVal.className = "info-val status-text-confirmed";
 }
 }

 // BookMyShow Style Header Section
 const titleEl = document.getElementById("ticketEventTitle");
 const formatLangEl = document.getElementById("ticketFormatLang");
 const dateTimeEl = document.getElementById("ticketEventDateTime");
 const venueEl = document.getElementById("ticketEventVenue");
 const catBadge = document.getElementById("ticketCategoryBadge");
 const imgEl = document.getElementById("ticketEventImg");

 if (titleEl) titleEl.textContent = data.event_title || "Event Booking";
 if (formatLangEl) formatLangEl.textContent = `${data.language || "English"}, ${data.event_format || "Live Event"}`;
 if (dateTimeEl) dateTimeEl.textContent = formatEventWhen(data, "start");
 if (venueEl) venueEl.textContent = `${data.event_venue || "Venue details at location"}`;
 if (catBadge) catBadge.textContent = `🎟️ ${data.ticket_type || "Standard Access"}`;
 const ticketImg = data.card_image || data.image_url;
 if (imgEl) {
 if (ticketImg) {
 imgEl.src = resolveTicketImage(ticketImg);
 imgEl.onerror = function onTicketImgError() {
 this.onerror = null;
 this.src = heroFallback();
 };
 } else {
 imgEl.src = heroFallback();
 }
 }

 const countVal = document.getElementById("ticketCountVal");
 const catVal = document.getElementById("ticketCategoryVal");
 const seatVal = document.getElementById("ticketSeatVal");
 const idVal = document.getElementById("ticketIdVal");
 const bookedTimeVal = document.getElementById("ticketBookedTimeVal");

 const bookingIdDisplay = `#JOD-${shortId}`;
 if (idVal) idVal.textContent = bookingIdDisplay;
 if (catVal) catVal.textContent = data.ticket_type || "Standard Access Pass";
 if (seatVal) seatVal.textContent = data.seat_number || "General Admission";
 if (countVal) countVal.textContent = ticketCountLabel(data);
 if (bookedTimeVal) bookedTimeVal.textContent = formatDateFull(data.booked_at);

 // Booking ID & Secure QR Code Block
 const bookingIdText = document.getElementById("ticketBookingIdText");
 const qrImg = document.getElementById("ticketQrCodeImg");
 const qrToken = data.qr_token || "";

 if (bookingIdText) bookingIdText.textContent = `BOOKING ID: ${bookingIdDisplay}`;
 if (qrImg) {
 if (qrToken) {
 qrImg.alt = "Unique entry QR code";
 qrImg.src = `https://api.qrserver.com/v1/create-qr-code/?size=220x220&data=${encodeURIComponent(qrToken)}`;
 } else {
 qrImg.removeAttribute("src");
 qrImg.alt = "QR ticket not issued yet. Admin will generate it after payment verification.";
 }
 }

 // Bill & Pricing Summary
 const qty = max(1, data.quantity || 1);
 const totalPrice = Number(data.total_price || 0);
 const unitPrice = Math.round(totalPrice / qty);
 const gstAmount = Number(data.gst_amount || Math.round(totalPrice * 0.18));

 const unitPriceEl = document.getElementById("billUnitPrice");
 const qtyEl = document.getElementById("billQty");
 const subtotalEl = document.getElementById("billSubtotal");
 const gstEl = document.getElementById("billGst");
 const totalEl = document.getElementById("billTotal");
 const paymentIdEl = document.getElementById("billPaymentId");
 const paymentModeEl = document.getElementById("billPaymentMode");
 const savingsBadge = document.querySelector(".mticket-savings-badge");
 if (savingsBadge) savingsBadge.remove();

 if (unitPriceEl) unitPriceEl.textContent = formatRupees(unitPrice);
 if (qtyEl) qtyEl.textContent = `x${qty}`;
 if (subtotalEl) subtotalEl.textContent = formatRupees(totalPrice - gstAmount, 2);
 if (gstEl) gstEl.textContent = formatRupees(gstAmount, 2);
 if (totalEl) totalEl.textContent = formatRupees(totalPrice);
 if (paymentIdEl) paymentIdEl.textContent = data.payment_id || `PAY-JOD-${shortId}`;
 if (paymentModeEl) paymentModeEl.textContent = data.payment_mode || "UPI / Credit Card";

 // Receiver Details
 const recName = document.getElementById("receiverName");
 const recEmail = document.getElementById("receiverEmail");
 const recPhone = document.getElementById("receiverPhone");

 const attendeeName = data.attendee_name || data.receiver_name || data.user_name || "";
 if (recName) recName.textContent = attendeeName || "—";
 const shownEmail = data.attendee_email || data.receiver_email || data.receiver_email_masked || "—";
 const shownPhone = (data.attendee_phone || (data.receiver_phone && data.receiver_phone !== "N/A" ? data.receiver_phone : "") || data.receiver_phone_masked || "—");
 if (recEmail) recEmail.textContent = shownEmail;
 if (recPhone) recPhone.textContent = shownPhone;
 const attendeeNameEl = document.getElementById("ticketAttendeeName");
 const attendeePhoneEl = document.getElementById("ticketAttendeePhone");
 const attendeeEmailEl = document.getElementById("ticketAttendeeEmail");
 const attendeePhone = shownPhone;
 const attendeeEmail = shownEmail;
 const displayName = attendeeName || "—";
 if (attendeeNameEl) attendeeNameEl.textContent = displayName;
 if (attendeePhoneEl) attendeePhoneEl.textContent = attendeePhone;
 if (attendeeEmailEl) attendeeEmailEl.textContent = attendeeEmail;

 renderAgendaBack(data);
 window.requestAnimationFrame(function () {
 syncFlipHeight();
 syncDesignedFlipHeight();
 });
	}

	function escapeHtml(str) {
 if (window.JodAgenda && typeof window.JodAgenda.escapeHtml === "function") {
 return window.JodAgenda.escapeHtml(str);
 }
 return String(str || "")
 .replace(/&/g, "&amp;")
 .replace(/</g, "&lt;")
 .replace(/>/g, "&gt;")
 .replace(/"/g, "&quot;");
	}

	function renderAgendaBack(data) {
 const title = data.event_title || "Event Agenda";
 const venue = data.event_venue || "";
 const startLabel = formatEventWhen(data, "start");
 const endLabel = data.event_end_display || (data.event_end_date ? formatEventWhen(data, "end") : "");
 const titleEl = document.getElementById("ticketAgendaTitle");
 const metaEl = document.getElementById("ticketAgendaMeta");
 if (titleEl) titleEl.textContent = title;
 if (metaEl) metaEl.textContent = [startLabel, venue].filter(Boolean).join(" · ");
 if (window.JodAgenda && typeof window.JodAgenda.renderRoadmap === "function") {
 window.JodAgenda.renderRoadmap(document.getElementById("ticketAgendaRoadmap"), data.agenda, {
 eventTitle: title,
 startLabel,
 endLabel,
 venue
 });
 }
	}

	function syncFlipHeight() {
 const front = document.getElementById("printableTicketArea");
 const inner = document.getElementById("ticketFlipInner");
 const back = document.getElementById("ticketAgendaCard");
 const defaultBack = document.getElementById("ticketDefaultFaceBack");
 if (!front || !inner) return;
 const height = Math.max(front.offsetHeight || 0, 560);
 inner.style.minHeight = `${height}px`;
 if (defaultBack) defaultBack.style.minHeight = `${height}px`;
 if (back && back.parentElement === defaultBack) back.style.minHeight = `${height}px`;
	}

	function syncDesignedFlipHeight() {
		const host = document.getElementById("ticketDesignedHost");
		const live = host && host.querySelector("#ticketLiveCard");
		const inner = document.getElementById("ticketDesignedFlipInner");
		const back = document.getElementById("ticketDesignedFaceBack");
		const agenda = document.getElementById("ticketAgendaCard");
		if (!live || !inner) return;
		const height = Math.max(Math.round(live.getBoundingClientRect().height) || 0, 420);
		inner.style.minHeight = height + "px";
		if (back) back.style.minHeight = height + "px";
		if (agenda && agenda.parentElement === back) agenda.style.minHeight = height + "px";
	}

	function bindTicketFlip() {
 const scene = document.getElementById("ticketFlipScene");
 const inner = document.getElementById("ticketFlipInner");
 const hint = document.getElementById("ticketFlipHint");
 if (!scene || !inner || scene.dataset.flipBound === "1") return;
 scene.dataset.flipBound = "1";
 scene.addEventListener("click", (event) => {
 if (event.target.closest("a, button, input, textarea, select, label")) return;
 inner.classList.toggle("is-flipped");
 const flipped = inner.classList.contains("is-flipped");
 if (hint) hint.textContent = flipped ? "Tap ticket to view front" : "Tap ticket to view agenda";
 });
	}

	function bindDesignedTicketFlip() {
		const scene = document.getElementById("ticketDesignedFlipScene");
		const inner = document.getElementById("ticketDesignedFlipInner");
		const hint = document.getElementById("ticketDesignedFlipHint");
		if (!scene || !inner || scene.dataset.flipBound === "1") return;
		scene.dataset.flipBound = "1";
		scene.addEventListener("click", (event) => {
			if (event.target.closest("a, button, input, textarea, select, label")) return;
			inner.classList.toggle("is-flipped");
			const flipped = inner.classList.contains("is-flipped");
			if (hint) hint.textContent = flipped ? "Tap ticket to view front" : "Tap ticket to view agenda";
			if (flipped) window.requestAnimationFrame(syncDesignedFlipHeight);
		});
	}

	function max(a, b) { return a > b ? a : b; }

	function buildPrintAgendaHtml(bookingData) {
 const eventTitle = (bookingData && bookingData.event_title) || "Event Agenda";
 const venue = (bookingData && bookingData.event_venue) || "";
 const startLabel = formatEventWhen(bookingData, "start");
 const endLabel = (bookingData && (bookingData.event_end_display || bookingData.event_end_date))
 ? formatEventWhen(bookingData, "end")
 : "";
 const meta = { eventTitle, startLabel, endLabel, venue };
 if (window.JodAgenda && typeof window.JodAgenda.printDocumentHtml === "function") {
 return window.JodAgenda.printDocumentHtml(bookingData && bookingData.agenda, meta);
 }
 return `<section class="ticket-print-agenda-page" style="max-width:640px;margin:24px auto 0;page-break-before:always;break-before:page;color:#111827;font-family:Grift,sans-serif;">
 <p style="margin:0 0 6px;font-size:12px;font-weight:800;letter-spacing:.16em;text-transform:uppercase;color:#ff7508;">Event roadmap</p>
 <h1 style="margin:0 0 6px;font-size:26px;">${escapeHtml(eventTitle)}</h1>
 <p style="margin:0 0 12px;color:#6b7280;">${escapeHtml([startLabel, venue].filter(Boolean).join(" · "))}</p>
 <p>Agenda details will be shared at the venue.</p>
 </section>`;
	}

	function printTicketCardOnly(bookingData, options) {
 const includeAgenda = Boolean(options && options.includeAgenda);
 const mode = (options && options.mode) === "invoice" ? "invoice" : "ticket";
 const source = document.getElementById("printableTicketArea");
 if (!source) {
 window.print();
 return;
 }

 const collapsibleContent = document.getElementById("collapsibleTicketDetails");
 if (collapsibleContent) collapsibleContent.classList.remove("collapsed");

 const shortId = ((bookingData && bookingData.booking_id) || "ticket").substring(0, 8).toUpperCase();
 const eventTitle = (bookingData && bookingData.event_title) || "JOD Ticket";
 const printTitle = mode === "invoice"
 ? `JOD-Invoice-${shortId}`
 : (includeAgenda ? `JOD-Ticket-Agenda-${shortId}` : `JOD-Ticket-${shortId}`);
 const agendaHtml = includeAgenda ? buildPrintAgendaHtml(bookingData) : "";

 const iframe = document.createElement("iframe");
 iframe.setAttribute("aria-hidden", "true");
 iframe.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;";
 document.body.appendChild(iframe);

 const doc = iframe.contentDocument || iframe.contentWindow.document;
 const clone = source.cloneNode(true);
 clone.querySelectorAll(".mticket-toggle-btn, .mticket-support-row, .mticket-notch, .mticket-savings-badge, .mticket-cancelled-label, .mticket-policy-bar").forEach((n) => n.remove());
 if (mode === "invoice") {
 clone.querySelectorAll(".mticket-qr-block").forEach((n) => n.remove());
 }
 const collapsed = clone.querySelector(".mticket-collapsible-content");
 if (collapsed) collapsed.classList.remove("collapsed");

 doc.open();
 const fontsHref = new URL("css/fonts.css?v=1", window.location.href).href;
 doc.write(`<!DOCTYPE html>
<html>
<head>
	<meta charset="UTF-8" />
	<title>${printTitle}</title>
	<link rel="stylesheet" href="${fontsHref}" />
	<style>
 @page { size: A4 portrait; margin: 12mm; }
 html, body {
 margin: 0;
 padding: 0;
 background: #ffffff !important;
 color: #111827;
 font-family: Grift, sans-serif;
 }
 body { display: block; padding: 8px; }
 .print-ticket-page {
 display: flex;
 justify-content: center;
 ${includeAgenda ? "page-break-after: always; break-after: page;" : ""}
 }
 #printableTicketArea, .mticket-card {
 width: 100%;
 max-width: 480px;
 margin: 0 auto;
 background: #ffffff;
 color: #0f172a;
 border: 1px solid #d1d5db;
 border-radius: 16px;
 overflow: visible;
 height: auto !important;
 min-height: 0 !important;
 box-shadow: none !important;
 }
 .mticket-header-section, .mticket-seating-block, .mticket-qr-block,
 .mticket-price-summary { padding: 1rem 1.1rem; }
 .mticket-poster img, #ticketEventImg { width: 88px; height: 110px; object-fit: cover; border-radius: 8px; }
 .mticket-header-section { display: flex; gap: 0.85rem; align-items: flex-start; }
 .mticket-event-details h1, #ticketEventTitle { font-size: 1.15rem; margin: 0 0 0.35rem; }
 .mticket-qr-frame img, #ticketQrCodeImg { width: 180px; height: 180px; }
 .mticket-qr-block { text-align: center; }
 .mticket-seating-block { text-align: center; margin: 0 0 0.6rem; }
 .mticket-seats { font-size: 0.9rem; color: #4b5563; }
 .mticket-stub-divider { border-top: 1px dashed #cbd5e1; margin: 0.25rem 0; }
 .mticket-item-row, .mticket-total-row {
 display: grid;
 grid-template-columns: minmax(0, 1fr) max-content;
 column-gap: 1rem;
 align-items: baseline;
 width: 100%;
 padding: 0.35rem 0;
 }
 .mticket-total-price, .mticket-item-row > span:last-child {
 text-align: right;
 white-space: nowrap;
 font-variant-numeric: tabular-nums;
 }
 .mticket-savings-badge,
 .mticket-cancelled-label { display: none !important; }
 .mticket-collapsible-content.collapsed { max-height: none !important; opacity: 1 !important; overflow: visible !important; }
 .ticket-print-agenda-page, .ticket-print-agenda-page * {
 visibility: visible !important;
 }
	</style>
</head>
<body>
	<div class="print-ticket-page"></div>
</body>
</html>`);
 doc.close();

 const ticketPage = doc.querySelector(".print-ticket-page");
 if (ticketPage) ticketPage.appendChild(clone);
 if (agendaHtml) {
 const wrap = doc.createElement("div");
 wrap.innerHTML = agendaHtml.trim();
 if (wrap.firstElementChild) doc.body.appendChild(wrap.firstElementChild);
 }
 const prevTitle = document.title;
 document.title = `${eventTitle} — ${printTitle}`;

 const images = Array.from(doc.images || []);
 const waitForImages = Promise.all(images.map((img) => {
 if (img.complete) return Promise.resolve();
 return new Promise((resolve) => {
 img.onload = resolve;
 img.onerror = resolve;
 setTimeout(resolve, 1200);
 });
 }));

 waitForImages.then(() => {
 setTimeout(() => {
 iframe.contentWindow.focus();
 iframe.contentWindow.print();
 document.title = prevTitle;
 setTimeout(() => {
 if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
 }, 800);
 }, 150);
 });
	}

 async function downloadTicketPdfForToken(bookingData, token, kind, options) {
 const apiBase = getApiBase();
 const id = (options && options.bookingId) || (bookingData && bookingData.booking_id) || getQueryParam("id") || getQueryParam("booking_id");
 const qsParts = [];
 if (kind === "invoice") qsParts.push("kind=invoice");
 if (token) qsParts.push(`token=${encodeURIComponent(token)}`);
 const qs = qsParts.length ? `?${qsParts.join("&")}` : "";
 const url = token
 ? `${apiBase}/api/tickets/public/${encodeURIComponent(token)}/pdf${kind === "invoice" ? "?kind=invoice" : ""}`
 : `${apiBase}/api/bookings/${encodeURIComponent(id)}/pdf${qs}`;
 const res = token
 ? await fetch(url, { cache: "no-store", credentials: "include" })
 : await authFetch(url, { allowGuest: true });
 if (!res.ok) throw new Error("pdf");
 const blob = await res.blob();
 if (!blob || blob.size < 8) throw new Error("empty");
 let filename = pdfFilenameForTicket(bookingData, kind, options);
 const disposition = res.headers.get("Content-Disposition") || "";
 const match = disposition.match(/filename=\"?([^\";]+)\"?/i);
 if (match && match[1]) filename = match[1];
 const href = URL.createObjectURL(blob);
 const a = document.createElement("a");
 a.href = href;
 a.download = filename;
 document.body.appendChild(a);
 a.click();
 a.remove();
 setTimeout(() => URL.revokeObjectURL(href), 2000);
	}

	async function downloadOfficialTicketPdf(bookingData, options) {
 const kind = (options && options.kind) === "invoice" ? "invoice" : "ticket";
 const token = (bookingData && bookingData.qr_token) || getQueryParam("token") || getQueryParam("qr");
 const id = (bookingData && bookingData.booking_id) || getQueryParam("id") || getQueryParam("booking_id");
 const tickets = Array.isArray(bookingData && bookingData.tickets) ? bookingData.tickets.filter((t) => t && t.qr_token) : [];
 const btn = options && options.downloadAll
 ? document.getElementById("btnDownloadAllTickets")
 : document.getElementById("btnDownloadTicket");
 const previousLabel = btn ? btn.textContent : "";
 if (btn) {
 btn.disabled = true;
 btn.textContent = "Downloading\u2026";
 }
 try {
 if (kind === "ticket" && !token && !id && !tickets.length) throw new Error("missing");
 if (kind === "ticket" && options && options.downloadAll) {
 const list = tickets.length ? tickets : (token ? [{ qr_token: token, booking_id: id }] : []);
 if (!list.length) throw new Error("missing");
 for (let i = 0; i < list.length; i += 1) {
 const item = list[i];
 await downloadTicketPdfForToken(bookingData, item.qr_token, kind, {
 bookingId: item.booking_id || id,
 ticketType: item.ticket_type || "",
 attendeeName: item.attendee_name || "",
 });
 if (i < list.length - 1) {
 await new Promise((resolve) => window.setTimeout(resolve, 350));
 }
 }
 return;
 }
 await downloadTicketPdfForToken(bookingData, token, kind, {
 bookingId: id,
 ticketType: bookingData && bookingData.ticket_type,
 attendeeName: bookingData && bookingData.attendee_name,
 });
 } catch (_) {
 printTicketCardOnly(bookingData, { includeAgenda: false, mode: kind });
 } finally {
 if (btn) {
 btn.disabled = false;
 btn.textContent = previousLabel || (options && options.downloadAll ? "Download All Tickets" : "Download Ticket");
 }
 }
	}

	let activeBookingData = null;
	let ticketReloadFn = null;

	async function switchActiveTicket(bookingData, ticket) {
 if (!ticket || !ticket.qr_token) return;
 const bookingId = ticket.booking_id || bookingData.booking_id || getQueryParam("id") || getQueryParam("booking_id");
 if (typeof ticketReloadFn === "function") {
 const fresh = await ticketReloadFn(bookingId, ticket.qr_token);
 if (fresh && !fresh._error) {
 activeBookingData = fresh;
 renderTicketDOM(fresh);
 renderTicketMultiNav(fresh, (t) => switchActiveTicket(fresh, t));
 return;
 }
 }
 const next = Object.assign({}, bookingData, {
 qr_token: ticket.qr_token,
 guest_label: ticket.guest_label || null,
 ticket_index: ticket.ticket_index,
 ticket_status: ticket.ticket_status,
 used_at: ticket.used_at,
 quantity: 1,
 });
 activeBookingData = next;
 renderTicketDOM(next);
 renderTicketMultiNav(next, (t) => switchActiveTicket(next, t));
 if (bookingId) {
 const params = new URLSearchParams(window.location.search);
 params.set("id", bookingId);
 params.set("token", ticket.qr_token);
 window.history.replaceState({}, "", `${window.location.pathname}?${params.toString()}`);
 }
	}

	function bindActions(bookingData, reloadFn) {
 activeBookingData = bookingData;
 ticketReloadFn = reloadFn;
 const btnDownloadTicket = document.getElementById("btnDownloadTicket");
 const btnDownloadAllTickets = document.getElementById("btnDownloadAllTickets");
 const btnToggleDetails = document.getElementById("btnToggleDetails");
 const collapsibleContent = document.getElementById("collapsibleTicketDetails");
 const toggleText = document.getElementById("toggleDetailsText");
 const tickets = Array.isArray(bookingData.tickets) ? bookingData.tickets : [];
 if (btnDownloadAllTickets) btnDownloadAllTickets.hidden = tickets.length <= 1;

 if (btnToggleDetails && btnToggleDetails.dataset.bound !== "1") {
 btnToggleDetails.dataset.bound = "1";
 let isCollapsed = false;
 btnToggleDetails.addEventListener("click", () => {
 isCollapsed = !isCollapsed;
 if (collapsibleContent) {
 if (isCollapsed) {
 collapsibleContent.classList.add("collapsed");
 if (toggleText) toggleText.textContent = "Tap to show details ▼";
 } else {
 collapsibleContent.classList.remove("collapsed");
 if (toggleText) toggleText.textContent = "Tap to hide details ▲";
 }
 window.requestAnimationFrame(syncFlipHeight);
 }
 });
 }

 if (btnDownloadTicket && btnDownloadTicket.dataset.bound !== "1") {
 btnDownloadTicket.dataset.bound = "1";
 btnDownloadTicket.addEventListener("click", () => {
 downloadOfficialTicketPdf(activeBookingData, { kind: "ticket" });
 });
 }
 if (btnDownloadAllTickets && btnDownloadAllTickets.dataset.bound !== "1") {
 btnDownloadAllTickets.dataset.bound = "1";
 btnDownloadAllTickets.addEventListener("click", () => {
 downloadOfficialTicketPdf(activeBookingData, { kind: "ticket", downloadAll: true });
 });
 }

 renderTicketMultiNav(bookingData, (ticket) => {
 switchActiveTicket(bookingData, ticket);
 });
	}

	document.addEventListener("DOMContentLoaded", async () => {
 const bookingId = getQueryParam("id") || getQueryParam("booking_id");
 if (bookingId && window.JodInbox) {
 window.JodInbox.markRead(`booking-confirmed-${bookingId}`);
 window.JodInbox.markRead(`booking-cancelled-${bookingId}`);
 window.JodInbox.markRead(`remind-${bookingId}`);
 }
	async function reloadBookingData(bookingId, qrToken) {
 return loadBookingData(bookingId, qrToken);
	}

	const bookingData = await loadBookingData(bookingId);
	if (!bookingData || bookingData._error) {
 showTicketUnavailable(bookingData && bookingData._error);
 return;
 }
 setDownloadActionsVisible(true);
 renderTicketDOM(bookingData);
 bindActions(bookingData, reloadBookingData);
 bindTicketFlip();
 window.requestAnimationFrame(syncFlipHeight);

 if (bookingId && String(bookingData.ticket_status || "").toUpperCase() !== "USED") {
 const pollCheckin = window.setInterval(async () => {
 const latest = await loadBookingData(bookingId);
 if (!latest || latest._error) return;
 if (String(latest.ticket_status || "").toUpperCase() === "USED") {
 renderTicketDOM(latest);
 if (window.JodInbox && typeof window.JodInbox.refresh === "function") {
 window.JodInbox.refresh({ toastNew: true });
 } else {
 window.dispatchEvent(new Event("jod:inbox-refresh"));
 }
 window.clearInterval(pollCheckin);
 }
 }, 8000);
 }
	});

})();
