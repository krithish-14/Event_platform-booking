(function () {
	"use strict";

	let CATEGORIES = [
		{ id: "rotarian", label: "Rotarian", club_mode: "dropdown" },
		{ id: "ann", label: "ANN", club_mode: "none" },
		{ id: "annette", label: "Annette", club_mode: "text" },
		{ id: "rotaractor", label: "Rotaractor", club_mode: "text" },
		{ id: "guest", label: "Guest", club_mode: "none" }
	];
	let FOOD_OPTIONS = [
		{ id: "veg", label: "Vegetarian" },
		{ id: "nonveg", label: "Non-vegetarian" }
	];
	let ADDONS = [
		{
			id: "youth",
			label: "Youth conference — 6th March 2027 (8:30 AM to 5:30 PM)",
			price: 1999,
			ticket_type: "youth"
		},
		{
			id: "pre",
			label: "Pre-conference — 6th March 2027 (6:00 PM to 10:00 PM)",
			price: 1499,
			ticket_type: "pre"
		}
	];
	let CLUB_MEMBERS = {};
	let CLUB_OPTIONS = ["Others"];
	let CONFERENCE_PRICE = 4999;
	let YOUTH_PRICE = 1999;
	let PRE_PRICE = 1499;
	let YOUTH_LABEL = "Youth conference — 6th March 2027 (8:30 AM to 5:30 PM)";
	let PRE_LABEL = "Pre-conference — 6th March 2027 (6:00 PM to 10:00 PM)";
	const GST_UNITS = {
		conference: { base: 4237, gst: 762, total: 4999 },
		youth: { base: 1695, gst: 304, total: 1999 },
		pre: { base: 1271, gst: 228, total: 1499 }
	};
	const BILL_STORAGE_KEY = "jod_action360_pending_bill";
	const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i;
	const PHONE_RE = /^[6-9]\d{9}$/;
	const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

	const clubSelect = document.getElementById("clubSelect");
	const nameSelect = document.getElementById("nameSelect");
	const clubOtherWrap = document.getElementById("clubOtherWrap");
	const clubOtherInput = document.getElementById("clubOtherInput");
	const nameSelectWrap = document.getElementById("nameSelectWrap");
	const nameTextWrap = document.getElementById("nameTextWrap");
	const nameTextInput = document.getElementById("nameTextInput");
	const clubTextInput = document.getElementById("clubTextInput");
	const buyBtn = document.getElementById("registerBuy");
	const submitBtn = document.getElementById("registerSubmit");
	const submitMobileBtn = document.getElementById("registerSubmitMobile");
	const payNowBtn = document.getElementById("registerPayNow");
	const back1 = document.getElementById("registerBack1");
	const back2 = document.getElementById("registerBack2");
	const backMobile = document.getElementById("registerBackMobile");
	const addTicketBtn = document.getElementById("addTicketBtn");
	const extraTickets = document.getElementById("extraTickets");
	const extraModal = document.getElementById("extraTicketModal");
	const extraModalSave = document.getElementById("extraModalSave");
	const extraModalTitle = document.getElementById("extraModalTitle");
	const extraClubSelect = document.getElementById("extraClubSelect");
	const extraNameSelect = document.getElementById("extraNameSelect");
	const extraClubOther = document.getElementById("extraClubOther");
	const extraClubText = document.getElementById("extraClubText");
	const extraNameText = document.getElementById("extraNameText");
	const extraPhone = document.getElementById("extraPhone");
	const extraEmail = document.getElementById("extraEmail");
	const steps = Array.from(document.querySelectorAll("#registerSteps li"));
	const conferenceTicket = document.getElementById("conferenceTicket");
	const billError = document.getElementById("billError");
	const mobilePayBar = document.getElementById("mobilePayBar");

	let extraSeq = 0;
	let extraAttendees = [];
	let editingExtraId = null;
	let pendingBill = null;
	let savingExtra = false;

	function money(n) {
		return "₹" + Math.round(n).toLocaleString("en-IN");
	}

	function money2(n) {
		return (
			"₹" +
			Number(n).toLocaleString("en-IN", {
				minimumFractionDigits: 2,
				maximumFractionDigits: 2
			})
		);
	}

	function feeBreakdown(ticketSubtotal) {
		const tickets = Math.round(Number(ticketSubtotal) || 0);
		return {
			tickets,
			platform: 0,
			gst: 0,
			beforeGst: tickets,
			total: tickets
		};
	}

	function itemPayable(base) {
		const tickets = Math.round(Number(base) || 0);
		return { base: tickets, total: tickets };
	}

	function gstApi() {
		return window.JodAction360Landing || {};
	}

	function gstSplit(kind, inclusiveTotal) {
		if (typeof gstApi().gstSplit === "function") return gstApi().gstSplit(kind, inclusiveTotal);
		const unit = GST_UNITS[kind] || GST_UNITS.conference;
		const total = Math.round(Number(inclusiveTotal) || 0);
		if (total <= 0) return { base: 0, gst: 0, total: 0, qty: 0 };
		const qty = Math.max(1, Math.round(total / unit.total));
		return { base: unit.base * qty, gst: unit.gst * qty, total: unit.total * qty, qty };
	}

	function gstSplitText(kind, inclusiveTotal) {
		if (typeof gstApi().gstSplitText === "function") return gstApi().gstSplitText(kind, inclusiveTotal);
		const split = gstSplit(kind, inclusiveTotal);
		return money(split.base) + " + GST 18% (" + money(split.gst) + ")";
	}

	function gstPriceHtml(kind, inclusiveTotal) {
		if (typeof gstApi().gstPriceHtml === "function") return gstApi().gstPriceHtml(kind, inclusiveTotal);
		return (
			'<span class="price-gst-split">' +
			escapeHtml(gstSplitText(kind, inclusiveTotal)) +
			"</span>" +
			'<span class="price-gst-total">Total price: ' +
			escapeHtml(money(gstSplit(kind, inclusiveTotal).total)) +
			"</span>"
		);
	}

	function gstCart(totals) {
		const conference = gstSplit("conference", totals.conference);
		let base = conference.base;
		let gst = conference.gst;
		let total = conference.total;
		if (totals.addonTotals) {
			ADDONS.forEach(function (addon) {
				const row = totals.addonTotals[addon.id];
				if (!row || !(row.amount > 0)) return;
				const split = gstSplit(addonGstKind(addon), row.amount);
				base += split.base;
				gst += split.gst;
				total += split.total;
			});
		} else {
			const youth = gstSplit("youth", totals.youth);
			const pre = gstSplit("pre", totals.pre);
			base += youth.base + pre.base;
			gst += youth.gst + pre.gst;
			total += youth.total + pre.total;
		}
		return { base: base, gst: gst, total: total };
	}

	function setElText(id, value) {
		const el = document.getElementById(id);
		if (el) el.textContent = value;
	}

	function paintGstTotals(ids, totals) {
		const cart = gstCart(totals);
		if (ids.base) setElText(ids.base, money2(cart.base));
		if (ids.gst) setElText(ids.gst, money2(cart.gst));
		if (ids.total) setElText(ids.total, money2(cart.total));
		if (ids.pay) setElText(ids.pay, money2(cart.total));
	}

	function apiBase() {
		const fromConfig =
			(window.JodConfig && window.JodConfig.getApiOrigin && window.JodConfig.getApiOrigin()) ||
			(window.JodHealth && window.JodHealth.getApiBaseUrl && window.JodHealth.getApiBaseUrl()) ||
			(window.JodAuth && window.JodAuth.API_BASE) ||
			window.JOD_API_BASE_OVERRIDE ||
			"";
		const host = (window.location && window.location.hostname) || "";
		const localHost = host === "localhost" || host === "127.0.0.1";
		const fallback = localHost ? "http://127.0.0.1:8001" : "https://api.jodevents.com";
		return String(fromConfig || fallback).replace(/\/$/, "");
	}

	function useSameOriginPayProxy() {
		const host = ((window.location && window.location.hostname) || "").toLowerCase();
		if (!host || host === "localhost" || host === "127.0.0.1") return false;
		return (
			host === "jodevents.com" ||
			host.endsWith(".jodevents.com") ||
			host.endsWith(".jodevents-frontend.pages.dev") ||
			host === "jodevents-frontend.pages.dev"
		);
	}

	function createOrderUrl() {
		return useSameOriginPayProxy()
			? "/a360-pay/create-order"
			: apiBase() + "/api/landing/action-360/create-order";
	}

	function verifyPaymentUrl() {
		return useSameOriginPayProxy()
			? "/a360-pay/verify-payment"
			: apiBase() + "/api/landing/action-360/verify-payment";
	}

	async function postJson(url, body, options) {
		const opts = Object.assign(
			{
				method: "POST",
				credentials: "omit",
				headers: { "Content-Type": "application/json", Accept: "application/json" },
				body: JSON.stringify(body || {})
			},
			options || {}
		);
		let lastError = null;
		for (let attempt = 0; attempt < 2; attempt++) {
			try {
				const res = await fetch(url, opts);
				const data = await res.json().catch(() => ({}));
				return { res, data };
			} catch (err) {
				lastError = err;
				if (attempt === 0) await new Promise((resolve) => setTimeout(resolve, 400));
			}
		}
		throw lastError || new Error("Could not reach the payment server.");
	}

	function escapeHtml(value) {
		return String(value == null ? "" : value)
			.replace(/&/g, "&amp;")
			.replace(/"/g, "&quot;")
			.replace(/</g, "&lt;");
	}

	function loadDistrictRoster() {
		const roster = window.JodAction360DistrictRoster;
		if (!roster || !Array.isArray(roster.clubs) || !roster.clubs.length) return;
		const members = roster.members && typeof roster.members === "object" ? roster.members : {};
		const map = {};
		roster.clubs.forEach(function (club) {
			const key = String(club || "").trim();
			if (!key) return;
			map[key] = Array.isArray(members[key]) ? members[key].slice() : [];
		});
		if (!Object.keys(map).length) return;
		CLUB_MEMBERS = map;
		CLUB_OPTIONS = Object.keys(map).concat(["Others"]);
	}

	function currentCategory(scope) {
		const name = scope === "extra" ? "extraCategory" : "primaryCategory";
		const el = document.querySelector('input[name="' + name + '"]:checked');
		return el ? el.value : "";
	}

	function categoryMeta(cat) {
		const label = String(cat || "");
		return (
			CATEGORIES.find(function (row) {
				return row.label === label || row.id === label;
			}) || null
		);
	}

	function categoryLabels() {
		return CATEGORIES.map(function (row) {
			return row.label;
		});
	}

	function clubModeFor(cat) {
		const meta = categoryMeta(cat);
		if (meta && meta.club_mode) return meta.club_mode;
		if (cat === "Rotarian") return "dropdown";
		if (cat === "Annette" || cat === "Rotaractor") return "text";
		return "none";
	}

	function needsClub(cat) {
		const mode = clubModeFor(cat);
		return mode === "dropdown" || mode === "text";
	}

	function usesClubDropdown(cat) {
		return clubModeFor(cat) === "dropdown";
	}

	function addonInterestName(scope, addonId) {
		return (scope === "extra" ? "extraAddon_" : "interestAddon_") + addonId;
	}

	function addonGstKind(addon) {
		const tid = String((addon && (addon.ticket_type || addon.id)) || "");
		if (tid === "youth" || tid === "pre") return tid;
		return "conference";
	}

	function isRotarianOthers() {
		return usesClubDropdown(currentCategory()) && clubSelect && clubSelect.value === "Others";
	}

	function getClubName() {
		const cat = currentCategory();
		if (!needsClub(cat)) return "";
		if (usesClubDropdown(cat)) {
			if (isRotarianOthers()) return (clubOtherInput && clubOtherInput.value.trim()) || "";
		return (clubSelect && clubSelect.value) || "";
		}
		return (clubTextInput && clubTextInput.value.trim()) || "";
	}

	function getPersonName() {
		const cat = currentCategory();
		if (usesClubDropdown(cat) && clubSelect && clubSelect.value && clubSelect.value !== "Others") {
		return (nameSelect && nameSelect.value) || "";
		}
		return (nameTextInput && nameTextInput.value.trim()) || "";
	}

	function conferenceUnitPrice() {
		const fromDom = conferenceTicket && Number(conferenceTicket.dataset.price);
		return Number.isFinite(fromDom) && fromDom > 0 ? fromDom : CONFERENCE_PRICE;
	}

	function attendeeCount() {
		return 1 + extraAttendees.length;
	}

	function addonSelected(name) {
		const el = document.querySelector('input[name="' + name + '"]:checked');
		return el ? el.value === "yes" : false;
	}

	function addonAnswered(name) {
		return Boolean(document.querySelector('input[name="' + name + '"]:checked'));
	}

	function addonPrice(addonKey) {
		const field = document.querySelector(
			'.attendee-block[data-primary="true"] [data-addon="' + addonKey + '"], [data-show="addons"] [data-addon="' + addonKey + '"]'
		);
		if (field) {
			const fromDom = Number(field.dataset.price || 0);
			if (Number.isFinite(fromDom) && fromDom > 0) return fromDom;
		}
		const fromConfig = ADDONS.find(function (row) {
			return row.id === addonKey || row.ticket_type === addonKey;
		});
		if (fromConfig) return Number(fromConfig.price) || 0;
		if (addonKey === "youth") return YOUTH_PRICE;
		if (addonKey === "pre") return PRE_PRICE;
		return 0;
	}

	function primaryAddonSelected(addonId) {
		return addonSelected(addonInterestName("primary", addonId));
	}

	function primaryAddonAnswered(addonId) {
		return addonAnswered(addonInterestName("primary", addonId));
	}

	function extraAddonYesCount(addonId) {
		return extraAttendees.filter(function (row) {
			if (row.addons && typeof row.addons === "object" && addonId in row.addons) {
				return Boolean(row.addons[addonId]);
			}
			return Boolean(row[addonId]);
		}).length;
	}

	function collectPrimaryAddonFlags() {
		const flags = {};
		ADDONS.forEach(function (addon) {
			flags[addon.id] = primaryAddonSelected(addon.id);
		});
		return flags;
	}

	function buildTotals(qty) {
		const conference = conferenceUnitPrice() * qty;
		const addonTotals = {};
		let addonSum = 0;
		ADDONS.forEach(function (addon) {
			const count = (primaryAddonSelected(addon.id) ? 1 : 0) + extraAddonYesCount(addon.id);
			const amount = count * addonPrice(addon.id);
			addonTotals[addon.id] = { count: count, amount: amount, label: addon.label, ticket_type: addon.ticket_type };
			addonSum += amount;
		});
		const youthCount = (addonTotals.youth && addonTotals.youth.count) || 0;
		const preCount = (addonTotals.pre && addonTotals.pre.count) || 0;
		const youth = (addonTotals.youth && addonTotals.youth.amount) || 0;
		const pre = (addonTotals.pre && addonTotals.pre.amount) || 0;
		const subtotal = conference + addonSum;
		const fees = feeBreakdown(subtotal);
		return { conference, youth, pre, youthCount, preCount, addonTotals, qty, ...fees };
	}

	function paintStep1() {
		const fees = feeBreakdown(conferenceUnitPrice());
		const split = gstSplit("conference", fees.total);
		const priceLabel = document.getElementById("conferencePriceLabel");
		if (priceLabel) priceLabel.innerHTML = gstPriceHtml("conference", fees.total);
		setElText("sumBase2", money(split.base));
		setElText("sumGst2", money(split.gst));
		setElText("sumTotal2", money(split.total));
		return fees;
	}

	function summaryLineHtml(label, kind, inclusive) {
		const payable = itemPayable(inclusive);
		return `
			<div class="summary-line">
				<div class="summary-line-main">
					<span>${escapeHtml(label)}</span>
					<strong>${money2(payable.total)}</strong>
				</div>
				<p class="summary-line-note">${escapeHtml(gstSplitText(kind, inclusive))}</p>
			</div>
		`;
	}

	function paintSummaryLines(containerId, totals) {
		const lines = document.getElementById(containerId);
		if (!lines) return;
		const confLabel = totals.qty > 1 ? "Main Conference — 7th March 2027 × " + totals.qty : "Main Conference — 7th March 2027";
		let html = summaryLineHtml(confLabel, "conference", totals.conference);
		if (totals.addonTotals) {
			ADDONS.forEach(function (addon) {
				const row = totals.addonTotals[addon.id];
				if (!row || !(row.amount > 0)) return;
				const label = (row.count || 1) > 1 ? addon.label + " × " + row.count : addon.label;
				html += summaryLineHtml(label, addonGstKind(addon), row.amount);
			});
		} else {
			if (totals.youth > 0) {
				const youthLabel = (totals.youthCount || 1) > 1 ? YOUTH_LABEL + " × " + totals.youthCount : YOUTH_LABEL;
				html += summaryLineHtml(youthLabel, "youth", totals.youth);
			}
			if (totals.pre > 0) {
				const preLabel = (totals.preCount || 1) > 1 ? PRE_LABEL + " × " + totals.preCount : PRE_LABEL;
				html += summaryLineHtml(preLabel, "pre", totals.pre);
			}
		}
		lines.innerHTML = html;
	}

	function setContinueEnabled(ok) {
		if (submitBtn) submitBtn.disabled = !ok;
		if (submitMobileBtn) submitMobileBtn.disabled = !ok;
	}

	function syncBillingRequired() {
		const gstinEl = document.getElementById("primaryGstin");
		const companyEl = document.getElementById("primaryCompany");
		const gstin = sanitizeGstin((gstinEl && gstinEl.value) || "");
		const company = ((companyEl && companyEl.value) || "").trim();
		const gstinRequired = Boolean(company);
		const companyRequired = Boolean(gstin);

		const gstinLabel = document.getElementById("primaryGstinLabel");
		const companyLabel = document.getElementById("primaryCompanyLabel");
		if (gstinLabel) gstinLabel.innerHTML = gstinRequired ? "GSTIN <em>*</em>" : "GSTIN";
		if (companyLabel) companyLabel.innerHTML = companyRequired ? "Company name <em>*</em>" : "Company name";

		const gstinHint = document.getElementById("primaryGstinHint");
		const companyHint = document.getElementById("primaryCompanyHint");
		if (gstinHint) {
			gstinHint.textContent = gstinRequired
				? "Required when company name is entered. Must be exactly 15 characters."
				: "Optional. Must be exactly 15 characters if entered.";
		}
		if (companyHint) {
			companyHint.textContent = companyRequired
				? "Required when GSTIN is entered."
				: "Optional unless GSTIN is entered.";
		}
		if (companyEl) {
			companyEl.placeholder = companyRequired ? "Enter company name" : "Optional";
			companyEl.setAttribute("aria-required", companyRequired ? "true" : "false");
		}
		if (gstinEl) {
			gstinEl.setAttribute("aria-required", gstinRequired ? "true" : "false");
		}
	}

	function updateStep2Summary() {
		const totals = buildTotals(attendeeCount());
		paintSummaryLines("summaryLines", totals);
		paintGstTotals(
			{ base: "sumBaseLine", gst: "sumGstLine", total: "sumTotalLine", pay: "sumTotal3" },
			totals
		);
		setElText("mobilePayTotal", money2(totals.total));
		syncBillingRequired();
		setContinueEnabled(validatePrimary(false) && extrasValid());
		return totals;
	}

	function setError(key, message) {
		const el = document.querySelector('[data-error-for="' + key + '"]');
		if (!el) return;
		if (message) {
			el.hidden = false;
			el.textContent = message;
		} else {
			el.hidden = true;
			el.textContent = "";
		}
	}

	function clearErrors(scope) {
		const root = scope === "extra" ? extraModal : document.getElementById("registerStep2");
		if (!root) return;
		root.querySelectorAll(".field-error").forEach(function (el) {
			el.hidden = true;
			el.textContent = "";
		});
	}

	function validatePrimary(show) {
		clearErrors("primary");
		const cat = currentCategory();
		let ok = true;
		function fail(key, msg) {
			ok = false;
			if (show) setError(key, msg);
		}
		if (!cat || categoryLabels().indexOf(cat) < 0) fail("primaryCategory", "Select your category.");
		if (needsClub(cat) && !getClubName()) {
			if (usesClubDropdown(cat) && isRotarianOthers()) fail("clubOtherInput", "Enter your district and club name.");
			else if (usesClubDropdown(cat)) fail("clubSelect", "Select your club.");
			else fail("clubTextInput", "Enter club name.");
		}
		if (!getPersonName()) {
			if (usesClubDropdown(cat) && clubSelect && clubSelect.value && clubSelect.value !== "Others") {
				fail("nameSelect", "Select the attendee name.");
			} else fail("nameTextInput", "Enter the attendee name.");
		}
		const phone = ((document.getElementById("primaryPhone") || {}).value || "").trim();
		const email = ((document.getElementById("primaryEmail") || {}).value || "").trim();
		if (!PHONE_RE.test(phone)) fail("primaryPhone", "Enter a valid 10-digit mobile number.");
		if (!EMAIL_RE.test(email)) fail("primaryEmail", "Enter a valid email address.");
		if (FOOD_OPTIONS.length && !document.querySelector('input[name="primaryFood"]:checked')) {
			fail("primaryFood", "Select a food preference.");
		}
		if (ADDONS.length && ADDONS.some(function (addon) { return !primaryAddonAnswered(addon.id); })) {
			fail("primaryAddons", "Answer every conference participation question.");
		}
		const gstin = sanitizeGstin(((document.getElementById("primaryGstin") || {}).value || ""));
		const company = ((document.getElementById("primaryCompany") || {}).value || "").trim();
		if (gstin || company) {
			if (!gstin) fail("primaryGstin", "Enter GSTIN when company name is provided.");
			else if (gstin.length !== 15) fail("primaryGstin", "GSTIN must be exactly 15 characters.");
			else if (!GSTIN_RE.test(gstin)) fail("primaryGstin", "Enter a valid 15-character GSTIN.");
			if (!company) fail("primaryCompany", "Enter company name when GSTIN is provided.");
		}
		return ok;
	}

	function sanitizeGstin(value) {
		return String(value || "")
			.toUpperCase()
			.replace(/[^0-9A-Z]/g, "")
			.slice(0, 15);
	}

	function extrasValid() {
		return extraAttendees.every(function (row) {
			if (!row.category || !row.name || !row.food) return false;
			if (row.phone && !PHONE_RE.test(row.phone)) return false;
			if (row.email && !EMAIL_RE.test(row.email)) return false;
			if (needsClub(row.category) && !row.club) return false;
			if (!row.addons || typeof row.addons !== "object") return false;
			return ADDONS.every(function (addon) {
				return row.addons[addon.id] === true || row.addons[addon.id] === false;
			});
		});
	}

	function collectExtras() {
		return extraAttendees.map(function (row, index) {
			const addons = row.addons || {};
			return {
				index: index + 1,
				name: row.name,
				club: row.club || "",
				position: row.category,
				food: row.food,
				phone: row.phone || "",
				email: row.email || "",
				youth: Boolean(addons.youth != null ? addons.youth : row.youth),
				pre: Boolean(addons.pre != null ? addons.pre : row.pre),
				addons: addons
			};
		});
	}

	function collectRegistration() {
		const totals = buildTotals(attendeeCount());
		const phone = ((document.getElementById("primaryPhone") || {}).value || "").trim();
		const email = ((document.getElementById("primaryEmail") || {}).value || "").trim();
		const food = (document.querySelector('input[name="primaryFood"]:checked') || {}).value || "";
		const gstin = sanitizeGstin(((document.getElementById("primaryGstin") || {}).value || ""));
		const company = ((document.getElementById("primaryCompany") || {}).value || "").trim();
		const addonFlags = collectPrimaryAddonFlags();
		return {
			eventTitle:
				((document.querySelector(".register-flow-brand") || {}).textContent || "").trim() ||
				((document.querySelector(".reg-ticket-title") || {}).textContent || "").trim() ||
				(isAction360Checkout() ? "Action 360 Conference" : "Event registration"),
			ticket:
				((document.querySelector(".reg-ticket-title") || {}).textContent || "").trim() ||
				"Main Conference",
			name: getPersonName(),
			club: getClubName(),
			phone,
			email,
			position: currentCategory(),
			food,
			gstin,
			company,
			youth: Boolean(addonFlags.youth),
			pre: Boolean(addonFlags.pre),
			addons: addonFlags,
			extras: collectExtras(),
			qty: totals.qty,
			amount: totals.total,
			beforeGst: totals.beforeGst,
			gst: totals.gst,
			conferenceBase: totals.conference,
			youthBase: totals.youth,
			preBase: totals.pre,
			youthCount: totals.youthCount,
			preCount: totals.preCount,
			addonTotals: totals.addonTotals || {},
			createdAt: Date.now()
		};
	}

	function paintBill() {
		if (!pendingBill) return;
		const detail = document.getElementById("billDetailRows");
		if (detail) {
			const rows = [
				["Primary attendee", pendingBill.name],
				["Category", pendingBill.position],
				["Club", pendingBill.club || "—"],
				["Phone", pendingBill.phone],
				["Email", pendingBill.email],
				["Food preference", pendingBill.food]
			];
			ADDONS.forEach(function (addon) {
				const flags = pendingBill.addons || {};
				const on = flags[addon.id] != null ? flags[addon.id] : pendingBill[addon.ticket_type];
				rows.push([addon.label, on ? "Yes" : "No"]);
			});
			if (pendingBill.gstin) rows.push(["GSTIN", pendingBill.gstin]);
			if (pendingBill.company) rows.push(["Company", pendingBill.company]);
			rows.push(["Total tickets", String(pendingBill.qty)]);
			(pendingBill.extras || []).forEach(function (extra) {
				const addonBits = ADDONS.map(function (addon) {
					const flags = extra.addons || {};
					const on = flags[addon.id] != null ? flags[addon.id] : extra[addon.ticket_type];
					return addon.label + ": " + (on ? "Yes" : "No");
				});
				rows.push([
					"Additional ticket " + String(extra.index).padStart(2, "0"),
					[extra.name, extra.position, extra.club || "", extra.phone, extra.email, extra.food]
						.concat(addonBits)
						.filter(Boolean)
						.join(" · ")
				]);
			});
			detail.innerHTML = rows
				.map(function (pair) {
					return '<div class="bill-row"><span>' + escapeHtml(pair[0]) + "</span><strong>" + escapeHtml(pair[1] || "—") + "</strong></div>";
				})
				.join("");
		}
		const billTotals = {
			qty: pendingBill.qty,
			conference: pendingBill.conferenceBase,
			youth: pendingBill.youthBase,
			pre: pendingBill.preBase,
			youthCount: pendingBill.youthCount,
			preCount: pendingBill.preCount,
			addonTotals: pendingBill.addonTotals || {}
		};
		paintSummaryLines("billSummaryLines", billTotals);
		paintGstTotals(
			{ base: "billBaseLine", gst: "billGstLine", total: "billTotalLine", pay: "billToPay" },
			billTotals
		);
		const setText = function (id, value) {
			const el = document.getElementById(id);
			if (el) el.textContent = value;
		};
		setText("billTotalLine", money2(pendingBill.amount));
		setText("billToPay", money2(pendingBill.amount));
		if (billError) {
			billError.hidden = true;
			billError.textContent = "";
		}
	}

	function showBillError(message) {
		if (!billError) {
			alert(message);
			return;
		}
		billError.hidden = false;
		billError.textContent = message;
	}

	function thankYouHref() {
		if (window.JodUrls && typeof window.JodUrls.prettyHref === "function") {
			return window.JodUrls.prettyHref("thank-you.html");
		}
		return "thank-you.html";
	}

	async function buyerAlreadySignedIn() {
		try {
			if (window.JodAuth && typeof window.JodAuth.ensureSession === "function") {
				const user = await window.JodAuth.ensureSession();
				return Boolean(user && (user.email || user.customer_id || user.id));
			}
			const res = await fetch(apiBase() + "/api/auth/me", {
				credentials: "include",
				cache: "no-store",
				headers: { Accept: "application/json" }
			});
			return res.ok;
		} catch (_) {
			return false;
		}
	}

	function rememberGuestSession(verified) {
		if (!verified || !verified.user) return;
		if (window.JodAuth && typeof window.JodAuth.persistAuthSession === "function") {
			window.JodAuth.persistAuthSession(null, verified.user);
		}
	}

	function storeTicketReady(response, verified) {
		const first =
			(verified &&
				Array.isArray(verified.tickets) &&
				verified.tickets.find(function (row) {
					return row && (row.ticket_url || row.qr_token);
				})) ||
			{};
		try {
			sessionStorage.setItem(
				"jod_ticket_ready",
				JSON.stringify({
					success: true,
					razorpay_payment_id: response && response.razorpay_payment_id,
					razorpay_order_id: response && response.razorpay_order_id,
					message:
						(verified && verified.message) ||
						"Payment received. Tickets are being prepared for this guest.",
					registration: pendingBill,
					tickets: verified && verified.tickets,
					ticket_url: (verified && verified.ticket_url) || first.ticket_url || "",
					qr_image_url: (verified && verified.qr_image_url) || first.qr_image_url || "",
					qr_token: (verified && verified.qr_token) || first.qr_token || "",
					email_sent: Boolean(verified && verified.email_sent) || Boolean(first.email_sent),
					whatsapp_sent: Boolean(verified && verified.whatsapp_sent) || Boolean(first.whatsapp_sent),
					orders_url: (verified && verified.orders_url) || ""
				})
			);
			sessionStorage.removeItem(BILL_STORAGE_KEY);
		} catch (_) {}
	}

	function guestCheckoutBody() {
		const addonFlags = pendingBill.addons || {
			youth: Boolean(pendingBill.youth),
			pre: Boolean(pendingBill.pre)
		};
		return {
			amount: Math.round(Number(pendingBill.amount) * 100),
			name: pendingBill.name || "",
			email: pendingBill.email || "",
			phone: pendingBill.phone || "",
			quantity: pendingBill.qty || 1,
			club: pendingBill.club || "",
			position: pendingBill.position || "",
			food: pendingBill.food || "",
			gstin: pendingBill.gstin || "",
			company: pendingBill.company || "",
			youth: Boolean(addonFlags.youth),
			pre: Boolean(addonFlags.pre),
			addons: addonFlags,
			extras: (pendingBill.extras || []).map(function (row) {
				const flags = (row && row.addons) || {
					youth: Boolean(row && row.youth),
					pre: Boolean(row && row.pre)
				};
				return {
					name: (row && row.name) || "",
					club: (row && row.club) || "",
					position: (row && row.position) || "",
					food: (row && row.food) || "",
					phone: (row && row.phone) || "",
					email: (row && row.email) || "",
					youth: Boolean(flags.youth),
					pre: Boolean(flags.pre),
					addons: flags
				};
			})
		};
	}

	function isAction360Checkout() {
		var slug = (window.JodAction360Landing && window.JodAction360Landing.slug) || "action-360";
		return slug === "action-360";
	}

	async function startRazorpayCheckout() {
		if (!isAction360Checkout()) {
			showBillError("This website is separate from Action 360. Checkout stays on the Action 360 register page.");
			return;
		}
		if (!pendingBill || !(pendingBill.amount > 0)) {
			showBillError("Bill amount is missing. Go back and complete registration again.");
			return;
		}
		if (!pendingBill.email || !pendingBill.phone) {
			showBillError("Enter the primary email and 10-digit mobile number before paying.");
			return;
		}
		if (typeof window.Razorpay !== "function") {
			showBillError("Razorpay checkout failed to load. Check your network and refresh.");
			return;
		}
		const amountPaise = Math.round(Number(pendingBill.amount) * 100);
		if (amountPaise < 100) {
			showBillError("Amount must be at least ₹1.");
			return;
		}
		if (payNowBtn) {
			payNowBtn.disabled = true;
			payNowBtn.textContent = "Opening Razorpay…";
		}
		if (billError) {
			billError.hidden = true;
			billError.textContent = "";
		}
		try {
			const created = await postJson(createOrderUrl(), guestCheckoutBody());
			const createRes = created.res;
			const order = created.data || {};
			if (!createRes.ok) {
				const detail = (typeof order.detail === "string" && order.detail) || "Could not create Razorpay order.";
				throw new Error(detail);
			}
			if (!order.order_id || !order.key_id) {
				throw new Error("Invalid order response from server.");
			}
			const options = {
				key: order.key_id,
				amount: order.amount,
				currency: order.currency || "INR",
				name: "JOD Events",
				description: "Action 360 Conference",
				order_id: order.order_id,
				prefill: {
					name: pendingBill.name || "",
					email: pendingBill.email || "",
					contact: pendingBill.phone || ""
				},
				theme: { color: "#15245c" },
				modal: {
					ondismiss: function () {
						if (payNowBtn) {
							payNowBtn.disabled = false;
							payNowBtn.textContent = "Pay now";
						}
						showBillError("Payment cancelled. You can tap Pay now to try again.");
					}
				},
				handler: async function (response) {
					try {
						if (payNowBtn) payNowBtn.textContent = "Verifying…";
						const signedIn = await buyerAlreadySignedIn();
						const verifiedWrap = await postJson(
							verifyPaymentUrl(),
							Object.assign(guestCheckoutBody(), {
								razorpay_order_id: response.razorpay_order_id,
								razorpay_payment_id: response.razorpay_payment_id,
								razorpay_signature: response.razorpay_signature,
								amount: pendingBill.amount
							}),
							{ credentials: signedIn ? "omit" : "include" }
						);
						const verified = verifiedWrap.data || {};
						if (!signedIn) rememberGuestSession(verified);
						storeTicketReady(response, verified);
						window.location.replace(thankYouHref());
					} catch (err) {
						storeTicketReady(response, {
							message: (err && err.message) || "Payment received. Confirming your ticket."
						});
						window.location.replace(thankYouHref());
					}
				}
			};
			const rzp = new window.Razorpay(options);
			rzp.on("payment.failed", function (failResponse) {
				const desc =
					failResponse && failResponse.error && (failResponse.error.description || failResponse.error.reason);
				showBillError(desc || "Payment failed. Please try again.");
				if (payNowBtn) {
					payNowBtn.disabled = false;
					payNowBtn.textContent = "Pay now";
				}
			});
			rzp.open();
		} catch (err) {
			const raw = String((err && err.message) || "");
			const networkFail = /failed to fetch|networkerror|load failed|network request failed/i.test(raw);
			showBillError(
				networkFail
					? "Could not reach the payment server. Check your connection and try Pay now again."
					: raw || "Could not start payment. Please try again."
			);
			if (payNowBtn) {
				payNowBtn.disabled = false;
				payNowBtn.textContent = "Pay now";
			}
		}
	}

	function populateNames(club, selectEl) {
		const sel = selectEl || nameSelect;
		if (!sel) return;
		sel.innerHTML = "";
		const placeholder = document.createElement("option");
		placeholder.value = "";
		placeholder.disabled = true;
		placeholder.selected = true;
		if (!club || club === "Others") {
			placeholder.textContent = "Select club first";
			sel.appendChild(placeholder);
			sel.disabled = true;
			return;
		}
		placeholder.textContent = "Select name";
		sel.appendChild(placeholder);
		(CLUB_MEMBERS[club] || []).forEach(function (name) {
			const opt = document.createElement("option");
			opt.value = name;
			opt.textContent = name;
			sel.appendChild(opt);
		});
		sel.disabled = false;
	}

	function clubOptionsHtml(selected) {
		return (
			'<option value="" disabled ' +
			(selected ? "" : "selected") +
			">Select club</option>" +
			CLUB_OPTIONS.map(function (c) {
				return (
					'<option value="' +
					escapeHtml(c) +
					'"' +
					(c === selected ? " selected" : "") +
					">" +
					escapeHtml(c) +
					"</option>"
				);
			}).join("")
		);
	}

	function showGroup(selector, on) {
		document.querySelectorAll(selector).forEach(function (el) {
			el.hidden = !on;
			el.classList.toggle("is-hidden", !on);
		});
	}

	function syncCategoryFields() {
		const cat = currentCategory();
		const hasCat = Boolean(cat);
		const mode = clubModeFor(cat);
		const dropdown = mode === "dropdown";
		const textClub = mode === "text";
		showGroup('[data-show="personal"], [data-show="food"], [data-show="addons"], [data-show="billing"]', hasCat);
		showGroup('[data-show="club-select"]', dropdown);
		showGroup('[data-show="club-text"]', textClub);
		const others = dropdown && clubSelect && clubSelect.value === "Others";
		const listed = dropdown && clubSelect && clubSelect.value && clubSelect.value !== "Others";
		if (clubOtherWrap) clubOtherWrap.classList.toggle("is-hidden", !others);
		if (nameSelectWrap) {
			nameSelectWrap.classList.toggle("is-hidden", !listed);
			nameSelectWrap.hidden = !listed;
		}
		if (nameTextWrap) {
			const showNameText = hasCat && !listed;
			nameTextWrap.classList.toggle("is-hidden", !showNameText);
			nameTextWrap.hidden = !showNameText;
		}
		if (listed) {
			populateNames(clubSelect.value);
		} else if (nameSelect) {
			nameSelect.disabled = true;
		}
		updateStep2Summary();
	}

	function setStep(step) {
		steps.forEach(function (li) {
			const n = Number(li.dataset.step);
			li.classList.toggle("is-active", n === step);
			li.classList.toggle("is-done", n < step);
		});
		[1, 2, 3].forEach(function (n) {
			const view = document.getElementById("registerStep" + n);
			if (!view) return;
			const on = n === step;
			view.hidden = !on;
			view.classList.toggle("is-active", on);
		});
		if (mobilePayBar) mobilePayBar.hidden = step !== 2;
		document.body.classList.toggle("has-mobile-paybar", step === 2);
		const homeLink = document.querySelector(".register-home-link");
		if (homeLink) homeLink.classList.toggle("is-hidden", step > 1);
		window.scrollTo({ top: 0, behavior: "smooth" });
		if (step === 2) updateStep2Summary();
	}

	function extraCategory() {
		return currentCategory("extra");
	}

	function setExtraShown(key, on) {
		if (!extraModal) return;
		extraModal.querySelectorAll('[data-extra-show="' + key + '"]').forEach(function (el) {
			el.classList.toggle("is-hidden", !on);
			el.hidden = !on;
		});
	}

	function syncExtraModalFields() {
		const cat = extraCategory();
		const hasCat = Boolean(cat);
		const mode = clubModeFor(cat);
		const dropdown = mode === "dropdown";
		const textClub = mode === "text";
		setExtraShown("contact", hasCat);
		setExtraShown("food", hasCat && FOOD_OPTIONS.length > 0);
		setExtraShown("addons", hasCat && ADDONS.length > 0);
		setExtraShown("club-select", dropdown);
		setExtraShown("club-text", textClub);
		const others = dropdown && extraClubSelect && extraClubSelect.value === "Others";
		const listed = dropdown && extraClubSelect && extraClubSelect.value && extraClubSelect.value !== "Others";
		setExtraShown("club-other", others);
		setExtraShown("name-select", listed);
		setExtraShown("name-text", hasCat && !listed);
		if (listed) populateNames(extraClubSelect.value, extraNameSelect);
		else if (extraNameSelect) extraNameSelect.disabled = true;
	}

	function resetExtraModal() {
		clearErrors("extra");
		editingExtraId = null;
		if (extraModalTitle) extraModalTitle.textContent = "Additional ticket";
		if (extraModalSave) extraModalSave.textContent = "Add ticket";
		document.querySelectorAll('input[name="extraCategory"]').forEach(function (el) {
			el.checked = false;
		});
		document.querySelectorAll('input[name="extraFood"]').forEach(function (el) {
			el.checked = false;
		});
		ADDONS.forEach(function (addon) {
			document.querySelectorAll('input[name="' + addonInterestName("extra", addon.id) + '"]').forEach(function (el) {
				el.checked = false;
			});
		});
		["extraClubOther", "extraClubText", "extraNameText", "extraPhone", "extraEmail"].forEach(function (id) {
			const el = document.getElementById(id);
			if (el) el.value = "";
		});
		if (extraClubSelect) extraClubSelect.innerHTML = clubOptionsHtml("");
		if (extraNameSelect) populateNames("", extraNameSelect);
		syncExtraModalFields();
	}

	function fillExtraModal(row) {
		resetExtraModal();
		editingExtraId = row.id;
		if (extraModalTitle) extraModalTitle.textContent = "Edit additional ticket";
		if (extraModalSave) extraModalSave.textContent = "Save changes";
		const catEl = document.querySelector('input[name="extraCategory"][value="' + String(row.category || "").replace(/"/g, "") + '"]');
		if (catEl) catEl.checked = true;
		syncExtraModalFields();
		if (usesClubDropdown(row.category)) {
			if (CLUB_OPTIONS.indexOf(row.club) >= 0 && extraClubSelect) {
				extraClubSelect.value = row.club;
			} else if (extraClubSelect) {
				extraClubSelect.value = "Others";
				if (extraClubOther) extraClubOther.value = row.club || "";
			}
			syncExtraModalFields();
			if (extraClubSelect && extraClubSelect.value !== "Others") {
				populateNames(extraClubSelect.value, extraNameSelect);
				if (extraNameSelect) extraNameSelect.value = row.name || "";
			} else if (extraNameText) extraNameText.value = row.name || "";
		} else {
			if (extraClubText) extraClubText.value = row.club || "";
			if (extraNameText) extraNameText.value = row.name || "";
		}
		if (extraPhone) extraPhone.value = row.phone || "";
		if (extraEmail) extraEmail.value = row.email || "";
		const foodEl = document.querySelector(
			'input[name="extraFood"][value="' + String(row.food || "").replace(/"/g, "") + '"]'
		);
		if (foodEl) foodEl.checked = true;
		const flags = row.addons || { youth: row.youth, pre: row.pre };
		ADDONS.forEach(function (addon) {
			const on = Boolean(flags[addon.id]);
			const el = document.querySelector(
				'input[name="' + addonInterestName("extra", addon.id) + '"][value="' + (on ? "yes" : "no") + '"]'
			);
			if (el) el.checked = true;
		});
	}

	function extraModalClub() {
		const cat = extraCategory();
		if (!needsClub(cat)) return "";
		if (usesClubDropdown(cat)) {
			if (extraClubSelect && extraClubSelect.value === "Others") return (extraClubOther && extraClubOther.value.trim()) || "";
			return (extraClubSelect && extraClubSelect.value) || "";
		}
		return (extraClubText && extraClubText.value.trim()) || "";
	}

	function extraModalName() {
		const cat = extraCategory();
		if (usesClubDropdown(cat) && extraClubSelect && extraClubSelect.value && extraClubSelect.value !== "Others") {
			return (extraNameSelect && extraNameSelect.value) || "";
		}
		return (extraNameText && extraNameText.value.trim()) || "";
	}

	function validateExtraModal() {
		clearErrors("extra");
		const cat = extraCategory();
		let ok = true;
		function fail(key, msg) {
			ok = false;
			setError(key, msg);
		}
		if (!cat || categoryLabels().indexOf(cat) < 0) fail("extraCategory", "Select your category.");
		if (needsClub(cat) && !extraModalClub()) {
			if (usesClubDropdown(cat) && extraClubSelect && extraClubSelect.value === "Others") fail("extraClubOther", "Enter club name.");
			else if (usesClubDropdown(cat)) fail("extraClubSelect", "Select club.");
			else fail("extraClubText", "Enter club name.");
		}
		if (!extraModalName()) {
			if (usesClubDropdown(cat) && extraClubSelect && extraClubSelect.value && extraClubSelect.value !== "Others") {
				fail("extraNameSelect", "Select name.");
			} else fail("extraNameText", "Enter name.");
		}
		const phone = (extraPhone && extraPhone.value.trim()) || "";
		const email = (extraEmail && extraEmail.value.trim()) || "";
		if (phone && !PHONE_RE.test(phone)) fail("extraPhone", "Enter a valid 10-digit mobile number.");
		if (email && !EMAIL_RE.test(email)) fail("extraEmail", "Enter a valid email address.");
		if (FOOD_OPTIONS.length && !document.querySelector('input[name="extraFood"]:checked')) {
			fail("extraFood", "Select a food preference.");
		}
		if (
			ADDONS.length &&
			ADDONS.some(function (addon) {
				return !document.querySelector('input[name="' + addonInterestName("extra", addon.id) + '"]:checked');
			})
		) {
			fail("extraAddons", "Answer every conference participation question.");
		}
		return ok;
	}

	function readExtraModal() {
		const addons = {};
		ADDONS.forEach(function (addon) {
			const el = document.querySelector('input[name="' + addonInterestName("extra", addon.id) + '"]:checked');
			addons[addon.id] = el ? el.value === "yes" : false;
		});
		return {
			category: extraCategory(),
			club: extraModalClub(),
			name: extraModalName(),
			phone: (extraPhone && extraPhone.value.trim()) || "",
			email: (extraEmail && extraEmail.value.trim()) || "",
			food: (document.querySelector('input[name="extraFood"]:checked') || {}).value || "",
			youth: Boolean(addons.youth),
			pre: Boolean(addons.pre),
			addons: addons
		};
	}

	function viewportHeight() {
		if (window.visualViewport && window.visualViewport.height) return window.visualViewport.height;
		return window.innerHeight || document.documentElement.clientHeight || 0;
	}

	function fitExtraModal() {
		if (!extraModal || extraModal.hidden) return;
		const sheet = extraModal.querySelector(".extra-modal-sheet");
		if (!sheet) return;
		const vv = window.visualViewport;
		const h = Math.max(280, Math.round(viewportHeight()));
		const top = vv ? Math.round(vv.offsetTop || 0) : 0;
		extraModal.style.top = top + "px";
		extraModal.style.left = "0px";
		extraModal.style.right = "0px";
		extraModal.style.bottom = "auto";
		extraModal.style.height = h + "px";
		extraModal.style.maxHeight = h + "px";
		sheet.style.maxHeight = h + "px";
	}

	function onViewportFit() {
		fitExtraModal();
	}

	function bindExtraModalViewport() {
		if (window.visualViewport) {
			window.visualViewport.addEventListener("resize", onViewportFit);
			window.visualViewport.addEventListener("scroll", onViewportFit);
		}
		window.addEventListener("resize", onViewportFit);
	}

	function unbindExtraModalViewport() {
		if (window.visualViewport) {
			window.visualViewport.removeEventListener("resize", onViewportFit);
			window.visualViewport.removeEventListener("scroll", onViewportFit);
		}
		window.removeEventListener("resize", onViewportFit);
	}

	function openExtraModal(row) {
		if (row) fillExtraModal(row);
		else resetExtraModal();
		if (extraModal) extraModal.hidden = false;
		document.body.classList.add("extra-modal-open");
		bindExtraModalViewport();
		fitExtraModal();
		window.requestAnimationFrame(fitExtraModal);
	}

	function closeExtraModal() {
		unbindExtraModalViewport();
		if (extraModal) extraModal.hidden = true;
		document.body.classList.remove("extra-modal-open");
		editingExtraId = null;
		savingExtra = false;
	}

	function renderExtraCards() {
		if (!extraTickets) return;
		if (!extraAttendees.length) {
			extraTickets.innerHTML = "";
			updateStep2Summary();
			return;
		}
		extraTickets.innerHTML = extraAttendees
			.map(function (row, index) {
				const num = String(index + 1).padStart(2, "0");
				return (
					'<article class="extra-card" data-extra-id="' +
					row.id +
					'">' +
					'<div class="extra-card-top">' +
					'<button type="button" class="extra-card-toggle" data-expand="' +
					row.id +
					'" aria-expanded="false">' +
					'<span class="extra-card-kicker">Additional ticket ' +
					num +
					"</span>" +
					'<strong class="extra-card-name">' +
					escapeHtml(row.name) +
					"</strong>" +
					'<span class="extra-card-meta">' +
					escapeHtml(row.category) +
					(row.club ? " · " + escapeHtml(row.club) : "") +
					"</span>" +
					'<span class="extra-card-arrow" aria-hidden="true"></span>' +
					"</button>" +
					'<div class="extra-card-tools">' +
					'<button type="button" class="extra-card-icon" data-edit="' +
					row.id +
					'" aria-label="Edit ticket">✎</button>' +
					'<button type="button" class="extra-card-icon is-danger" data-remove="' +
					row.id +
					'" aria-label="Delete ticket">✕</button>' +
					"</div></div>" +
					'<div class="extra-card-body">' +
					'<p><span>Phone</span><strong>' +
					escapeHtml(row.phone || "Shared with primary ticket holder") +
					"</strong></p>" +
					'<p><span>Email</span><strong>' +
					escapeHtml(row.email || "Shared with primary ticket holder") +
					"</strong></p>" +
					'<p><span>Food</span><strong>' +
					escapeHtml(row.food) +
					"</strong></p>" +
					"<p><span>Pre-conference</span><strong>" +
					(row.pre ? "Yes" : "No") +
					"</strong></p>" +
					"<p><span>Youth conference</span><strong>" +
					(row.youth ? "Yes" : "No") +
					"</strong></p>" +
					"</div></article>"
				);
			})
			.join("");
		updateStep2Summary();
	}

	function goToPayment() {
		if (!validatePrimary(true) || !extrasValid()) {
			setContinueEnabled(false);
			return;
		}
		if (attendeeCount() !== 1 + extraAttendees.length) return;
		pendingBill = collectRegistration();
		try {
			sessionStorage.setItem(BILL_STORAGE_KEY, JSON.stringify(pendingBill));
		} catch (_) {}
		paintBill();
			setStep(3);
	}

	function categoryPillsHtml(scope) {
		const name = scope === "extra" ? "extraCategory" : "primaryCategory";
		return CATEGORIES.map(function (cat) {
			return (
				'<label class="category-pill"><input type="radio" name="' +
				name +
				'" value="' +
				escapeHtml(cat.label) +
				'" /><span>' +
				escapeHtml(cat.label) +
				"</span></label>"
			);
		}).join("");
	}

	function foodOptionsHtml(scope) {
		const name = scope === "extra" ? "extraFood" : "primaryFood";
		return FOOD_OPTIONS.map(function (food) {
			return (
				'<label class="choice-pill">' +
				'<input type="radio" name="' +
				name +
				'" value="' +
				escapeHtml(food.label) +
				'" />' +
				'<span class="choice-radio" aria-hidden="true"></span>' +
				'<span class="choice-label">' +
				escapeHtml(food.label) +
				"</span></label>"
			);
		}).join("");
	}

	function addonCardsHtml(scope) {
		return ADDONS.map(function (addon) {
			const name = addonInterestName(scope, addon.id);
			const kind = addonGstKind(addon);
			const legacyClass =
				scope === "extra"
					? addon.ticket_type === "youth"
						? " extra-youth-title"
						: addon.ticket_type === "pre"
							? " extra-pre-title"
							: ""
					: "";
			const legacyPriceClass =
				scope === "extra"
					? addon.ticket_type === "youth"
						? " extra-youth-price"
						: addon.ticket_type === "pre"
							? " extra-pre-price"
							: ""
					: "";
			return (
				'<div class="interest-card" data-addon="' +
				escapeHtml(addon.id) +
				'" data-ticket-type="' +
				escapeHtml(addon.ticket_type || addon.id) +
				'" data-price="' +
				escapeHtml(String(addon.price || 0)) +
				'">' +
				'<div class="interest-card-copy">' +
				'<p class="interest-card-title' +
				legacyClass +
				'">' +
				escapeHtml(addon.label) +
				" <em>*</em></p>" +
				'<p class="interest-card-price' +
				legacyPriceClass +
				'">' +
				gstPriceHtml(kind, addon.price) +
				"</p></div>" +
				'<div class="interest-toggle" role="group" aria-label="' +
				escapeHtml(addon.label) +
				'">' +
				'<label class="interest-toggle-opt"><input type="radio" name="' +
				escapeHtml(name) +
				'" value="yes" /><span>Yes</span></label>' +
				'<label class="interest-toggle-opt"><input type="radio" name="' +
				escapeHtml(name) +
				'" value="no" /><span>No</span></label>' +
				"</div></div>"
			);
		}).join("");
	}

	function rebuildFormFromConfig() {
		document.querySelectorAll(".category-pills").forEach(function (el) {
			const scope = el.closest("#extraTicketModal") ? "extra" : "primary";
			el.innerHTML = categoryPillsHtml(scope);
		});
		document.querySelectorAll(".register-choice-stack").forEach(function (fieldset) {
			const isExtra = Boolean(fieldset.closest("#extraTicketModal"));
			const hasFood = fieldset.querySelector('input[name="' + (isExtra ? "extraFood" : "primaryFood") + '"]') ||
				fieldset.getAttribute("data-food-options") === "1";
			if (!hasFood && !fieldset.querySelector(".choice-pill")) return;
			const legend = fieldset.querySelector("legend");
			const error = fieldset.querySelector(".field-error");
			fieldset.setAttribute("data-food-options", "1");
			fieldset.innerHTML =
				(legend ? legend.outerHTML : "<legend>What would you prefer? <em>*</em></legend>") +
				foodOptionsHtml(isExtra ? "extra" : "primary") +
				(error ? error.outerHTML : "");
		});
		document.querySelectorAll(".interest-cards").forEach(function (el) {
			const scope = el.closest("#extraTicketModal") ? "extra" : "primary";
			el.innerHTML = addonCardsHtml(scope);
		});
		syncCategoryFields();
		syncExtraModalFields();
	}

	function applyLanding(payload) {
		if (!window.JodAction360Landing || typeof window.JodAction360Landing.applyRegister !== "function") return;
		const applied = window.JodAction360Landing.applyRegister(payload);
		if (!applied) return;
		if (applied.conferencePrice != null && applied.conferencePrice !== "") {
			const nextPrice = Number(applied.conferencePrice);
			// Official Action 360 used price=1 as an unset placeholder → keep ₹4999.
			// Website-studio events (Youth, etc.) may legitimately price at ₹1.
			if (Number.isFinite(nextPrice) && nextPrice >= 0) {
				if (!isAction360Checkout() || nextPrice !== 1) {
					CONFERENCE_PRICE = nextPrice;
				}
			}
		}
		if (Array.isArray(applied.categories) && applied.categories.length) {
			CATEGORIES = applied.categories.slice();
		} else if (Array.isArray(applied.positions) && applied.positions.length) {
			CATEGORIES = applied.positions.map(function (label) {
				const text = String(label || "").trim();
				let mode = "text";
				if (/^rotarian$/i.test(text)) mode = "dropdown";
				else if (/^(ann|guest)$/i.test(text)) mode = "none";
				return { id: text, label: text, club_mode: mode };
			});
		}
		if (Array.isArray(applied.foodOptions) && applied.foodOptions.length) {
			FOOD_OPTIONS = applied.foodOptions.slice();
		}
		if (Array.isArray(applied.addons) && applied.addons.length) {
			ADDONS = applied.addons.slice();
		}
		ADDONS.forEach(function (addon) {
			if (addon.ticket_type === "youth") {
				YOUTH_PRICE = Number(addon.price) || YOUTH_PRICE;
				YOUTH_LABEL = addon.label || YOUTH_LABEL;
			} else if (addon.ticket_type === "pre") {
				PRE_PRICE = Number(addon.price) || PRE_PRICE;
				PRE_LABEL = addon.label || PRE_LABEL;
			}
		});
		if (applied.youthPrice) {
			const nextYouth = Number(applied.youthPrice);
			if (Number.isFinite(nextYouth) && nextYouth > 0 && nextYouth !== 3) YOUTH_PRICE = nextYouth;
		}
		if (applied.prePrice) {
			const nextPre = Number(applied.prePrice);
			if (Number.isFinite(nextPre) && nextPre > 0 && nextPre !== 2) PRE_PRICE = nextPre;
		}
		if (applied.youthLabel) YOUTH_LABEL = applied.youthLabel;
		if (applied.preLabel) PRE_LABEL = applied.preLabel;
		if (applied.clubs && typeof applied.clubs === "object" && Object.keys(applied.clubs).length) {
			CLUB_MEMBERS = applied.clubs;
			CLUB_OPTIONS = Object.keys(applied.clubs).concat(["Others"]);
		}
		rebuildFormFromConfig();
		if (clubSelect) clubSelect.innerHTML = clubOptionsHtml(clubSelect.value);
		if (extraClubSelect) extraClubSelect.innerHTML = clubOptionsHtml(extraClubSelect.value);
		paintStep1();
	}

	function startRegister() {
		loadDistrictRoster();
		if (clubSelect) clubSelect.innerHTML = clubOptionsHtml(clubSelect.value);
		if (extraClubSelect) extraClubSelect.innerHTML = clubOptionsHtml("");

		const step2 = document.getElementById("registerStep2");
		if (step2) {
			step2.addEventListener("change", function (event) {
				const target = event.target;
				if (!target || !target.name) return;
				if (target.name === "primaryCategory") {
					syncCategoryFields();
					return;
				}
				if (
					target.name === "primaryFood" ||
					String(target.name).indexOf("interestAddon_") === 0 ||
					target.name === "interestYouth" ||
					target.name === "interestPre"
				) {
					updateStep2Summary();
				}
			});
		}
		if (clubSelect) {
			clubSelect.addEventListener("change", function () {
				if (clubSelect.value !== "Others" && clubOtherInput) clubOtherInput.value = "";
				syncCategoryFields();
			});
		}
		["clubOtherInput", "clubTextInput", "nameTextInput", "primaryPhone", "primaryEmail", "primaryCompany"].forEach(
			function (id) {
				const el = document.getElementById(id);
		if (!el) return;
				el.addEventListener("input", updateStep2Summary);
				el.addEventListener("change", updateStep2Summary);
			}
		);
		const gstinInput = document.getElementById("primaryGstin");
		if (gstinInput) {
			gstinInput.addEventListener("input", function () {
				const next = sanitizeGstin(gstinInput.value);
				if (gstinInput.value !== next) gstinInput.value = next;
				updateStep2Summary();
			});
			gstinInput.addEventListener("change", function () {
				gstinInput.value = sanitizeGstin(gstinInput.value);
				updateStep2Summary();
			});
		}
		if (nameSelect) nameSelect.addEventListener("change", updateStep2Summary);

		if (buyBtn) {
			buyBtn.addEventListener("click", function () {
				setStep(2);
			});
		}
		if (back1) back1.addEventListener("click", function () { setStep(1); });
		if (backMobile) backMobile.addEventListener("click", function () { setStep(1); });
		if (back2) back2.addEventListener("click", function () { setStep(2); });
		if (submitBtn) submitBtn.addEventListener("click", goToPayment);
		if (submitMobileBtn) submitMobileBtn.addEventListener("click", goToPayment);
		if (payNowBtn) payNowBtn.addEventListener("click", startRazorpayCheckout);
		if (!isAction360Checkout() && payNowBtn && !isPreviewFrame()) {
			payNowBtn.disabled = true;
			payNowBtn.textContent = "Checkout not on this website";
		}

		if (addTicketBtn) {
			addTicketBtn.addEventListener("click", function () {
				openExtraModal(null);
			});
		}
		if (extraModal) {
			extraModal.addEventListener("click", function (event) {
				if (event.target.closest("[data-modal-dismiss]")) closeExtraModal();
			});
			extraModal.addEventListener("change", function (event) {
				const target = event.target;
				if (!target) return;
				if (target === extraClubSelect || (target.name && target.name === "extraCategory")) {
					syncExtraModalFields();
				}
			});
		}
		if (extraModalSave) {
			extraModalSave.addEventListener("click", function () {
				if (savingExtra) return;
				if (!validateExtraModal()) return;
				savingExtra = true;
				const data = readExtraModal();
				if (editingExtraId != null) {
					extraAttendees = extraAttendees.map(function (row) {
						return row.id === editingExtraId ? Object.assign({}, row, data) : row;
					});
				} else {
					extraSeq += 1;
					extraAttendees.push(Object.assign({ id: extraSeq }, data));
				}
				closeExtraModal();
				renderExtraCards();
			});
		}
		if (extraTickets) {
			extraTickets.addEventListener("click", function (event) {
				const expandBtn = event.target.closest("[data-expand]");
				if (expandBtn) {
					const card = expandBtn.closest(".extra-card");
					if (!card) return;
					const open = card.classList.toggle("is-open");
					expandBtn.setAttribute("aria-expanded", open ? "true" : "false");
					if (open) card.scrollIntoView({ block: "nearest", behavior: "smooth" });
					return;
				}
				const editBtn = event.target.closest("[data-edit]");
				if (editBtn) {
					const id = Number(editBtn.getAttribute("data-edit"));
					const row = extraAttendees.find(function (item) { return item.id === id; });
					if (row) openExtraModal(row);
					return;
				}
				const removeBtn = event.target.closest("[data-remove]");
				if (removeBtn) {
					const id = Number(removeBtn.getAttribute("data-remove"));
					const row = extraAttendees.find(function (item) { return item.id === id; });
					const label = row && row.name ? row.name : "this additional ticket";
					if (!window.confirm("Remove additional ticket for " + label + "?")) return;
					extraAttendees = extraAttendees.filter(function (item) { return item.id !== id; });
					renderExtraCards();
				}
			});
		}
		document.addEventListener("keydown", function (event) {
			if (event.key === "Escape" && extraModal && !extraModal.hidden) closeExtraModal();
		});

		syncCategoryFields();
		syncBillingRequired();
		paintStep1();
		setStep(1);

		if (window.location.hash === "#bill") {
			try {
				pendingBill = JSON.parse(sessionStorage.getItem(BILL_STORAGE_KEY) || "null");
			} catch (_) {
				pendingBill = null;
			}
			if (pendingBill && pendingBill.amount > 0) {
				paintBill();
				setStep(3);
			}
		}
	}

	function isPreviewFrame() {
		try {
			return new URLSearchParams(window.location.search).get("jodPreview") === "1";
		} catch (_) {
			return false;
		}
	}

	loadDistrictRoster();

	if (isPreviewFrame()) {
		document.documentElement.classList.add("a360-preview-frame");
		document.body.classList.add("a360-preview-frame");
		window.addEventListener("message", function (event) {
			if (event.origin !== window.location.origin) return;
			var data = event.data;
			if (!data || data.type !== "jod-a360-preview" || !data.content) return;
			try {
				applyLanding({ content: data.content });
				paintStep1();
			} catch (_) {}
		});
		if (window.parent && window.parent !== window) {
			window.parent.postMessage({ type: "jod-a360-preview-ready" }, window.location.origin);
		}
		startRegister();
		if (payNowBtn) {
			payNowBtn.disabled = true;
			payNowBtn.textContent = "Preview only";
		}
	} else {
		const landingReady =
			window.JodAction360Landing && typeof window.JodAction360Landing.fetchPublished === "function"
				? window.JodAction360Landing.fetchPublished()
				: Promise.resolve(null);
		landingReady.then(applyLanding).catch(function () {}).then(startRegister);
	}
})();
