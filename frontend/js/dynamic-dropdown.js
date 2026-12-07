/**
 * Smart Data Mapping — dependent Excel dropdowns on published registration forms.
 * Parent selection filters child options (primary-key style); values are unique.
 * Supports multi-ticket repeat sections (multiple selects share the same data-qid).
 */
(function (global) {
	"use strict";

	function apiOrigin() {
		if (global.JodConfig && typeof global.JodConfig.getApiOrigin === "function") {
			return global.JodConfig.getApiOrigin();
		}
		return "";
	}

	function buildUrl(path, params) {
		const base = apiOrigin().replace(/\/$/, "");
		const url = new URL(base + path, global.location.origin);
		Object.keys(params || {}).forEach(function (k) {
			const v = params[k];
			if (v == null || v === "") return;
			url.searchParams.set(k, v);
		});
		return url.toString();
	}

	async function fetchJson(url) {
		const res = await fetch(url, { credentials: "include", cache: "no-store" });
		const data = await res.json().catch(function () {
			return {};
		});
		if (!res.ok) {
			const err = new Error((data && data.detail) || "Request failed");
			err.status = res.status;
			err.data = data;
			throw err;
		}
		return data;
	}

	function normKey(opt) {
		var text = String(opt == null ? "" : opt).replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
		if (!text) return "";
		var asNum = Number(text.replace(/,/g, ""));
		if (!isNaN(asNum) && String(text.replace(/,/g, "")).match(/^-?\d+(\.0+)?$/)) {
			return String(Math.trunc(asNum));
		}
		return text.toLowerCase();
	}

	function dedupeOptions(options) {
		var seen = {};
		var out = [];
		(options || []).forEach(function (opt) {
			var disp = String(opt == null ? "" : opt).replace(/\u00a0/g, " ").replace(/\s+/g, " ").trim();
			var key = normKey(disp);
			if (!key || seen[key]) return;
			seen[key] = true;
			var n = Number(disp.replace(/,/g, ""));
			if (!isNaN(n) && String(disp.replace(/,/g, "")).match(/^-?\d+(\.0+)?$/)) {
				disp = String(Math.trunc(n));
			}
			out.push(disp);
		});
		return out;
	}

	var OTHER_VALUE = "__other__";
	var OTHER_LABEL = "Other";

	function isOthersChoice(val) {
		var t = String(val == null ? "" : val)
			.replace(/\u00a0/g, " ")
			.replace(/\s+/g, " ")
			.trim()
			.toLowerCase();
		if (!t) return false;
		if (t === OTHER_VALUE || t === "__other__") return true;
		return t === "others" || t === "other";
	}

	function selectLooksLikeOthers(el) {
		if (!el) return false;
		if (el.value === OTHER_VALUE) return true;
		if (isOthersChoice(el.value)) return true;
		var opt = el.options && el.options[el.selectedIndex];
		if (opt && isOthersChoice(opt.textContent || opt.label || opt.value)) return true;
		return false;
	}

	function findUnlockInput(select) {
		var wrap = select && (select.closest("[data-question-group], .question-group, .setup-form-group") || select.parentNode);
		if (!wrap || !wrap.querySelectorAll) return null;
		var origId = (select.dataset && select.dataset.unlockOrigId) || "";
		if (origId && origId.slice(-4) === "__dd") origId = origId.slice(0, -4);
		var sid = select.id || "";
		if (sid.slice(-4) === "__dd") sid = sid.slice(0, -4);
		var keys = {};
		[origId, sid, select.getAttribute("name")].forEach(function (k) {
			if (k) keys[k] = true;
		});
		var inputs = wrap.querySelectorAll("input.smart-others-input");
		for (var i = 0; i < inputs.length; i++) {
			var forId = inputs[i].getAttribute("data-unlock-for") || inputs[i].id || "";
			if (keys[forId] || !origId) return inputs[i];
		}
		return inputs.length ? inputs[0] : null;
	}

	function removeUnlockInputs(select) {
		var wrap = select && (select.closest("[data-question-group], .question-group, .setup-form-group") || select.parentNode);
		if (!wrap || !wrap.querySelectorAll) return;
		wrap.querySelectorAll("input.smart-others-input").forEach(function (input) {
			input.hidden = true;
			input.disabled = true;
			input.style.display = "none";
			input.removeAttribute("required");
			input.removeAttribute("id");
			input.removeAttribute("name");
			input.value = "";
			if (input.parentNode) input.parentNode.removeChild(input);
		});
	}

	function unlockSelectToText(select, placeholder) {
		if (!select || select.tagName !== "SELECT") return null;
		var origId = select.dataset.unlockOrigId || select.id || select.getAttribute("name") || "";
		if (!origId) return null;
		var origName = select.dataset.unlockOrigName || select.getAttribute("name") || origId;
		if (!select.dataset.unlockOrigId) select.dataset.unlockOrigId = origId;
		if (!select.dataset.unlockOrigName) select.dataset.unlockOrigName = origName;
		if (!select.dataset.unlockRequired) {
			select.dataset.unlockRequired =
				select.required || select.getAttribute("required") != null ? "1" : "0";
		}
		select.hidden = true;
		select.disabled = true;
		select.style.display = "none";
		select.classList.add("smart-others-hidden");
		select.setAttribute("aria-hidden", "true");
		select.removeAttribute("required");
		if (select.id === origId) select.id = origId + "__dd";
		select.removeAttribute("name");

		var input = findUnlockInput(select);
		if (!input) {
			input = document.createElement("input");
			input.type = "text";
			input.className = select.classList.contains("form-select")
				? "form-input smart-others-input"
				: "setup-input smart-others-input";
			input.setAttribute("data-unlock-for", origId);
			input.autocomplete = "name";
			input.style.cssText = "width:100%;display:block;";
			if (select.style && select.style.borderRadius) {
				input.style.borderRadius = select.style.borderRadius;
			}
			if (select.parentNode) {
				select.parentNode.insertBefore(input, select.nextSibling);
			}
		}
		input.id = origId;
		input.name = origName;
		input.placeholder = placeholder || "Enter your answer";
		input.hidden = false;
		input.removeAttribute("hidden");
		input.disabled = false;
		input.style.display = "block";
		if (select.dataset.unlockRequired === "1") input.setAttribute("required", "required");
		else input.removeAttribute("required");
		select.dataset.othersUnlocked = "1";
		return input;
	}

	function restoreSelectFromText(select) {
		if (!select || select.tagName !== "SELECT") return;
		var origId = select.dataset.unlockOrigId || "";
		if (origId && origId.slice(-4) === "__dd") origId = origId.slice(0, -4);
		if (!origId && select.id && select.id.slice(-4) === "__dd") origId = select.id.slice(0, -4);
		if (!origId) origId = select.id || "";
		var origName = select.dataset.unlockOrigName || origId;
		removeUnlockInputs(select);
		select.hidden = false;
		select.disabled = false;
		select.style.display = "";
		select.classList.remove("smart-others-hidden");
		select.removeAttribute("aria-hidden");
		if (origId) select.id = origId;
		if (origName) select.setAttribute("name", origName);
		if (select.dataset.unlockRequired === "1") select.setAttribute("required", "required");
		select.dataset.othersUnlocked = "0";
		if (select.dataset.allowOther === "1") syncOtherVisibility(select);
	}

	function ensureOtherInput(select) {
		if (!select || select.dataset.allowOther !== "1") return null;
		var wrapId = select.id || select.getAttribute("name") || select.dataset.qid || "";
		if (!wrapId) return null;
		var inputId = wrapId + "__other";
		var existing = document.getElementById(inputId);
		if (existing) return existing;
		var wrap = document.createElement("div");
		wrap.className = "dropdown-other-wrap";
		wrap.style.cssText = "margin-top:0.55rem;display:none;";
		wrap.dataset.otherFor = wrapId;
		var input = document.createElement("input");
		input.type = "text";
		input.id = inputId;
		input.name = inputId;
		input.className = select.classList.contains("form-select") ? "form-input" : "setup-input";
		input.placeholder = "Enter answer";
		input.autocomplete = "off";
		input.style.cssText = "width:100%;";
		wrap.appendChild(input);
		if (select.parentNode) {
			select.parentNode.insertBefore(wrap, select.nextSibling);
		}
		return input;
	}

	function syncOtherVisibility(select) {
		if (!select) return;
		var input = ensureOtherInput(select);
		var wrap = input && input.parentElement;
		var isOther = select.value === OTHER_VALUE;
		if (wrap) wrap.style.display = isOther ? "block" : "none";
		if (input) {
			if (isOther) {
				if (select.required || select.getAttribute("required") != null) {
					input.setAttribute("required", "required");
				}
			} else {
				input.removeAttribute("required");
				if (!isOther) input.value = "";
			}
		}
	}

	function wireOtherSelect(select) {
		if (!select || select.dataset.allowOther !== "1") return;
		ensureOtherInput(select);
		if (select.dataset.otherWired === "1") {
			syncOtherVisibility(select);
			return;
		}
		select.dataset.otherWired = "1";
		select.addEventListener("change", function () {
			syncOtherVisibility(select);
		});
		syncOtherVisibility(select);
	}

	function fillSelect(select, options, placeholder, disabled) {
		if (!select) return;
		if (select.dataset.othersUnlocked === "1") return;
		removeUnlockInputs(select);
		var prev = select.value;
		var unique = dedupeOptions(options);
		var allowOther = select.dataset.allowOther === "1";
		select.innerHTML = "";
		var ph = document.createElement("option");
		ph.value = "";
		ph.disabled = true;
		ph.selected = true;
		ph.textContent = placeholder || "-- Select an option --";
		select.appendChild(ph);
		unique.forEach(function (opt) {
			if (normKey(opt) === normKey(OTHER_LABEL) || opt === OTHER_VALUE) return;
			var o = document.createElement("option");
			o.value = opt;
			o.textContent = opt;
			select.appendChild(o);
		});
		if (allowOther) {
			var otherOpt = document.createElement("option");
			otherOpt.value = OTHER_VALUE;
			otherOpt.textContent = OTHER_LABEL;
			select.appendChild(otherOpt);
		}
		if (prev === OTHER_VALUE && allowOther) {
			select.value = OTHER_VALUE;
			ph.selected = false;
		} else if (prev && unique.indexOf(prev) >= 0) {
			select.value = prev;
			ph.selected = false;
		}
		select.disabled = !!disabled;
		if (!disabled) {
			select.removeAttribute("disabled");
		}
		if (allowOther) wireOtherSelect(select);
		else syncOtherVisibility(select);
	}

	function findAllSelects(container, qid) {
		if (!qid || !container || !container.querySelectorAll) return [];
		var escaped = String(qid).replace(/"/g, '\\"');
		var found = [];
		var seen = {};
		function push(el) {
			if (!el || el.tagName !== "SELECT") return;
			var key = el.id || el.getAttribute("name") || String(found.length);
			if (seen[key]) return;
			seen[key] = true;
			found.push(el);
		}
		try {
			var byId = container.querySelector("#" + CSS.escape(qid));
			push(byId);
		} catch (_) {}
		container.querySelectorAll('select[name="' + escaped + '"]').forEach(push);
		container.querySelectorAll('select[data-qid="' + escaped + '"]').forEach(push);
		return found;
	}

	function findSelect(container, qid) {
		var all = findAllSelects(container, qid);
		return all.length ? all[0] : null;
	}

	function selectScope(el) {
		if (!el || !el.closest) return null;
		return (
			el.closest(".pub-form-section-repeat") ||
			el.closest(".pub-form-section") ||
			el.closest("[data-ticket-index]") ||
			null
		);
	}

	function findSelectNear(container, sourceEl, qid) {
		if (!qid) return null;
		var scope = selectScope(sourceEl);
		if (scope) {
			var local = findAllSelects(scope, qid);
			if (local.length) return local[0];
		}
		// Shared once-section parent: prefer an unprefixed / non-repeat select.
		var all = findAllSelects(container, qid);
		for (var i = 0; i < all.length; i++) {
			var candidate = all[i];
			var candScope = selectScope(candidate);
			if (!candScope || !candScope.classList || !candScope.classList.contains("pub-form-section-repeat")) {
				return candidate;
			}
		}
		return all.length ? all[0] : null;
	}

	function readSelectValue(el) {
		if (!el) return "";
		var v = el.value;
		if (v === OTHER_VALUE) {
			var otherEl = document.getElementById((el.id || el.getAttribute("name") || el.dataset.qid || "") + "__other");
			var custom = otherEl ? String(otherEl.value || "").trim() : "";
			return custom;
		}
		if (v != null && String(v).trim() !== "") return String(v).trim();
		var opt = el.options && el.options[el.selectedIndex];
		if (opt && opt.value && opt.value !== OTHER_VALUE) return String(opt.value).trim();
		return "";
	}

	function resolveAnswer(select) {
		if (!select) return { value: "", isOther: false };
		if (select.value === OTHER_VALUE) {
			var otherEl = document.getElementById((select.id || select.getAttribute("name") || select.dataset.qid || "") + "__other");
			return { value: otherEl ? String(otherEl.value || "").trim() : "", isOther: true };
		}
		return { value: readSelectValue(select), isOther: false };
	}

	function init(config) {
		var formId = config.formId;
		var formKey = config.formKey || formId;
		var container = config.container || document;
		var othersUnlocksChild = config.othersUnlocksChild === true;
		if (container) container._jodOthersUnlock = othersUnlocksChild;
		if (!formId) return Promise.resolve(null);

		var fieldSeq = {};

		return fetchJson(buildUrl("/api/registration/" + encodeURIComponent(formKey) + "/data-fields"))
			.then(function (data) {
				var fields = (data && data.fields) || [];
				if (!fields.length) return data;

				var byQ = {};
				var byColumn = {};
				fields.forEach(function (f) {
					byQ[f.question_id] = f;
					if (f.column_id) byColumn[String(f.column_id)] = f;
				});

				var childrenOf = {};
				fields.forEach(function (f) {
					var parentId = f.parent_question_id;
					if (parentId) {
						if (!childrenOf[parentId]) childrenOf[parentId] = [];
						childrenOf[parentId].push(f.question_id);
					}
				});

				function resolveFieldForSelect(el) {
					if (!el) return null;
					var formQid = el.getAttribute("data-form-qid") || el.getAttribute("data-qid") || el.dataset.qid || "";
					if (formQid && byQ[formQid]) return byQ[formQid];
					var mapQid = el.dataset.mapQid || "";
					if (mapQid && byQ[mapQid]) return byQ[mapQid];
					var col = el.getAttribute("data-smart-column") || el.dataset.smartColumn || "";
					if (col && byColumn[String(col)]) return byColumn[String(col)];
					return null;
				}

				function apiFieldKey(el, field) {
					// Prefer mapped question_id; fall back to Excel column id for unmapped Ticket 1 fields.
					if (field && field.question_id) return field.question_id;
					var col = el && (el.getAttribute("data-smart-column") || el.dataset.smartColumn);
					return col || "";
				}

				function parentIdsFor(field) {
					var ids = [];
					if (field && field.parent_question_ids && field.parent_question_ids.length) {
						ids = field.parent_question_ids.slice();
					} else if (field && field.parent_question_id) {
						ids = [field.parent_question_id];
					}
					return ids.filter(function (pid) {
						return !!byQ[pid] && findAllSelects(container, pid).length > 0;
					});
				}

				function parentAnswersForElement(el, field) {
					var parents = {};
					parentIdsFor(field).forEach(function (pid) {
						var pel = findSelectNear(container, el, pid);
						var val = readSelectValue(pel);
						if (val) parents[pid] = val;
					});
					return parents;
				}

				function instanceKey(el, qid) {
					return (el && (el.id || el.getAttribute("name"))) || qid;
				}

				function ancestorIsOthers(el, field) {
					if (!othersUnlocksChild) return false;
					var hit = false;
					parentIdsFor(field).forEach(function (ppid) {
						if (selectLooksLikeOthers(findSelectNear(container, el, ppid))) hit = true;
					});
					if (hit) return true;
					var parents = parentAnswersForElement(el, field);
					var pid;
					for (pid in parents) {
						if (Object.prototype.hasOwnProperty.call(parents, pid) && isOthersChoice(parents[pid])) {
							return true;
						}
					}
					var colFilters = columnFiltersFromScope(el);
					var fk;
					for (fk in colFilters) {
						if (Object.prototype.hasOwnProperty.call(colFilters, fk) && isOthersChoice(colFilters[fk])) {
							return true;
						}
					}
					if (sourceLooksLikeOthers(el)) return true;
					return false;
				}

				function sourceLooksLikeOthers(el) {
					var scope = selectScope(el) || container;
					var smartSelects = Array.prototype.slice.call(
						scope.querySelectorAll("select[data-smart-column]")
					);
					var idx = smartSelects.indexOf(el);
					if (idx < 0) return false;
					for (var i = 0; i < idx; i++) {
						if (selectLooksLikeOthers(smartSelects[i]) || isOthersChoice(readSelectValue(smartSelects[i]))) {
							return true;
						}
					}
					return false;
				}

				function resetDescendantsFrom(sourceEl, qid) {
					var parentOthers = othersUnlocksChild && selectLooksLikeOthers(sourceEl);
					var stack = (childrenOf[qid] || []).slice();
					while (stack.length) {
						var cid = stack.pop();
						var metaC = byQ[cid];
						findAllSelects(container, cid).forEach(function (childEl) {
							var sourceScope = selectScope(sourceEl);
							var childScope = selectScope(childEl);
							// Ticket-scoped parent only updates selects in the same ticket block.
							if (sourceScope && sourceScope.classList && sourceScope.classList.contains("pub-form-section-repeat")) {
								if (childScope !== sourceScope) return;
							}
							if (parentOthers) {
								unlockSelectToText(
									childEl,
									(metaC && metaC.placeholder) || "Enter " + ((metaC && metaC.title) || "your answer")
								);
							} else {
								restoreSelectFromText(childEl);
								fillSelect(childEl, [], (metaC && metaC.placeholder) || "-- Select parent first --", true);
							}
						});
						(childrenOf[cid] || []).forEach(function (x) {
							stack.push(x);
						});
					}
				}

				function columnFiltersFromScope(el) {
					var params = {};
					var scope = selectScope(el) || container;
					var smartSelects = Array.prototype.slice.call(
						scope.querySelectorAll("select[data-smart-column]")
					);
					var idx = smartSelects.indexOf(el);
					if (idx < 0) return params;
					for (var i = 0; i < idx; i++) {
						var p = smartSelects[i];
						var pcol = p.getAttribute("data-smart-column") || p.dataset.smartColumn || "";
						var pval = readSelectValue(p);
						if (pcol && pval) params["filter_" + pcol] = pval;
					}
					return params;
				}

				function loadOptionsForElement(el, fieldOrQid) {
					var field = typeof fieldOrQid === "object" && fieldOrQid
						? fieldOrQid
						: byQ[fieldOrQid] || resolveFieldForSelect(el);
					if (!el || !field) return Promise.resolve();

					if (othersUnlocksChild && ancestorIsOthers(el, field)) {
						unlockSelectToText(el, field.placeholder || ("Enter " + (field.title || field.column_name || "your answer")));
						return Promise.resolve();
					}
					restoreSelectFromText(el);

					var mapQid = field.question_id;
					var requiredParents = parentIdsFor(field);
					var parents = parentAnswersForElement(el, field);
					var missing = requiredParents.filter(function (pid) {
						return !parents[pid];
					});

					// Column-only wiring (no mapping row): wait for prior smart parents in the ticket.
					var colFilters = columnFiltersFromScope(el);
					var isColumnOnly = !byQ[mapQid] && !!(el.getAttribute("data-smart-column") || el.dataset.smartColumn);
					if (isColumnOnly) {
						var scope = selectScope(el) || container;
						var smartSelects = Array.prototype.slice.call(
							scope.querySelectorAll("select[data-smart-column]")
						);
						var myIdx = smartSelects.indexOf(el);
						if (myIdx > 0) {
							var priorMissing = false;
							for (var pi = 0; pi < myIdx; pi++) {
								if (!readSelectValue(smartSelects[pi])) {
									priorMissing = true;
									break;
								}
							}
							if (priorMissing) {
								fillSelect(el, [], field.placeholder || "-- Select parent first --", true);
								return Promise.resolve();
							}
						}
					} else if (missing.length) {
						fillSelect(el, [], field.placeholder || "-- Select parent first --", true);
						return Promise.resolve();
					}

					var key = instanceKey(el, mapQid);
					var seq = (fieldSeq[key] || 0) + 1;
					fieldSeq[key] = seq;
					el.dataset.loading = "1";
					var params = { limit: "2000" };
					Object.keys(parents).forEach(function (pid) {
						params["parent_" + pid] = parents[pid];
					});
					Object.keys(colFilters).forEach(function (fk) {
						params[fk] = colFilters[fk];
					});
					var apiKey = apiFieldKey(el, field);
					var url = buildUrl(
						"/api/registration/" + encodeURIComponent(formKey) + "/dropdown/" + encodeURIComponent(apiKey) + "/options",
						params
					);
					return fetchJson(url)
						.then(function (resp) {
							if (fieldSeq[key] !== seq) return;
							var opts = resp.options || [];
							var disabled = !!resp.disabled;
							var placeholder = field.placeholder || "-- Select an option --";
							if (!disabled && !opts.length) {
								placeholder = "No matching values for this selection";
							}
							if (!disabled) {
								fillSelect(el, opts, placeholder, false);
							} else {
								fillSelect(el, [], field.placeholder || "-- Select parent first --", true);
							}
							el.dataset.loading = "0";
						})
						.catch(function (err) {
							if (fieldSeq[key] !== seq) return;
							var msg = "Unable to load options";
							if (err && err.status === 404) msg = "Mapping not active — re-Activate in form builder";
							fillSelect(el, [], msg, true);
							el.dataset.loading = "0";
						});
				}

				function loadOptions(qid, sourceEl) {
					var targets = findAllSelects(container, qid);
					if (sourceEl) {
						var sourceScope = selectScope(sourceEl);
						if (sourceScope && sourceScope.classList && sourceScope.classList.contains("pub-form-section-repeat")) {
							targets = targets.filter(function (el) {
								return selectScope(el) === sourceScope;
							});
						}
					}
					return Promise.all(targets.map(function (el) {
						return loadOptionsForElement(el, byQ[qid] || qid);
					}));
				}

				function wireSelect(el, field) {
					if (!el || el.tagName !== "SELECT" || !field) return;
					var originalQid = el.getAttribute("data-form-qid") || el.getAttribute("data-qid") || "";
					if (originalQid && !el.getAttribute("data-form-qid")) {
						el.setAttribute("data-form-qid", originalQid);
					}
					el.classList.add("smart-mapped-select");
					el.dataset.smartMapped = "1";
					el.dataset.mapQid = field.question_id;
					// Align data-qid to mapped id so parent/child lookups find every ticket copy.
					el.dataset.qid = field.question_id;
					el.setAttribute("data-qid", field.question_id);
					if (field.column_id) {
						el.dataset.smartColumn = String(field.column_id);
						el.setAttribute("data-smart-column", String(field.column_id));
					}
					if (field.parent_question_id) el.dataset.parentQid = field.parent_question_id;

					var requiredParents = parentIdsFor(field);
					if (!requiredParents.length) {
						loadOptionsForElement(el, field);
					} else {
						fillSelect(el, [], field.placeholder || "-- Select parent first --", true);
					}
				}

				var wired = {};
				function markWired(el) {
					var key = el.id || el.getAttribute("name") || "";
					if (key && wired[key]) return true;
					if (key) wired[key] = true;
					return false;
				}

				fields.forEach(function (f) {
					findAllSelects(container, f.question_id).forEach(function (el) {
						if (markWired(el)) return;
						wireSelect(el, f);
					});
				});

				function labelTextForSelect(el) {
					var group = el.closest("[data-question-group], .question-group, .setup-form-group");
					var lab = group && group.querySelector("label, .question-label");
					var raw = lab ? lab.textContent : "";
					return String(raw || "")
						.replace(/\*/g, " ")
						.replace(/\s+/g, " ")
						.trim()
						.toLowerCase();
				}

				function normLabel(s) {
					return String(s || "")
						.replace(/\*/g, " ")
						.replace(/\s+/g, " ")
						.trim()
						.toLowerCase();
				}

				// Probe mapped fields for Excel column names (works before column_id ships on API).
				var probePromise = Promise.all(
					fields.map(function (f) {
						if (f.column_name) {
							f._columnName = f.column_name;
							return Promise.resolve(f);
						}
						if (f.column_id && !f._columnName) {
							// column_id path handled by resolveFieldForSelect
						}
						return fetchJson(
							buildUrl(
								"/api/registration/" +
									encodeURIComponent(formKey) +
									"/dropdown/" +
									encodeURIComponent(f.question_id) +
									"/options",
								{ limit: "1" }
							)
						)
							.then(function (resp) {
								f._columnName = resp && resp.column ? String(resp.column) : "";
								return f;
							})
							.catch(function () {
								return f;
							});
					})
				);

				return probePromise.then(function () {
				// Ticket 1 main-section selects often use different question ids than the
				// Activate mapping — wire them by shared Excel column id / column title.
				container.querySelectorAll("select[data-smart-column], select.smart-mapped-select").forEach(function (el) {
					if (markWired(el)) return;
					var field = resolveFieldForSelect(el);
					if (!field) {
						var col = el.getAttribute("data-smart-column") || el.dataset.smartColumn || "";
						var lab = labelTextForSelect(el);
						fields.forEach(function (f) {
							if (field) return;
							if (col && f.column_id && String(f.column_id) === String(col)) field = f;
							else if (f._columnName && lab && normLabel(f._columnName) === lab) field = f;
							else if (f._columnName && lab && lab.indexOf(normLabel(f._columnName)) >= 0) field = f;
						});
					}
					if (!field) {
						// Last resort: load via Excel column UUID (needs API column lookup).
						var col2 = el.getAttribute("data-smart-column") || el.dataset.smartColumn || "";
						if (!col2) return;
						el.classList.add("smart-mapped-select");
						el.dataset.smartMapped = "1";
						el.dataset.mapQid = col2;
						el.dataset.qid = col2;
						el.setAttribute("data-qid", col2);
						loadOptionsForElement(el, {
							question_id: col2,
							placeholder: el.options && el.options[0] ? el.options[0].textContent : "-- Select an option --",
							parent_question_id: null,
							parent_question_ids: [],
						});
						return;
					}
					wireSelect(el, field);
				});

				container._jodSmartState = {
					byQ: byQ,
					byColumn: byColumn,
					childrenOf: childrenOf,
					resetDescendants: resetDescendantsFrom,
					loadOptions: loadOptions,
					loadOptionsForElement: loadOptionsForElement,
				};
				if (!container._jodSmartChangeAttached) {
					container._jodSmartChangeAttached = true;
					container.addEventListener("change", function (ev) {
						var t = ev.target;
						if (!t || t.tagName !== "SELECT") return;
						var st = container._jodSmartState;
						if (!st) return;
						var qid = t.dataset.mapQid || t.dataset.qid;
						if (qid && st.byQ[qid]) {
							st.resetDescendants(t, qid);
							(st.childrenOf[qid] || []).forEach(function (cid) {
								st.loadOptions(cid, t);
							});
						}
						// Column-wired Ticket 1 fields: reload later smart selects in the same ticket.
						var col = t.getAttribute("data-smart-column") || t.dataset.smartColumn;
						if (!col) return;
						var scope = selectScope(t) || container;
						var smartSelects = Array.prototype.slice.call(
							scope.querySelectorAll("select[data-smart-column]")
						);
						var idx = smartSelects.indexOf(t);
						if (idx < 0) return;
						for (var si = idx + 1; si < smartSelects.length; si++) {
							var childEl = smartSelects[si];
							var childField = resolveFieldForSelect(childEl) || {
								question_id: childEl.getAttribute("data-smart-column") || childEl.dataset.smartColumn,
								placeholder: "-- Select an option --",
								parent_question_id: null,
								parent_question_ids: [],
							};
							loadOptionsForElement(childEl, childField);
						}
					});
				}

				fields.forEach(function (f) {
					if (!f.parent_question_id) return;
					findAllSelects(container, f.question_id).forEach(function (el) {
						var parents = parentAnswersForElement(el, f);
						if (Object.keys(parents).length) loadOptionsForElement(el, f);
					});
				});

				if (data.source_version_hash) {
					var hashInput = container.querySelector('input[name="_data_mapping_hash"]');
					if (!hashInput) {
						hashInput = document.createElement("input");
						hashInput.type = "hidden";
						hashInput.name = "_data_mapping_hash";
						hashInput.id = "_data_mapping_hash";
						var form = container.querySelector("form") || container;
						form.appendChild(hashInput);
					}
					hashInput.value = data.source_version_hash;
				}

				data.reload = function (qid) {
					return loadOptions(qid);
				};
				return data;
				}); // end probePromise.then
			})
			.catch(function () {
				return null;
			});
	}

	global.JodDynamicDropdown = {
		init: init,
		OTHER_VALUE: OTHER_VALUE,
		OTHER_LABEL: OTHER_LABEL,
		isOthersChoice: isOthersChoice,
		selectLooksLikeOthers: selectLooksLikeOthers,
		unlockSelectToText: unlockSelectToText,
		restoreSelectFromText: restoreSelectFromText,
		wireOtherSelect: wireOtherSelect,
		resolveAnswer: resolveAnswer,
		fillSelect: fillSelect,
		findSelect: findSelect,
		findAllSelects: findAllSelects,
	};
})(window);
