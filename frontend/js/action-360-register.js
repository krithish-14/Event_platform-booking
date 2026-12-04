(function () {
	"use strict";

	let CLUB_MEMBERS = {
		"Rotary Club of Panaji": ["Anita Desai", "Rahul Mehta", "Priya Fernandes", "Joseph D'Souza"],
		"Rotary Club of Margao": ["Sunil Naik", "Maria D'Souza", "Kavita Rao"],
		"Rotary Club of Vasco": ["Arjun Kamat", "Neha Patil", "Vikram Shah"],
		"Rotary Club of Mapusa": ["Leena Pereira", "Rohan Kulkarni", "Sneha Dias"]
	};

	let CLUB_OPTIONS = Object.keys(CLUB_MEMBERS).concat(["Others"]);
	let POSITIONS = ["Rotarian", "ANN", "Annette", "Rotaractor", "Interactor"];
	let CONFERENCE_PRICE = 4999;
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
		const platform = Math.round(ticketSubtotal * 0.05);
		const gst = Math.round(platform * 0.18);
		const total = ticketSubtotal + platform + gst;
		return {
			tickets: ticketSubtotal,
			platform,
			gst,
			beforeGst: ticketSubtotal + platform,
			total
		};
	}

	function itemPayable(base) {
		const fees = feeBreakdown(base);
		return {
			base: fees.tickets,
			total: fees.total
		};
	}

	function apiBase() {
		const fromConfig =
			(window.JodConfig && window.JodConfig.getApiOrigin && window.JodConfig.getApiOrigin()) ||
			(window.JodHealth && window.JodHealth.getApiBaseUrl && window.JodHealth.getApiBaseUrl()) ||
			(window.JodAuth && window.JodAuth.API_BASE) ||
			window.JOD_API_BASE_OVERRIDE ||
			"";
		return String(fromConfig || "http://127.0.0.1:8001").replace(/\/$/, "");
	}

	function authFetch(url, options) {
		if (window.JodAuth && typeof window.JodAuth.fetchAuth === "function") {
			return window.JodAuth.fetchAuth(url, options || {});
		}
		return fetch(url, Object.assign({}, options || {}, { credentials: "include" }));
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
		return field ? Number(field.dataset.price || 0) : 0;
	}

	function buildTotals(qty) {
		const conference = conferenceUnitPrice() * qty;
		const youth = addonSelected("interestYouth") ? addonPrice("youth") : 0;
		const pre = addonSelected("interestPre") ? addonPrice("pre") : 0;
		const subtotal = conference + youth + pre;
		const fees = feeBreakdown(subtotal);
		return { conference, youth, pre, qty, ...fees };
	}

	function paintStep2() {
		const fees = feeBreakdown(conferenceUnitPrice());
		const priceLabel = document.getElementById("conferencePriceLabel");
		const before = document.getElementById("sumBeforeGst2");
		const gst = document.getElementById("sumGst2");
		const tot = document.getElementById("sumTotal2");
		if (priceLabel) priceLabel.textContent = money(fees.total);
		if (before) before.textContent = money(fees.beforeGst);
		if (gst) gst.textContent = money(fees.gst);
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
		const confLabel = totals.qty > 1 ? `Conference × ${totals.qty}` : "Conference";
		let html = summaryLineHtml(confLabel, itemPayable(totals.conference));
		if (totals.youth > 0) {
			html += summaryLineHtml("Youth conference", itemPayable(totals.youth));
		}
		if (totals.pre > 0) {
			html += summaryLineHtml("Pre conference", itemPayable(totals.pre));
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
		setText("sumBeforeGst", money2(totals.beforeGst));
		setText("sumGst3", "+ " + money2(totals.gst));
		setText("sumTotalLine", money2(totals.total));
		setText("sumTotal3", money2(totals.total));
		if (submitBtn) submitBtn.disabled = !validateStep3();
		return totals;
	}

	function collectExtras() {
		if (!extraTickets) return [];
		return Array.from(extraTickets.querySelectorAll(".attendee-block")).map((block, index) => {
			const club = (block.querySelector('[data-field="club"]') || {}).value || "";
			const clubOther = (block.querySelector('[data-field="clubOther"]') || {}).value || "";
			return {
				index: index + 1,
				name: ((block.querySelector('[data-field="name"]') || {}).value || "").trim(),
				club: club === "Others" ? clubOther.trim() : club,
				position: (block.querySelector('[data-field="position"]') || {}).value || "",
				food: (block.querySelector('input[data-field="food"]:checked') || {}).value || ""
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
			ticket: "Conference",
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
				["Youth conference", pendingBill.youth ? "Yes" : "No"],
				["Pre conference", pendingBill.pre ? "Yes" : "No"]
			];
			if (pendingBill.extras && pendingBill.extras.length) {
				pendingBill.extras.forEach((extra) => {
					rows.push([
						`Additional ticket ${extra.index}`,
						`${extra.name} · ${extra.club} · ${extra.position} · ${extra.food}`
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
			pre: pendingBill.preBase
		});
		const setText = (id, value) => {
			const el = document.getElementById(id);
			if (el) el.textContent = value;
		};
		setText("billBeforeGst", money2(pendingBill.beforeGst));
		setText("billGst", "+ " + money2(pendingBill.gst));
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

	async function ensureLoggedIn() {
		if (window.JodAuth && typeof window.JodAuth.requireAuthOrRedirect === "function") {
			return window.JodAuth.requireAuthOrRedirect({
				redirectTo: window.location.pathname + window.location.search + "#bill"
			});
		}
		if (window.JodAuth && typeof window.JodAuth.ensureSession === "function") {
			return window.JodAuth.ensureSession();
		}
		return (window.JodAuth && window.JodAuth.getUser && window.JodAuth.getUser()) || null;
	}

	async function startRazorpayCheckout() {
		if (!pendingBill || !(pendingBill.amount > 0)) {
			showBillError("Bill amount is missing. Go back and complete registration again.");
			return;
		}
		const user = await ensureLoggedIn();
		if (!user) {
			showBillError("Please log in to complete payment.");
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
			const createRes = await authFetch(apiBase() + "/api/create-order", {
				method: "POST",
				headers: { "Content-Type": "application/json", Accept: "application/json" },
				body: JSON.stringify({
					amount: amountPaise,
					currency: "INR",
					receipt: ("a360_" + Date.now()).slice(0, 40),
					ticket_type: "Action 360 Conference",
					quantity: pendingBill.qty || 1
				})
			});
			const order = await createRes.json().catch(() => ({}));
			if (createRes.status === 401) {
				showBillError("Your session expired. Please log in again to complete payment.");
				if (window.JodAuth && typeof window.JodAuth.requireAuthOrRedirect === "function") {
					window.JodAuth.requireAuthOrRedirect({
						redirectTo: window.location.pathname + window.location.search + "#bill"
					});
				}
				return;
			}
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
					name: pendingBill.name || user.full_name || user.username || "",
					email: pendingBill.email || user.email || "",
					contact: pendingBill.phone || user.phone || user.mobile || ""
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
						const verifyRes = await authFetch(apiBase() + "/api/verify-payment", {
							method: "POST",
							headers: { "Content-Type": "application/json", Accept: "application/json" },
							body: JSON.stringify({
								razorpay_order_id: response.razorpay_order_id,
								razorpay_payment_id: response.razorpay_payment_id,
								razorpay_signature: response.razorpay_signature,
								ticket_type: "Action 360 Conference",
								quantity: pendingBill.qty || 1,
								amount: pendingBill.amount,
								attendee_name: pendingBill.name || "",
								attendee_phone: pendingBill.phone || ""
							})
						});
						const verified = await verifyRes.json().catch(() => ({}));
						try {
							sessionStorage.setItem(
								"jod_ticket_ready",
								JSON.stringify({
									success: true,
									razorpay_payment_id: response.razorpay_payment_id,
									razorpay_order_id: response.razorpay_order_id,
									message:
										(verified && verified.message) ||
										"Payment received. Your ticket is being prepared.",
									registration: pendingBill
								})
							);
							sessionStorage.removeItem(BILL_STORAGE_KEY);
						} catch (_) {}
						window.location.replace(thankYouHref());
					} catch (err) {
						try {
							sessionStorage.setItem(
								"jod_ticket_ready",
								JSON.stringify({
									success: true,
									razorpay_payment_id: response && response.razorpay_payment_id,
									razorpay_order_id: response && response.razorpay_order_id,
									message: (err && err.message) || "Payment received. Confirming your ticket.",
									registration: pendingBill
								})
							);
							sessionStorage.removeItem(BILL_STORAGE_KEY);
						} catch (_) {}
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
			showBillError((err && err.message) || "Could not start payment. Please try again.");
			if (payNowBtn) {
				payNowBtn.disabled = false;
				payNowBtn.textContent = "Pay now";
			}
		}
	}

	function populateNames(club) {
		if (!nameSelect) return;
		nameSelect.innerHTML = "";
		const placeholder = document.createElement("option");
		placeholder.value = "";
		placeholder.disabled = true;
		placeholder.selected = true;
		if (!club || club === "Others") {
			placeholder.textContent = "Select your club first";
			nameSelect.appendChild(placeholder);
			nameSelect.disabled = true;
			return;
		}
		placeholder.textContent = "Select your name";
		nameSelect.appendChild(placeholder);
		(CLUB_MEMBERS[club] || []).forEach((name) => {
			const opt = document.createElement("option");
			opt.value = name;
			opt.textContent = name;
			nameSelect.appendChild(opt);
		});
		nameSelect.disabled = false;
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
			const name = (block.querySelector('[data-field="name"]') || {}).value || "";
			const club = (block.querySelector('[data-field="club"]') || {}).value || "";
			const clubOther = (block.querySelector('[data-field="clubOther"]') || {}).value || "";
			const pos = (block.querySelector('[data-field="position"]') || {}).value || "";
			const foodEl = block.querySelector('input[data-field="food"]:checked');
			const clubOk = club === "Others" ? clubOther.trim() : club;
			if (!name.trim() || !clubOk || !pos || !foodEl) return false;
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
			CLUB_OPTIONS.map(
				(c) => `<option value="${c}" ${c === selected ? "selected" : ""}>${c}</option>`
			).join("")
		);
	}

	function positionOptionsHtml() {
		return (
			`<option value="" selected disabled>Select position</option>` +
			POSITIONS.map((p) => `<option value="${p}">${p}</option>`).join("")
		);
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
					<span>Ticket name <em>*</em></span>
					<input type="text" data-field="name" placeholder="Full name" autocomplete="name" />
				</label>
				<label class="register-field">
					<span>Club name <em>*</em></span>
					<select data-field="club">${clubOptionsHtml()}</select>
				</label>
				<label class="register-field is-hidden" data-club-other-wrap>
					<span>Enter club name <em>*</em></span>
					<input type="text" data-field="clubOther" placeholder="Type club name" />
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
		`;
		extraTickets.appendChild(block);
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
		if (applied.clubs && Object.keys(applied.clubs).length) {
			CLUB_MEMBERS = applied.clubs;
			CLUB_OPTIONS = Object.keys(CLUB_MEMBERS).concat(["Others"]);
		}
		if (applied.positions && applied.positions.length) POSITIONS = applied.positions.slice();
		if (applied.conferencePrice) CONFERENCE_PRICE = Number(applied.conferencePrice) || CONFERENCE_PRICE;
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
					const otherWrap = block && block.querySelector("[data-club-other-wrap]");
					if (otherWrap) otherWrap.classList.toggle("is-hidden", select.value !== "Others");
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

	const landingReady =
		window.JodAction360Landing && typeof window.JodAction360Landing.fetchPublished === "function"
			? window.JodAction360Landing.fetchPublished()
			: Promise.resolve(null);
	landingReady
		.then(applyLanding)
		.catch(function () {})
		.then(startRegister);
})();
