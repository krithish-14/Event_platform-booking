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
		if (!formId) return Promise.resolve(null);

		var fieldSeq = {};

		return fetchJson(buildUrl("/api/registration/" + encodeURIComponent(formKey) + "/data-fields"))
			.then(function (data) {
				var fields = (data && data.fields) || [];
				if (!fields.length) return data;

				var byQ = {};
				fields.forEach(function (f) {
					byQ[f.question_id] = f;
				});

				var childrenOf = {};
				fields.forEach(function (f) {
					var parentId = f.parent_question_id;
					if (parentId) {
						if (!childrenOf[parentId]) childrenOf[parentId] = [];
						childrenOf[parentId].push(f.question_id);
					}
				});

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

				function parentAnswersForElement(el, qid) {
					var parents = {};
					var field = byQ[qid];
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

				function resetDescendantsFrom(sourceEl, qid) {
					var stack = (childrenOf[qid] || []).slice();
					while (stack.length) {
						var cid = stack.pop();
						var metaC = byQ[cid];
						findAllSelects(container, cid).forEach(function (childEl) {
							var sourceScope = selectScope(sourceEl);
							var childScope = selectScope(childEl);
							// Once-section parent updates every ticket copy; repeat parent only its block.
							if (sourceScope && sourceScope.classList && sourceScope.classList.contains("pub-form-section-repeat")) {
								if (childScope !== sourceScope) return;
							}
							fillSelect(childEl, [], (metaC && metaC.placeholder) || "-- Select parent first --", true);
						});
						(childrenOf[cid] || []).forEach(function (x) {
							stack.push(x);
						});
					}
				}

				function loadOptionsForElement(el, qid) {
					var field = byQ[qid];
					if (!el || !field) return Promise.resolve();

					var requiredParents = parentIdsFor(field);
					var parents = parentAnswersForElement(el, qid);
					var missing = requiredParents.filter(function (pid) {
						return !parents[pid];
					});

					if (missing.length) {
						fillSelect(el, [], field.placeholder || "-- Select parent first --", true);
						return Promise.resolve();
					}

					var key = instanceKey(el, qid);
					var seq = (fieldSeq[key] || 0) + 1;
					fieldSeq[key] = seq;
					el.dataset.loading = "1";
					var params = { limit: "2000" };
					Object.keys(parents).forEach(function (pid) {
						params["parent_" + pid] = parents[pid];
					});
					var url = buildUrl(
						"/api/registration/" + encodeURIComponent(formKey) + "/dropdown/" + encodeURIComponent(qid) + "/options",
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
						return loadOptionsForElement(el, qid);
					}));
				}

				fields.forEach(function (f) {
					var els = findAllSelects(container, f.question_id);
					els.forEach(function (el) {
						if (!el || el.tagName !== "SELECT") return;
						el.classList.add("smart-mapped-select");
						el.dataset.smartMapped = "1";
						el.dataset.qid = f.question_id;
						if (f.parent_question_id) el.dataset.parentQid = f.parent_question_id;

						var requiredParents = parentIdsFor(f);
						if (!requiredParents.length) {
							loadOptionsForElement(el, f.question_id);
						} else {
							fillSelect(el, [], f.placeholder || "-- Select parent first --", true);
						}
					});
				});

				container._jodSmartState = {
					byQ: byQ,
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
						var qid = t.dataset.qid;
						if (!qid || !st.byQ[qid]) return;
						st.resetDescendants(t, qid);
						(st.childrenOf[qid] || []).forEach(function (cid) {
							st.loadOptions(cid, t);
						});
					});
				}

				fields.forEach(function (f) {
					if (!f.parent_question_id) return;
					findAllSelects(container, f.question_id).forEach(function (el) {
						var parents = parentAnswersForElement(el, f.question_id);
						if (Object.keys(parents).length) loadOptionsForElement(el, f.question_id);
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
			})
			.catch(function () {
				return null;
			});
	}

	global.JodDynamicDropdown = {
		init: init,
		OTHER_VALUE: OTHER_VALUE,
		OTHER_LABEL: OTHER_LABEL,
		wireOtherSelect: wireOtherSelect,
		resolveAnswer: resolveAnswer,
		fillSelect: fillSelect,
		findSelect: findSelect,
		findAllSelects: findAllSelects,
	};
})(window);
