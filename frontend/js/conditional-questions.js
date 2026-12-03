/**
 * Conditional show/hide was removed from the form builder.
 * Excel Integrated Dropdowns handle dependent options instead.
 * This stub keeps older published pages from breaking if they still load the script.
 */
(function (global) {
	"use strict";

	function apply(container, schema) {
		if (!container || !Array.isArray(schema)) return;
		schema.forEach(function (q) {
			if (!q || !q.id) return;
			var group =
				container.querySelector('[data-qid="' + String(q.id).replace(/"/g, '\\"') + '"]') ||
				(container.querySelector("#" + CSS.escape(q.id)) &&
					container.querySelector("#" + CSS.escape(q.id)).closest(".question-group, .setup-form-group, [data-question-group='1']"));
			if (!group) return;
			group.hidden = false;
			group.style.display = "";
			group.setAttribute("data-cond-hidden", "0");
		});
	}

	function init(config) {
		var container = (config && config.container) || document;
		var schema = (config && config.schema) || [];
		apply(container, schema);
		return {
			apply: function () {
				apply(container, schema);
			},
			isQuestionVisible: function () {
				return true;
			},
		};
	}

	global.JodConditionalQuestions = {
		init: init,
		apply: apply,
		isQuestionVisible: function () {
			return true;
		},
		readAnswer: function () {
			return "";
		},
	};
})(typeof window !== "undefined" ? window : globalThis);
