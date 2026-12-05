(function () {
	"use strict";

	let CLUB_MEMBERS = {};
	let CLUB_OPTIONS = ["Others"];
	let POSITIONS = ["Rotarian", "ANN", "Annette", "Rotaractor", "Interactor"];
	let CONFERENCE_PRICE = 1;
	let YOUTH_PRICE = 1999;
	let PRE_PRICE = 1499;
	let YOUTH_LABEL = "Youth conference — 6th March 2027";
	let PRE_LABEL = "Pre conference — 6th March 2027";
	const BILL_STORAGE_KEY = "jod_action360_pending_bill";

	const clubSelect = document.getElementById("clubSelect");
	const nameSelect = document.getElementById("nameSelect");
	const clubOtherWrap = document.getElementById("clubOtherWrap");
	const clubOtherInput = document.getElementById("clubOtherInput");
	const nameSelectWrap = document.getElementById("nameSelectWrap");
	const nameTextWrap = document.getElementById("nameTextWrap");
	const nameTextInput = document.getElementById("nameTextInput");
	const toTicketsBtn = document.getElementById("registerToTickets");
	const buyBtn = document.getElementById("registerBuy");
	const submitBtn = document.getElementById("registerSubmit");
	const payNowBtn = document.getElementById("registerPayNow");
	const back1 = document.getElementById("registerBack1");
	const back2 = document.getElementById("registerBack2");
	const back3 = document.getElementById("registerBack3");
	const addTicketBtn = document.getElementById("addTicketBtn");
	const extraTickets = document.getElementById("extraTickets");
	const steps = Array.from(document.querySelectorAll("#registerSteps li"));
	const selectedLabel = document.getElementById("registerSelectedLabel");
	const selectedLabel3 = document.getElementById("registerSelectedLabel3");
	const conferenceTicket = document.getElementById("conferenceTicket");
	const billError = document.getElementById("billError");

	let extraCount = 0;
	let pendingBill = null;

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
		return {
			base: tickets,
			total: tickets
		};
	}

	function apiBase() {
		const fromConfig =
			(window.JodConfig && window.JodConfig.getApiOrigin && window.JodConfig.getApiOrigin()) ||
			(window.JodHealth && window.JodHealth.getApiBaseUrl && window.JodHealth.getApiBaseUrl()) ||
			(window.JodAuth && window.JodAuth.API_BASE) ||
			window.JOD_API_BASE_OVERRIDE ||
			"";
		const host = String((window.location && window.location.hostname) || "").toLowerCase();
		const localHost = host === "localhost" || host === "127.0.0.1";
		const fallback = localHost ? "http://127.0.0.1:8001" : "https://api.jodevents.com";
		return String(fromConfig || fallback).replace(/\/$/, "");
	}

	function checkoutOrigin() {
		const host = String((window.location && window.location.hostname) || "").toLowerCase();
		// Dedicated Pages Function routes (same-origin). Avoid www→apex 301 dropping POST.
		if (host === "jodevents.com" || host === "www.jodevents.com") {
			return "https://jodevents.com";
		}
		if (host === "jodevents-frontend.pages.dev" || host.endsWith(".jodevents-frontend.pages.dev")) {
			return String(window.location.origin || "").replace(/\/$/, "");
		}
		return apiBase();
	}

	function createOrderUrl() {
		const host = String((window.location && window.location.hostname) || "").toLowerCase();
		if (
			host === "jodevents.com" ||
			host === "www.jodevents.com" ||
			host === "jodevents-frontend.pages.dev" ||
			host.endsWith(".jodevents-frontend.pages.dev")
		) {
			return checkoutOrigin() + "/a360-pay/create-order";
		}
		return apiBase() + "/api/landing/action-360/create-order";
	}

	function verifyPaymentUrl() {
		const host = String((window.location && window.location.hostname) || "").toLowerCase();
		if (
			host === "jodevents.com" ||
			host === "www.jodevents.com" ||
			host === "jodevents-frontend.pages.dev" ||
			host.endsWith(".jodevents-frontend.pages.dev")
		) {
			return checkoutOrigin() + "/a360-pay/verify-payment";
		}
		return apiBase() + "/api/landing/action-360/verify-payment";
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

	function authFetch(url, options) {
		if (window.JodAuth && typeof window.JodAuth.fetchAuth === "function") {
			return window.JodAuth.fetchAuth(url, options || {});
		}
		return fetch(url, Object.assign({}, options || {}, { credentials: "include" }));
	}

	function escapeOption(value) {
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

	function isOthers() {
		return clubSelect && clubSelect.value === "Others";
	}

	function getClubName() {
		if (isOthers()) return (clubOtherInput && clubOtherInput.value.trim()) || "";
		return (clubSelect && clubSelect.value) || "";
	}

	function getPersonName() {
		if (isOthers()) return (nameTextInput && nameTextInput.value.trim()) || "";
		return (nameSelect && nameSelect.value) || "";
	}

	function conferenceUnitPrice() {
		const fromDom = conferenceTicket && Number(conferenceTicket.dataset.price);
		return Number.isFinite(fromDom) && fromDom > 0 ? fromDom : CONFERENCE_PRICE;
	}

	function attendeeCount() {
		return 1 + (extraTickets ? extraTickets.querySelectorAll(".attendee-block").length : 0);
	}

	function addonSelected(name) {
		const el = document.querySelector('input[name="' + name + '"]:checked');
		return el ? el.value === "yes" : false;
	}

	function addonAnswered(name) {
		return Boolean(document.querySelector('input[name="' + name + '"]:checked'));
	}

	function addonPrice(addonKey) {
		const field = document.querySelector('[data-addon="' + addonKey + '"]');
		if (field) {
			const fromDom = Number(field.dataset.price || 0);
			if (Number.isFinite(fromDom) && fromDom > 0) return fromDom;
		}
		return addonKey === "youth" ? YOUTH_PRICE : PRE_PRICE;
	}

	function extraAddonYesCount(kind) {
		if (!extraTickets) return 0;
		return Array.from(extraTickets.querySelectorAll('input[data-field="' + kind + '"]:checked')).filter(
			(el) => el.value === "yes"
		).length;
	}

	function extraAddonAnswered(block, kind) {
		return Boolean(block.querySelector('input[data-field="' + kind + '"]:checked'));
	}

	function buildTotals(qty) {
		const conference = conferenceUnitPrice() * qty;
		const youthCount = (addonSelected("interestYouth") ? 1 : 0) + extraAddonYesCount("youth");
		const preCount = (addonSelected("interestPre") ? 1 : 0) + extraAddonYesCount("pre");
		const youth = youthCount * addonPrice("youth");
		const pre = preCount * addonPrice("pre");
		const subtotal = conference + youth + pre;
		const fees = feeBreakdown(subtotal);
		return { conference, youth, pre, youthCount, preCount, qty, ...fees };
	}

	function paintStep2() {
		const fees = feeBreakdown(conferenceUnitPrice());
		const priceLabel = document.getElementById("conferencePriceLabel");
		const tot = document.getElementById("sumTotal2");
		if (priceLabel) priceLabel.textContent = money(fees.total);
		if (tot) tot.textContent = money(fees.total);
		return fees;
	}

	function summaryLineHtml(label, payable) {
		return `
			<div class="summary-line">
				<div class="summary-line-main">
					<span>${label}</span>
					<strong>${money2(payable.total)}</strong>
				</div>
			</div>
		`;
	}

	function paintSummaryLines(containerId, totals) {
		const lines = document.getElementById(containerId);
		if (!lines) return;
		const confLabel = totals.qty > 1 ? `Main Conference — 7th March 2027 × ${totals.qty}` : "Main Conference — 7th March 2027";
		let html = summaryLineHtml(confLabel, itemPayable(totals.conference));
		if (totals.youth > 0) {
			const youthLabel =
				(totals.youthCount || 1) > 1 ? YOUTH_LABEL + " × " + totals.youthCount : YOUTH_LABEL;
			html += summaryLineHtml(youthLabel, itemPayable(totals.youth));
		}
		if (totals.pre > 0) {
			const preLabel = (totals.preCount || 1) > 1 ? PRE_LABEL + " × " + totals.preCount : PRE_LABEL;
			html += summaryLineHtml(preLabel, itemPayable(totals.pre));
		}
		lines.innerHTML = html;
	}

	function updateStep3Summary() {
		const totals = buildTotals(attendeeCount());
		paintSummaryLines("summaryLines", totals);
		const setText = (id, value) => {
			const el = document.getElementById(id);
			if (el) el.textContent = value;
		};
		setText("sumTotalLine", money2(totals.total));
		setText("sumTotal3", money2(totals.total));
		if (submitBtn) submitBtn.disabled = !validateStep3();
		return totals;
	}

	function extraClubName(block) {
		const club = ((block.querySelector('[data-field="club"]') || {}).value || "").trim();
		const clubOther = ((block.querySelector('[data-field="clubOther"]') || {}).value || "").trim();
		return club === "Others" ? clubOther : club;
	}

	function extraPersonName(block) {
		return ((block.querySelector('[data-field="name"]') || {}).value || "").trim();
	}

	function collectExtras() {
		if (!extraTickets) return [];
		return Array.from(extraTickets.querySelectorAll(".attendee-block")).map((block, index) => {
			const youthEl = block.querySelector('input[data-field="youth"]:checked');
			const preEl = block.querySelector('input[data-field="pre"]:checked');
			return {
				index: index + 1,
				name: extraPersonName(block),
				club: extraClubName(block),
				position: (block.querySelector('[data-field="position"]') || {}).value || "",
				food: (block.querySelector('input[data-field="food"]:checked') || {}).value || "",
				youth: youthEl ? youthEl.value === "yes" : false,
				pre: preEl ? preEl.value === "yes" : false
			};
		});
	}

	function collectRegistration() {
		const totals = buildTotals(attendeeCount());
		const phone = ((document.getElementById("primaryPhone") || {}).value || "").trim();
		const email = ((document.getElementById("primaryEmail") || {}).value || "").trim();
		const position = (document.getElementById("primaryPosition") || {}).value || "";
		const food = (document.querySelector('input[name="primaryFood"]:checked') || {}).value || "";
		return {
			eventTitle: "Action 360 Conference",
			ticket: "Main Conference",
			name: getPersonName(),
			club: getClubName(),
			phone,
			email,
			position,
			food,
			youth: addonSelected("interestYouth"),
			pre: addonSelected("interestPre"),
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
			createdAt: Date.now()
		};
	}

	function paintBill() {
		if (!pendingBill) return;
		const detail = document.getElementById("billDetailRows");
		if (detail) {
			const rows = [
				["Name", pendingBill.name],
				["Club", pendingBill.club],
				["Phone", pendingBill.phone],
				["Email", pendingBill.email],
				["Position", pendingBill.position],
				["Food preference", pendingBill.food],
				["Attendees", String(pendingBill.qty)],
				["Youth conference — 6th March 2027", pendingBill.youth ? "Yes" : "No"],
				["Pre conference — 6th March 2027", pendingBill.pre ? "Yes" : "No"]
			];
			if (pendingBill.extras && pendingBill.extras.length) {
				pendingBill.extras.forEach((extra) => {
					rows.push([
						`Additional ticket ${extra.index}`,
						`${extra.name} · ${extra.club} · ${extra.position} · ${extra.food} · ${YOUTH_LABEL}: ${extra.youth ? "Yes" : "No"} · ${PRE_LABEL}: ${extra.pre ? "Yes" : "No"}`
					]);
				});
			}
			detail.innerHTML = rows
				.map(
					([label, value]) =>
						`<div class="bill-row"><span>${label}</span><strong>${value || "—"}</strong></div>`
				)
				.join("");
		}

		paintSummaryLines("billSummaryLines", {
			qty: pendingBill.qty,
			conference: pendingBill.conferenceBase,
			youth: pendingBill.youthBase,
			pre: pendingBill.preBase,
			youthCount: pendingBill.youthCount,
			preCount: pendingBill.preCount
		});
		const setText = (id, value) => {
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
			(verified && Array.isArray(verified.tickets) && verified.tickets.find(function (row) {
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
		return {
			amount: Math.round(Number(pendingBill.amount) * 100),
			name: pendingBill.name || "",
			email: pendingBill.email || "",
			phone: pendingBill.phone || "",
			quantity: pendingBill.qty || 1,
			club: pendingBill.club || "",
			position: pendingBill.position || "",
			food: pendingBill.food || "",
			youth: Boolean(pendingBill.youth),
			pre: Boolean(pendingBill.pre),
			extras: (pendingBill.extras || []).map(function (row) {
				return {
					name: (row && row.name) || "",
					club: (row && row.club) || "",
					position: (row && row.position) || "",
					food: (row && row.food) || "",
					youth: Boolean(row && row.youth),
					pre: Boolean(row && row.pre)
				};
			})
		};
	}

	async function startRazorpayCheckout() {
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
				const detail =
					(typeof order.detail === "string" && order.detail) ||
					"Could not create Razorpay order.";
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
					failResponse &&
					failResponse.error &&
					(failResponse.error.description || failResponse.error.reason);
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
		(CLUB_MEMBERS[club] || []).forEach((name) => {
			const opt = document.createElement("option");
			opt.value = name;
			opt.textContent = name;
			sel.appendChild(opt);
		});
		sel.disabled = false;
	}

	function syncNameMode() {
		const others = isOthers();
		if (clubOtherWrap) clubOtherWrap.classList.toggle("is-hidden", !others);
		if (nameSelectWrap) nameSelectWrap.classList.toggle("is-hidden", others);
		if (nameTextWrap) nameTextWrap.classList.toggle("is-hidden", !others);
		if (others) {
			if (nameSelect) {
				nameSelect.value = "";
				nameSelect.disabled = true;
			}
		} else {
			if (clubOtherInput) clubOtherInput.value = "";
			if (nameTextInput) nameTextInput.value = "";
			populateNames(clubSelect.value);
		}
		validateStep1();
	}

	function syncExtraClub(block) {
		if (!block) return;
		const clubSel = block.querySelector('[data-field="club"]');
		const others = clubSel && clubSel.value === "Others";
		const otherWrap = block.querySelector("[data-club-other-wrap]");
		if (otherWrap) otherWrap.classList.toggle("is-hidden", !others);
		if (!others) {
			const otherIn = block.querySelector('[data-field="clubOther"]');
			if (otherIn) otherIn.value = "";
		}
	}

	function validateStep1() {
		const ok = Boolean(getClubName() && getPersonName());
		if (toTicketsBtn) toTicketsBtn.disabled = !ok;
		return ok;
	}

	function validateStep3() {
		const phone = (document.getElementById("primaryPhone") || {}).value || "";
		const email = (document.getElementById("primaryEmail") || {}).value || "";
		const position = (document.getElementById("primaryPosition") || {}).value || "";
		const food = document.querySelector('input[name="primaryFood"]:checked');
		const phoneOk = /^[6-9]\d{9}$/.test(phone.trim());
		const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
		if (!phoneOk || !emailOk || !position || !food) return false;
		if (!addonAnswered("interestYouth") || !addonAnswered("interestPre")) return false;

		const extras = extraTickets ? Array.from(extraTickets.querySelectorAll(".attendee-block")) : [];
		for (const block of extras) {
			const pos = (block.querySelector('[data-field="position"]') || {}).value || "";
			const foodEl = block.querySelector('input[data-field="food"]:checked');
			if (!extraPersonName(block) || !extraClubName(block) || !pos || !foodEl) return false;
			if (!extraAddonAnswered(block, "youth") || !extraAddonAnswered(block, "pre")) return false;
		}
		return true;
	}

	function setStep(step) {
		steps.forEach((li) => {
			const n = Number(li.dataset.step);
			li.classList.toggle("is-active", n === step);
			li.classList.toggle("is-done", n < step);
		});
		[1, 2, 3, 4].forEach((n) => {
			const view = document.getElementById("registerStep" + n);
			if (!view) return;
			const on = n === step;
			view.hidden = !on;
			view.classList.toggle("is-active", on);
		});
		window.scrollTo({ top: 0, behavior: "smooth" });
	}

	function clubOptionsHtml(selected) {
		return (
			`<option value="" disabled ${selected ? "" : "selected"}>Select club</option>` +
			CLUB_OPTIONS.map(function (c) {
				return (
					'<option value="' +
					escapeOption(c) +
					'"' +
					(c === selected ? " selected" : "") +
					">" +
					escapeOption(c) +
					"</option>"
				);
			}).join("")
		);
	}

	function positionOptionsHtml() {
		return (
			`<option value="" selected disabled>Select position</option>` +
			POSITIONS.map((p) => `<option value="${p}">${p}</option>`).join("")
		);
	}

	function interestCardsHtml(id) {
		const youthName = "interestYouth-" + id;
		const preName = "interestPre-" + id;
		return `
			<div class="interest-section">
				<p class="attendee-block-title">Additional interests</p>
				<div class="interest-cards">
					<div class="interest-card" data-addon="youth" data-price="${YOUTH_PRICE}">
						<div class="interest-card-copy">
							<p class="interest-card-title">${YOUTH_LABEL} <em>*</em></p>
							<p class="interest-card-price">${money2(YOUTH_PRICE)}</p>
						</div>
						<div class="interest-toggle" role="group" aria-label="${YOUTH_LABEL} interest">
							<label class="interest-toggle-opt">
								<input type="radio" data-field="youth" name="${youthName}" value="yes" />
								<span>Yes</span>
							</label>
							<label class="interest-toggle-opt">
								<input type="radio" data-field="youth" name="${youthName}" value="no" />
								<span>No</span>
							</label>
						</div>
					</div>
					<div class="interest-card" data-addon="pre" data-price="${PRE_PRICE}">
						<div class="interest-card-copy">
							<p class="interest-card-title">${PRE_LABEL} <em>*</em></p>
							<p class="interest-card-price">${money2(PRE_PRICE)}</p>
						</div>
						<div class="interest-toggle" role="group" aria-label="${PRE_LABEL} interest">
							<label class="interest-toggle-opt">
								<input type="radio" data-field="pre" name="${preName}" value="yes" />
								<span>Yes</span>
							</label>
							<label class="interest-toggle-opt">
								<input type="radio" data-field="pre" name="${preName}" value="no" />
								<span>No</span>
							</label>
						</div>
					</div>
				</div>
			</div>
		`;
	}

	function addExtraTicket() {
		if (!extraTickets) return;
		extraCount += 1;
		const id = "extra-" + extraCount;
		const block = document.createElement("div");
		block.className = "attendee-block";
		block.dataset.extraId = id;
		block.innerHTML = `
			<div class="attendee-block-bar">
				<p class="attendee-block-title">Additional ticket ${extraCount}</p>
				<button type="button" class="attendee-remove" data-remove="${id}">Remove</button>
			</div>
			<div class="register-fields">
				<label class="register-field">
					<span>Club name <em>*</em></span>
					<select data-field="club">${clubOptionsHtml()}</select>
				</label>
				<label class="register-field">
					<span>Name <em>*</em></span>
					<input type="text" data-field="name" placeholder="Full name" autocomplete="name" maxlength="80" />
				</label>
				<label class="register-field is-hidden register-field-span" data-club-other-wrap>
					<span>Enter club name <em>*</em></span>
					<input type="text" data-field="clubOther" placeholder="Enter your District and Club name" maxlength="80" />
					<small class="register-field-hint">Eg: (District) club name.</small>
				</label>
				<label class="register-field">
					<span>Position <em>*</em></span>
					<select data-field="position">${positionOptionsHtml()}</select>
				</label>
				<fieldset class="register-field register-choice register-choice-stack">
					<legend>What would you prefer? <em>*</em></legend>
					<label class="choice-pill">
						<input type="radio" data-field="food" name="food-${id}" value="Vegetarian" />
						<span class="choice-radio" aria-hidden="true"></span>
						<span class="choice-label">Vegetarian</span>
					</label>
					<label class="choice-pill">
						<input type="radio" data-field="food" name="food-${id}" value="Non-vegetarian" />
						<span class="choice-radio" aria-hidden="true"></span>
						<span class="choice-label">Non-vegetarian</span>
					</label>
				</fieldset>
			</div>
			${interestCardsHtml(id)}
		`;
		extraTickets.appendChild(block);
		syncExtraClub(block);
		updateStep3Summary();
	}

	function bindPrimaryValidation() {
		["primaryPhone", "primaryEmail", "primaryPosition"].forEach((id) => {
			const el = document.getElementById(id);
			if (el) el.addEventListener("input", updateStep3Summary);
			if (el) el.addEventListener("change", updateStep3Summary);
		});
		document.querySelectorAll('input[name="primaryFood"]').forEach((el) => {
			el.addEventListener("change", updateStep3Summary);
		});
		document.querySelectorAll('input[name="interestYouth"], input[name="interestPre"]').forEach((el) => {
			el.addEventListener("change", updateStep3Summary);
		});
	}

	function applyLanding(payload) {
		if (!window.JodAction360Landing || typeof window.JodAction360Landing.applyRegister !== "function") return;
		const applied = window.JodAction360Landing.applyRegister(payload);
		if (!applied) return;
		if (applied.positions && applied.positions.length) POSITIONS = applied.positions.slice();
		if (applied.conferencePrice) {
			const nextPrice = Number(applied.conferencePrice);
			if (Number.isFinite(nextPrice) && nextPrice > 0 && nextPrice !== 4999) {
				CONFERENCE_PRICE = nextPrice;
			}
		}
		if (applied.youthPrice) YOUTH_PRICE = Number(applied.youthPrice) || YOUTH_PRICE;
		if (applied.prePrice) PRE_PRICE = Number(applied.prePrice) || PRE_PRICE;
		if (applied.youthLabel) YOUTH_LABEL = applied.youthLabel;
		if (applied.preLabel) PRE_LABEL = applied.preLabel;
		if (clubSelect) {
			const prev = clubSelect.value;
			clubSelect.innerHTML = clubOptionsHtml(prev);
		}
		const primaryPosition = document.getElementById("primaryPosition");
		if (primaryPosition) {
			const prevPos = primaryPosition.value;
			primaryPosition.innerHTML = positionOptionsHtml();
			if (prevPos) primaryPosition.value = prevPos;
		}
	}

	function startRegister() {
	loadDistrictRoster();
	if (clubSelect) {
		const prev = clubSelect.value;
		clubSelect.innerHTML = clubOptionsHtml(prev);
	}
	if (clubSelect && nameSelect) {
	clubSelect.addEventListener("change", syncNameMode);
	nameSelect.addEventListener("change", validateStep1);
	if (clubOtherInput) clubOtherInput.addEventListener("input", validateStep1);
	if (nameTextInput) nameTextInput.addEventListener("input", validateStep1);

	if (toTicketsBtn) {
		toTicketsBtn.addEventListener("click", () => {
			if (!validateStep1()) return;
				const label = `${getPersonName()} · ${getClubName()}`;
				if (selectedLabel) selectedLabel.textContent = label;
				if (selectedLabel3) selectedLabel3.textContent = label;
			setStep(2);
				paintStep2();
			});
		}

		if (back1) back1.addEventListener("click", () => setStep(1));
		if (back2) back2.addEventListener("click", () => setStep(2));
		if (back3) back3.addEventListener("click", () => setStep(3));

	if (buyBtn) {
		buyBtn.addEventListener("click", () => {
			setStep(3);
				updateStep3Summary();
		});
	}

		if (addTicketBtn) {
			addTicketBtn.addEventListener("click", addExtraTicket);
		}

		if (extraTickets) {
			extraTickets.addEventListener("click", (event) => {
			const btn = event.target.closest("[data-remove]");
			if (!btn) return;
				const block = btn.closest(".attendee-block");
				if (block) block.remove();
				updateStep3Summary();
			});
			extraTickets.addEventListener("change", (event) => {
				const select = event.target.closest('select[data-field="club"]');
				if (select) {
					const block = select.closest(".attendee-block");
					if (block) syncExtraClub(block);
				}
				updateStep3Summary();
			});
			extraTickets.addEventListener("input", updateStep3Summary);
		}

	if (submitBtn) {
		submitBtn.addEventListener("click", () => {
			if (!validateStep3()) return;
				pendingBill = collectRegistration();
				try {
					sessionStorage.setItem(BILL_STORAGE_KEY, JSON.stringify(pendingBill));
				} catch (_) {}
				paintBill();
				setStep(4);
			});
		}

		if (payNowBtn) {
			payNowBtn.addEventListener("click", () => {
				startRazorpayCheckout();
			});
		}

		bindPrimaryValidation();
		syncNameMode();
		paintStep2();

		if (window.location.hash === "#bill") {
			try {
				pendingBill = JSON.parse(sessionStorage.getItem(BILL_STORAGE_KEY) || "null");
			} catch (_) {
				pendingBill = null;
			}
			if (pendingBill && pendingBill.amount > 0) {
				paintBill();
				setStep(4);
			}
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
				paintStep2();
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
		landingReady
			.then(applyLanding)
			.catch(function () {})
			.then(startRegister);
	}
})();
