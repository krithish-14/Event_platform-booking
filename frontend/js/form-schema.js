/**
 * Registration form schema helpers — sections + repeat_per_ticket.
 * Legacy flat question arrays are supported.
 */
(function (global) {
	"use strict";

	function uid(prefix) {
		return (prefix || "sec_") + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
	}

	function cloneQuestion(q) {
		if (!q || typeof q !== "object") return q;
		var out = Object.assign({}, q);
		if (Array.isArray(q.options)) out.options = q.options.slice();
		if (q.show_if && typeof q.show_if === "object") out.show_if = Object.assign({}, q.show_if, {
			values: Array.isArray(q.show_if.values) ? q.show_if.values.slice() : []
		});
		return out;
	}

	function defaultSection(partial) {
		return Object.assign({
			id: uid("sec_"),
			title: "Registration",
			repeat_per_ticket: false,
			questions: []
		}, partial || {});
	}

	function normalizeSchema(raw) {
		if (!raw) {
			return { sections: [defaultSection({ title: "Registration", questions: [] })] };
		}
		if (typeof raw === "string") {
			try { raw = JSON.parse(raw); } catch (_) { raw = []; }
		}
		if (Array.isArray(raw)) {
			return {
				sections: [defaultSection({
					id: "sec_main",
					title: "Registration",
					repeat_per_ticket: false,
					questions: raw.map(cloneQuestion)
				})]
			};
		}
		if (raw && typeof raw === "object") {
			if (Array.isArray(raw.sections)) {
				var sections = raw.sections.map(function (sec, idx) {
					return defaultSection({
						id: String((sec && sec.id) || ("sec_" + (idx + 1))),
						title: String((sec && sec.title) || ("Section " + (idx + 1))),
						repeat_per_ticket: !!(sec && sec.repeat_per_ticket),
						questions: Array.isArray(sec && sec.questions) ? sec.questions.map(cloneQuestion) : []
					});
				});
				if (!sections.length) sections = [defaultSection({ id: "sec_main", title: "Registration" })];
				return { sections: sections };
			}
			if (Array.isArray(raw.schema)) return normalizeSchema(raw.schema);
			if (Array.isArray(raw.questions)) return normalizeSchema(raw.questions);
		}
		return { sections: [defaultSection({ id: "sec_main", title: "Registration" })] };
	}

	function flattenQuestions(schema) {
		var norm = normalizeSchema(schema);
		var out = [];
		norm.sections.forEach(function (sec) {
			(sec.questions || []).forEach(function (q) {
				var item = cloneQuestion(q);
				item.section_id = sec.id;
				item.repeat_per_ticket = !!sec.repeat_per_ticket;
				out.push(item);
			});
		});
		return out;
	}

	function exportSchema(sections) {
		var list = Array.isArray(sections) ? sections : normalizeSchema(sections).sections;
		return {
			_jod_schema: 2,
			sections: list.map(function (sec) {
				return {
					id: String(sec.id || uid("sec_")),
					title: String(sec.title || "Registration"),
					repeat_per_ticket: !!sec.repeat_per_ticket,
					questions: Array.isArray(sec.questions) ? sec.questions.map(cloneQuestion) : []
				};
			})
		};
	}

	function isLegacyArray(raw) {
		return Array.isArray(raw);
	}

	function forPublishedRender(schema, quantity) {
		var norm = normalizeSchema(schema);
		var qty = Math.max(1, parseInt(quantity, 10) || 1);
		var blocks = [];
		var onceSecs = [];
		var repeatSecs = [];
		norm.sections.forEach(function (sec) {
			if (sec && sec.repeat_per_ticket) repeatSecs.push(sec);
			else onceSecs.push(sec);
		});

		function sectionHasQuestions(sec) {
			return !!(sec && Array.isArray(sec.questions) && sec.questions.length);
		}

		function pushOnceBlocks() {
			onceSecs.forEach(function (sec) {
				blocks.push({
					section: sec,
					ticketIndex: null,
					label: (sec && sec.title) || "Registration",
					repeat: false,
					idPrefix: ""
				});
			});
		}

		// No duplicate-per-ticket sections — render once-sections only.
		if (!repeatSecs.length) {
			pushOnceBlocks();
			return blocks;
		}

		var hasOnceQuestions = onceSecs.some(sectionHasQuestions);
		var hasRepeatQuestions = repeatSecs.some(sectionHasQuestions);

		// Main form = ticket 1; duplicate section only for tickets 2..qty
		// so qty=3 → main + Ticket 2 + Ticket 3 (3 forms total, not 4).
		if (hasOnceQuestions) {
			onceSecs.forEach(function (sec) {
				if (!sectionHasQuestions(sec)) return;
				blocks.push({
					section: sec,
					ticketIndex: 0,
					label: qty > 1 ? "Ticket 1" : ((sec && sec.title) || "Registration"),
					repeat: true,
					idPrefix: "t0__"
				});
			});
			if (hasRepeatQuestions) {
				for (var extra = 1; extra < qty; extra++) {
					repeatSecs.forEach(function (sec) {
						if (!sectionHasQuestions(sec)) return;
						blocks.push({
							section: sec,
							ticketIndex: extra,
							label: "Ticket " + (extra + 1),
							repeat: true,
							idPrefix: "t" + extra + "__"
						});
					});
				}
			} else if (qty > 1) {
				// Repeat flag on but no questions there — duplicate the main form instead.
				for (var copy = 1; copy < qty; copy++) {
					onceSecs.forEach(function (sec) {
						if (!sectionHasQuestions(sec)) return;
						blocks.push({
							section: sec,
							ticketIndex: copy,
							label: "Ticket " + (copy + 1),
							repeat: true,
							idPrefix: "t" + copy + "__"
						});
					});
				}
			}
			return blocks;
		}

		// Only duplicate sections have questions — show exactly qty copies.
		for (var i = 0; i < qty; i++) {
			repeatSecs.forEach(function (sec) {
				if (!sectionHasQuestions(sec)) return;
				blocks.push({
					section: sec,
					ticketIndex: i,
					label: qty > 1 ? ("Ticket " + (i + 1)) : ((sec && sec.title) || "Attendee"),
					repeat: true,
					idPrefix: "t" + i + "__"
				});
			});
		}
		return blocks;
	}

	global.JodFormSchema = {
		uid: uid,
		normalizeSchema: normalizeSchema,
		flattenQuestions: flattenQuestions,
		exportSchema: exportSchema,
		defaultSection: defaultSection,
		cloneQuestion: cloneQuestion,
		isLegacyArray: isLegacyArray,
		forPublishedRender: forPublishedRender
	};
})(window);
