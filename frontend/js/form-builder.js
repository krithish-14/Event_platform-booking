/**
 * Dynamic Registration Form Builder & Submissions Manager (Google Forms / Typeform style)
 */
function initFormBuilder() {
	const API_BASE = (((window.JodHealth && window.JodHealth.getApiBaseUrl && window.JodHealth.getApiBaseUrl()) || (window.JodConfig && window.JodConfig.getApiOrigin && window.JodConfig.getApiOrigin()) || (window.JodAuth && window.JodAuth.API_BASE) || (window.JOD_API_BASE_OVERRIDE) || "").replace(/\/$/, '') + '/api/forms');

	const currentUser = window.JodAuth ? window.JodAuth.getUser() : null;
	const urlParams = new URLSearchParams(window.location.search);
	let email = currentUser ? currentUser.email : (urlParams.get("email") || sessionStorage.getItem("verified_organizer_email"));

	function resolveActiveEventId() {
		if (window.JodOrganizer && typeof window.JodOrganizer.getActiveEventId === "function") {
			const id = window.JodOrganizer.getActiveEventId();
			if (id) return id;
		}
		try {
			const em = email || sessionStorage.getItem("verified_organizer_email");
			if (em) return sessionStorage.getItem(`active_event_id_${em}`);
		} catch (_) {}
		return null;
	}

	function getHostEventsApiBase() {
		return (((window.JodHealth && window.JodHealth.getApiBaseUrl && window.JodHealth.getApiBaseUrl()) || (window.JodConfig && window.JodConfig.getApiOrigin && window.JodConfig.getApiOrigin()) || (window.JodAuth && window.JodAuth.API_BASE) || (window.JOD_API_BASE_OVERRIDE) || "").replace(/\/$/, '') + '/api/host-events');
	}

	function getUploadOrigin() {
		const api = getHostEventsApiBase();
		if (api.startsWith("http")) return api.replace(/\/api\/host-events\/?$/, "");
		return window.location.origin;
	}

	function resolveUploadUrl(url) {
		if (!url) return "";
		if (url.startsWith("blob:") || url.startsWith("data:")) return url;
		if (window.JodConfig && typeof window.JodConfig.safeMediaUrl === "function") {
			return window.JodConfig.safeMediaUrl(url, "images/hero-event.jpg");
		}
		if (url.startsWith("http://") || url.startsWith("https://")) return url;
		if (url.startsWith("/api/media") || url.startsWith("/uploads/") || url.startsWith("uploads/")) {
			return `${getUploadOrigin()}/${String(url).replace(/^\//, "")}`;
		}
		return url;
	}

	function getAuthHeaders() {
		const token = window.JodAuth ? window.JodAuth.getToken() : null;
		return token ? { "Authorization": `Bearer ${token}` } : {};
	}

	function authFetch(url, options) {
		const opts = Object.assign({ credentials: "include", cache: "no-store" }, options || {});
		opts.headers = Object.assign({}, getAuthHeaders(), opts.headers || {});
		if (window.JodAuth && typeof window.JodAuth.fetchAuth === "function") {
			return window.JodAuth.fetchAuth(url, opts);
		}
		return fetch(url, opts);
	}

	async function syncRegistrationFormToHost(eventId, schema, theme, published) {
		if (!email) return false;
		const formMeta = {
			form_title: builderFormTitle ? builderFormTitle.value.trim() : "",
			form_description: builderFormDesc ? builderFormDesc.value.trim() : "",
			schema: schema,
			theme_json: theme || {}
		};
		const res = await authFetch(`${getHostEventsApiBase()}/registration-form`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({
				organizer_email: email,
				event_id: eventId || undefined,
				questions_json: schema,
				form_json: formMeta,
				settings_json: theme,
				published: published === true
			})
		});
		if (!res.ok) {
			const data = await res.json().catch(() => ({}));
			const detail = typeof data.detail === "string" ? data.detail : (data.message || "Failed to save registration form.");
			throw new Error(detail);
		}
		return true;
	}

	function applyThemeObject(themeObj) {
		if (!themeObj || typeof themeObj !== "object") return;
		if (themeObj.primary_color && themePrimaryColor) themePrimaryColor.value = themeObj.primary_color;
		if (themeObj.page_bg_color && themePageBgColor) themePageBgColor.value = themeObj.page_bg_color;
		if (themeObj.card_bg_color && themeCardBgColor) themeCardBgColor.value = themeObj.card_bg_color;
		if (themeObj.border_radius && themeBorderRadius) themeBorderRadius.value = themeObj.border_radius;
		if (themeObj.banner_url && themeBannerUrl) themeBannerUrl.value = themeObj.banner_url;
		if (themeObj.page_bg_url && themePageBgUrl) themePageBgUrl.value = themeObj.page_bg_url;
	}

	const DEFAULT_QUESTIONS = [
		{
			id: "q_name",
			type: "short_answer",
			title: "What is your Full Name?",
			placeholder: "Enter your full name",
			help_text: "Please enter your name as on official ID.",
			required: true
		},
		{
			id: "q_email",
			type: "email",
			title: "Email Address",
			placeholder: "example@domain.com",
			help_text: "",
			required: true
		},
		{
			id: "q_phone",
			type: "phone",
			title: "Mobile Phone Number",
			placeholder: "9876543210",
			help_text: "",
			required: true
		},
		{
			id: "q_food",
			type: "radio",
			title: "Dietary Preference",
			help_text: "",
			required: false,
			options: ["Vegetarian", "Non-Vegetarian", "Vegan"]
		}
	];

	function FS() {
		return window.JodFormSchema || null;
	}

	function ensureSectionsFromQuestions() {
		if (!Array.isArray(sections) || !sections.length) {
			const fs = FS();
			sections = fs
				? [fs.defaultSection({ id: "sec_main", title: "Registration", questions: [] })]
				: [{ id: "sec_main", title: "Registration", repeat_per_ticket: false, questions: [] }];
		}
		if (!activeSectionId || !sections.some((s) => s.id === activeSectionId)) {
			activeSectionId = sections[0].id;
		}
	}

	function activeSection() {
		ensureSectionsFromQuestions();
		return sections.find((s) => s.id === activeSectionId) || sections[0];
	}

	function syncQuestionsAlias() {
		const sec = activeSection();
		questions = sec && Array.isArray(sec.questions) ? sec.questions : [];
	}

	function exportSchemaPayload() {
		ensureSectionsFromQuestions();
		sections.forEach((s) => {
			if (s.id === activeSectionId) s.questions = questions;
		});
		const fs = FS();
		return fs ? fs.exportSchema(sections) : { _jod_schema: 2, sections: sections };
	}

	function flattenAllQuestions() {
		ensureSectionsFromQuestions();
		sections.forEach((s) => {
			if (s.id === activeSectionId) s.questions = questions;
		});
		const fs = FS();
		return fs ? fs.flattenQuestions({ sections: sections }) : questions.slice();
	}

	function applyImportedSchema(raw) {
		const fs = FS();
		const norm = fs ? fs.normalizeSchema(raw) : { sections: [{ id: "sec_main", title: "Registration", repeat_per_ticket: false, questions: Array.isArray(raw) ? raw : [] }] };
		sections = norm.sections;
		if (!sections.length) {
			sections = [fs ? fs.defaultSection({ id: "sec_main", title: "Registration", questions: DEFAULT_QUESTIONS.map((q) => Object.assign({}, q, q.options ? { options: q.options.slice() } : null)) }) : { id: "sec_main", title: "Registration", repeat_per_ticket: false, questions: [] }];
		}
		activeSectionId = sections[0].id;
		syncQuestionsAlias();
	}

	function reset() {
		const defaults = DEFAULT_QUESTIONS.map(function (q) {
			return Object.assign({}, q, q.options ? { options: q.options.slice() } : null);
		});
		const fs = FS();
		sections = [fs
			? fs.defaultSection({ id: "sec_main", title: "Registration", repeat_per_ticket: false, questions: defaults })
			: { id: "sec_main", title: "Registration", repeat_per_ticket: false, questions: defaults }];
		activeSectionId = sections[0].id;
		syncQuestionsAlias();
		formId = null;
		version = 1;
		isPublished = false;
		if (builderFormTitle) builderFormTitle.value = "Event Registration Form";
		if (builderFormDesc) builderFormDesc.value = "";
		if (typeof renderBuilderQuestions === "function") {
			renderBuilderQuestions();
			renderLivePreview();
		}
	}

	function loadFromHost(reg) {
		if (!reg) return;
		let questionsData = reg.questions_json;
		let formMeta = reg.form_json;
		if (typeof formMeta === "string") {
			try { formMeta = JSON.parse(formMeta); } catch (_) { formMeta = null; }
		}
		if (Array.isArray(formMeta)) {
			if (!questionsData || !(Array.isArray(questionsData) ? questionsData.length : questionsData)) questionsData = formMeta;
		} else if (formMeta && typeof formMeta === "object") {
			if (formMeta.form_title && builderFormTitle) builderFormTitle.value = formMeta.form_title;
			if (formMeta.form_description && builderFormDesc) builderFormDesc.value = formMeta.form_description;
			if (formMeta.schema) questionsData = formMeta.schema;
			if (formMeta.theme_json) applyThemeObject(formMeta.theme_json);
		}
		if (typeof questionsData === "string") {
			try { questionsData = JSON.parse(questionsData); } catch (_) { questionsData = []; }
		}
		if (questionsData && (Array.isArray(questionsData) || typeof questionsData === "object")) {
			applyImportedSchema(questionsData);
			if (!questions.length) {
				applyImportedSchema(DEFAULT_QUESTIONS.map(function (q) {
					return Object.assign({}, q, q.options ? { options: q.options.slice() } : null);
				}));
			}
		}
		let themeObj = reg.settings_json;
		if (typeof themeObj === "string") {
			try { themeObj = JSON.parse(themeObj); } catch (_) { themeObj = null; }
		}
		applyThemeObject(themeObj);
		if (reg.form_id) formId = reg.form_id;
		else formId = null;
		if (typeof renderBuilderQuestions === "function") {
			renderBuilderQuestions();
			renderLivePreview();
		}
	}

	if (currentUser && currentUser.id) {
		const userVerifiedEmail = sessionStorage.getItem(`verified_organizer_${currentUser.id}`);
		if (userVerifiedEmail) {
			email = userVerifiedEmail;
		}
	}

	// Elements
	const subTabBuilder = document.getElementById("subTabBuilder");
	const subTabSubmissions = document.getElementById("subTabSubmissions");
	const subTabCancellations = document.getElementById("subTabCancellations");
	const subViewBuilder = document.getElementById("subViewBuilder");
	const subViewSubmissions = document.getElementById("subViewSubmissions");
	const subViewCancellations = document.getElementById("subViewCancellations");

	const builderFormTitle = document.getElementById("builderFormTitle");
	const builderFormDesc = document.getElementById("builderFormDesc");
	const themePrimaryColor = document.getElementById("themePrimaryColor");
	const themePageBgColor = document.getElementById("themePageBgColor");
	const themeCardBgColor = document.getElementById("themeCardBgColor");
	const themeBorderRadius = document.getElementById("themeBorderRadius");
	const themePresetSelect = document.getElementById("themePresetSelect");
	const themeBannerUrl = document.getElementById("themeBannerUrl");
	const themePageBgUrl = document.getElementById("themePageBgUrl");
	const btnApplyPresetBanner = document.getElementById("btnApplyPresetBanner");

	const fileBannerInput = document.getElementById("fileBannerInput");
	const btnUploadBannerFile = document.getElementById("btnUploadBannerFile");
	const filePageBgInput = document.getElementById("filePageBgInput");
	const btnUploadPageBgFile = document.getElementById("btnUploadPageBgFile");

	const ALLOWED_IMAGE_EXTS = [".jpg", ".jpeg", ".png", ".webp"];
	const ALLOWED_IMAGE_MIMES = ["image/jpeg", "image/jpg", "image/png", "image/webp"];
	const IMAGE_TYPE_MSG = "Your image is not in this standard file type. Please use JPG, JPEG, PNG, or WEBP.";
	const FORM_IMAGE_LIMITS = {
		banner: { min: 500 * 1024, max: 5 * 1024 * 1024, recommended: "500 KB\u20131 MB", maximum: "5 MB" },
		background: { min: 200 * 1024, max: 3 * 1024 * 1024, recommended: "200\u2013800 KB", maximum: "3 MB" },
	};

	function hasAllowedImageMagicBytes(bytes) {
		if (!bytes || bytes.length < 12) return false;
		const jpeg = bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF;
		const png = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47;
		const webp = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
			&& bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
		return jpeg || png || webp;
	}

	async function validateImageFile(file, limitKey) {
		if (!file) throw new Error(IMAGE_TYPE_MSG);
		const limit = FORM_IMAGE_LIMITS[limitKey] || FORM_IMAGE_LIMITS.background;
		const range = "Use " + limit.recommended + ", and no larger than " + limit.maximum + ".";
		if (file.size > limit.max) throw new Error("This file is too large. Maximum is " + limit.maximum + ". " + range);
		if (file.size < limit.min) throw new Error("This file is too small. " + range);
		const name = String(file.name || "").toLowerCase();
		const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
		const mime = String(file.type || "").toLowerCase();
		const extOk = ALLOWED_IMAGE_EXTS.includes(ext);
		const mimeOk = !mime || mime === "application/octet-stream" || ALLOWED_IMAGE_MIMES.includes(mime);
		if (!extOk || !mimeOk) throw new Error(IMAGE_TYPE_MSG);
		const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
		if (!hasAllowedImageMagicBytes(header)) throw new Error(IMAGE_TYPE_MSG);
	}

	function setInlineUploadError(hostEl, message) {
		if (!hostEl) return;
		let el = hostEl.querySelector(":scope > .design-upload-error");
		if (!el) {
			el = document.createElement("p");
			el.className = "design-upload-error";
			el.setAttribute("role", "alert");
			hostEl.appendChild(el);
		}
		el.textContent = message || "";
		el.style.display = message ? "block" : "none";
	}

	async function handleThemeImageFile(file, urlInput, uploadBtn, errorHost, limitKey) {
		setInlineUploadError(errorHost, "");
		try {
			await validateImageFile(file, limitKey);
		} catch (err) {
			setInlineUploadError(errorHost, err.message);
			return;
		}
		const reader = new FileReader();
		reader.onload = (evt) => {
			if (urlInput) {
				urlInput.dataset.uploadSrc = evt.target.result;
				urlInput.value = file.name;
			}
			if (uploadBtn) {
				const shortName = file.name.length > 14 ? `${file.name.substring(0, 14)}...` : file.name;
				uploadBtn.textContent = `\u2713 ${shortName}`;
				uploadBtn.style.color = "#10b981";
			}
			renderLivePreview();
		};
		reader.readAsDataURL(file);
	}

	const previewCardContainer = document.getElementById("previewCardContainer");
	const questionsList = document.getElementById("questionsList");
	const questionCountLabel = document.getElementById("questionCountLabel");
	// Device File Upload Handlers
	if (btnUploadBannerFile && fileBannerInput) {
		btnUploadBannerFile.addEventListener("click", () => fileBannerInput.click());
		fileBannerInput.addEventListener("change", (e) => {
			const file = e.target.files && e.target.files[0];
			if (!file) return;
			handleThemeImageFile(
				file,
				themeBannerUrl,
				btnUploadBannerFile,
				document.getElementById("regBannerUploadHost"),
				"banner"
			);
			fileBannerInput.value = "";
		});
	}

	if (btnUploadPageBgFile && filePageBgInput) {
		btnUploadPageBgFile.addEventListener("click", () => filePageBgInput.click());
		filePageBgInput.addEventListener("change", (e) => {
			const file = e.target.files && e.target.files[0];
			if (!file) return;
			handleThemeImageFile(
				file,
				themePageBgUrl,
				btnUploadPageBgFile,
				document.getElementById("regBgUploadHost"),
				"background"
			);
			filePageBgInput.value = "";
		});
	}

	if (btnApplyPresetBanner && themeBannerUrl) {
		btnApplyPresetBanner.addEventListener("click", () => {
			themeBannerUrl.value = "https://images.unsplash.com/photo-1540575467063-178a50c2df87?auto=format&fit=crop&q=80&w=1000";
			renderLivePreview();
		});
	}

	if (themePresetSelect) {
		themePresetSelect.addEventListener("change", (e) => {
			const val = e.target.value;
			if (val === "dark_cyber") {
				themePrimaryColor.value = "#3b82f6";
				themePageBgColor.value = "#0f172a";
				themeCardBgColor.value = "#1e293b";
				if (themePageBgUrl) themePageBgUrl.value = "";
			} else if (val === "midnight_blue") {
				themePrimaryColor.value = "#6366f1";
				themePageBgColor.value = "#1e1b4b";
				themeCardBgColor.value = "#312e81";
				if (themePageBgUrl) themePageBgUrl.value = "";
			} else if (val === "sunset_gradient") {
				themePrimaryColor.value = "#f59e0b";
				themePageBgColor.value = "#fae8ff";
				themeCardBgColor.value = "#ffffff";
				if (themePageBgUrl) themePageBgUrl.value = "";
			} else if (val === "emerald_fresh") {
				themePrimaryColor.value = "#10b981";
				themePageBgColor.value = "#f0fdf4";
				themeCardBgColor.value = "#ffffff";
				if (themePageBgUrl) themePageBgUrl.value = "";
			} else {
				themePrimaryColor.value = "#2563eb";
				themePageBgColor.value = "#f8fafc";
				themeCardBgColor.value = "#ffffff";
				if (themePageBgUrl) themePageBgUrl.value = "";
			}
			renderLivePreview();
		});
	}

	if (themeBannerUrl) themeBannerUrl.addEventListener("input", () => {
		// User typed manually \u2014 clear stored upload data so typed URL is used
		delete themeBannerUrl.dataset.uploadSrc;
		renderLivePreview();
	});
	if (themePageBgUrl) themePageBgUrl.addEventListener("input", () => {
		delete themePageBgUrl.dataset.uploadSrc;
		renderLivePreview();
	});
	if (themePageBgColor) themePageBgColor.addEventListener("input", renderLivePreview);
	if (themeCardBgColor) themeCardBgColor.addEventListener("input", renderLivePreview);

	const btnSaveDraftForm = document.getElementById("btnSaveDraftForm");
	const btnPublishForm = document.getElementById("btnPublishForm");
	const formStatusBadge = document.getElementById("formStatusBadge");
	const formVersionBadge = document.getElementById("formVersionBadge");

	// Live Preview Elements
	const previewHeader = document.getElementById("previewHeader");
	const previewTitle = document.getElementById("previewTitle");
	const previewDesc = document.getElementById("previewDesc");
	const previewRenderedForm = document.getElementById("previewRenderedForm");
	const previewSubmitBtn = document.getElementById("previewSubmitBtn");
	const livePreviewWrapper = document.getElementById("livePreviewWrapper");

	// Submissions Elements
	const submissionsTableBody = document.getElementById("submissionsTableBody");
	const submissionsSearch = document.getElementById("submissionsSearch");
	const submissionsStatusFilter = document.getElementById("submissionsStatusFilter");
	const submissionsFromDate = document.getElementById("submissionsFromDate");
	const submissionsToDate = document.getElementById("submissionsToDate");
	const btnResetFilters = document.getElementById("btnResetFilters");
	const btnRefreshSubmissions = document.getElementById("btnRefreshSubmissions");
	const btnExportCSV = document.getElementById("btnExportCSV");
	const kpiTotalSubmissions = document.getElementById("kpiTotalSubmissions");
	const kpiCompletionRate = document.getElementById("kpiCompletionRate");
	const kpiAvgTime = document.getElementById("kpiAvgTime");
	const submissionsTableHead = document.getElementById("submissionsTableHead");

	// Form State
	let formId = null;
	let version = 1;
	let isPublished = false;

	let sections = [];
	let activeSectionId = "sec_main";
	let questions = [];
	applyImportedSchema(DEFAULT_QUESTIONS.map(function (q) {
		return Object.assign({}, q, q.options ? { options: q.options.slice() } : null);
	}));

	let theme = {
		primary_color: "#2563eb",
		bg_color: "#f8fafc",
		border_radius: "8px"
	};

	let allSubmissionsData = [];
	let submissionQuestionColumns = [];

	// \u2500\u2500 Sub-Tab Switcher \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
	function styleSubTab(tab, active) {
		if (!tab) return;
		tab.classList.toggle("active", active);
		tab.setAttribute("aria-selected", active ? "true" : "false");
	}

	function showRegistrationSubView(view) {
		if (subViewBuilder) subViewBuilder.style.display = view === "builder" ? "block" : "none";
		if (subViewSubmissions) subViewSubmissions.style.display = view === "submissions" ? "block" : "none";
		if (subViewCancellations) subViewCancellations.style.display = view === "cancellations" ? "block" : "none";
		styleSubTab(subTabBuilder, view === "builder");
		styleSubTab(subTabSubmissions, view === "submissions");
		styleSubTab(subTabCancellations, view === "cancellations");
		if (view === "submissions") loadSubmissionsData();
		if (view === "cancellations") loadCancellationRequests();
	}

	if (subTabBuilder) {
		subTabBuilder.addEventListener("click", () => showRegistrationSubView("builder"));
	}
	if (subTabSubmissions) {
		subTabSubmissions.addEventListener("click", () => showRegistrationSubView("submissions"));
	}
	if (subTabCancellations) {
		subTabCancellations.addEventListener("click", () => showRegistrationSubView("cancellations"));
	}

	// \u2500\u2500 Render Left Builder Questions List \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
	// Must match the single-column builder breakpoint in organizer-dashboard.css
	const COMPACT_BUILDER_QUERY = "(max-width: 860px)";
	const PREVIEW_DOCK_KEY = "jod_reg_preview_dock";
	const QUESTION_TYPE_LABELS = {
		short_answer: "Short Answer",
		paragraph: "Paragraph",
		email: "Email Address",
		phone: "Phone Number",
		dropdown: "Dropdown Select",
		integrated_dropdown: "Integrated Dropdown (Excel)",
		radio: "Multiple Choice",
		checkbox: "Checkboxes",
		date: "Date Picker",
		file_upload: "File Upload",
		address: "Address Block",
		terms: "Terms Checkbox"
	};

	function sdmColumns() {
		if (window.JodDataMapping && typeof window.JodDataMapping.getColumns === "function") {
			return window.JodDataMapping.getColumns() || [];
		}
		return [];
	}
	let expandedQuestionId = null;
	let focusedPreviewQid = null;

	function isCompactBuilder() {
		return !!(window.matchMedia && window.matchMedia(COMPACT_BUILDER_QUERY).matches);
	}

	function supportsCharRange(type) {
		return type === "short_answer" || type === "paragraph";
	}

	function normalizeCharLimits(q) {
		if (!q || !supportsCharRange(q.type)) {
			if (q) {
				delete q.min_length;
				delete q.max_length;
			}
			return { min: null, max: null };
		}
		let min = q.min_length != null && q.min_length !== "" ? parseInt(q.min_length, 10) : null;
		let max = q.max_length != null && q.max_length !== "" ? parseInt(q.max_length, 10) : null;
		if (min != null && (!Number.isFinite(min) || min < 0)) min = null;
		if (max != null && (!Number.isFinite(max) || max < 1)) max = null;
		if (min != null && max != null && min > max) {
			const t = min;
			min = max;
			max = t;
		}
		if (min != null) q.min_length = min;
		else delete q.min_length;
		if (max != null) q.max_length = max;
		else delete q.max_length;
		return { min, max };
	}

	function charLimitAttrs(q) {
		const { min, max } = normalizeCharLimits(q);
		let attrs = "";
		if (min != null) attrs += ` minlength="${min}"`;
		if (max != null) attrs += ` maxlength="${max}"`;
		return attrs;
	}

	function charLimitHint(q) {
		const { min, max } = normalizeCharLimits(q);
		if (min != null && max != null) return `${min}\u2013${max} characters`;
		if (min != null) return `At least ${min} characters`;
		if (max != null) return `Up to ${max} characters`;
		return "";
	}

	function buildCharRangePanelHtml(q) {
		if (!supportsCharRange(q.type)) return "";
		const { min, max } = normalizeCharLimits(q);
		return `
			<div class="q-char-range-box" style="margin-top:0.85rem;padding:0.85rem 1rem;border:1px solid #e2e8f0;border-radius:10px;background:#f8fafc;">
				<label style="font-weight:700;font-size:0.85rem;color:#0f172a;display:block;margin-bottom:0.55rem;">Character range (optional)</label>
				<div style="display:grid;grid-template-columns:1fr 1fr;gap:0.75rem;">
					<div class="setup-form-group" style="margin:0;">
						<label style="font-size:0.78rem;">Minimum</label>
						<input type="number" class="setup-input q-min-length" min="0" step="1" value="${min != null ? min : ""}" placeholder="e.g. 2" style="padding-left:0.8rem;" />
					</div>
					<div class="setup-form-group" style="margin:0;">
						<label style="font-size:0.78rem;">Maximum</label>
						<input type="number" class="setup-input q-max-length" min="1" step="1" value="${max != null ? max : ""}" placeholder="e.g. 100" style="padding-left:0.8rem;" />
					</div>
				</div>
				<p style="margin:0.45rem 0 0;font-size:0.75rem;color:#64748b;">Leave blank for no limit. Attendees see a live character count when a max is set.</p>
			</div>
		`;
	}

	function questionSummaryMeta(q) {
		const bits = [QUESTION_TYPE_LABELS[q.type] || q.type];
		if (q.required) bits.push("Required");
		const hint = charLimitHint(q);
		if (hint) bits.push(hint);
		if (q.show_if && q.show_if.enabled && q.show_if.question_id) bits.push("Conditional");
		return bits.join(" \u00b7 ");
	}

	function normalizeShowIf(q) {
		if (!q.show_if || typeof q.show_if !== "object") {
			q.show_if = { enabled: false, question_id: "", operator: "is", values: [] };
			return q.show_if;
		}
		const values = Array.isArray(q.show_if.values)
			? q.show_if.values
			: (q.show_if.equals != null && String(q.show_if.equals).trim()
				? [String(q.show_if.equals).trim()]
				: []);
		const op = String(q.show_if.operator || "is").toLowerCase() === "is_not" ? "is_not" : "is";
		q.show_if = {
			enabled: !!q.show_if.enabled,
			question_id: q.show_if.question_id || "",
			operator: op,
			values: values.map((v) => String(v == null ? "" : v).trim()).filter(Boolean),
		};
		return q.show_if;
	}

	function getShowIfControllers(excludeId) {
		return (questions || []).filter((cand) =>
			cand &&
			cand.id &&
			cand.id !== excludeId &&
			["dropdown", "radio", "integrated_dropdown"].includes(cand.type)
		);
	}

	function buildShowIfPanelHtml(q) {
		const rule = normalizeShowIf(q);
		const controllers = getShowIfControllers(q.id);
		const source = controllers.find((c) => c.id === rule.question_id) || null;
		const sourceOptions = source && Array.isArray(source.options) ? source.options.filter((o) => String(o || "").trim()) : [];
		const selected = new Set((rule.values || []).map((v) => String(v).trim().toLowerCase()));
		const isNot = rule.operator === "is_not";
		const controllerOpts = controllers.length
			? controllers.map((c) => {
				const label = (c.title || c.id) + " (" + (QUESTION_TYPE_LABELS[c.type] || c.type) + ")";
				return `<option value="${String(c.id).replace(/"/g, "&quot;")}" ${c.id === rule.question_id ? "selected" : ""}>${label.replace(/</g, "&lt;")}</option>`;
			}).join("")
			: `<option value="">No dropdown / radio questions yet</option>`;

		let valuesHtml = "";
		if (!rule.question_id || !source) {
			valuesHtml = `<p style="margin:0;font-size:0.8rem;color:#64748b;">Pick the question whose answer controls this one (e.g. Position).</p>`;
		} else if (source.type === "integrated_dropdown" || !sourceOptions.length) {
			valuesHtml = `
				<label style="font-size:0.78rem;font-weight:700;color:#475569;display:block;margin-bottom:0.35rem;">${isNot ? "Value to exclude" : "Value that shows this question"}</label>
				<input type="text" class="setup-input q-show-if-text" value="${(rule.values[0] || "").replace(/"/g, "&quot;")}" placeholder="e.g. Rotarian" style="padding-left:0.8rem;" />
				<p style="margin:0.35rem 0 0;font-size:0.75rem;color:#64748b;">Enter the option text exactly as attendees see it.</p>
			`;
		} else {
			valuesHtml = `
				<label style="font-size:0.78rem;font-weight:700;color:#475569;display:block;margin-bottom:0.35rem;">${isNot ? "These answers hide this question (show for everything else)" : "Show this question when answer is any of"}</label>
				<div class="q-show-if-checks" style="display:flex;flex-direction:column;gap:0.35rem;max-height:160px;overflow:auto;">
					${sourceOptions.map((opt) => {
						const safe = String(opt).replace(/"/g, "&quot;");
						const checked = selected.has(String(opt).trim().toLowerCase()) ? "checked" : "";
						return `<label style="font-size:0.84rem;font-weight:600;color:#334155;display:flex;align-items:center;gap:0.4rem;cursor:pointer;">
							<input type="checkbox" class="q-show-if-value" value="${safe}" ${checked} />
							<span>${String(opt).replace(/</g, "&lt;")}</span>
						</label>`;
					}).join("")}
				</div>
			`;
		}

		return `
			<div class="q-show-if-box" style="margin-top:0.85rem;padding:0.85rem 1rem;border:1px solid #e2e8f0;border-radius:10px;background:#f8fafc;">
				<label style="font-weight:700;font-size:0.85rem;cursor:pointer;display:flex;align-items:center;gap:0.45rem;color:#0f172a;">
					<input type="checkbox" class="q-show-if-enable" ${rule.enabled ? "checked" : ""} />
					Show / hide based on another answer
				</label>
				<div class="q-show-if-rules" ${rule.enabled ? "" : "hidden"} style="margin-top:0.75rem;flex-direction:column;gap:0.65rem;${rule.enabled ? "display:flex;" : "display:none;"}">
					<div>
						<label style="font-size:0.78rem;font-weight:700;color:#475569;display:block;margin-bottom:0.35rem;">When this question</label>
						<select class="setup-select q-show-if-source" style="padding:0.4rem 0.7rem;font-size:0.85rem;font-weight:700;border-radius:8px;" ${controllers.length ? "" : "disabled"}>
							<option value="">— Select question —</option>
							${controllerOpts}
						</select>
					</div>
					<div>
						<label style="font-size:0.78rem;font-weight:700;color:#475569;display:block;margin-bottom:0.35rem;">Condition</label>
						<select class="setup-select q-show-if-operator" style="padding:0.4rem 0.7rem;font-size:0.85rem;font-weight:700;border-radius:8px;">
							<option value="is" ${!isNot ? "selected" : ""}>Is (equals)</option>
							<option value="is_not" ${isNot ? "selected" : ""}>Is not</option>
						</select>
					</div>
					<div class="q-show-if-values">${valuesHtml}</div>
					<p style="margin:0;font-size:0.75rem;color:#64748b;">Example: Club Name → Position <strong>is</strong> Rotarian. Manual club/name field → Position <strong>is not</strong> Rotarian.</p>
				</div>
			</div>
		`;
	}

	function scrollPreviewTo(target) {
		if (!livePreviewWrapper || !livePreviewWrapper.clientHeight) return;
		const top = target
			? livePreviewWrapper.scrollTop + target.getBoundingClientRect().top - livePreviewWrapper.getBoundingClientRect().top - 16
			: 0;
		livePreviewWrapper.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
	}

	function focusPreviewQuestion(qid) {
		focusedPreviewQid = qid;
		if (!previewRenderedForm) return;
		let target = null;
		previewRenderedForm.querySelectorAll("[data-qid]").forEach((group) => {
			const on = group.dataset.qid === qid;
			group.classList.toggle("is-preview-focus", on);
			if (on) target = group;
		});
		if (target) scrollPreviewTo(target);
	}

	function setExpandedQuestion(qid, scrollCard) {
		expandedQuestionId = qid;
		const listEl = document.getElementById("questionsList");
		if (!listEl) return;
		listEl.querySelectorAll(".builder-question-card").forEach((card) => {
			const open = card.dataset.qid === qid;
			card.classList.toggle("is-expanded", open);
			card.querySelector(".q-card-summary")?.setAttribute("aria-expanded", open ? "true" : "false");
			if (open && scrollCard && isCompactBuilder()) card.scrollIntoView({ behavior: "smooth", block: "start" });
		});
		if (qid) focusPreviewQuestion(qid);
	}

	const DEFAULT_OPTION_RE = /^option\s*\d+$/i;

	/* One option per line or tab cell; strips bullets / numbering ("1.", "a)", "-", "\u2022"). */
	function splitOptionLines(text) {
		return String(text || "")
			.split(/\r?\n|\r|\t/)
			.map((line) => line.replace(/^\s*(?:[-*\u2022\u25AA\u25E6\u2013\u2014]+|\(?\d{1,3}[.)\]]|\(?[a-zA-Z][.)\]])\s+/, "").trim())
			.filter(Boolean)
			.map((line) => line.slice(0, 200));
	}

	function dedupeOptions(list) {
		const seen = new Set();
		return list.filter((opt) => {
			const key = String(opt || "").trim().toLowerCase();
			if (!key || seen.has(key)) return false;
			seen.add(key);
			return true;
		});
	}

	/* Paste into option oIdx: placeholders are replaced, real options kept. Returns the index to focus. */
	function insertOptionLines(q, oIdx, lines) {
		const current = Array.isArray(q.options) ? q.options.slice() : [];
		const allDefault = current.every((opt) => !String(opt || "").trim() || DEFAULT_OPTION_RE.test(String(opt).trim()));
		if (allDefault) {
			q.options = dedupeOptions(lines);
			return q.options.length - 1;
		}
		const here = String(current[oIdx] || "").trim();
		const replaceHere = !here || DEFAULT_OPTION_RE.test(here);
		const before = current.slice(0, oIdx);
		const after = current.slice(oIdx + 1);
		const middle = replaceHere ? lines : [current[oIdx]].concat(lines);
		const existing = new Set(before.concat(after).map((o) => String(o || "").trim().toLowerCase()));
		const fresh = dedupeOptions(middle).filter((o, i) => (!replaceHere && i === 0) || !existing.has(o.toLowerCase()));
		q.options = before.concat(fresh, after);
		return before.length + fresh.length - 1;
	}

	function focusOptionInput(qid, idx) {
		const input = document.querySelector(`.builder-question-card[data-qid="${CSS.escape(String(qid))}"] .q-option-input[data-opt-idx="${idx}"]`);
		if (input) {
			input.focus();
			const end = input.value.length;
			try { input.setSelectionRange(end, end); } catch (_) {}
		}
	}

	function persistActiveSectionQuestions() {
		ensureSectionsFromQuestions();
		sections.forEach((s) => {
			if (s.id === activeSectionId) s.questions = questions;
		});
	}

	function renderSectionsBar() {
		const bar = document.getElementById("formSectionsBar");
		if (!bar) return;
		ensureSectionsFromQuestions();
		persistActiveSectionQuestions();
		bar.innerHTML = sections.map((sec) => {
			const active = sec.id === activeSectionId;
			return `
				<div class="form-section-chip" data-sec-id="${sec.id}" style="display:flex;flex-wrap:wrap;align-items:center;gap:0.55rem;padding:0.65rem 0.75rem;border:1.5px solid ${active ? "#2563eb" : "#e2e8f0"};border-radius:10px;background:${active ? "#eff6ff" : "#f8fafc"};">
					<button type="button" class="sec-select-btn" data-sec-id="${sec.id}" style="border:none;background:transparent;font-weight:800;color:#0f172a;cursor:pointer;padding:0;text-align:left;">${(sec.title || "Section").replace(/</g, "&lt;")}</button>
					<label style="display:inline-flex;align-items:center;gap:0.35rem;font-size:0.78rem;color:#475569;font-weight:600;cursor:pointer;">
						<input type="checkbox" class="sec-repeat-toggle" data-sec-id="${sec.id}" ${sec.repeat_per_ticket ? "checked" : ""} />
						Duplicate this form for each ticket
					</label>
					<input type="text" class="setup-input sec-title-input" data-sec-id="${sec.id}" value="${String(sec.title || "").replace(/"/g, "&quot;")}" placeholder="Section title" style="flex:1;min-width:140px;padding:0.35rem 0.55rem;font-size:0.85rem;" />
					${sections.length > 1 ? `<button type="button" class="sec-remove-btn" data-sec-id="${sec.id}" title="Remove section" style="border:none;background:#fee2e2;color:#b91c1c;border-radius:6px;width:1.85rem;height:1.85rem;cursor:pointer;font-weight:800;">×</button>` : ""}
				</div>`;
		}).join("");
		bar.querySelectorAll(".sec-select-btn").forEach((btn) => {
			btn.addEventListener("click", () => {
				persistActiveSectionQuestions();
				activeSectionId = btn.getAttribute("data-sec-id");
				syncQuestionsAlias();
				renderBuilderQuestions();
				renderLivePreview();
			});
		});
		bar.querySelectorAll(".sec-title-input").forEach((input) => {
			input.addEventListener("input", () => {
				const sec = sections.find((s) => s.id === input.getAttribute("data-sec-id"));
				if (sec) sec.title = input.value;
				renderLivePreview();
			});
			input.addEventListener("focus", () => {
				persistActiveSectionQuestions();
				activeSectionId = input.getAttribute("data-sec-id");
				syncQuestionsAlias();
				renderBuilderQuestions();
			});
		});
		bar.querySelectorAll(".sec-repeat-toggle").forEach((cb) => {
			cb.addEventListener("change", () => {
				const sec = sections.find((s) => s.id === cb.getAttribute("data-sec-id"));
				if (sec) sec.repeat_per_ticket = !!cb.checked;
				renderSectionsBar();
				renderLivePreview();
			});
		});
		bar.querySelectorAll(".sec-remove-btn").forEach((btn) => {
			btn.addEventListener("click", () => {
				if (sections.length <= 1) return;
				persistActiveSectionQuestions();
				const id = btn.getAttribute("data-sec-id");
				sections = sections.filter((s) => s.id !== id);
				if (activeSectionId === id) activeSectionId = sections[0].id;
				syncQuestionsAlias();
				renderBuilderQuestions();
				renderLivePreview();
			});
		});
	}

	function renderBuilderQuestions() {
		ensureSectionsFromQuestions();
		syncQuestionsAlias();
		if (!questions || !Array.isArray(questions) || questions.length === 0) {
			questions = DEFAULT_QUESTIONS.map(function (q) {
				return Object.assign({}, q, q.options ? { options: q.options.slice() } : null);
			});
			persistActiveSectionQuestions();
		}

		renderSectionsBar();

		const countEl = document.getElementById("questionCountLabel");
		if (countEl) countEl.textContent = flattenAllQuestions().length;

		const wizardPreview = document.getElementById("manageWizardQuestionsPreview");
		if (wizardPreview) {
			wizardPreview.innerHTML = questions.map((q, idx) => `
				<div style="display:flex; justify-content:space-between; align-items:center; ${idx < questions.length - 1 ? 'border-bottom:1px solid #f1f5f9; padding-bottom:0.4rem;' : ''} font-size:0.85rem; font-weight:700; color:#334155;">
					<span>${q.title || ('Question ' + (idx + 1))} ${q.required ? '<span style="color:#ef4444;">*</span>' : ''}</span>
					<span style="background:#eff6ff; color:#2563eb; padding:0.15rem 0.5rem; border-radius:4px; font-size:0.75rem;">${q.type}</span>
				</div>
			`).join('');
		}

		const listEl = document.getElementById("questionsList");
		if (!listEl) return;
		listEl.innerHTML = "";

		questions.forEach((q, idx) => {
			try {
				if (!q) return;
				if (!q.id) q.id = "q_" + idx;
				if (!q.type) q.type = "short_answer";
				if (!q.title) q.title = `Question ${idx + 1}`;
				if (!q.placeholder) q.placeholder = "";
				if (!q.help_text) q.help_text = "";
				if (typeof q.required !== "boolean") q.required = false;
				normalizeShowIf(q);
				normalizeCharLimits(q);

				const hasOptions = ["dropdown", "radio", "checkbox"].includes(q.type);
				const isIntegrated = q.type === "integrated_dropdown";
				if (hasOptions && (!q.options || !Array.isArray(q.options))) {
					q.options = ["Option 1", "Option 2"];
				}
				if (isIntegrated) {
					q.options = [];
				}
				const excelCols = sdmColumns();
				const colOptionsHtml = excelCols.length
					? excelCols.map((c) => {
						const sel = q.smart_column_id === c.id ? " selected" : "";
						return `<option value="${String(c.id).replace(/"/g, "&quot;")}"${sel}>${String(c.column_name || "").replace(/</g, "&lt;")}</option>`;
					}).join("")
					: `<option value="" disabled>Upload Excel in Smart Data Mapping first</option>`;

				const card = document.createElement("div");
				card.className = "builder-question-card";
				card.dataset.qid = q.id;
				const isExpanded = q.id === expandedQuestionId;
				card.classList.toggle("is-expanded", isExpanded);

				const titleStr = String(q.title || '').replace(/"/g, '&quot;');
				const placeholderStr = String(q.placeholder || '').replace(/"/g, '&quot;');
				const helpStr = String(q.help_text || '').replace(/"/g, '&quot;');

				card.innerHTML = `
					<button type="button" class="q-card-summary" aria-expanded="${isExpanded ? 'true' : 'false'}">
						<span class="builder-q-badge">Q${idx + 1}</span>
						<span class="q-card-summary-text">
							<span class="q-card-summary-title"></span>
							<span class="q-card-summary-meta"></span>
						</span>
						<span class="q-card-chevron" aria-hidden="true"></span>
					</button>
					<div class="q-card-body">
					<div class="q-card-head" style="display: flex; align-items: center; justify-content: space-between; gap: 0.8rem; border-bottom: 1px solid #f1f5f9; padding-bottom: 0.6rem;">
						<span class="builder-q-badge">Q${idx + 1}</span>
						
						<div class="q-card-type" style="display: flex; align-items: center; gap: 0.5rem; flex: 1;">
							<select class="setup-select q-type-select" style="padding: 0.4rem 0.7rem; font-size: 0.88rem; font-weight: 700; height: 40px; line-height: 1.3; max-width: 240px; border-radius: 8px;">
								<option value="short_answer" ${q.type === 'short_answer' ? 'selected' : ''}>Short Answer</option>
								<option value="paragraph" ${q.type === 'paragraph' ? 'selected' : ''}>Paragraph</option>
								<option value="email" ${q.type === 'email' ? 'selected' : ''}>Email Address</option>
								<option value="phone" ${q.type === 'phone' ? 'selected' : ''}>Phone Number</option>
								<option value="dropdown" ${q.type === 'dropdown' ? 'selected' : ''}>Dropdown Select</option>
								<option value="integrated_dropdown" ${q.type === 'integrated_dropdown' ? 'selected' : ''}>Integrated Dropdown (Excel)</option>
								<option value="radio" ${q.type === 'radio' ? 'selected' : ''}>Multiple Choice Radio</option>
								<option value="checkbox" ${q.type === 'checkbox' ? 'selected' : ''}>Checkboxes</option>
								<option value="date" ${q.type === 'date' ? 'selected' : ''}>Date Picker</option>
								<option value="file_upload" ${q.type === 'file_upload' ? 'selected' : ''}>File Upload</option>
								<option value="address" ${q.type === 'address' ? 'selected' : ''}>Address Block</option>
								<option value="terms" ${q.type === 'terms' ? 'selected' : ''}>Terms Checkbox</option>
							</select>
						</div>

						<div class="q-card-actions" style="display: flex; align-items: center; gap: 0.4rem;">
							<button type="button" class="btn-move-up" title="Move Up" ${idx === 0 ? 'disabled' : ''} style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:6px; padding:0.25rem 0.5rem; cursor:pointer; font-weight:700;${idx === 0 ? ' opacity:0.3;' : ''}">\u2191</button>
							<button type="button" class="btn-move-down" title="Move Down" ${idx === questions.length - 1 ? 'disabled' : ''} style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:6px; padding:0.25rem 0.5rem; cursor:pointer; font-weight:700;${idx === questions.length - 1 ? ' opacity:0.3;' : ''}">\u2193</button>
							<button type="button" class="btn-duplicate-q" title="Duplicate Question" style="background:#eff6ff; border:1px solid #bfdbfe; color:#2563eb; border-radius:6px; padding:0.25rem 0.65rem; cursor:pointer; font-weight:700; font-size:0.8rem;">Copy</button>
							<button type="button" class="btn-delete-q" title="Delete Question" style="background:#fef2f2; border:1px solid #fecaca; color:#dc2626; border-radius:6px; padding:0.25rem 0.65rem; cursor:pointer; font-weight:700; font-size:0.8rem;">Delete</button>
						</div>
					</div>

					<div class="setup-grid-2">
						<div class="setup-form-group">
							<label>Question Title</label>
							<input type="text" class="setup-input q-title-input" value="${titleStr}" placeholder="Enter question..." style="padding-left: 0.8rem;" />
						</div>
						<div class="setup-form-group">
							<label>Placeholder Text</label>
							<input type="text" class="setup-input q-placeholder-input" value="${placeholderStr}" placeholder="e.g. Enter value" style="padding-left: 0.8rem;" />
						</div>
					</div>

					<div class="q-card-help-row" style="display: flex; align-items: center; justify-content: space-between; gap: 1rem;">
						<div class="setup-form-group" style="flex: 1;">
							<label>Help Text / Description (Optional)</label>
							<input type="text" class="setup-input q-help-input" value="${helpStr}" placeholder="Helper guidance..." style="padding-left: 0.8rem;" />
						</div>
						<div class="q-card-required" style="display: flex; align-items: center; gap: 0.5rem; margin-top: 1.2rem;">
							<label style="font-weight: 700; font-size: 0.85rem; cursor: pointer;">
								<input type="checkbox" class="q-required-check" ${q.required ? 'checked' : ''} /> Required
							</label>
						</div>
					</div>

					${buildCharRangePanelHtml(q)}

					${buildShowIfPanelHtml(q)}

					${isIntegrated ? `
						<div class="q-options-box" style="border-color:#bfdbfe;background:#eff6ff;">
							<label style="font-size: 0.82rem; font-weight: 700; color: #1e40af; margin-bottom: 0.5rem; display: block;">Excel column (title auto-fills)</label>
							<select class="setup-select q-smart-column-select" style="padding: 0.45rem 0.7rem; font-size: 0.88rem; font-weight: 700; border-radius: 8px;">
								<option value="">— Select column —</option>
								${colOptionsHtml}
							</select>
							<label style="display:flex;align-items:center;gap:0.45rem;margin-top:0.75rem;font-size:0.85rem;font-weight:700;color:#1e40af;cursor:pointer;">
								<input type="checkbox" class="q-allow-other-check" ${q.allow_other ? "checked" : ""} />
								Allow “Other” (attendees can type a custom value)
							</label>
							<p class="q-options-tip" style="color:#1d4ed8;">Pick Club Name here, add another Integrated Dropdown for Member Name, set relationship Club → Name in Smart Data Mapping, then Activate. Selecting a club will show only that club’s names.</p>
						</div>
					` : ''}

					${hasOptions ? `
						<div class="q-options-box">
							<label style="font-size: 0.82rem; font-weight: 700; color: #475569; margin-bottom: 0.5rem; display: block;">Options List</label>
							<div class="q-options-container" style="display: flex; flex-direction: column; gap: 0.4rem;">
								${(q.options || ["Option 1"]).map((opt, oIdx) => `
									<div style="display: flex; gap: 0.4rem; align-items: center;">
										<input type="text" class="setup-input q-option-input" value="${String(opt || '').replace(/"/g, '&quot;')}" style="height: 36px; font-size: 0.85rem; padding-left: 0.8rem;" data-opt-idx="${oIdx}" />
										<button type="button" class="btn-del-option" data-opt-idx="${oIdx}" style="background: #fef2f2; border: 1px solid #fecaca; color: #dc2626; border-radius: 6px; padding: 0 0.5rem; height: 36px; cursor: pointer; font-weight: 700;">&times;</button>
									</div>
								`).join('')}
							</div>
							<div class="q-options-actions">
								<button type="button" class="btn-add-option">+ Add Option</button>
								<button type="button" class="btn-bulk-options" aria-expanded="false">Paste list</button>
							</div>
							<p class="q-options-tip">Tip: paste a list (one option per line, e.g. from Excel or Google Docs) into any option box and every line becomes its own option.</p>
							<div class="q-bulk-options" hidden>
								<textarea class="setup-input q-bulk-text" rows="6" placeholder="Paste or type one option per line"></textarea>
								<div class="q-bulk-row">
									<label class="q-bulk-replace"><input type="checkbox" class="q-bulk-replace-check" /> Replace current options</label>
									<button type="button" class="btn-bulk-apply">Add options</button>
								</div>
							</div>
						</div>
					` : ''}
					</div>
				`;

				const summaryTitle = card.querySelector(".q-card-summary-title");
				const summaryMeta = card.querySelector(".q-card-summary-meta");
				summaryTitle.textContent = q.title;
				summaryMeta.textContent = questionSummaryMeta(q);
				card.querySelector(".q-card-summary").addEventListener("click", () => {
					setExpandedQuestion(expandedQuestionId === q.id ? null : q.id, true);
				});

				// Event Listeners for Question Editing (Safely bound)
				card.querySelector(".q-type-select")?.addEventListener("change", (e) => {
					q.type = e.target.value;
					if (["dropdown", "radio", "checkbox"].includes(q.type) && !q.options) {
						q.options = ["Option 1", "Option 2"];
					}
					if (q.type === "integrated_dropdown") {
						q.options = [];
						if (!q.smart_column_id) {
							q.placeholder = q.placeholder || "Select an option";
						}
					} else {
						delete q.smart_column_id;
						delete q.smart_column_name;
						delete q.allow_other;
					}
					renderBuilderQuestions();
					renderLivePreview();
				});

				card.querySelector(".q-allow-other-check")?.addEventListener("change", (e) => {
					q.allow_other = !!e.target.checked;
					renderLivePreview();
				});

				card.querySelector(".q-smart-column-select")?.addEventListener("change", (e) => {
					const colId = e.target.value;
					const col = sdmColumns().find((c) => c.id === colId);
					q.smart_column_id = colId || "";
					q.smart_column_name = col ? col.column_name : "";
					q.smart_sort_order = col && col.sort_order
						? col.sort_order
						: (window.JodDataMapping && window.JodDataMapping.getSortForColumn
							? window.JodDataMapping.getSortForColumn(colId)
							: "alpha_asc");
					if (col && col.column_name) {
						q.title = col.column_name;
						const titleInput = card.querySelector(".q-title-input");
						if (titleInput) titleInput.value = col.column_name;
						summaryTitle.textContent = col.column_name;
					}
					q.options = [];
					renderLivePreview();
					if (window.JodDataMapping && typeof window.JodDataMapping.render === "function") {
						window.JodDataMapping.render();
					}
				});

				card.querySelector(".q-title-input")?.addEventListener("input", (e) => {
					q.title = e.target.value;
					summaryTitle.textContent = q.title;
					renderLivePreview();
				});

				card.querySelector(".q-placeholder-input")?.addEventListener("input", (e) => {
					q.placeholder = e.target.value;
					renderLivePreview();
				});

				card.querySelector(".q-help-input")?.addEventListener("input", (e) => {
					q.help_text = e.target.value;
					renderLivePreview();
				});

				card.querySelector(".q-required-check")?.addEventListener("change", (e) => {
					q.required = e.target.checked;
					summaryMeta.textContent = questionSummaryMeta(q);
					renderLivePreview();
				});

				const syncCharLimitsFromCard = () => {
					const minEl = card.querySelector(".q-min-length");
					const maxEl = card.querySelector(".q-max-length");
					q.min_length = minEl && minEl.value !== "" ? minEl.value : null;
					q.max_length = maxEl && maxEl.value !== "" ? maxEl.value : null;
					normalizeCharLimits(q);
					if (minEl) minEl.value = q.min_length != null ? q.min_length : "";
					if (maxEl) maxEl.value = q.max_length != null ? q.max_length : "";
					summaryMeta.textContent = questionSummaryMeta(q);
					renderLivePreview();
				};
				card.querySelector(".q-min-length")?.addEventListener("change", syncCharLimitsFromCard);
				card.querySelector(".q-max-length")?.addEventListener("change", syncCharLimitsFromCard);
				card.querySelector(".q-min-length")?.addEventListener("input", () => {
					summaryMeta.textContent = questionSummaryMeta(
						Object.assign({}, q, {
							min_length: card.querySelector(".q-min-length")?.value,
							max_length: card.querySelector(".q-max-length")?.value,
						})
					);
				});
				card.querySelector(".q-max-length")?.addEventListener("input", () => {
					summaryMeta.textContent = questionSummaryMeta(
						Object.assign({}, q, {
							min_length: card.querySelector(".q-min-length")?.value,
							max_length: card.querySelector(".q-max-length")?.value,
						})
					);
				});

				const showIfEnable = card.querySelector(".q-show-if-enable");
				const showIfRules = card.querySelector(".q-show-if-rules");
				const showIfSource = card.querySelector(".q-show-if-source");
				showIfEnable?.addEventListener("change", (e) => {
					normalizeShowIf(q);
					q.show_if.enabled = !!e.target.checked;
					if (showIfRules) {
						showIfRules.hidden = !q.show_if.enabled;
						showIfRules.style.display = q.show_if.enabled ? "flex" : "none";
					}
					summaryMeta.textContent = questionSummaryMeta(q);
					renderLivePreview();
				});
				showIfSource?.addEventListener("change", (e) => {
					normalizeShowIf(q);
					q.show_if.question_id = e.target.value || "";
					q.show_if.values = [];
					renderBuilderQuestions();
					renderLivePreview();
				});
				card.querySelector(".q-show-if-operator")?.addEventListener("change", (e) => {
					normalizeShowIf(q);
					q.show_if.operator = e.target.value === "is_not" ? "is_not" : "is";
					renderBuilderQuestions();
					renderLivePreview();
				});
				card.querySelectorAll(".q-show-if-value").forEach((cb) => {
					cb.addEventListener("change", () => {
						normalizeShowIf(q);
						q.show_if.values = Array.from(card.querySelectorAll(".q-show-if-value:checked")).map((el) => el.value);
						summaryMeta.textContent = questionSummaryMeta(q);
						renderLivePreview();
					});
				});
				card.querySelector(".q-show-if-text")?.addEventListener("input", (e) => {
					normalizeShowIf(q);
					const text = String(e.target.value || "").trim();
					q.show_if.values = text ? [text] : [];
					summaryMeta.textContent = questionSummaryMeta(q);
					renderLivePreview();
				});

				// Up / Down / Duplicate / Delete
				card.querySelector(".btn-move-up")?.addEventListener("click", () => {
					if (idx > 0) {
						const temp = questions[idx];
						questions[idx] = questions[idx - 1];
						questions[idx - 1] = temp;
						renderBuilderQuestions();
						renderLivePreview();
					}
				});

				card.querySelector(".btn-move-down")?.addEventListener("click", () => {
					if (idx < questions.length - 1) {
						const temp = questions[idx];
						questions[idx] = questions[idx + 1];
						questions[idx + 1] = temp;
						renderBuilderQuestions();
						renderLivePreview();
					}
				});

				card.querySelector(".btn-duplicate-q")?.addEventListener("click", () => {
					const dup = JSON.parse(JSON.stringify(q));
					dup.id = "q_" + Date.now();
					dup.title += " (Copy)";
					questions.splice(idx + 1, 0, dup);
					expandedQuestionId = dup.id;
					renderBuilderQuestions();
					renderLivePreview();
				});

				card.querySelector(".btn-delete-q")?.addEventListener("click", () => {
					if (questions.length > 1) {
						if (expandedQuestionId === q.id) expandedQuestionId = null;
						const removedId = q.id;
						questions.splice(idx, 1);
						questions.forEach((other) => {
							if (other && other.show_if && other.show_if.question_id === removedId) {
								other.show_if.enabled = false;
								other.show_if.question_id = "";
								other.show_if.values = [];
							}
						});
						renderBuilderQuestions();
						renderLivePreview();
					}
				});

				// Options Handlers
				if (hasOptions) {
					const optionInputs = card.querySelectorAll(".q-option-input");
					optionInputs.forEach(optInput => {
						optInput.addEventListener("input", (e) => {
							const oIdx = parseInt(e.target.getAttribute("data-opt-idx"));
							q.options[oIdx] = e.target.value;
							renderLivePreview();
						});
						optInput.addEventListener("paste", (e) => {
							const text = (e.clipboardData || window.clipboardData)?.getData("text") || "";
							const lines = splitOptionLines(text);
							if (lines.length < 2) return;
							e.preventDefault();
							const oIdx = parseInt(optInput.getAttribute("data-opt-idx"));
							const focusIdx = insertOptionLines(q, oIdx, lines);
							renderBuilderQuestions();
							renderLivePreview();
							focusOptionInput(q.id, focusIdx);
						});
						optInput.addEventListener("keydown", (e) => {
							if (e.key !== "Enter" || e.isComposing) return;
							e.preventDefault();
							const oIdx = parseInt(optInput.getAttribute("data-opt-idx"));
							q.options.splice(oIdx + 1, 0, "");
							renderBuilderQuestions();
							renderLivePreview();
							focusOptionInput(q.id, oIdx + 1);
						});
					});

					const bulkBtn = card.querySelector(".btn-bulk-options");
					const bulkBox = card.querySelector(".q-bulk-options");
					if (bulkBtn && bulkBox) {
						bulkBtn.addEventListener("click", () => {
							bulkBox.hidden = !bulkBox.hidden;
							bulkBtn.setAttribute("aria-expanded", String(!bulkBox.hidden));
							if (!bulkBox.hidden) bulkBox.querySelector(".q-bulk-text")?.focus();
						});
						bulkBox.querySelector(".btn-bulk-apply")?.addEventListener("click", () => {
							const lines = splitOptionLines(bulkBox.querySelector(".q-bulk-text")?.value || "");
							if (!lines.length) return;
							const replace = !!bulkBox.querySelector(".q-bulk-replace-check")?.checked;
							q.options = replace ? dedupeOptions(lines) : dedupeOptions((q.options || []).filter((o) => String(o || "").trim()).concat(lines));
							if (!q.options.length) q.options = ["Option 1"];
							renderBuilderQuestions();
							renderLivePreview();
							if (window.showNotification) window.showNotification(`\u2713 ${q.options.length} options in "${q.title || "this question"}".`);
						});
					}

					card.querySelectorAll(".btn-del-option").forEach(btn => {
						btn.addEventListener("click", (e) => {
							const oIdx = parseInt(e.target.getAttribute("data-opt-idx"));
							if (q.options.length > 1) {
								q.options.splice(oIdx, 1);
								renderBuilderQuestions();
								renderLivePreview();
							}
						});
					});

					const btnAddOpt = card.querySelector(".btn-add-option");
					if (btnAddOpt) {
						btnAddOpt.addEventListener("click", () => {
							q.options.push(`Option ${q.options.length + 1}`);
							renderBuilderQuestions();
							renderLivePreview();
						});
					}
				}

				listEl.appendChild(card);
			} catch (err) {
				console.error("Error rendering question card:", err);
			}
		});
	}

	// \u2500\u2500 Render Right Column Instant Live Preview \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
	function renderLivePreview() {
		if (!previewRenderedForm) return;

		// Update Header Title & Description
		if (previewTitle && builderFormTitle) previewTitle.textContent = builderFormTitle.value.trim() || "Event Registration Form";
		if (previewDesc && builderFormDesc) previewDesc.textContent = builderFormDesc.value.trim() || "";

		// Update Theme Styles, Page Background, Card Background & Banner Header Image
		const primary = themePrimaryColor ? themePrimaryColor.value : "#2563eb";
		const pageBg = themePageBgColor ? themePageBgColor.value : "#f8fafc";
		const cardBg = themeCardBgColor ? themeCardBgColor.value : "#ffffff";
		const radius = themeBorderRadius ? themeBorderRadius.value : "8px";
		// Use uploaded base64 data if available, otherwise use the typed URL value
		const bannerUrl = themeBannerUrl
			? (themeBannerUrl.dataset.uploadSrc || themeBannerUrl.value.trim())
			: "";
		const pageBgUrl = themePageBgUrl
			? (themePageBgUrl.dataset.uploadSrc || themePageBgUrl.value.trim())
			: "";

		// Outer Page Background — edge-to-edge full image (no side gaps, no crop)
		if (livePreviewWrapper) {
			livePreviewWrapper.style.backgroundColor = pageBg;
			if (pageBgUrl) {
				const safeBg = resolveUploadUrl(pageBgUrl).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
				livePreviewWrapper.style.backgroundImage = `url("${safeBg}")`;
				livePreviewWrapper.style.backgroundPosition = "center center";
				livePreviewWrapper.style.backgroundSize = "100% 100%";
				livePreviewWrapper.style.backgroundRepeat = "no-repeat";
			} else {
				livePreviewWrapper.style.backgroundImage = "none";
			}
			livePreviewWrapper.style.borderRadius = "14px";
		}

		// Inner Form Card Style
		if (previewCardContainer) {
			previewCardContainer.style.background = cardBg;
			previewCardContainer.style.borderRadius = radius;

			// Dark / Light text auto contrast
			const isDarkCard = cardBg.toLowerCase() === "#0f172a" || cardBg.toLowerCase() === "#1e293b" || cardBg.toLowerCase() === "#1e1b4b" || cardBg.toLowerCase() === "#312e81";
			const textColor = isDarkCard ? "#ffffff" : "#0f172a";
			const subTextColor = isDarkCard ? "#94a3b8" : "#64748b";

			if (previewTitle) previewTitle.style.color = textColor;
			if (previewDesc) previewDesc.style.color = subTextColor;
			previewCardContainer.style.color = textColor;
			previewCardContainer.dataset.previewScheme = isDarkCard ? "dark" : "light";
			if (livePreviewWrapper) livePreviewWrapper.dataset.previewScheme = isDarkCard ? "dark" : "light";
		}

		// Header Banner Image
		let previewBannerImg = document.getElementById("previewHeaderBannerImg");
		if (bannerUrl) {
			if (!previewBannerImg) {
				previewBannerImg = document.createElement("img");
				previewBannerImg.id = "previewHeaderBannerImg";
				previewBannerImg.style.width = "100%";
				previewBannerImg.style.height = "auto";
				previewBannerImg.style.display = "block";
				previewBannerImg.style.objectFit = "contain";
				previewBannerImg.style.objectPosition = "center";
				previewBannerImg.style.borderRadius = `${radius} ${radius} 0 0`;
				previewBannerImg.style.marginBottom = "1rem";
				if (previewHeader && previewHeader.parentNode) {
					previewHeader.parentNode.insertBefore(previewBannerImg, previewHeader);
				}
			}
			previewBannerImg.src = resolveUploadUrl(bannerUrl);
			previewBannerImg.style.display = "block";
		} else if (previewBannerImg) {
			previewBannerImg.style.display = "none";
		}

		if (previewHeader) previewHeader.style.borderBottomColor = primary;
		if (previewSubmitBtn) {
			previewSubmitBtn.style.background = primary;
			previewSubmitBtn.style.borderRadius = radius;
		}

		// Render preview: when a section repeats, sample qty=2 → Ticket 1 + Ticket 2 (not once+2)
		previewRenderedForm.innerHTML = "";
		persistActiveSectionQuestions();
		const fs = FS();
		const hasRepeat = sections.some((s) => s.repeat_per_ticket);
		const previewQty = hasRepeat ? 2 : 1;
		const previewBlocks = fs
			? fs.forPublishedRender({ sections: sections }, previewQty)
			: [{ section: { questions: questions, title: "Registration" }, ticketIndex: null, label: "", repeat: false, idPrefix: "" }];
		const flatForConditional = flattenAllQuestions();

		previewBlocks.forEach((block) => {
			const secQuestions = (block.section && block.section.questions) || [];
			const blockWrap = document.createElement("div");
			blockWrap.className = "pub-form-section" + (block.repeat ? " pub-form-section-repeat" : "");
			if (block.ticketIndex != null) blockWrap.dataset.ticketIndex = String(block.ticketIndex);
			if (block.label && (previewBlocks.length > 1 || block.repeat)) {
				const heading = document.createElement("div");
				heading.style.cssText = "font-size:0.78rem;font-weight:800;color:#2563eb;letter-spacing:0.04em;text-transform:uppercase;margin:0.35rem 0 0.15rem;";
				heading.textContent = block.label;
				blockWrap.appendChild(heading);
			}
			secQuestions.forEach((q) => {
			const fieldId = (block.idPrefix || "") + (q.id || "");
			const group = document.createElement("div");
			group.className = "setup-form-group";
			group.dataset.qid = q.id;
			group.setAttribute("data-question-group", "1");
			if (q.id === focusedPreviewQid && !block.idPrefix) group.classList.add("is-preview-focus");

			const reqSpan = q.required ? '<span style="color:#ef4444;">*</span>' : '';
			const limitHint = charLimitHint(q);
			const helpHtml = [
				q.help_text ? `<span style="font-size:0.75rem; color:#64748b; margin-top:0.1rem; display:block;">${q.help_text}</span>` : "",
				limitHint ? `<span style="font-size:0.72rem; color:#64748b; margin-top:0.15rem; display:block;">${limitHint}</span>` : "",
			].join("");
			const escAttr = (v) => String(v == null ? "" : v).replace(/"/g, "&quot;");
			const limitAttrs = charLimitAttrs(q);
			const counterHtml = supportsCharRange(q.type) && (q.max_length != null || q.min_length != null)
				? `<div class="char-count" data-for="${fieldId}" style="font-size:0.72rem;color:#64748b;text-align:right;margin-top:0.25rem;">0${q.max_length != null ? " / " + q.max_length : ""}</div>`
				: "";

			let fieldHtml = '';

			switch (q.type) {
				case 'short_answer':
					fieldHtml = `<input type="text" id="${fieldId}" name="${fieldId}" class="setup-input" placeholder="${escAttr(q.placeholder || '')}"${limitAttrs} style="border-radius:${radius}; border-color:#cbd5e1;" />${counterHtml}`;
					break;
				case 'email':
					fieldHtml = `<input type="email" id="${fieldId}" name="${fieldId}" class="setup-input" placeholder="${escAttr(q.placeholder || '')}" style="border-radius:${radius}; border-color:#cbd5e1;" />`;
					break;
				case 'phone':
					fieldHtml = `<input type="tel" id="${fieldId}" name="${fieldId}" class="setup-input" inputmode="numeric" autocomplete="tel" maxlength="10" pattern="[0-9]{10}" placeholder="${escAttr(q.placeholder || '10-digit mobile number')}" style="border-radius:${radius}; border-color:#cbd5e1;" /><span style="font-size:0.72rem;color:#64748b;margin-top:0.15rem;display:block;">Exactly 10 digits</span>`;
					break;
				case 'paragraph':
					fieldHtml = `<textarea id="${fieldId}" name="${fieldId}" class="setup-textarea" placeholder="${escAttr(q.placeholder || '')}"${limitAttrs} style="border-radius:${radius}; border-color:#cbd5e1; min-height:70px;"></textarea>${counterHtml}`;
					break;
				case 'address':
					fieldHtml = `<textarea id="${fieldId}" name="${fieldId}" class="setup-textarea" placeholder="${escAttr(q.placeholder || '')}" style="border-radius:${radius}; border-color:#cbd5e1; min-height:70px;"></textarea>`;
					break;
				case 'dropdown':
					fieldHtml = `
						<select id="${fieldId}" name="${fieldId}" class="setup-select" style="border-radius:${radius}; padding-left:0.8rem;">
							<option value="" disabled selected>${escAttr(q.placeholder || "-- Select an option --")}</option>
							${(q.options || []).map(opt => `<option value="${escAttr(opt)}">${String(opt == null ? "" : opt).replace(/</g, "&lt;")}</option>`).join('')}
						</select>
					`;
					break;
				case 'integrated_dropdown':
					fieldHtml = `
						<select id="${fieldId}" name="${fieldId}" data-qid="${q.id}" data-smart-column="${String(q.smart_column_id || '').replace(/"/g, '&quot;')}" class="setup-select smart-mapped-select" data-smart-mapped="1"${q.allow_other ? ' data-allow-other="1"' : ""} style="border-radius:${radius}; padding-left:0.8rem;">
							<option value="" disabled selected>${q.placeholder || (q.smart_column_name ? ('Loading ' + q.smart_column_name + '…') : 'Select…')}</option>
						</select>
					`;
					break;
				case 'radio':
					fieldHtml = `
						<div style="display:flex; flex-direction:column; gap:0.4rem; margin-top:0.2rem;">
							${(q.options || []).map(opt => `
								<label style="font-weight:600; font-size:0.88rem; cursor:pointer; display:flex; align-items:center; gap:0.4rem; color:#334155;">
									<input type="radio" name="${fieldId}" value="${escAttr(opt)}" /> ${String(opt == null ? "" : opt).replace(/</g, "&lt;")}
								</label>
							`).join('')}
						</div>
					`;
					break;
				case 'checkbox':
					fieldHtml = `
						<div style="display:flex; flex-direction:column; gap:0.4rem; margin-top:0.2rem;">
							${(q.options || []).map(opt => `
								<label style="font-weight:600; font-size:0.88rem; cursor:pointer; display:flex; align-items:center; gap:0.4rem; color:#334155;">
									<input type="checkbox" name="${fieldId}" value="${escAttr(opt)}" /> ${String(opt == null ? "" : opt).replace(/</g, "&lt;")}
								</label>
							`).join('')}
						</div>
					`;
					break;
				case 'date':
					fieldHtml = `<input type="date" id="${fieldId}" name="${fieldId}" class="setup-input" style="border-radius:${radius}; border-color:#cbd5e1;" />`;
					break;
				case 'file_upload':
					fieldHtml = `
						<div style="border:1.5px dashed #cbd5e1; background:#ffffff; border-radius:${radius}; padding:1rem; text-align:center;">
							<span style="font-weight:600; font-size:0.85rem; color:#2563eb;">Upload File \u2197</span>
						</div>
					`;
					break;
				case 'terms':
					fieldHtml = `
						<label style="font-weight:600; font-size:0.85rem; cursor:pointer; display:flex; align-items:center; gap:0.4rem; color:#334155;">
							<input type="checkbox" id="${fieldId}" name="${fieldId}" value="agreed" /> I agree to the terms and event policies.
						</label>
					`;
					break;
				default:
					fieldHtml = `<input type="text" id="${fieldId}" name="${fieldId}" class="setup-input" placeholder="${escAttr(q.placeholder || '')}" style="border-radius:${radius};" />`;
			}

			group.innerHTML = `
				<label style="font-size:0.88rem; font-weight:700; color:#0f172a;">${q.title} ${reqSpan}</label>
				${helpHtml}
				${fieldHtml}
			`;

			blockWrap.appendChild(group);
			});
			previewRenderedForm.appendChild(blockWrap);
		});

		wirePreviewIntegratedDropdowns();
		wirePreviewCharCounters();
		if (window.JodConditionalQuestions && typeof window.JodConditionalQuestions.init === "function") {
			window.JodConditionalQuestions.init({
				container: previewRenderedForm,
				schema: flatForConditional,
			});
		}
	}

	function wirePreviewCharCounters() {
		if (!previewRenderedForm) return;
		previewRenderedForm.querySelectorAll(".char-count[data-for]").forEach((counter) => {
			const field = previewRenderedForm.querySelector("#" + CSS.escape(counter.getAttribute("data-for") || ""));
			if (!field) return;
			const max = field.getAttribute("maxlength") ? parseInt(field.getAttribute("maxlength"), 10) : null;
			const update = () => {
				const n = String(field.value || "").length;
				counter.textContent = max != null && Number.isFinite(max) ? `${n} / ${max}` : String(n);
				counter.style.color = max != null && n >= max ? "#dc2626" : "#64748b";
			};
			field.addEventListener("input", update);
			update();
		});
		previewRenderedForm.querySelectorAll('input[type="tel"][maxlength="10"]').forEach((phoneEl) => {
			phoneEl.addEventListener("input", () => {
				const digits = String(phoneEl.value || "").replace(/\D/g, "").slice(0, 10);
				if (phoneEl.value !== digits) phoneEl.value = digits;
			});
		});
	}

	let previewSmartSeq = 0;
	function fillPreviewSelect(select, options, placeholder, disabled) {
		if (!select) return;
		if (window.JodDynamicDropdown && typeof window.JodDynamicDropdown.fillSelect === "function") {
			window.JodDynamicDropdown.fillSelect(select, options, placeholder, disabled);
			return;
		}
		const seen = new Set();
		const opts = [];
		(options || []).forEach((raw) => {
			const disp = String(raw == null ? "" : raw).replace(/\s+/g, " ").trim();
			const key = disp.toLowerCase();
			if (!disp || seen.has(key)) return;
			seen.add(key);
			opts.push(disp);
		});
		select.innerHTML = "";
		const ph = document.createElement("option");
		ph.value = "";
		ph.disabled = true;
		ph.selected = true;
		ph.textContent = placeholder || "-- Select an option --";
		select.appendChild(ph);
		opts.forEach((opt) => {
			const o = document.createElement("option");
			o.value = opt;
			o.textContent = opt;
			select.appendChild(o);
		});
		select.disabled = !!disabled;
		if (!disabled) select.removeAttribute("disabled");
	}

	async function wirePreviewIntegratedDropdowns() {
		persistActiveSectionQuestions();
		const integrated = flattenAllQuestions().filter((q) => q && q.type === "integrated_dropdown" && q.smart_column_id);
		if (!integrated.length || !previewRenderedForm) return;

		const seq = ++previewSmartSeq;
		const sourceId = window.JodDataMapping && window.JodDataMapping.getSourceId
			? window.JodDataMapping.getSourceId()
			: null;
		const apiRoot = getHostEventsApiBase().replace(/\/api\/host-events\/?$/, "");

		function previewSelectsFor(qid) {
			if (window.JodDynamicDropdown && typeof window.JodDynamicDropdown.findAllSelects === "function") {
				return window.JodDynamicDropdown.findAllSelects(previewRenderedForm, qid);
			}
			return Array.from(previewRenderedForm.querySelectorAll('select[data-qid="' + String(qid).replace(/"/g, '\\"') + '"]'));
		}

		// Build parent→child from Smart Data Mapping relationships (column ids)
		const colToQ = {};
		integrated.forEach((q) => { colToQ[q.smart_column_id] = q; });
		const parentColOf = {};
		const rels = (window.JodDataMapping && window.JodDataMapping.getRelationships
			? window.JodDataMapping.getRelationships()
			: []) || [];
		rels.forEach((r) => {
			if (r.parent_column_id && r.child_column_id && colToQ[r.parent_column_id] && colToQ[r.child_column_id]) {
				parentColOf[r.child_column_id] = r.parent_column_id;
			}
		});
		// Fallback: question order = parent → child when no explicit links yet
		if (!Object.keys(parentColOf).length && integrated.length >= 2) {
			for (let i = 1; i < integrated.length; i++) {
				parentColOf[integrated[i].smart_column_id] = integrated[i - 1].smart_column_id;
			}
		}

		const childrenOfQ = {};
		Object.keys(parentColOf).forEach((childCol) => {
			const parentQ = colToQ[parentColOf[childCol]];
			const childQ = colToQ[childCol];
			if (!parentQ || !childQ) return;
			if (!childrenOfQ[parentQ.id]) childrenOfQ[parentQ.id] = [];
			childrenOfQ[parentQ.id].push(childQ.id);
		});

		async function loadPreviewOptionsForSelect(q, select) {
			if (seq !== previewSmartSeq || !sourceId || !select) return;
			const parentCol = parentColOf[q.smart_column_id];
			const sort = q.smart_sort_order
				|| (window.JodDataMapping.getSortForColumn && window.JodDataMapping.getSortForColumn(q.smart_column_id))
				|| "alpha_asc";

			if (parentCol) {
				const parentQ = colToQ[parentCol];
				const scope = select.closest(".pub-form-section-repeat") || select.closest(".pub-form-section") || previewRenderedForm;
				let parentEl = parentQ ? scope.querySelector('select[data-qid="' + CSS.escape(parentQ.id) + '"]') : null;
				if (!parentEl && parentQ) {
					const parents = previewSelectsFor(parentQ.id);
					parentEl = parents.find((el) => {
						const s = el.closest(".pub-form-section-repeat");
						return !s;
					}) || parents[0] || null;
				}
				let pval = parentEl && parentEl.value ? String(parentEl.value).trim() : "";
				if (pval === "__other__" && parentQ) {
					const otherEl = document.getElementById((parentEl && parentEl.id ? parentEl.id : parentQ.id) + "__other");
					pval = otherEl ? String(otherEl.value || "").trim() : "";
				}
				if (!pval) {
					fillPreviewSelect(select, [], q.placeholder || "-- Select parent first --", true);
					return;
				}
				try {
					const url = `${apiRoot}/api/data-mapping/${sourceId}/unique-values/${encodeURIComponent(q.smart_column_id)}?limit=2000&sort_order=${encodeURIComponent(sort)}&filter_${encodeURIComponent(parentCol)}=${encodeURIComponent(pval)}`;
					const res = await authFetch(url);
					const data = await res.json().catch(() => ({}));
					if (seq !== previewSmartSeq) return;
					const opts = Array.isArray(data.options) ? data.options : [];
					fillPreviewSelect(
						select,
						opts,
						opts.length ? (q.placeholder || `Select ${q.title || "option"}`) : "No matching values for this selection",
						false
					);
				} catch (_) {
					fillPreviewSelect(select, [], "Unable to load options", true);
				}
				return;
			}

			try {
				const url = `${apiRoot}/api/data-mapping/${sourceId}/unique-values/${encodeURIComponent(q.smart_column_id)}?limit=2000&sort_order=${encodeURIComponent(sort)}`;
				const res = await authFetch(url);
				const data = await res.json().catch(() => ({}));
				if (seq !== previewSmartSeq) return;
				fillPreviewSelect(
					select,
					Array.isArray(data.options) ? data.options : [],
					q.placeholder || `Select ${q.title || q.smart_column_name || "option"}`,
					false
				);
			} catch (_) {
				fillPreviewSelect(select, [], "Unable to load options", true);
			}
		}

		async function loadPreviewOptions(q, sourceSelect) {
			let selects = previewSelectsFor(q.id);
			if (sourceSelect) {
				const srcScope = sourceSelect.closest(".pub-form-section-repeat");
				if (srcScope) {
					selects = selects.filter((el) => el.closest(".pub-form-section-repeat") === srcScope);
				}
			}
			for (const select of selects) {
				if (seq !== previewSmartSeq) return;
				await loadPreviewOptionsForSelect(q, select);
			}
		}

		if (!sourceId) {
			integrated.forEach((q) => {
				previewSelectsFor(q.id).forEach((select) => {
					fillPreviewSelect(select, [], "Upload Excel in Smart Data Mapping first", true);
				});
			});
			return;
		}

		// Initial load: roots get values; children stay locked until parent is chosen
		for (const q of integrated) {
			if (seq !== previewSmartSeq) return;
			await loadPreviewOptions(q);
		}

		// Keep latest relationship map for delegated change handler (survives re-render)
		previewRenderedForm._jodPreviewChildrenOfQ = childrenOfQ;
		previewRenderedForm._jodPreviewLoad = loadPreviewOptions;
		previewRenderedForm._jodPreviewIntegrated = integrated;

		if (!previewRenderedForm._jodPreviewChangeAttached) {
			previewRenderedForm._jodPreviewChangeAttached = true;
			previewRenderedForm.addEventListener("change", (ev) => {
				const t = ev.target;
				if (!t || t.tagName !== "SELECT") return;
				const qid = t.dataset.qid || t.id;
				const map = previewRenderedForm._jodPreviewChildrenOfQ || {};
				const list = previewRenderedForm._jodPreviewIntegrated || [];
				const load = previewRenderedForm._jodPreviewLoad;
				(map[qid] || []).forEach((cid) => {
					const childQ = list.find((x) => x.id === cid);
					if (childQ && load) load(childQ, t);
				});
			});
		}
	}

	// \u2500\u2500 Form Input Change Listeners \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
	if (builderFormTitle) builderFormTitle.addEventListener("input", renderLivePreview);
	if (builderFormDesc) builderFormDesc.addEventListener("input", renderLivePreview);
	if (themePrimaryColor) themePrimaryColor.addEventListener("input", renderLivePreview);
	if (themePageBgColor) themePageBgColor.addEventListener("input", renderLivePreview);
	if (themeCardBgColor) themeCardBgColor.addEventListener("input", renderLivePreview);
	if (themeBorderRadius) themeBorderRadius.addEventListener("change", renderLivePreview);

	// Single handler for Add Question (a second direct listener used to add two per tap)
	document.addEventListener("click", (e) => {
		const btn = e.target.closest("#btnAddQuestion");
		if (btn) {
			e.preventDefault();
			e.stopPropagation();
			if (!Array.isArray(questions)) questions = [];
			const newId = "q_" + Date.now();
			questions.push({
				id: newId,
				type: "short_answer",
				title: `New Question ${questions.length + 1}`,
				placeholder: "Enter answer...",
				help_text: "",
				required: false
			});
			expandedQuestionId = newId;
			renderBuilderQuestions();
			renderLivePreview();
			setTimeout(() => {
				const qList = document.getElementById("questionsList");
				if (qList && qList.lastElementChild) {
					qList.lastElementChild.scrollIntoView({ behavior: 'smooth', block: isCompactBuilder() ? 'start' : 'nearest' });
				}
				focusPreviewQuestion(newId);
			}, 60);
		}
	});

	// Editing a question highlights and scrolls to it in the live preview
	if (questionsList) {
		questionsList.addEventListener("focusin", (e) => {
			const card = e.target.closest(".builder-question-card");
			if (card && card.dataset.qid && !e.target.closest(".q-card-summary")) focusPreviewQuestion(card.dataset.qid);
		});
	}
	[builderFormTitle, builderFormDesc].forEach((el) => {
		if (el) el.addEventListener("focus", () => scrollPreviewTo(null));
	});

	// Phone layout: the preview is a dock pinned to the bottom of the screen
	const previewDockBar = document.querySelector("#sectionRegistrations .builder-preview-bar");
	const previewDockToggle = document.getElementById("btnPreviewDockToggle");

	function setPreviewDockOpen(open) {
		if (!subViewBuilder) return;
		subViewBuilder.classList.toggle("is-dock-open", open);
		if (previewDockToggle) {
			previewDockToggle.setAttribute("aria-expanded", open ? "true" : "false");
			previewDockToggle.textContent = open ? "Hide" : "Show";
		}
		try { localStorage.setItem(PREVIEW_DOCK_KEY, open ? "1" : "0"); } catch (_) {}
		if (open && focusedPreviewQid) requestAnimationFrame(() => focusPreviewQuestion(focusedPreviewQid));
	}

	function syncPreviewDockToViewport() {
		const vv = window.visualViewport;
		if (!subViewBuilder || !vv) return;
		// Lift the dock above the on-screen keyboard and keep it to about a third of what's visible
		const covered = Math.max(0, window.innerHeight - (vv.height + vv.offsetTop));
		subViewBuilder.style.setProperty("--dock-offset", Math.round(covered) + "px");
		subViewBuilder.style.setProperty("--dock-max", Math.round(vv.height * 0.36) + "px");
	}

	if (previewDockBar) {
		previewDockBar.addEventListener("click", () => {
			if (isCompactBuilder()) setPreviewDockOpen(!subViewBuilder.classList.contains("is-dock-open"));
		});
	}
	let dockPref = null;
	try { dockPref = localStorage.getItem(PREVIEW_DOCK_KEY); } catch (_) {}
	setPreviewDockOpen(dockPref !== "0");
	if (window.visualViewport) {
		window.visualViewport.addEventListener("resize", syncPreviewDockToViewport);
		window.visualViewport.addEventListener("scroll", syncPreviewDockToViewport);
		syncPreviewDockToViewport();
	}

	// Save Draft API Handler
	async function saveDraftForm() {
		// Use base64 data from upload if available, otherwise fall back to typed URL
		const bannerSrc = themeBannerUrl
			? (themeBannerUrl.dataset.uploadSrc || themeBannerUrl.value.trim())
			: "";
		const pageBgSrc = themePageBgUrl
			? (themePageBgUrl.dataset.uploadSrc || themePageBgUrl.value.trim())
			: "";

		const payload = {
			organizer_email: email,
			event_id: resolveActiveEventId(),
			form_title: builderFormTitle.value.trim() || "Event Registration Form",
			form_description: builderFormDesc.value.trim() || "",
			schema_json: exportSchemaPayload(),
			theme_json: {
				primary_color: themePrimaryColor ? themePrimaryColor.value : "#2563eb",
				page_bg_color: themePageBgColor ? themePageBgColor.value : "#f8fafc",
				card_bg_color: themeCardBgColor ? themeCardBgColor.value : "#ffffff",
				border_radius: themeBorderRadius ? themeBorderRadius.value : "8px",
				banner_url: bannerSrc,
				page_bg_url: pageBgSrc
			}
		};

		const btn = document.getElementById("btnSaveDraftForm");
		const origLabel = btn ? btn.textContent : "Save Draft";
		if (btn) { btn.textContent = "Saving..."; btn.disabled = true; }

		try {
			const res = await authFetch(`${API_BASE}/save-draft`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload)
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.detail || "Failed to save draft.");

			formId = data.form_id;
			const lifecycle = window.JodOrganizer && typeof window.JodOrganizer.getLifecycle === "function"
				? window.JodOrganizer.getLifecycle()
				: "draft";
			const updated = lifecycle === "published" || lifecycle === "live";
			await syncRegistrationFormToHost(
				resolveActiveEventId(),
				payload.schema_json,
				payload.theme_json,
				updated === true
			);
			if (formStatusBadge) {
				formStatusBadge.textContent = updated ? "Form Updated" : "Draft Saved";
				formStatusBadge.style.background = updated ? "#f0fdf4" : "#fef3c7";
				formStatusBadge.style.color = updated ? "#166534" : "#b45309";
			}
			const successLabel = updated ? "\u2713 Registration form updated successfully" : "\u2713 Registration form saved";
			if (btn) { btn.textContent = successLabel; btn.style.color = "#059669"; }
			if (window.showNotification) {
				window.showNotification(successLabel);
			}
			setTimeout(() => {
				if (btn) { btn.textContent = origLabel; btn.style.color = ""; btn.disabled = false; }
			}, 2500);
			/* Draft wizard: Design → Registration Form → Ticket Design → OTP publish. */
			if (!updated && window.JodOrganizer && typeof window.JodOrganizer.advanceFormToTicket === "function") {
				try { window.JodOrganizer.advanceFormToTicket(); } catch (_) {}
			}
			/* Refresh ticket "Show on ticket" form-field list when host returns to Ticket. */
			try {
				if (window.JodOrganizer && typeof window.JodOrganizer.refreshTicketFormFields === "function") {
					window.JodOrganizer.refreshTicketFormFields();
				}
			} catch (_) {}
			return true;
		} catch (err) {
			alert(err.message || "Failed to save registration form.");
			if (btn) { btn.textContent = origLabel; btn.disabled = false; }
			return false;
		}
	}

	// Publish Form API Handler
	async function publishFormLive(e) {
		// When form-builder.js is loaded inside organizer-dashboard.html, let the
		// dashboard's own organizer-dashboard.js publish handler drive the flow.
		// This avoids double-submits and accidental navigation ("Stitch bug").
		const insideDashboard = (
			typeof window === "object" &&
			window.location &&
			/organizer-dashboard/i.test(window.location.pathname || "")
		);
		if (insideDashboard) {
			// Dashboard publish handler (organizer-dashboard.js) owns this.
			// Return early; do NOT open published-form.html here.
			return;
		}

		const btn = document.getElementById("btnPublishForm");
		const origLabel = btn ? btn.innerHTML : "Publish Form";

		// Guard: prevent double-click
		if (btn && btn.disabled) return;

		// Use base64 data from upload if available, otherwise fall back to typed URL
		const bannerSrc = themeBannerUrl
			? (themeBannerUrl.dataset.uploadSrc || themeBannerUrl.value.trim())
			: "";
		const pageBgSrc = themePageBgUrl
			? (themePageBgUrl.dataset.uploadSrc || themePageBgUrl.value.trim())
			: "";

		const payload = {
			organizer_email: email,
			event_id: resolveActiveEventId(),
			form_title: builderFormTitle.value.trim() || "Event Registration Form",
			form_description: builderFormDesc.value.trim() || "",
			schema_json: exportSchemaPayload(),
			theme_json: {
				primary_color: themePrimaryColor ? themePrimaryColor.value : "#2563eb",
				page_bg_color: themePageBgColor ? themePageBgColor.value : "#f8fafc",
				card_bg_color: themeCardBgColor ? themeCardBgColor.value : "#ffffff",
				border_radius: themeBorderRadius ? themeBorderRadius.value : "8px",
				banner_url: bannerSrc,
				page_bg_url: pageBgSrc
			}
		};

		// Show publishing state
		if (btn) {
			btn.disabled = true;
			btn.innerHTML = `<span style="display:inline-flex;align-items:center;gap:0.45rem;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" style="animation:spin 0.8s linear infinite"><path d="M21 12a9 9 0 1 1-6.219-8.56"/></svg>Publishing...</span>`;
			btn.style.opacity = "0.8";
		}

		try {
			const res = await authFetch(`${API_BASE}/publish`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload)
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.detail || "Failed to publish form.");

			formId = data.form_id;
			version = data.version;
			isPublished = true;

			if (formStatusBadge) {
				formStatusBadge.textContent = "Live & Published \u2713";
				formStatusBadge.style.background = "#f0fdf4";
				formStatusBadge.style.color = "#166534";
			}
			if (formVersionBadge) formVersionBadge.textContent = `Version: ${version}`;

			// Sync to host_events_api table (fire-and-forget)
			syncRegistrationFormToHost(resolveActiveEventId(), payload.schema_json, payload.theme_json, true).catch(() => {});

			// Success state on button
			if (btn) {
				btn.innerHTML = `\u2713 Published! Opening Preview...`;
				btn.style.background = "linear-gradient(135deg, #059669 0%, #047857 100%)";
				btn.style.opacity = "1";
			}

			// Open published form in a new tab
			const baseUrl = window.location.origin;
			setTimeout(() => {
				window.open(`${baseUrl}/published-form.html?formId=${formId}`, "_blank");
				// Restore button
				if (btn) {
					btn.innerHTML = origLabel;
					btn.style.background = "";
					btn.style.opacity = "1";
					btn.disabled = false;
				}
			}, 1800);

		} catch (err) {
			alert(err.message || "Failed to publish form.");
			if (btn) {
				btn.innerHTML = origLabel;
				btn.style.opacity = "1";
				btn.disabled = false;
			}
		}
	}

	const btnAddSection = document.getElementById("btnAddSection");
	if (btnAddSection) {
		btnAddSection.addEventListener("click", () => {
			persistActiveSectionQuestions();
			const fs = FS();
			const sec = fs
				? fs.defaultSection({ title: "Attendee details", repeat_per_ticket: true, questions: [] })
				: { id: "sec_" + Date.now().toString(36), title: "Attendee details", repeat_per_ticket: true, questions: [] };
			sections.push(sec);
			activeSectionId = sec.id;
			syncQuestionsAlias();
			renderBuilderQuestions();
			renderLivePreview();
		});
	}

	if (btnSaveDraftForm) btnSaveDraftForm.addEventListener("click", saveDraftForm);
	if (btnPublishForm) btnPublishForm.addEventListener("click", publishFormLive);

	async function saveAndPublishForEvent() {
		await saveDraftForm();
		const eventId = resolveActiveEventId();
		const bannerSrc = themeBannerUrl
			? (themeBannerUrl.dataset.uploadSrc || themeBannerUrl.value.trim())
			: "";
		const pageBgSrc = themePageBgUrl
			? (themePageBgUrl.dataset.uploadSrc || themePageBgUrl.value.trim())
			: "";
		const payload = {
			organizer_email: email,
			event_id: eventId,
			form_title: builderFormTitle.value.trim() || "Event Registration Form",
			form_description: builderFormDesc.value.trim() || "",
			schema_json: exportSchemaPayload(),
			theme_json: {
				primary_color: themePrimaryColor ? themePrimaryColor.value : "#2563eb",
				page_bg_color: themePageBgColor ? themePageBgColor.value : "#f8fafc",
				card_bg_color: themeCardBgColor ? themeCardBgColor.value : "#ffffff",
				border_radius: themeBorderRadius ? themeBorderRadius.value : "8px",
				banner_url: bannerSrc,
				page_bg_url: pageBgSrc
			}
		};
		const res = await authFetch(`${API_BASE}/publish`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(payload)
		});
		const data = await res.json();
		if (!res.ok) throw new Error(data.detail || "Failed to publish registration form.");
		formId = data.form_id;
		isPublished = true;
		await syncRegistrationFormToHost(eventId, payload.schema_json, payload.theme_json, true);
		return data;
	}

	window.JodFormBuilder = {
		saveDraft: saveDraftForm,
		saveAndPublishForEvent,
		loadFromHost,
		reset,
		loadSubmissionsData,
		getSchema: function () {
			// Flat questions for ticket canvas / identity detection; sections via getSectionSchema.
			return flattenAllQuestions();
		},
		getSectionSchema: function () {
			return exportSchemaPayload();
		},
		getFlatQuestions: function () {
			return flattenAllQuestions();
		}
	};

	const btnViewFormHost = document.getElementById("btnViewFormHost");
	async function viewFormHostMode() {
		if (!formId) {
			await saveDraftForm();
		}
		if (!formId) {
			alert("Please save a draft of your form first.");
			return;
		}

		const baseUrl = window.location.origin;

		window.open(`${baseUrl}/published-form.html?formId=${formId}&mode=readOnly`, "_blank");
	}

	if (btnViewFormHost) btnViewFormHost.addEventListener("click", viewFormHostMode);

	// Load Form Definition from API
	async function loadFormDefinition() {
		try {
			const hostRes = await authFetch(
				`${getHostEventsApiBase()}/current?email=${encodeURIComponent(email)}`
			);
			if (hostRes.ok) {
				const hostData = await hostRes.json();
				const life = String(hostData.lifecycle || (hostData.event && hostData.event.lifecycle) || "").toLowerCase();
				if (life === "ended" || hostData.workspace_cleared) {
					reset();
					return;
				}
				if (hostData.registration_form) {
					loadFromHost(hostData.registration_form);
					renderBuilderQuestions();
					renderLivePreview();
					return;
				}
			}
		} catch (e) {
			console.log("Host registration form not loaded, trying forms API.");
		}
		try {
			const activeEventId = typeof resolveActiveEventId === "function" ? resolveActiveEventId() : "";
			const eventQs = activeEventId ? `&event_id=${encodeURIComponent(activeEventId)}` : "";
			const res = await authFetch(`${API_BASE}/get-form?email=${encodeURIComponent(email)}${eventQs}`, {
				headers: { Accept: "application/json" }
			});
			if (res.ok) {
				const data = await res.json();
				if (data.form_title && builderFormTitle) builderFormTitle.value = data.form_title;
				if (data.form_description && builderFormDesc) builderFormDesc.value = data.form_description;
				
				if (data.schema_json) {
					let parsed = data.schema_json;
					if (typeof parsed === 'string') {
						try { parsed = JSON.parse(parsed); } catch(e) {}
					}
					if (parsed && (Array.isArray(parsed) ? parsed.length > 0 : typeof parsed === "object")) {
						applyImportedSchema(parsed);
					}
				}

				if (data.version && formVersionBadge) {
					version = data.version;
					formVersionBadge.textContent = `Version: ${version}`;
				}
				if (data.is_published && formStatusBadge) {
					formStatusBadge.textContent = "Live & Published \u2713";
					formStatusBadge.style.background = "#f0fdf4";
					formStatusBadge.style.color = "#166534";
				}

				let themeObj = data.theme_json;
				if (typeof themeObj === 'string') {
					try { themeObj = JSON.parse(themeObj); } catch(e) { themeObj = null; }
				}
				if (themeObj && typeof themeObj === 'object') {
					if (themeObj.primary_color && themePrimaryColor) themePrimaryColor.value = themeObj.primary_color;
					if (themeObj.page_bg_color && themePageBgColor) themePageBgColor.value = themeObj.page_bg_color;
					if (themeObj.card_bg_color && themeCardBgColor) themeCardBgColor.value = themeObj.card_bg_color;
					if (themeObj.border_radius && themeBorderRadius) themeBorderRadius.value = themeObj.border_radius;
					if (themeObj.banner_url && themeBannerUrl) themeBannerUrl.value = themeObj.banner_url;
					if (themeObj.page_bg_url && themePageBgUrl) themePageBgUrl.value = themeObj.page_bg_url;
				}
			}
		} catch (e) {
			console.log("Using default form builder schema.");
		}
		renderBuilderQuestions();
		renderLivePreview();
	}

	// \u2500\u2500 Submissions & Analytics Manager \u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500\u2500
	async function loadSubmissionsData() {
		if (!submissionsTableBody) return;
		try {
			const qs = new URLSearchParams();
			if (email) qs.set("email", email);
			// Do not pass the draft working event_id. Backend picks published/live,
			// or the last ended event until a new one is hosted live.
			const res = await authFetch(`${API_BASE}/submissions?${qs.toString()}`, {
				headers: { Accept: "application/json" }
			});
			if (!res.ok) throw new Error("Could not load submissions");
			const data = await res.json();
			submissionQuestionColumns = Array.isArray(data.columns) ? data.columns : [];
			if (data.analytics) {
				if (kpiTotalSubmissions) kpiTotalSubmissions.textContent = data.analytics.total_registrations;
				if (kpiCompletionRate) kpiCompletionRate.textContent = data.analytics.completion_rate || "0%";
				if (kpiAvgTime) kpiAvgTime.textContent = data.analytics.avg_completion_time || "\u2014";
			}
			const scopeNote = document.getElementById("submissionsEventScopeNote");
			if (scopeNote) {
				const title = (data.event_title || "").trim();
				const life = (data.lifecycle || "").trim();
				if (title) {
					const lifeLabel = life ? ` (${life})` : "";
					scopeNote.textContent = `Showing registrations for: ${title}${lifeLabel}`;
					scopeNote.hidden = false;
				} else {
					scopeNote.textContent = "No published or previous event registrations to show yet.";
					scopeNote.hidden = false;
				}
			}
			allSubmissionsData = Array.isArray(data.submissions) ? data.submissions : [];
			applySubmissionFilters();
			loadCancellationRequests();
		} catch (e) {
			console.log("Could not load submissions.");
			allSubmissionsData = [];
			renderSubmissionsTable([]);
			loadCancellationRequests();
		}
	}

	function parseSubmissionDate(sub) {
		const iso = sub && sub.submitted_at_iso;
		if (iso) {
			const dt = new Date(iso);
			if (Number.isFinite(dt.getTime())) return dt;
		}
		if (!sub || !sub.submitted_at) return null;
		const dt = new Date(sub.submitted_at);
		return Number.isFinite(dt.getTime()) ? dt : null;
	}

	function applySubmissionFilters() {
		if (!allSubmissionsData) return;
		const query = submissionsSearch ? submissionsSearch.value.trim().toLowerCase() : "";
		const statusValue = submissionsStatusFilter ? submissionsStatusFilter.value : "all";
		const fromDate = submissionsFromDate && submissionsFromDate.value ? new Date(submissionsFromDate.value) : null;
		const toDate = submissionsToDate && submissionsToDate.value ? new Date(submissionsToDate.value) : null;

		const filtered = allSubmissionsData.filter(s => {
			const statusNow = String(s.status || "").toLowerCase();
			if (statusNow === "cancelled" || statusNow === "canceled") return false;
			const hay = [
				s.user_email,
				s.attendee_name,
				s.ticket_type,
				s.status,
				JSON.stringify(s.answer_values || s.answers || {})
			].join(" ").toLowerCase();
			const statusMatch = statusValue === "all" || (s.status && s.status.toLowerCase() === statusValue);
			const submissionDate = parseSubmissionDate(s);
			const fromMatch = !fromDate || (submissionDate && submissionDate >= fromDate);
			const toMatch = !toDate || (submissionDate && submissionDate <= new Date(toDate.getFullYear(), toDate.getMonth(), toDate.getDate(), 23, 59, 59));
			const queryMatch = !query || hay.includes(query);
			return queryMatch && statusMatch && fromMatch && toMatch;
		});

		renderSubmissionsTable(filtered);
	}

	function escapeHtml(value) {
		return String(value ?? "")
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	}

	function renderSubmissionsHead(columns) {
		if (!submissionsTableHead) return;
		const extra = (columns || []).map((title) => `<th style="padding:0.85rem 1rem; white-space:nowrap;">${escapeHtml(title)}</th>`).join("");
		submissionsTableHead.innerHTML = `
			<th style="padding: 0.85rem 1.2rem;">ID</th>
			<th style="padding: 0.85rem 1.2rem;">Name</th>
			<th style="padding: 0.85rem 1.2rem;">Email</th>
			<th style="padding: 0.85rem 1.2rem;">Ticket</th>
			<th style="padding: 0.85rem 1.2rem;">Submitted</th>
			<th style="padding: 0.85rem 1.2rem;">Status</th>
			${extra}
			<th style="padding: 0.85rem 1.2rem; text-align: right;">Action</th>
		`;
	}

	function readableAnswers(sub) {
		const values = sub.answer_values || {};
		const leftover = sub.answers || {};
		const rows = [
			["Name", sub.attendee_name || "\u2014"],
			["Email", sub.user_email || "\u2014"],
			["Phone", sub.phone || "\u2014"],
			["Ticket", sub.ticket_type || "\u2014"],
			["Status", sub.status || "\u2014"],
			["Submitted", sub.submitted_at || "\u2014"]
		];
		const seen = new Set(rows.map((row) => row[0].toLowerCase()));
		Object.keys(values).forEach((key) => {
			if (!seen.has(String(key).toLowerCase())) {
				rows.push([key, values[key] || "\u2014"]);
				seen.add(String(key).toLowerCase());
			}
		});
		Object.keys(leftover).forEach((key) => {
			if (String(key).startsWith("_")) return;
			if (seen.has(String(key).toLowerCase())) return;
			const val = leftover[key];
			rows.push([key, Array.isArray(val) ? val.join(", ") : String(val ?? "\u2014")]);
			seen.add(String(key).toLowerCase());
		});
		return rows;
	}

	function ensureAnswersModal() {
		let modal = document.getElementById("registrationAnswersModal");
		if (modal) return modal;
		modal = document.createElement("div");
		modal.id = "registrationAnswersModal";
		modal.setAttribute("hidden", "");
		modal.innerHTML = `
			<div class="reg-answers-backdrop" data-close-answers="1"></div>
			<div class="reg-answers-card" role="dialog" aria-modal="true" aria-labelledby="registrationAnswersTitle">
				<div class="reg-answers-head">
					<h3 id="registrationAnswersTitle">Registration details</h3>
					<button type="button" class="reg-answers-close" data-close-answers="1" aria-label="Close">&times;</button>
				</div>
				<dl id="registrationAnswersBody" class="reg-answers-body"></dl>
			</div>
		`;
		const style = document.createElement("style");
		style.textContent = `
			#registrationAnswersModal { position:fixed; inset:0; z-index:80; display:flex; align-items:center; justify-content:center; padding:1.25rem; }
			#registrationAnswersModal[hidden] { display:none; }
			.reg-answers-backdrop { position:absolute; inset:0; background:rgba(15,23,42,.45); }
			.reg-answers-card { position:relative; width:min(560px,100%); max-height:min(80vh,720px); overflow:auto; background:#fff; border-radius:14px; box-shadow:0 20px 50px rgba(15,23,42,.2); padding:1.25rem 1.4rem 1.4rem; }
			.reg-answers-head { display:flex; align-items:center; justify-content:space-between; gap:1rem; margin-bottom:1rem; }
			.reg-answers-head h3 { margin:0; font-size:1.1rem; color:#0f172a; }
			.reg-answers-close { border:0; background:#f1f5f9; width:32px; height:32px; border-radius:8px; font-size:1.2rem; cursor:pointer; }
			.reg-answers-body { margin:0; display:grid; grid-template-columns:140px 1fr; gap:.55rem 1rem; }
			.reg-answers-body dt { margin:0; color:#64748b; font-size:.8rem; font-weight:700; }
			.reg-answers-body dd { margin:0; color:#0f172a; font-weight:600; word-break:break-word; }
		`;
		document.head.appendChild(style);
		document.body.appendChild(modal);
		modal.addEventListener("click", (e) => {
			if (e.target && e.target.getAttribute("data-close-answers")) {
				modal.setAttribute("hidden", "");
			}
		});
		return modal;
	}

	function openAnswersModal(sub) {
		const modal = ensureAnswersModal();
		const title = document.getElementById("registrationAnswersTitle");
		const body = document.getElementById("registrationAnswersBody");
		if (title) title.textContent = `Registration: ${sub.attendee_name || sub.user_email || "attendee"}`;
		if (body) {
			body.innerHTML = readableAnswers(sub).map(([label, value]) => (
				`<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd>`
			)).join("");
		}
		modal.removeAttribute("hidden");
	}

	function renderSubmissionsTable(items) {
		if (!submissionsTableBody) return;
		const columns = submissionQuestionColumns || [];
		renderSubmissionsHead(columns);
		const colCount = 7 + columns.length;
		submissionsTableBody.innerHTML = "";

		if (!items || items.length === 0) {
			submissionsTableBody.innerHTML = `<tr><td colspan="${colCount}" style="text-align:center; padding:2rem; color:#64748b;">No registrations submitted yet.</td></tr>`;
			return;
		}

		items.forEach(sub => {
			const extra = columns.map((title) => {
				const val = (sub.answer_values && sub.answer_values[title]) || "";
				return `<td style="padding:0.85rem 1rem; color:#334155; max-width:180px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${escapeHtml(val)}">${escapeHtml(val)}</td>`;
			}).join("");
			const canDownload = Boolean(sub && sub.has_qr);
			const downloadBtn = canDownload
				? `<button type="button" class="btn-download-ticket" style="background:#fff7ed; border:1px solid #fdba74; color:#c2410c; font-weight:700; font-size:0.8rem; padding:0.3rem 0.7rem; border-radius:6px; cursor:pointer;">Download</button>`
				: `<button type="button" class="btn-download-ticket" disabled title="Ticket not issued yet" style="background:#f8fafc; border:1px solid #e2e8f0; color:#94a3b8; font-weight:700; font-size:0.8rem; padding:0.3rem 0.7rem; border-radius:6px; cursor:not-allowed;">Download</button>`;
			const tr = document.createElement("tr");
			tr.style.borderBottom = "1px solid #e2e8f0";
			tr.innerHTML = `
				<td style="padding:0.85rem 1.2rem; font-weight:700; color:#2563eb;">#${escapeHtml(sub.id)}</td>
				<td style="padding:0.85rem 1.2rem; font-weight:600; color:#0f172a;">${escapeHtml(sub.attendee_name || "\u2014")}</td>
				<td style="padding:0.85rem 1.2rem; font-weight:600; color:#0f172a;">${escapeHtml(sub.user_email || "")}</td>
				<td style="padding:0.85rem 1.2rem; color:#334155;">${escapeHtml(sub.ticket_type || "\u2014")}</td>
				<td style="padding:0.85rem 1.2rem; color:#64748b; white-space:nowrap;">${escapeHtml(sub.submitted_at || "")}</td>
				<td style="padding:0.85rem 1.2rem;"><span style="background:#f0fdf4; color:#166534; padding:0.15rem 0.6rem; border-radius:12px; font-weight:700; font-size:0.78rem;">${escapeHtml(sub.status || "submitted")}</span></td>
				${extra}
				<td style="padding:0.85rem 1.2rem; text-align:right; white-space:nowrap;">
					${downloadBtn}
					<button type="button" class="btn-view-answers" style="background:#eff6ff; border:1px solid #bfdbfe; color:#2563eb; font-weight:700; font-size:0.8rem; padding:0.3rem 0.7rem; border-radius:6px; cursor:pointer; margin-left:0.35rem;">
						View Answers
					</button>
				</td>
			`;
			tr.querySelector(".btn-view-answers").addEventListener("click", () => {
				openAnswersModal(sub);
			});
			const dl = tr.querySelector(".btn-download-ticket");
			if (dl && canDownload) {
				dl.addEventListener("click", () => downloadHostTicketPdf(sub, dl));
			}
			submissionsTableBody.appendChild(tr);
		});
	}

	async function downloadHostTicketPdf(sub, btn) {
		if (!sub || !sub.id) return;
		const label = btn ? btn.textContent : "Download";
		if (btn) {
			btn.disabled = true;
			btn.textContent = "Downloading\u2026";
		}
		try {
			const res = await authFetch(`${API_BASE}/submissions/${encodeURIComponent(sub.id)}/ticket-pdf`, {
				headers: { Accept: "application/pdf" }
			});
			if (!res.ok) {
				const data = await res.json().catch(() => ({}));
				const detail = data && data.detail;
				alert(typeof detail === "string" ? detail : "Could not download the ticket PDF.");
				return;
			}
			const blob = await res.blob();
			let filename = `JOD-Host-Ticket-${sub.id}.pdf`;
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

	const cancellationRequestsBody = document.getElementById("cancellationRequestsBody");
	const cancellationRequestCount = document.getElementById("cancellationRequestCount");
	let cancellationRequests = [];

	function formatMoney(value) {
		return `\u20b9${Number(value || 0).toLocaleString("en-IN")}`;
	}

	function openDetailModal(title, rows) {
		const modal = ensureAnswersModal();
		const titleEl = document.getElementById("registrationAnswersTitle");
		const body = document.getElementById("registrationAnswersBody");
		if (titleEl) titleEl.textContent = title;
		if (body) {
			const pairs = (rows || []).filter((row) => row && row[0]);
			body.innerHTML = pairs.length
				? pairs.map(([label, value]) => `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value == null || value === "" ? "\u2014" : value)}</dd>`).join("")
				: `<dt>Details</dt><dd>No data stored for this request.</dd>`;
		}
		modal.removeAttribute("hidden");
	}

	function attendeeFormRows(req) {
		const form = req.attendee_form || {};
		const answers = form.answers || {};
		const rows = [
			["Name", displayRequestName(req)],
			["Email", req.attendee_email],
			["Phone", req.attendee_phone],
			["Form status", form.status],
			["Submitted", form.submitted_at]
		];
		Object.keys(answers).forEach((key) => {
			const val = answers[key];
			rows.push([key, Array.isArray(val) ? val.join(", ") : val]);
		});
		return rows;
	}

	function paymentFormRows(req) {
		const pay = req.payment_form || {};
		return [
			["Ticket", req.ticket_type],
			["Quantity", req.quantity],
			["Amount", formatMoney(pay.total_price != null ? pay.total_price : req.total_price)],
			["GST", pay.gst_amount != null ? formatMoney(pay.gst_amount) : "\u2014"],
			["Payment mode", pay.payment_mode],
			["Payment ID", pay.payment_id],
			["Bank", pay.bank_name],
			["Transaction ID", pay.transaction_id],
			["Proof status", pay.proof_status],
			["Booked at", pay.booked_at]
		];
	}

	async function hostCancelTicket(bookingId, btn) {
		if (!bookingId) return;
		if (!window.confirm("Accept this cancellation request? The ticket will be cancelled, the attendee can buy again, and this QR will stop working.")) {
			return;
		}
		if (btn) btn.disabled = true;
		const eventId = resolveActiveEventId() || "";
		const qs = new URLSearchParams();
		if (email) qs.set("email", email);
		if (eventId) qs.set("event_id", eventId);
		try {
			const res = await authFetch(`${getHostEventsApiBase()}/bookings/${encodeURIComponent(bookingId)}/cancel?${qs.toString()}`, {
				method: "POST",
				headers: { "Content-Type": "application/json" }
			});
			const data = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(data.detail || "Could not cancel this ticket.");
			await loadSubmissionsData();
		} catch (err) {
			alert(err.message || "Could not cancel this ticket.");
			if (btn) btn.disabled = false;
		}
	}

	function looksLikePersonName(value) {
		const t = String(value || "").trim();
		if (t.length < 2 || t.length > 80 || t.includes("@")) return false;
		if (/[%$&#*!?=^+]{2,}/.test(t) || /\d{5,}/.test(t)) return false;
		const letters = (t.match(/[A-Za-z]/g) || []).length;
		const digits = (t.match(/\d/g) || []).length;
		return letters >= 2 && letters >= digits;
	}

	function displayRequestName(req) {
		const raw = String((req && req.attendee_name) || "").trim();
		if (looksLikePersonName(raw)) return raw;
		const email = String((req && req.attendee_email) || "").trim();
		if (email.includes("@")) return email.split("@")[0].replace(/[._+-]+/g, " ");
		return "Guest";
	}

	function renderCancellationRequests(items) {
		if (cancellationRequestCount) {
			const n = (items || []).length;
			cancellationRequestCount.textContent = n === 1 ? "1 pending" : `${n} pending`;
		}
		if (!cancellationRequestsBody) return;
		if (!items || !items.length) {
			cancellationRequestsBody.innerHTML = `<p style="margin:0; color:#9a3412; font-size:0.88rem;">No cancellation requests yet.</p>`;
			return;
		}
		cancellationRequestsBody.innerHTML = `
			<table style="width:100%; min-width:760px; border-collapse:collapse; font-size:0.86rem; background:#fff; border-radius:10px; overflow:hidden;">
				<thead>
					<tr style="text-align:left; color:#9a3412; font-weight:700; border-bottom:1px solid #fed7aa;">
						<th style="padding:0.7rem 0.85rem;">Attendee</th>
						<th style="padding:0.7rem 0.85rem;">Ticket</th>
						<th style="padding:0.7rem 0.85rem;">Amount</th>
						<th style="padding:0.7rem 0.85rem; text-align:right;">Actions</th>
					</tr>
				</thead>
				<tbody>
					${items.map((req) => `
						<tr data-cancel-booking="${escapeHtml(req.booking_id)}" style="border-bottom:1px solid #ffedd5;">
							<td style="padding:0.75rem 0.85rem;">
								<div style="font-weight:800; color:#0f172a;">${escapeHtml(displayRequestName(req))}</div>
								<div style="color:#64748b;">${escapeHtml(req.attendee_email || "")}</div>
							</td>
							<td style="padding:0.75rem 0.85rem; color:#334155;">${escapeHtml(req.ticket_type || "Ticket")} (x${Number(req.quantity || 1)})</td>
							<td style="padding:0.75rem 0.85rem; font-weight:700; color:#0f172a;">${formatMoney(req.total_price)}</td>
							<td style="padding:0.75rem 0.85rem; text-align:right; white-space:nowrap;">
								<button type="button" class="btn-cancel-attendee-form" style="background:#eff6ff; border:1px solid #bfdbfe; color:#1d4ed8; font-weight:700; font-size:0.76rem; padding:0.32rem 0.6rem; border-radius:6px; cursor:pointer; margin:0 0.15rem 0.25rem 0;">Attendees form</button>
								<button type="button" class="btn-cancel-payment-form" style="background:#f0fdf4; border:1px solid #bbf7d0; color:#166534; font-weight:700; font-size:0.76rem; padding:0.32rem 0.6rem; border-radius:6px; cursor:pointer; margin:0 0.15rem 0.25rem 0;">Payment form</button>
								<button type="button" class="btn-cancel-ticket" style="background:#166534; border:1px solid #166534; color:#fff; font-weight:700; font-size:0.76rem; padding:0.32rem 0.6rem; border-radius:6px; cursor:pointer; margin:0 0 0.25rem 0;">Accept request</button>
							</td>
						</tr>
					`).join("")}
				</tbody>
			</table>
		`;
		cancellationRequestsBody.querySelectorAll("tr[data-cancel-booking]").forEach((tr) => {
			const bookingId = tr.getAttribute("data-cancel-booking");
			const req = items.find((row) => String(row.booking_id) === String(bookingId));
			if (!req) return;
			tr.querySelector(".btn-cancel-attendee-form")?.addEventListener("click", () => {
				openDetailModal(`Attendees form: ${displayRequestName(req) || req.attendee_email || "attendee"}`, attendeeFormRows(req));
			});
			tr.querySelector(".btn-cancel-payment-form")?.addEventListener("click", () => {
				openDetailModal(`Payment form: ${displayRequestName(req) || req.attendee_email || "attendee"}`, paymentFormRows(req));
			});
			tr.querySelector(".btn-cancel-ticket")?.addEventListener("click", (e) => {
				hostCancelTicket(bookingId, e.currentTarget);
			});
		});
	}

	async function loadCancellationRequests() {
		if (!cancellationRequestsBody) return;
		const eventId = resolveActiveEventId() || "";
		try {
			const qs = new URLSearchParams();
			if (email) qs.set("email", email);
			if (eventId) qs.set("event_id", eventId);
			const res = await authFetch(`${getHostEventsApiBase()}/cancellation-requests?${qs.toString()}`);
			if (!res.ok) throw new Error("Could not load cancellation requests");
			const data = await res.json();
			cancellationRequests = Array.isArray(data.requests) ? data.requests : [];
			renderCancellationRequests(cancellationRequests);
		} catch (_) {
			cancellationRequests = [];
			renderCancellationRequests([]);
		}
	}

	if (submissionsSearch) {
		submissionsSearch.addEventListener("input", applySubmissionFilters);
	}
	if (submissionsStatusFilter) {
		submissionsStatusFilter.addEventListener("change", applySubmissionFilters);
	}
	if (submissionsFromDate) {
		submissionsFromDate.addEventListener("change", applySubmissionFilters);
	}
	if (submissionsToDate) {
		submissionsToDate.addEventListener("change", applySubmissionFilters);
	}
	if (btnResetFilters) {
		btnResetFilters.addEventListener("click", () => {
			submissionsSearch.value = "";
			submissionsStatusFilter.value = "all";
			submissionsFromDate.value = "";
			submissionsToDate.value = "";
			applySubmissionFilters();
		});
	}
	if (btnRefreshSubmissions) {
		btnRefreshSubmissions.addEventListener("click", loadSubmissionsData);
	}

	if (btnExportCSV) {
		btnExportCSV.addEventListener("click", async () => {
			const eventId = resolveActiveEventId() || "";
			const qs = new URLSearchParams();
			if (email) qs.set("email", email);
			if (eventId) qs.set("event_id", eventId);
			try {
				const res = await authFetch(`${API_BASE}/export-csv?${qs.toString()}`, {
					headers: { Accept: "text/csv" }
				});
				if (!res.ok) {
					const data = await res.json().catch(() => ({}));
					alert(data.detail || "Could not download the CSV. Please sign in again and retry.");
					return;
				}
				const blob = await res.blob();
				const url = URL.createObjectURL(blob);
				const a = document.createElement("a");
				const stamp = new Date().toISOString().slice(0, 10);
				a.href = url;
				a.download = `event_registrations_${stamp}.csv`;
				document.body.appendChild(a);
				a.click();
				a.remove();
				setTimeout(() => URL.revokeObjectURL(url), 1000);
			} catch (err) {
				alert("Could not download the CSV. Check your connection and try again.");
			}
		});
	}

	// Expose global renderers for tab switching
	window.renderFormBuilderQuestions = renderBuilderQuestions;
	window.renderFormLivePreview = renderLivePreview;
	window.loadFormSubmissionsData = loadSubmissionsData;
	window.resolveActiveEventId = resolveActiveEventId;
	window.getBuilderQuestions = function () { return Array.isArray(questions) ? questions : []; };
	window.formBuilderState = window.formBuilderState || {};
	Object.defineProperty(window.formBuilderState, "questions", {
		configurable: true,
		get: function () { return questions; },
	});

	// Synchronous First Render so questions are immediately visible
	renderBuilderQuestions();
	renderLivePreview();

	// Initialize Form Builder State from API
	loadFormDefinition();
}

if (document.readyState === "loading") {
	document.addEventListener("DOMContentLoaded", initFormBuilder);
} else {
	initFormBuilder();
}
