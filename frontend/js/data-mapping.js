/**
 * Excel dropdowns — pick columns in answer order; parent→child links
 * follow that order automatically. Activate creates Integrated Dropdowns.
 */
(function (global) {
	"use strict";

	let state = {
		sourceId: null,
		sheets: [],
		columns: [], // all detected from sheet
		selected: [], // { column_id, column_name, sort_order, is_searchable }
		relationships: [], // { parent_column_id, child_column_id }
		config: null,
	};

	function apiBase() {
		if (global.JodConfig && typeof global.JodConfig.getApiOrigin === "function") {
			return global.JodConfig.getApiOrigin().replace(/\/$/, "");
		}
		return "";
	}

	function authFetch(url, options) {
		const opts = Object.assign({ credentials: "include", cache: "no-store" }, options || {});
		if (global.JodAuth && typeof global.JodAuth.fetchAuth === "function") {
			return global.JodAuth.fetchAuth(url, opts);
		}
		return fetch(url, opts);
	}

	function eventId() {
		if (typeof global.resolveActiveEventId === "function") {
			return global.resolveActiveEventId() || "";
		}
		return (global.currentEventId || global.activeEventId || "").toString();
	}

	function questions() {
		// All sections (once + duplicate) — Activate must see every Integrated Dropdown.
		if (global.JodFormBuilder && typeof global.JodFormBuilder.getFlatQuestions === "function") {
			const flat = global.JodFormBuilder.getFlatQuestions();
			if (Array.isArray(flat) && flat.length) return flat;
		}
		if (typeof global.getBuilderQuestions === "function") {
			return global.getBuilderQuestions() || [];
		}
		if (global.formBuilderState && Array.isArray(global.formBuilderState.questions)) {
			return global.formBuilderState.questions;
		}
		return [];
	}

	function notify(msg) {
		if (global.showNotification) global.showNotification(msg);
		else console.log(msg);
	}

	function el(id) {
		return document.getElementById(id);
	}

	function escapeHtml(s) {
		return String(s == null ? "" : s)
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;");
	}

	function colById(id) {
		return (state.columns || []).find(function (c) {
			return c.id === id;
		});
	}

	function emitColumnsChanged() {
		try {
			document.dispatchEvent(
				new CustomEvent("jod-sdm-columns", {
					detail: { columns: getSelectedColumnsForBuilder() },
				})
			);
		} catch (_) {}
		if (typeof global.renderFormBuilderQuestions === "function") {
			global.renderFormBuilderQuestions();
		}
	}

	/** Columns shown in Integrated Dropdown picker (selected ones preferred). */
	function getSelectedColumnsForBuilder() {
		if (state.selected && state.selected.length) {
			return state.selected.map(function (s) {
				const c = colById(s.column_id) || {};
				return {
					id: s.column_id,
					column_name: s.column_name || c.column_name || "",
					column_index: c.column_index,
					unique_count: c.unique_count,
					sort_order: s.sort_order || "alpha_asc",
					is_searchable: s.is_searchable !== false,
				};
			});
		}
		return (state.columns || []).slice();
	}

	function usableSelected() {
		return (state.selected || []).filter(function (s) {
			return s && s.column_id;
		});
	}

	function relationshipsFromOrder() {
		const cols = usableSelected();
		const out = [];
		for (let i = 0; i < cols.length - 1; i++) {
			out.push({
				parent_column_id: cols[i].column_id,
				child_column_id: cols[i + 1].column_id,
			});
		}
		return out;
	}

	function render() {
		const status = el("sdmStatus");
		if (status) {
			if (!state.sourceId) {
				status.textContent = "Upload a sheet, line up columns in answer order, then Activate.";
			} else if (!state.columns.length) {
				status.textContent = "Select a worksheet to detect columns.";
			} else {
				const n = usableSelected().length;
				status.textContent =
					n
						? n + " column" + (n === 1 ? "" : "s") + " in chain · Activate builds the dropdowns."
						: "Pick columns in the order attendees will answer them.";
			}
		}

		const sheetSel = el("sdmSheetSelect");
		if (sheetSel) {
			sheetSel.innerHTML = '<option value="">Select worksheet…</option>';
			(state.sheets || []).forEach(function (s) {
				const o = document.createElement("option");
				o.value = s;
				o.textContent = s;
				if (state.config && state.config.sheet_name === s) o.selected = true;
				sheetSel.appendChild(o);
			});
		}

		renderSelectedColumns();
		renderChainPreview();
		renderHint();
	}

	function sortOptionsHtml(current) {
		const cur = current || "alpha_asc";
		const opts = [
			["alpha_asc", "A → Z"],
			["alpha_desc", "Z → A"],
			["num_asc", "Number ↑ (District / ID way)"],
			["num_desc", "Number ↓"],
		];
		return opts
			.map(function (o) {
				return (
					'<option value="' +
					o[0] +
					'"' +
					(cur === o[0] ? " selected" : "") +
					">" +
					o[1] +
					"</option>"
				);
			})
			.join("");
	}

	function columnSelectHtml(selectedId, className) {
		const cols = state.columns || [];
		return (
			'<select class="setup-input ' +
			className +
			'"><option value="">— Select column —</option>' +
			cols
				.map(function (c) {
					const sel = selectedId === c.id ? " selected" : "";
					return (
						'<option value="' +
						escapeHtml(c.id) +
						'"' +
						sel +
						">" +
						escapeHtml(c.column_name) +
						" (" +
						(c.unique_count || 0) +
						")</option>"
					);
				})
				.join("") +
			"</select>"
		);
	}

	function renderSelectedColumns() {
		const box = el("sdmMappingRows");
		if (!box) return;
		if (!state.columns.length) {
			box.innerHTML = '<p class="sdm-hint">Upload Excel and select a worksheet first.</p>';
			return;
		}
		if (!state.selected.length) {
			state.selected = [{ column_id: "", column_name: "", sort_order: "alpha_asc", is_searchable: true }];
		}
		box.innerHTML =
			state.selected
				.map(function (row, idx) {
					const canUp = idx > 0;
					const canDown = idx < state.selected.length - 1;
					return (
						'<div class="sdm-map-row" data-idx="' +
						idx +
						'">' +
						'<span class="sdm-step" title="Answer order">' +
						(idx + 1) +
						"</span>" +
						columnSelectHtml(row.column_id, "sdm-col-select") +
						'<select class="setup-input sdm-sort-select">' +
						sortOptionsHtml(row.sort_order) +
						"</select>" +
						'<div class="sdm-move">' +
						'<button type="button" class="sdm-move-up" data-idx="' +
						idx +
						'" aria-label="Move up"' +
						(canUp ? "" : " disabled") +
						">↑</button>" +
						'<button type="button" class="sdm-move-down" data-idx="' +
						idx +
						'" aria-label="Move down"' +
						(canDown ? "" : " disabled") +
						">↓</button>" +
						"</div>" +
						'<button type="button" class="sdm-col-remove" aria-label="Remove">×</button>' +
						"</div>"
					);
				})
				.join("") +
			'<button type="button" id="sdmAddColumn" class="setup-input" style="width:auto;padding:0.45rem 0.85rem;cursor:pointer;margin-top:0.35rem;">+ Add next dropdown</button>';
	}

	function renderChainPreview() {
		const box = el("sdmChainPreview");
		if (!box) return;
		const cols = usableSelected();
		if (!cols.length) {
			box.innerHTML = "No columns yet — pick District, then Club, then Member (or your own labels).";
			return;
		}
		box.innerHTML = cols
			.map(function (s, i) {
				const name = s.column_name || (colById(s.column_id) || {}).column_name || "Column";
				return (
					(i ? "<span>→</span>" : "") +
					escapeHtml(name)
				);
			})
			.join("");
	}

	function renderRelationships() {
		/* Kept as no-op: relationships now follow column order. */
		state.relationships = relationshipsFromOrder();
		renderChainPreview();
	}

	function renderHint() {
		const box = el("sdmPreview");
		if (!box) return;
		const cols = usableSelected();
		const integrated = questions().filter(function (q) {
			return q && q.type === "integrated_dropdown" && q.smart_column_id;
		});
		box.innerHTML =
			'<p class="sdm-hint" style="margin:0;line-height:1.45;">Activate creates <strong>Integrated Dropdown</strong> questions for this chain and wires filtering automatically. Test the cascade in the live preview on the right.</p>' +
			(cols.length > 1
				? '<p class="sdm-hint" style="margin:0.45rem 0 0;">Will link: ' +
					cols
						.map(function (s) {
							return "<strong>" + escapeHtml(s.column_name || (colById(s.column_id) || {}).column_name || "") + "</strong>";
						})
						.join(" <span>→</span> ") +
					"</p>"
				: "") +
			(integrated.length
				? '<p class="sdm-hint" style="margin:0.45rem 0 0;">Already on form: ' +
					integrated
						.map(function (q) {
							return "<strong>" + escapeHtml(q.title || q.smart_column_name) + "</strong>";
						})
						.join(", ") +
					"</p>"
				: "");
	}

	function syncSelectedFromDom() {
		const box = el("sdmMappingRows");
		if (!box) return;
		const rows = [];
		box.querySelectorAll(".sdm-map-row").forEach(function (row) {
			const col = row.querySelector(".sdm-col-select");
			const sort = row.querySelector(".sdm-sort-select");
			const search = row.querySelector(".sdm-searchable");
			const id = col ? col.value : "";
			const meta = colById(id);
			rows.push({
				column_id: id,
				column_name: meta ? meta.column_name : "",
				sort_order: sort ? sort.value : "alpha_asc",
				is_searchable: search ? search.checked : true,
			});
		});
		state.selected = rows;
	}

	function syncRelsFromDom() {
		const box = el("sdmRelRows");
		if (!box) return;
		const rows = [];
		box.querySelectorAll(".sdm-rel-row").forEach(function (row) {
			const p = row.querySelector(".sdm-rel-parent");
			const c = row.querySelector(".sdm-rel-child");
			rows.push({
				parent_column_id: p ? p.value : "",
				child_column_id: c ? c.value : "",
			});
		});
		state.relationships = rows;
	}

	async function uploadFile(file) {
		const eid = eventId();
		if (!eid) {
			notify("Select or open an event first.");
			return;
		}
		const fd = new FormData();
		fd.append("event_id", eid);
		fd.append("source_name", "Registration Excel");
		fd.append("file", file);
		const res = await authFetch(apiBase() + "/api/data-mapping/upload", { method: "POST", body: fd });
		const data = await res.json().catch(function () {
			return {};
		});
		if (!res.ok) {
			notify((data && data.detail) || "Upload failed");
			return;
		}
		state.sourceId = data.source_id;
		state.sheets = data.sheets || [];
		state.columns = [];
		state.selected = [];
		state.relationships = [];
		state.config = { file_name: data.file_name, sheet_name: null };
		notify("Excel uploaded. Select a worksheet.");
		render();
		emitColumnsChanged();
	}

	async function selectSheet(name) {
		if (!state.sourceId || !name) return;
		const res = await authFetch(apiBase() + "/api/data-mapping/" + state.sourceId + "/select-sheet", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ sheet_name: name }),
		});
		const data = await res.json().catch(function () {
			return {};
		});
		if (!res.ok) {
			notify((data && data.detail) || "Could not read sheet");
			return;
		}
		state.columns = (data.columns || []).slice().sort(function (a, b) {
			return (a.column_index || 0) - (b.column_index || 0);
		});
		state.selected = [{ column_id: "", column_name: "", sort_order: "alpha_asc", is_searchable: true }];
		state.relationships = [];
		state.config = Object.assign({}, state.config || {}, {
			sheet_name: data.sheet_name,
			columns: state.columns,
			preview: data.preview,
		});
		notify("Columns detected. Select columns and set A–Z / number sort.");
		render();
		emitColumnsChanged();
	}

	async function saveAndActivate() {
		if (!state.sourceId) {
			notify("Upload an Excel file first.");
			return;
		}
		syncSelectedFromDom();
		state.relationships = relationshipsFromOrder();

		const selected = usableSelected();
		if (!selected.length) {
			notify("Add at least one Excel column in the dropdown order list.");
			return;
		}

		emitColumnsChanged();
		if (global.JodFormBuilder && typeof global.JodFormBuilder.ensureExcelDropdownQuestions === "function") {
			const ensured = global.JodFormBuilder.ensureExcelDropdownQuestions(
				selected.map(function (s) {
					return {
						id: s.column_id,
						column_name: s.column_name || (colById(s.column_id) || {}).column_name || "",
						sort_order: s.sort_order || "alpha_asc",
					};
				})
			);
			if (ensured && ensured.created) {
				notify("Added " + ensured.created + " Integrated Dropdown question(s) from your column order.");
			}
		}

		// One mapping per Excel column (DB unique). Prefer once-section / Ticket 1 question ids.
		const integrated = questions().filter(function (q) {
			return q && q.type === "integrated_dropdown" && q.smart_column_id;
		});

		let mappings;
		if (integrated.length) {
			const byCol = {};
			integrated.forEach(function (q) {
				const col = String(q.smart_column_id);
				const preferOnce = !q.repeat_per_ticket;
				if (!byCol[col] || preferOnce) byCol[col] = q;
			});
			mappings = selected
				.map(function (sel) {
					const q = byCol[String(sel.column_id)];
					if (!q) return null;
					return {
						question_id: q.id,
						column_id: sel.column_id,
						field_type: "dropdown",
						sort_order: sel.sort_order || q.smart_sort_order || "alpha_asc",
						is_searchable: sel.is_searchable !== false,
						placeholder: q.placeholder || "Select " + (q.title || "option"),
						is_active: true,
					};
				})
				.filter(Boolean);
		} else {
			notify("Could not create Integrated Dropdown questions. Add them in the form builder, then Activate again.");
			emitColumnsChanged();
			return;
		}
		if (!mappings.length) {
			notify("Match each selected column to an Integrated Dropdown, then Activate again.");
			return;
		}

		const cfgRes = await authFetch(apiBase() + "/api/data-mapping/" + state.sourceId + "/configure", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ mappings: mappings, activate: true }),
		});
		const cfg = await cfgRes.json().catch(function () {
			return {};
		});
		if (!cfgRes.ok) {
			notify((cfg && cfg.detail) || "Could not save mappings");
			return;
		}
		state.config = cfg.configuration || cfg;

		const colToMid = {};
		const qidToMid = {};
		(state.config.mappings || []).forEach(function (m) {
			qidToMid[m.question_id] = m.id;
			colToMid[m.column_id] = m.id;
		});

		/* Chain follows the column order list (step 3), not manual parent/child picks. */
		let relationships = relationshipsFromOrder()
			.map(function (r) {
				return {
					parent_mapping_id: colToMid[r.parent_column_id],
					child_mapping_id: colToMid[r.child_column_id],
					relationship_type: "one_to_many",
					sort_order: "alpha_asc",
					is_active: true,
				};
			})
			.filter(function (r) {
				return r.parent_mapping_id && r.child_mapping_id;
			});

		if (!relationships.length && mappings.length >= 2) {
			for (let i = 0; i < mappings.length - 1; i++) {
				const parentMid = colToMid[mappings[i].column_id] || qidToMid[mappings[i].question_id];
				const childMid = colToMid[mappings[i + 1].column_id] || qidToMid[mappings[i + 1].question_id];
				if (parentMid && childMid) {
					relationships.push({
						parent_mapping_id: parentMid,
						child_mapping_id: childMid,
						relationship_type: "one_to_many",
						sort_order: "alpha_asc",
						is_active: true,
					});
				}
			}
		}

		if (relationships.length) {
			const relRes = await authFetch(apiBase() + "/api/data-mapping/" + state.sourceId + "/relationships", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ relationships: relationships }),
			});
			const relData = await relRes.json().catch(function () {
				return {};
			});
			if (!relRes.ok) {
				notify((relData && relData.detail) || "Mappings saved but relationships failed");
				return;
			}
			state.config = relData.configuration || state.config;
		}

		notify(
			"Activated " +
				mappings.length +
				" Excel dropdown(s)" +
				(relationships.length ? " · chain linked" : "") +
				". Try the cascade in the live preview."
		);
		render();
		emitColumnsChanged();
		if (typeof global.renderFormLivePreview === "function") {
			global.renderFormLivePreview();
		}
	}

	async function loadExisting() {
		const eid = eventId();
		if (!eid) return;
		const res = await authFetch(apiBase() + "/api/data-mapping/event/" + encodeURIComponent(eid));
		const data = await res.json().catch(function () {
			return {};
		});
		if (!res.ok || !(data.sources || []).length) return;
		const active =
			data.sources.find(function (s) {
				return s.status === "active" || s.status === "configured";
			}) || data.sources[0];
		if (!active) return;
		state.sourceId = active.id;
		const cfgRes = await authFetch(apiBase() + "/api/data-mapping/" + active.id + "/configuration");
		const cfg = await cfgRes.json().catch(function () {
			return {};
		});
		if (!cfgRes.ok) return;
		state.config = cfg;
		state.columns = (cfg.columns || []).slice().sort(function (a, b) {
			return (a.column_index || 0) - (b.column_index || 0);
		});
		state.selected = (cfg.mappings || []).map(function (m) {
			const col = (cfg.columns || []).find(function (c) {
				return c.id === m.column_id;
			});
			return {
				column_id: m.column_id,
				column_name: col ? col.column_name : "",
				sort_order: m.sort_order || "alpha_asc",
				is_searchable: m.is_searchable !== false,
			};
		});
		if (!state.selected.length) {
			state.selected = [{ column_id: "", column_name: "", sort_order: "alpha_asc", is_searchable: true }];
		}
		const midToCol = {};
		(cfg.mappings || []).forEach(function (m) {
			midToCol[m.id] = m.column_id;
		});
		state.relationships = (cfg.relationships || []).map(function (r) {
			return {
				parent_column_id: midToCol[r.parent_mapping_id] || "",
				child_column_id: midToCol[r.child_mapping_id] || "",
			};
		});
		const shRes = await authFetch(apiBase() + "/api/data-mapping/" + active.id + "/sheets");
		const sh = await shRes.json().catch(function () {
			return {};
		});
		state.sheets = sh.sheets || [];
		render();
		emitColumnsChanged();
	}

	function bind() {
		const panel = el("sdmPanel");
		if (!panel || panel.dataset.bound === "1") return;
		panel.dataset.bound = "1";

		const fileInput = el("sdmFileInput");
		if (fileInput) {
			fileInput.addEventListener("change", function () {
				const f = fileInput.files && fileInput.files[0];
				if (f) uploadFile(f);
				fileInput.value = "";
			});
		}
		const sheetSel = el("sdmSheetSelect");
		if (sheetSel) {
			sheetSel.addEventListener("change", function () {
				selectSheet(sheetSel.value);
			});
		}
		const saveBtn = el("sdmSaveBtn");
		if (saveBtn) saveBtn.addEventListener("click", saveAndActivate);

		const mapBox = el("sdmMappingRows");
		if (mapBox) {
			mapBox.addEventListener("click", function (e) {
				const t = e.target;
				if (!t) return;
				if (t.id === "sdmAddColumn") {
					syncSelectedFromDom();
					state.selected.push({
						column_id: "",
						column_name: "",
						sort_order: "alpha_asc",
						is_searchable: true,
					});
					render();
					return;
				}
				if (t.classList.contains("sdm-col-remove")) {
					const row = t.closest(".sdm-map-row");
					const idx = row ? Number(row.getAttribute("data-idx")) : -1;
					syncSelectedFromDom();
					if (idx >= 0) state.selected.splice(idx, 1);
					if (!state.selected.length) {
						state.selected = [{ column_id: "", column_name: "", sort_order: "alpha_asc", is_searchable: true }];
					}
					state.relationships = relationshipsFromOrder();
					render();
					emitColumnsChanged();
					return;
				}
				if (t.classList.contains("sdm-move-up") || t.classList.contains("sdm-move-down")) {
					const idx = Number(t.getAttribute("data-idx"));
					syncSelectedFromDom();
					if (!(idx >= 0 && idx < state.selected.length)) return;
					const swapWith = t.classList.contains("sdm-move-up") ? idx - 1 : idx + 1;
					if (swapWith < 0 || swapWith >= state.selected.length) return;
					const tmp = state.selected[idx];
					state.selected[idx] = state.selected[swapWith];
					state.selected[swapWith] = tmp;
					state.relationships = relationshipsFromOrder();
					render();
					emitColumnsChanged();
				}
			});
			mapBox.addEventListener("change", function (e) {
				if (
					e.target &&
					(e.target.classList.contains("sdm-col-select") ||
						e.target.classList.contains("sdm-sort-select") ||
						e.target.classList.contains("sdm-searchable"))
				) {
					syncSelectedFromDom();
					state.relationships = relationshipsFromOrder();
					renderChainPreview();
					renderHint();
					emitColumnsChanged();
				}
			});
		}

		const refreshBtn = el("sdmReloadBtn");
		if (refreshBtn) refreshBtn.addEventListener("click", loadExisting);
	}

	function init() {
		bind();
		render();
		loadExisting().catch(function () {});
	}

	global.JodDataMapping = {
		init: init,
		reload: loadExisting,
		render: render,
		getColumns: getSelectedColumnsForBuilder,
		getAllColumns: function () {
			return (state.columns || []).slice();
		},
		getSourceId: function () {
			return state.sourceId;
		},
		getChildColumnIds: function () {
			syncRelsFromDom();
			return (state.relationships || [])
				.map(function (r) {
					return r.child_column_id;
				})
				.filter(Boolean);
		},
		getRelationships: function () {
			syncRelsFromDom();
			return (state.relationships || []).slice();
		},
		getSortForColumn: function (columnId) {
			const s = (state.selected || []).find(function (x) {
				return x.column_id === columnId;
			});
			return s ? s.sort_order : "alpha_asc";
		},
		activate: saveAndActivate,
	};
})(window);
