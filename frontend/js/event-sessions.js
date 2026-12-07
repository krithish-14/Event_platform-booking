/* Event Schedule & Session Management — host builder, session overview, scanner session picker. */
(function (global) {
	"use strict";

	var MAX_SESSIONS = 50;
	var STATUSES = [["active", "Active"], ["inactive", "Inactive (paused)"], ["cancelled", "Cancelled"]];
	var MODES = [
		["all_attendees", "All ticket holders of this event"],
		["registered", "Only attendees registered for this session"],
		["ticket_types", "Attendees with selected ticket types / packages"]
	];

	// ── Pure helpers (also used by tests under Node) ──────────────────────────
	var keySeq = 0;
	function newKey() { keySeq += 1; return "s" + Date.now().toString(36) + keySeq; }

	function blankSession(defaults) {
		var d = defaults || {};
		return {
			_key: newKey(),
			session_id: null,
			session_name: d.session_name || "",
			session_description: "",
			session_date: d.session_date || "",
			start_time: d.start_time || "",
			end_time: d.end_time || "",
			ends_next_day: false,
			venue_name: d.venue_name || "",
			venue_address: d.venue_address || "",
			venue_lat: d.venue_lat != null ? d.venue_lat : null,
			venue_lng: d.venue_lng != null ? d.venue_lng : null,
			venue_place_id: d.venue_place_id || "",
			capacity: "",
			eligibility_mode: d.eligibility_mode || "all_attendees",
			eligible_ticket_types: [],
			status: "active"
		};
	}

	/** Grow with blank sessions, or shrink by dropping trailing unsaved ones only. */
	function resizeSessions(list, count, defaults) {
		var target = Math.max(1, Math.min(MAX_SESSIONS, parseInt(count, 10) || 1));
		var out = list.slice();
		while (out.length < target) {
			out.push(blankSession(Object.assign({}, defaults, { session_name: "Session " + (out.length + 1) })));
		}
		var blocked = 0;
		while (out.length > target) {
			var last = out[out.length - 1];
			if (last.session_id) { blocked = out.length - target; break; }
			out.pop();
		}
		return { list: out, blocked: blocked };
	}

	function validateSession(s) {
		var errors = {};
		if (!String(s.session_name || "").trim()) errors.session_name = "Enter a session name.";
		if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s.session_date || ""))) errors.session_date = "Pick the session date.";
		var start = String(s.start_time || ""), end = String(s.end_time || "");
		if (!/^\d{2}:\d{2}$/.test(start)) errors.start_time = "Enter the start time.";
		if (!/^\d{2}:\d{2}$/.test(end)) errors.end_time = "Enter the end time.";
		if (!errors.start_time && !errors.end_time) {
			if (start === end) errors.end_time = "End time must be later than start time.";
			else if (end < start && !s.ends_next_day) errors.end_time = "End time must be later than start time (tick 'Ends after midnight' for overnight sessions).";
		}
		if (!String(s.venue_name || "").trim()) errors.venue_name = "Enter the venue name.";
		if (s.capacity !== "" && s.capacity != null) {
			var cap = Number(s.capacity);
			if (!Number.isInteger(cap) || cap < 1) errors.capacity = "Capacity must be a whole number of 1 or more.";
		}
		if (s.eligibility_mode === "ticket_types" && !(s.eligible_ticket_types || []).length) {
			errors.eligible_ticket_types = "Pick at least one ticket type.";
		}
		return errors;
	}

	function toPayload(s) {
		var body = {
			session_name: String(s.session_name || "").trim(),
			session_description: String(s.session_description || "").trim(),
			session_date: s.session_date,
			start_time: s.start_time,
			end_time: s.end_time,
			ends_next_day: !!s.ends_next_day,
			venue_name: String(s.venue_name || "").trim(),
			venue_address: String(s.venue_address || "").trim(),
			venue_lat: Number.isFinite(Number(s.venue_lat)) && s.venue_lat !== null && s.venue_lat !== "" ? Number(s.venue_lat) : null,
			venue_lng: Number.isFinite(Number(s.venue_lng)) && s.venue_lng !== null && s.venue_lng !== "" ? Number(s.venue_lng) : null,
			venue_place_id: s.venue_place_id || null,
			capacity: s.capacity === "" || s.capacity == null ? null : Number(s.capacity),
			eligibility_mode: s.eligibility_mode,
			eligible_ticket_types: s.eligibility_mode === "ticket_types" ? (s.eligible_ticket_types || []).slice() : [],
			status: s.status || "active"
		};
		if (s.session_id) body.session_id = s.session_id;
		return body;
	}

	function fromServer(row) {
		return {
			_key: newKey(),
			session_id: row.session_id,
			session_name: row.session_name || "",
			session_description: row.session_description || "",
			session_date: row.session_date || "",
			start_time: row.start_time || "",
			end_time: row.end_time || "",
			ends_next_day: !!row.ends_next_day,
			venue_name: row.venue_name || "",
			venue_address: row.venue_address || "",
			venue_lat: row.venue_lat == null ? null : Number(row.venue_lat),
			venue_lng: row.venue_lng == null ? null : Number(row.venue_lng),
			venue_place_id: row.venue_place_id || "",
			capacity: row.capacity == null ? "" : String(row.capacity),
			eligibility_mode: row.eligibility_mode || "registered",
			eligible_ticket_types: (row.eligible_ticket_types || []).slice(),
			status: row.status || "active"
		};
	}

	var helpers = { MAX_SESSIONS: MAX_SESSIONS, blankSession: blankSession, resizeSessions: resizeSessions, validateSession: validateSession, toPayload: toPayload, fromServer: fromServer };
	if (typeof module !== "undefined" && module.exports) module.exports = helpers;
	if (!global.document) return;

	// ── DOM layer ─────────────────────────────────────────────────────────────
	var cfg = {
		apiOrigin: function () { return ""; },
		authHeaders: function () { return {}; },
		eventId: function () { return null; },
		notify: function (msg) { if (global.console) console.log(msg); },
		ticketTypes: function () { return []; },
		eventDefaults: function () { return {}; }
	};
	var state = { structure: null, sessions: [], dirty: false, loadedFor: null, saving: null, overview: null, errors: {}, expandedKey: null, collapsed: {} };

	function esc(v) {
		return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
			return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
		});
	}
	function api(path) { return String(cfg.apiOrigin() || "").replace(/\/$/, "") + "/api/events/" + path; }
	function request(path, opts) {
		var o = Object.assign({ credentials: "include", headers: {} }, opts || {});
		o.headers = Object.assign({ Accept: "application/json" }, cfg.authHeaders() || {}, o.headers || {});
		if (o.body && typeof o.body !== "string") {
			o.headers["Content-Type"] = "application/json";
			o.body = JSON.stringify(o.body);
		}
		return fetch(api(path), o).then(function (res) {
			return res.json().catch(function () { return {}; }).then(function (data) { return { ok: res.ok, status: res.status, data: data }; });
		});
	}
	function detailMessage(data, fallback) {
		var d = data && data.detail;
		if (typeof d === "string") return d;
		if (d && typeof d.message === "string") return d.message;
		return fallback;
	}
	function byId(id) { return document.getElementById(id); }

	// Builder ──────────────────────────────────────────────────────────────────
	function builderRoot() { return byId("evsessBuilder"); }

	function setStatus(text, tone) {
		var el = byId("evsessStatus");
		if (!el) return;
		el.textContent = text || "";
		el.className = "evsess-status" + (tone ? " is-" + tone : "");
	}

	function eligibilityHtml(s, index) {
		var types = cfg.ticketTypes() || [];
		var name = "evsessMode_" + s._key;
		var radios = MODES.map(function (m) {
			return '<label class="evsess-radio"><input type="radio" name="' + name + '" data-field="eligibility_mode" value="' + m[0] + '"' + (s.eligibility_mode === m[0] ? " checked" : "") + " /> " + esc(m[1]) + "</label>";
		}).join("");
		var picks = "";
		if (s.eligibility_mode === "ticket_types") {
			picks = types.length
				? '<div class="evsess-types">' + types.map(function (t) {
					var on = (s.eligible_ticket_types || []).indexOf(t) >= 0;
					return '<label class="evsess-chip"><input type="checkbox" data-field="eligible_ticket_types" value="' + esc(t) + '"' + (on ? " checked" : "") + " /> " + esc(t) + "</label>";
				}).join("") + "</div>"
				: '<p class="evsess-note">Add ticket types in section 3 first, then pick them here.</p>';
		} else if (s.eligibility_mode === "registered") {
			picks = '<p class="evsess-note">After saving, assign attendees from the Attendance tab → session card → Manage attendees.</p>';
		} else {
			picks = '<p class="evsess-note">Every valid ticket holder of this event can enter this session.</p>';
		}
		return '<div class="evsess-field evsess-span"><span class="evsess-label">Who can attend this session?</span>' + radios + picks + errHtml(index, "eligible_ticket_types") + "</div>";
	}

	function errHtml(index, field) {
		var e = state.errors[index] && state.errors[index][field];
		return e ? '<small class="evsess-err">' + esc(e) + "</small>" : "";
	}

	function field(index, s, key, label, type, extra) {
		var value = s[key] == null ? "" : s[key];
		var attrs = extra || "";
		var input = type === "textarea"
			? '<textarea class="setup-textarea" rows="2" data-field="' + key + '"' + attrs + ">" + esc(value) + "</textarea>"
			: '<input class="setup-input" type="' + type + '" data-field="' + key + '" value="' + esc(value) + '"' + attrs + " />";
		return '<label class="evsess-field' + (type === "textarea" ? " evsess-span" : "") + '"><span class="evsess-label">' + label + "</span>" + input + errHtml(index, key) + "</label>";
	}

	function cardHtml(s, index) {
		var badge = s.session_id ? '<span class="evsess-badge is-saved">Saved</span>' : '<span class="evsess-badge">Not saved</span>';
		var canRemove = state.sessions.length > 1 || !!s.session_id;
		var statusOpts = STATUSES.map(function (o) { return '<option value="' + o[0] + '"' + (s.status === o[0] ? " selected" : "") + ">" + o[1] + "</option>"; }).join("");
		var expanded = !state.collapsed[s._key];
		var summaryMeta = [s.session_date || "", (s.start_time && s.end_time) ? (s.start_time + "\u2013" + s.end_time) : "", s.venue_name || ""]
			.filter(Boolean).join(" \u00b7 ") || "Tap to edit session details";
		var title = "Session " + (index + 1) + (s.session_name ? ": " + esc(s.session_name) : "");
		return '<div class="evsess-card' + (expanded ? " is-expanded" : "") + '" data-key="' + s._key + '">' +
			'<div class="evsess-card-head">' +
			'<button type="button" class="evsess-card-summary" data-action="toggle" aria-expanded="' + (expanded ? "true" : "false") + '" title="' + (expanded ? "Collapse session" : "Expand session") + '">' +
			'<span class="evsess-card-summary-text"><strong>' + title + "</strong>" +
			'<span class="evsess-card-summary-meta">' + esc(summaryMeta) + "</span></span>" +
			badge + '<span class="evsess-chevron" aria-hidden="true"></span></button>' +
			(canRemove ? '<button type="button" class="evsess-remove" data-action="remove">Remove</button>' : "") + "</div>" +
			'<div class="evsess-card-body"><div class="evsess-grid">' +
			field(index, s, "session_name", "Session Name *", "text", ' maxlength="200" placeholder="e.g. Morning Session"') +
			field(index, s, "session_date", "Session Date *", "date") +
			field(index, s, "start_time", "Start Time *", "time") +
			field(index, s, "end_time", "End Time *", "time") +
			'<label class="evsess-field evsess-check"><input type="checkbox" data-field="ends_next_day"' + (s.ends_next_day ? " checked" : "") + " /> Ends after midnight</label>" +
			field(index, s, "venue_name", "Venue Name *", "text", ' maxlength="300" placeholder="e.g. Hall A"') +
			field(index, s, "venue_address", "Venue Location", "text", ' data-venue-search="1" autocomplete="off" placeholder="Search venue or enter address"') +
			'<div class="evsess-field evsess-span"><div class="evsess-map" data-map-key="' + s._key + '"></div>' +
			'<small class="evsess-map-hint" data-map-hint="' + s._key + '">' + (s.venue_lat != null ? "Drag the pin to adjust the exact venue." : "Search a venue above. The map pin follows your choice.") + "</small></div>" +
			field(index, s, "capacity", "Session Capacity (optional)", "number", ' min="1" step="1" placeholder="No limit"') +
			'<label class="evsess-field"><span class="evsess-label">Session Status</span><select class="setup-select" data-field="status">' + statusOpts + "</select>" + errHtml(index, "status") + "</label>" +
			field(index, s, "session_description", "Session Description (optional)", "textarea", ' maxlength="4000"') +
			eligibilityHtml(s, index) +
			"</div></div></div>";
	}

	function ensureDraftSession() {
		if (state.sessions.length) return;
		var s = blankSession(defaults());
		if (!s.session_name) s.session_name = "Session 1";
		if (!s.venue_name) s.venue_name = "Main venue";
		state.sessions = [s];
	}

	function renderBuilder() {
		var root = builderRoot();
		if (!root) return;
		ensureDraftSession();
		root.innerHTML =
			'<p class="evsess-intro">Enter the session name, date, start time and end time. Click <strong>Save sessions</strong> to store them. Event Day then lists each saved session so you can scan that session.</p>' +
			'<div id="evsessList">' + state.sessions.map(cardHtml).join("") + "</div>" +
			'<div class="evsess-actions"><button type="button" class="evsess-btn" data-action="add">+ Add Session</button>' +
			'<button type="button" class="evsess-btn is-primary" data-action="save">Save sessions</button>' +
			'<span id="evsessStatus" class="evsess-status"></span></div>';
		syncEventLevel();
		mountMaps();
	}

	// Event-level schedule fields follow the sessions when the event has several ───
	function pad(n) { return (n < 10 ? "0" : "") + n; }
	function localStamp(d) { return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "T" + pad(d.getHours()) + ":" + pad(d.getMinutes()); }
	function sessionBounds(s) {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(s.session_date || "") || !/^\d{2}:\d{2}$/.test(s.start_time || "") || !/^\d{2}:\d{2}$/.test(s.end_time || "")) return null;
		var start = new Date(s.session_date + "T" + s.start_time + ":00");
		var end = new Date(s.session_date + "T" + s.end_time + ":00");
		if (s.ends_next_day || end <= start) end = new Date(end.getTime() + 86400000);
		return { start: start, end: end };
	}
	function setField(id, value) {
		var el = byId(id);
		if (el && value != null && el.value !== String(value)) el.value = String(value);
	}
	function syncEventLevel() {
		var wrap = byId("evsessEventLevelFields");
		if (wrap) wrap.hidden = false;
		var hasBounds = state.sessions.some(function (s) { return sessionBounds(s); });
		if (!hasBounds) return;
		var earliest = null, latest = null;
		state.sessions.forEach(function (s) {
			var b = sessionBounds(s);
			if (!b) return;
			if (!earliest || b.start < earliest) earliest = b.start;
			if (!latest || b.end > latest) latest = b.end;
		});
		if (earliest) setField("eventDateInput", localStamp(earliest));
		if (latest) setField("eventEndDateInput", localStamp(latest));
		var first = state.sessions.filter(function (s) { return String(s.venue_address || s.venue_name || "").trim(); })[0];
		if (first) {
			setField("eventLocationInput", String(first.venue_address || first.venue_name).trim());
			setField("eventVenueLat", first.venue_lat != null ? first.venue_lat : "");
			setField("eventVenueLon", first.venue_lng != null ? first.venue_lng : "");
			setField("eventVenuePlaceId", first.venue_place_id || "");
		}
		setField("eventDurationInput", state.sessions.length + (state.sessions.length === 1 ? " session" : " sessions"));
	}

	// Per-session Google map ──────────────────────────────────────────────────
	var CHENNAI = { lat: 13.0827, lng: 80.2707 };
	function sessionByKey(key) {
		for (var i = 0; i < state.sessions.length; i++) if (state.sessions[i]._key === key) return state.sessions[i];
		return null;
	}
	function mapHint(key, text) {
		var el = document.querySelector('[data-map-hint="' + key + '"]');
		if (el) el.textContent = text;
	}
	function cardInput(key, fieldName) {
		var card = document.querySelector('.evsess-card[data-key="' + key + '"]');
		return card ? card.querySelector('[data-field="' + fieldName + '"]') : null;
	}
	function applyPlace(key, lat, lng, address, placeId, name) {
		var s = sessionByKey(key);
		if (!s) return;
		s.venue_lat = Math.round(lat * 1e7) / 1e7;
		s.venue_lng = Math.round(lng * 1e7) / 1e7;
		if (placeId !== undefined) s.venue_place_id = placeId || "";
		if (address) {
			s.venue_address = address;
			var addrEl = cardInput(key, "venue_address");
			if (addrEl) addrEl.value = address;
		}
		if (name && !String(s.venue_name || "").trim()) {
			s.venue_name = name;
			var nameEl = cardInput(key, "venue_name");
			if (nameEl) nameEl.value = name;
		}
		markDirty();
		syncEventLevel();
	}
	function mountMaps() {
		if (!global.JodGoogleMaps || typeof global.JodGoogleMaps.load !== "function") return;
		global.JodGoogleMaps.load("places").then(function (maps) {
			document.querySelectorAll(".evsess-card.is-expanded .evsess-map[data-map-key]").forEach(function (el) {
				if (el.getAttribute("data-mounted") === "1") return;
				el.setAttribute("data-mounted", "1");
				var key = el.getAttribute("data-map-key");
				var s = sessionByKey(key);
				if (!s) return;
				var has = s.venue_lat != null && s.venue_lng != null;
				var center = has ? { lat: Number(s.venue_lat), lng: Number(s.venue_lng) } : CHENNAI;
				var map = new maps.Map(el, { center: center, zoom: has ? 16 : 11, mapTypeControl: false, streetViewControl: false, fullscreenControl: false, clickableIcons: false, gestureHandling: "cooperative" });
				var marker = null;
				var geocoder = maps.Geocoder ? new maps.Geocoder() : null;
				function pin(lat, lng) {
					var pos = { lat: lat, lng: lng };
					if (!marker) {
						marker = new maps.Marker({ map: map, position: pos, draggable: true, title: "Drag to adjust the exact venue" });
						marker.addListener("dragend", function () {
							var p = marker.getPosition();
							if (!p) return;
							applyPlace(key, p.lat(), p.lng(), "", "");
							mapHint(key, "Updating the address…");
							if (!geocoder) return mapHint(key, "Location updated.");
							geocoder.geocode({ location: { lat: p.lat(), lng: p.lng() } }, function (results, status) {
								if (status === "OK" && results && results[0]) {
									applyPlace(key, p.lat(), p.lng(), results[0].formatted_address || "", results[0].place_id || "");
									mapHint(key, "Drag the pin to adjust the exact venue.");
								} else mapHint(key, "Location updated. You can still edit the address above.");
							});
						});
					} else marker.setPosition(pos);
					map.panTo(pos);
					map.setZoom(Math.max(map.getZoom() || 11, 16));
				}
				if (has) pin(center.lat, center.lng);
				var input = cardInput(key, "venue_address");
				if (input && maps.places && maps.places.Autocomplete) {
					var ac = new maps.places.Autocomplete(input, { fields: ["place_id", "formatted_address", "name", "geometry"], componentRestrictions: { country: "in" } });
					ac.bindTo("bounds", map);
					ac.addListener("place_changed", function () {
						var place = ac.getPlace();
						if (!place || !place.geometry || !place.geometry.location) return mapHint(key, "Select a suggestion to set the venue location.");
						var loc = place.geometry.location;
						applyPlace(key, loc.lat(), loc.lng(), place.formatted_address || place.name || input.value, place.place_id || "", place.name || "");
						pin(loc.lat(), loc.lng());
						mapHint(key, "Drag the pin to adjust the exact venue.");
					});
					input.addEventListener("keydown", function (e) { if (e.key === "Enter") e.preventDefault(); });
					input.addEventListener("change", function () {
						var cur = sessionByKey(key);
						var q = String(input.value || "").trim();
						if (!cur || q.length < 3 || !geocoder || (cur.venue_lat != null && cur.venue_address === q)) return;
						geocoder.geocode({ address: q, componentRestrictions: { country: "IN" } }, function (results, status) {
							if (status !== "OK" || !results || !results[0] || !results[0].geometry) return mapHint(key, "No matching location found. Try a more complete address.");
							var loc = results[0].geometry.location;
							applyPlace(key, loc.lat(), loc.lng(), "", results[0].place_id || "");
							pin(loc.lat(), loc.lng());
							mapHint(key, "Location found. Drag the pin to adjust the exact venue.");
						});
					});
				}
			});
		}).catch(function () {
			document.querySelectorAll(".evsess-map[data-map-key]").forEach(function (el) {
				var key = el.getAttribute("data-map-key");
				el.classList.add("is-unavailable");
				mapHint(key, "Map is unavailable right now. Type the venue address instead.");
			});
		});
	}

	function cardIndex(el) {
		var card = el.closest(".evsess-card");
		if (!card) return -1;
		var key = card.getAttribute("data-key");
		for (var i = 0; i < state.sessions.length; i++) if (state.sessions[i]._key === key) return i;
		return -1;
	}

	function defaults() {
		var d = cfg.eventDefaults() || {};
		return { session_date: d.session_date || "", start_time: d.start_time || "", end_time: d.end_time || "", venue_name: d.venue_name || "", venue_address: d.venue_address || "" };
	}

	function markDirty() { state.dirty = true; setStatus("Unsaved session changes", "warn"); syncEventLevel(); }

	function onBuilderInput(ev) {
		var t = ev.target;
		var root = builderRoot();
		if (!t || !t.closest || !root || !root.contains(t)) return;
		if (t.name === "evsessStructure" || t.id === "evsessCount") return;
		var idx = cardIndex(t);
		var key = t.getAttribute("data-field");
		if (idx < 0 || !key) return;
		var s = state.sessions[idx];
		if (key === "ends_next_day") s.ends_next_day = t.checked;
		else if (key === "eligible_ticket_types") {
			var list = (s.eligible_ticket_types || []).filter(function (x) { return x !== t.value; });
			if (t.checked) list.push(t.value);
			s.eligible_ticket_types = list;
		} else s[key] = t.value;
		if (key === "venue_address" && ev.type === "input") {
			s.venue_lat = null;
			s.venue_lng = null;
			s.venue_place_id = "";
		}
		if (state.errors[idx]) delete state.errors[idx][key];
		var holder = t.closest(".evsess-field");
		var shown = holder && holder.querySelector(".evsess-err");
		if (shown) shown.remove();
		markDirty();
		if (key === "eligibility_mode" && ev.type === "change") renderBuilder();
	}

	function deleteSavedSessions(list) {
		var eventId = cfg.eventId();
		return list.reduce(function (p, s) {
			return p.then(function (ok) {
				if (!ok) return false;
				var path = encodeURIComponent(eventId) + "/sessions/" + encodeURIComponent(s.session_id) + "?confirm=true";
				return request(path, { method: "DELETE" }).then(function (r) { return r.ok; });
			});
		}, Promise.resolve(true));
	}

	function setStructure(value) {
		if (value === "single") {
			var saved = state.sessions.filter(function (s) { return s.session_id; });
			if (saved.length) {
				if (!confirm("Switch to a single session? This removes the " + saved.length + " saved session(s). Their attendance history is kept.")) {
					renderBuilder();
					return;
				}
				setStatus("Removing sessions…");
				deleteSavedSessions(saved).then(function (ok) {
					if (!ok) {
						cfg.notify("Could not remove every session. Refresh and try again.");
						return load();
					}
					state.structure = "single";
					state.sessions = [];
					state.dirty = false;
					state.errors = {};
					renderBuilder();
					setStatus("Switched to a single session.", "ok");
					refreshOverview();
				});
				return;
			}
			state.structure = "single";
			state.sessions = [];
			state.dirty = false;
			state.errors = {};
			renderBuilder();
			return;
		}
		state.structure = "multiple";
		if (state.sessions.length < 2) {
			state.sessions = resizeSessions(state.sessions, 2, defaults()).list;
		}
		markDirty();
		renderBuilder();
	}

	function applyCount(raw) {
		var res = resizeSessions(state.sessions, Math.max(1, parseInt(raw, 10) || 1), defaults());
		state.sessions = res.list;
		markDirty();
		renderBuilder();
		if (res.blocked) setStatus("Saved sessions are not removed by changing the number. Use Remove Session on the one you want to delete.", "warn");
	}

	function removeSession(idx) {
		var s = state.sessions[idx];
		if (!s) return;
		if (!s.session_id) {
			if (state.expandedKey === s._key) state.expandedKey = null;
			state.sessions.splice(idx, 1);
			state.errors = {};
			if (!state.sessions.length) { state.structure = "single"; state.dirty = false; }
			else markDirty();
			renderBuilder();
			return;
		}
		var eventId = cfg.eventId();
		if (!eventId) return;
		if (!confirm("Remove “" + (s.session_name || "this session") + "”? Its attendance history is kept.")) return;
		var path = encodeURIComponent(eventId) + "/sessions/" + encodeURIComponent(s.session_id);
		request(path, { method: "DELETE" }).then(function (r) {
			if (r.status === 409 && r.data && r.data.detail && r.data.detail.requires_confirmation) {
				if (!confirm(r.data.detail.message + "\n\nRemove it anyway?")) return null;
				return request(path + "?confirm=true", { method: "DELETE" });
			}
			return r;
		}).then(function (r) {
			if (!r) return;
			if (!r.ok) return cfg.notify(detailMessage(r.data, "Could not remove this session."));
			if (state.expandedKey === s._key) state.expandedKey = null;
			state.sessions.splice(idx, 1);
			state.errors = {};
			if (!state.sessions.length) state.structure = "single";
			renderBuilder();
			setStatus("Session removed.", "ok");
			refreshOverview();
		});
	}

	function onBuilderClick(ev) {
		var btn = ev.target && ev.target.closest && ev.target.closest("[data-action]");
		var root = builderRoot();
		if (!btn || !root || !root.contains(btn)) return;
		ev.preventDefault();
		var action = btn.getAttribute("data-action");
		if (action === "add") {
			if (state.sessions.length >= MAX_SESSIONS) return setStatus("An event can have up to " + MAX_SESSIONS + " sessions.", "warn");
			state.sessions = resizeSessions(state.sessions, state.sessions.length + 1, defaults()).list;
			state.expandedKey = state.sessions[state.sessions.length - 1]._key;
			markDirty();
			renderBuilder();
			var added = document.querySelector('.evsess-card[data-key="' + state.expandedKey + '"]');
			if (added && added.scrollIntoView) added.scrollIntoView({ behavior: "smooth", block: "nearest" });
		} else if (action === "toggle") {
			var card = btn.closest(".evsess-card");
			if (!card) return;
			ev.stopPropagation();
			var key = card.getAttribute("data-key");
			state.collapsed[key] = !state.collapsed[key];
			state.expandedKey = state.collapsed[key] ? null : key;
			renderBuilder();
		} else if (action === "remove") {
			removeSession(cardIndex(btn));
		} else if (action === "save") {
			save(true);
		}
	}

	function validateAll() {
		state.errors = {};
		var ok = true;
		state.sessions.forEach(function (s, i) {
			var e = validateSession(s);
			if (Object.keys(e).length) { state.errors[i] = e; ok = false; }
		});
		return ok;
	}

	function sessionStarted(s) {
		return !!(s && (s.session_id || String(s.session_name || "").trim() || s.session_date || s.start_time || s.end_time));
	}

	/** Save when there are unsaved changes. `loud` shows field errors; silent saves skip incomplete forms. */
	function save(loud) {
		var eventId = cfg.eventId();
		while (state.sessions.length > 1) {
			var last = state.sessions[state.sessions.length - 1];
			if (!last.session_id && !String(last.session_name || "").trim() && !last.session_date && !last.start_time && !last.end_time) state.sessions.pop();
			else break;
		}
		var started = state.sessions.some(sessionStarted);
		if (!loud && (!state.dirty || !started)) return Promise.resolve(true);
		if (!started) {
			if (loud) setStatus("Enter a session name, date and time, then click Save sessions.", "warn");
			return Promise.resolve(false);
		}
		state.structure = "multiple";
		if (!eventId) {
			if (loud) setStatus("Save the event details first, then save sessions.", "warn");
			return Promise.resolve(false);
		}
		if (!validateAll()) {
			if (loud) { renderBuilder(); setStatus("Fix the highlighted session fields — name, date, start time, end time and venue are required.", "error"); }
			return Promise.resolve(loud ? false : true);
		}
		if (state.saving) return state.saving;
		setStatus("Saving sessions…");
		var body = { structure: "multiple", sessions: state.sessions.map(toPayload) };
		state.saving = request(encodeURIComponent(eventId) + "/sessions", { method: "PUT", body: body }).then(function (r) {
			state.saving = null;
			if (!r.ok) {
				var d = r.data && r.data.detail;
				if (d && d.errors && typeof d.index === "number") {
					state.errors[d.index] = d.errors;
					renderBuilder();
				}
				setStatus(detailMessage(r.data, "Could not save sessions."), "error");
				return false;
			}
			var rows = (r.data.sessions || []).filter(function (row) { return !row.deleted; });
			state.sessions = rows.map(fromServer);
			state.dirty = false;
			state.errors = {};
			state.overview = r.data;
			renderBuilder();
			renderOverview();
			setStatus("Sessions saved.", "ok");
			syncPickers();
			return true;
		}).catch(function () {
			state.saving = null;
			setStatus("Could not reach the server to save sessions.", "error");
			return false;
		});
		return state.saving;
	}

	function load(eventId) {
		var id = eventId || cfg.eventId();
		if (!id) { reset(); return Promise.resolve(null); }
		state.loadedFor = String(id);
		return request(encodeURIComponent(id) + "/sessions").then(function (r) {
			if (!r.ok || String(id) !== state.loadedFor) return null;
			if (state.dirty) return r.data;
			var rows = (r.data.sessions || []).filter(function (row) { return !row.deleted; });
			state.sessions = rows.map(fromServer);
			state.structure = rows.length ? "multiple" : "single";
			state.overview = r.data;
			state.errors = {};
			renderBuilder();
			renderOverview();
			syncPickers();
			return r.data;
		}).catch(function () { return null; });
	}

	function reset() {
		state.structure = null;
		state.sessions = [];
		state.dirty = false;
		state.errors = {};
		state.overview = null;
		state.loadedFor = null;
		state.collapsed = {};
		renderBuilder();
		renderOverview();
		syncPickers();
	}

	// Overview (Attendance tab) ───────────────────────────────────────────────
	var panel = { sessionId: null, rows: [], search: "", filter: "all", manage: false, changes: {} };

	function overviewRoot() { return byId("evsessOverview"); }

	function renderOverview() {
		var root = overviewRoot();
		if (!root) return;
		var ov = state.overview;
		var cards = ov && ov.sessions ? ov.sessions.filter(function (s) { return !s.deleted; }) : [];
		if (!cards.length) { root.innerHTML = ""; root.hidden = true; return; }
		root.hidden = false;
		var head = '<div class="evsess-ov-head"><h3 class="dash-card-title">Sessions</h3><div class="evsess-ov-totals">' +
			"<span><strong>" + (ov.unique_attendees || 0) + "</strong> unique attendees</span>" +
			"<span><strong>" + (ov.total_session_registrations || 0) + "</strong> session registrations</span>" +
			"<span><strong>" + (ov.unique_checked_in || 0) + "</strong> attendees checked in</span>" +
			"<span><strong>" + (ov.total_session_checkins || 0) + "</strong> session check-ins</span></div></div>";
		var grid = '<div class="evsess-ov-grid">' + cards.map(function (s, i) {
			return '<div class="evsess-ov-card' + (panel.sessionId === s.session_id ? " is-open" : "") + '">' +
				'<div class="evsess-ov-title"><span>Session ' + (i + 1) + " — " + esc(s.session_name) + '</span><span class="evsess-pill is-' + esc(s.status) + '">' + esc(s.status) + "</span></div>" +
				'<div class="evsess-ov-meta">' + esc(s.session_date || "") + " · " + esc(s.time_label || "") + "<br/>" + esc(s.venue_name || "") + "</div>" +
				'<div class="evsess-ov-stats">' +
				"<div><b>" + s.eligible_count + "</b><span>Eligible</span></div>" +
				"<div><b>" + s.checked_in_count + "</b><span>Checked in</span></div>" +
				"<div><b>" + s.pending_count + "</b><span>Pending</span></div>" +
				"<div><b>" + s.attendance_percent + "%</b><span>Attendance</span></div></div>" +
				'<div class="evsess-ov-actions"><button type="button" class="evsess-btn" data-ov="list" data-sid="' + esc(s.session_id) + '">Attendees</button>' +
				'<button type="button" class="evsess-btn" data-ov="manage" data-sid="' + esc(s.session_id) + '">Manage attendees</button>' +
				'<button type="button" class="evsess-btn" data-ov="csv" data-sid="' + esc(s.session_id) + '">Export CSV</button></div></div>';
		}).join("") + "</div>";
		root.innerHTML = '<div class="dash-card evsess-ov">' + head + grid + '<div id="evsessPanel"></div></div>';
		renderPanel();
	}

	function renderPanel() {
		var host = byId("evsessPanel");
		if (!host) return;
		if (!panel.sessionId) { host.innerHTML = ""; return; }
		host.innerHTML = '<div class="evsess-panel">' +
			'<div class="evsess-panel-bar"><input type="search" class="setup-input" id="evsessSearch" placeholder="Search name, email, ticket ref, ticket type" value="' + esc(panel.search) + '" />' +
			'<select class="setup-select" id="evsessFilter"><option value="all"' + (panel.filter === "all" ? " selected" : "") + '>All</option><option value="checked_in"' + (panel.filter === "checked_in" ? " selected" : "") + '>Checked in</option><option value="pending"' + (panel.filter === "pending" ? " selected" : "") + ">Pending</option></select>" +
			(panel.manage ? '<button type="button" class="evsess-btn is-primary" id="evsessSaveElig" data-ov="save-elig" disabled>Save eligibility (0)</button>' : "") +
			'<button type="button" class="evsess-btn" data-ov="close">Close</button></div>' +
			'<div class="evsess-table-wrap"><table class="dash-stack-table evsess-table"><thead><tr>' + (panel.manage ? "<th>Eligible</th>" : "") +
			'<th>Attendee</th><th>Ticket</th><th>Status</th><th>Checked in</th></tr></thead><tbody id="evsessPanelBody"></tbody></table></div></div>';
		renderPanelRows();
	}

	function renderPanelRows() {
		var body = byId("evsessPanelBody");
		if (!body) return;
		var needle = panel.search.toLowerCase();
		var rows = panel.rows.filter(function (r) {
			if (!panel.manage && !r.eligible) return false;
			if (panel.filter === "checked_in" && !r.checked_in) return false;
			if (panel.filter === "pending" && (r.checked_in || !r.eligible)) return false;
			if (!needle) return true;
			return (r.attendee_name + " " + r.attendee_email + " " + r.attendee_ref + " " + r.ticket_type).toLowerCase().indexOf(needle) >= 0;
		});
		var changed = Object.keys(panel.changes).length;
		var saveBtn = byId("evsessSaveElig");
		if (saveBtn) {
			saveBtn.disabled = !changed;
			saveBtn.textContent = "Save eligibility (" + changed + ")";
		}
		body.innerHTML =
			(rows.length ? rows.map(function (r) {
				var eligible = Object.prototype.hasOwnProperty.call(panel.changes, r.ticket_id) ? panel.changes[r.ticket_id] : r.eligible;
				return "<tr>" + (panel.manage ? '<td data-label="Eligible"><input type="checkbox" data-tid="' + esc(r.ticket_id) + '"' + (eligible ? " checked" : "") + " /></td>" : "") +
					'<td data-label="Attendee"><strong>' + esc(r.attendee_name) + "</strong><br/><small>" + esc(r.attendee_email) + "</small></td>" +
					'<td data-label="Ticket">' + esc(r.attendee_ref) + "<br/><small>" + esc(r.ticket_type) + "</small></td>" +
					'<td data-label="Status">' + (r.checked_in ? '<span class="evsess-pill is-active">Checked in</span>' : (r.eligible ? '<span class="evsess-pill">Pending</span>' : '<span class="evsess-pill is-cancelled">Not eligible</span>')) + "</td>" +
					'<td data-label="Checked in">' + (r.checked_in_at ? esc(new Date(r.checked_in_at + (/[zZ]|[+-]\d\d:\d\d$/.test(r.checked_in_at) ? "" : "Z")).toLocaleString()) + "<br/><small>" + esc(r.checked_in_by || "") + "</small>" : "—") + "</td></tr>";
			}).join("") : '<tr><td colspan="5" class="evsess-empty">No attendees match.</td></tr>');
	}

	function openPanel(sessionId, manage) {
		var eventId = cfg.eventId();
		if (!eventId) return;
		panel.sessionId = sessionId;
		panel.manage = !!manage;
		panel.changes = {};
		var path = encodeURIComponent(eventId) + "/sessions/" + encodeURIComponent(sessionId) + (manage ? "/registrations?include_ineligible=true" : "/attendance");
		request(path).then(function (r) {
			if (!r.ok) return cfg.notify(detailMessage(r.data, "Could not load attendees."));
			panel.rows = r.data.attendees || [];
			renderOverview();
		});
	}

	function exportCsv(sessionId) {
		var eventId = cfg.eventId();
		if (!eventId) return;
		var url = api(encodeURIComponent(eventId) + "/sessions/" + encodeURIComponent(sessionId) + "/attendance?format=csv");
		fetch(url, { credentials: "include", headers: cfg.authHeaders() || {} }).then(function (res) {
			if (!res.ok) throw new Error("export failed");
			var name = ((res.headers.get("Content-Disposition") || "").match(/filename="([^"]+)"/) || [])[1] || "session-attendance.csv";
			return res.blob().then(function (blob) {
				var a = document.createElement("a");
				a.href = URL.createObjectURL(blob);
				a.download = name;
				document.body.appendChild(a);
				a.click();
				a.remove();
				setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
			});
		}).catch(function () { cfg.notify("Could not export attendance."); });
	}

	function saveEligibility() {
		var eventId = cfg.eventId();
		var add = [], remove = [];
		Object.keys(panel.changes).forEach(function (tid) { (panel.changes[tid] ? add : remove).push(tid); });
		var path = encodeURIComponent(eventId) + "/sessions/" + encodeURIComponent(panel.sessionId) + "/registrations";
		var steps = [];
		if (add.length) steps.push(function () { return request(path, { method: "POST", body: { ticket_ids: add, action: "register" } }); });
		if (remove.length) steps.push(function () { return request(path, { method: "POST", body: { ticket_ids: remove, action: "revoke" } }); });
		steps.reduce(function (p, step) {
			return p.then(function (prev) {
				if (prev && !prev.ok) return prev;
				return step();
			});
		}, Promise.resolve(null)).then(function (r) {
			if (r && !r.ok) return cfg.notify(detailMessage(r.data, "Could not save eligibility."));
			cfg.notify("Session eligibility saved.");
			refreshOverview().then(function () { openPanel(panel.sessionId, true); });
		});
	}

	function onOverviewEvent(ev) {
		var root = overviewRoot();
		if (!root || !root.contains(ev.target)) return;
		var t = ev.target;
		if (ev.type === "input" && t.id === "evsessSearch") { panel.search = t.value; renderPanelRows(); return; }
		if (ev.type === "change" && t.id === "evsessFilter") { panel.filter = t.value; renderPanelRows(); return; }
		if (ev.type === "change" && t.getAttribute("data-tid")) {
			var tid = t.getAttribute("data-tid");
			var row = panel.rows.filter(function (r) { return r.ticket_id === tid; })[0];
			if (row && row.eligible === t.checked) delete panel.changes[tid];
			else panel.changes[tid] = t.checked;
			renderPanelRows();
			return;
		}
		if (ev.type !== "click") return;
		var btn = t.closest && t.closest("[data-ov]");
		if (!btn) return;
		var act = btn.getAttribute("data-ov");
		var sid = btn.getAttribute("data-sid");
		if (act === "list") openPanel(sid, false);
		else if (act === "manage") openPanel(sid, true);
		else if (act === "csv") exportCsv(sid);
		else if (act === "close") { panel.sessionId = null; renderOverview(); }
		else if (act === "save-elig") saveEligibility();
	}

	function refreshOverview() {
		var eventId = cfg.eventId();
		if (!eventId) { state.overview = null; renderOverview(); syncPickers(); return Promise.resolve(null); }
		return request(encodeURIComponent(eventId) + "/sessions").then(function (r) {
			if (!r.ok) return null;
			state.overview = r.data;
			if (!panel.sessionId) renderOverview();
			syncPickers();
			return r.data;
		}).catch(function () { return null; });
	}

	// Scanner session picker + volunteer invite scope ─────────────────────────
	var SCAN_KEY = "jod_scan_session_";
	function activeCards() {
		var ov = state.overview;
		return ov && ov.sessions ? ov.sessions.filter(function (s) { return !s.deleted && s.status !== "cancelled"; }) : [];
	}
	function isCameraOpen() {
		var modal = byId("cameraScannerModal");
		if (!modal) return false;
		var display = (modal.style && modal.style.display) || "";
		if (display && display !== "none") return true;
		if (modal.hidden) return false;
		try { return window.getComputedStyle(modal).display !== "none"; } catch (_) { return false; }
	}
	function scanSessionId() {
		var cam = byId("cameraScanSessionSelect");
		var day = byId("evsessScanSelect");
		if (isCameraOpen() && cam) return cam.value || null;
		if (day && day.value) return day.value;
		if (cam && cam.value) return cam.value;
		return null;
	}
	function scanSession() {
		var id = scanSessionId();
		return activeCards().filter(function (c) { return c.session_id === id; })[0] || null;
	}
	function needsScanSession() {
		return activeCards().length > 1 && !scanSessionId();
	}
	function prettyDate(iso) {
		if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso || ""))) return iso || "";
		var d = new Date(iso + "T00:00:00");
		if (isNaN(d.getTime())) return iso;
		return d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
	}
	function setScanSession(id) {
		["evsessScanSelect", "cameraScanSessionSelect"].forEach(function (nid) {
			var sel = byId(nid);
			if (sel) sel.value = id || "";
		});
		try { sessionStorage.setItem(SCAN_KEY + cfg.eventId(), id || ""); } catch (_) {}
		paintScanInfo();
		paintDayCards();
		paintCameraSession();
	}
	function paintDayCards() {
		var list = byId("evsessDayList");
		if (!list) return;
		var cards = activeCards();
		var selected = scanSessionId();
		if (!cards.length) {
			list.innerHTML = '<p class="evsess-day-empty">No sessions saved yet. Open <strong>Manage → Schedule &amp; Venue</strong>, fill the session name, date and time, then click <strong>Save sessions</strong>.</p>';
			return;
		}
		list.innerHTML = cards.map(function (s) {
			var on = selected && s.session_id === selected;
			return '<button type="button" class="evsess-day-card' + (on ? " is-selected" : "") + '" data-sid="' + esc(s.session_id) + '">' +
				'<span class="evsess-day-card-title">' + esc(s.session_name) + "</span>" +
				'<span class="evsess-day-card-meta">' + esc(prettyDate(s.session_date) + (s.time_label ? " · " + s.time_label : "")) +
				(s.venue_name ? "<br/>" + esc(s.venue_name) : "") + "</span>" +
				'<span class="evsess-day-card-stats">' + Number(s.checked_in_count || 0) + " checked in · " + Number(s.eligible_count || 0) + " eligible</span>" +
				"</button>";
		}).join("");
	}
	function fillSessionSelect(sel, cards, current) {
		if (!sel) return;
		sel.innerHTML = !cards.length
			? '<option value="">No sessions saved</option>'
			: (cards.length > 1 ? '<option value="">Select a session…</option>' : "") + cards.map(function (s) {
				return '<option value="' + esc(s.session_id) + '">' + esc(s.session_name) + " · " + esc(prettyDate(s.session_date)) + " · " + esc(s.time_label || "") + "</option>";
			}).join("");
		if (current && cards.some(function (s) { return s.session_id === current; })) sel.value = current;
		else if (cards.length === 1) sel.value = cards[0].session_id;
	}
	function syncPickers() {
		var cards = activeCards();
		var eventId = cfg.eventId();
		var stored = "";
		try { stored = sessionStorage.getItem(SCAN_KEY + eventId) || ""; } catch (_) {}
		var wrap = byId("evsessScanWrap");
		var sel = byId("evsessScanSelect");
		var camSel = byId("cameraScanSessionSelect");
		var current = (sel && sel.value) || (camSel && camSel.value) || stored;
		if (wrap) {
			wrap.hidden = false;
			wrap.classList.toggle("is-empty", cards.length === 0);
		}
		fillSessionSelect(sel, cards, current);
		fillSessionSelect(camSel, cards, current);
		paintScanInfo();
		paintDayCards();
		paintCameraSession();
		var picks = byId("volunteerSessionPicks");
		if (picks) {
			var field = byId("volunteerSessionField");
			if (field) field.hidden = cards.length < 2;
			var checked = {};
			picks.querySelectorAll("input[type=checkbox]:checked").forEach(function (c) { checked[c.value] = true; });
			picks.innerHTML = cards.map(function (s) {
				return '<label class="evsess-chip"><input type="checkbox" value="' + esc(s.session_id) + '"' + (checked[s.session_id] ? " checked" : "") + " /> " + esc(s.session_name) + "</label>";
			}).join("");
		}
	}
	function paintCameraSession() {
		var info = byId("cameraScanSessionInfo");
		var wrap = byId("cameraScanSession");
		if (wrap) wrap.hidden = activeCards().length === 0;
		if (!info) return;
		var id = scanSessionId();
		var s = activeCards().filter(function (c) { return c.session_id === id; })[0];
		info.innerHTML = s
			? "Checking in to <strong>" + esc(s.session_name) + "</strong> · " + esc(prettyDate(s.session_date) || "") + " · " + esc(s.time_label || "") +
			  "<br/>Only " + esc(s.session_name) + " tickets will be admitted."
			: (activeCards().length > 1
				? "Select a session. A Main Conference ticket will not check in to Youth Conference."
				: "");
	}
	function paintScanInfo() {
		var info = byId("evsessScanInfo");
		if (!info) return;
		var id = scanSessionId();
		var s = activeCards().filter(function (c) { return c.session_id === id; })[0];
		info.innerHTML = s
			? "<strong>" + esc(s.session_name) + "</strong> · " + esc(prettyDate(s.session_date) || "") + " · " + esc(s.time_label || "") + " · " + esc(s.venue_name || "") +
			  "<br/>Eligible " + s.eligible_count + " · Checked in " + s.checked_in_count +
			  '<div class="evsess-day-note">Only ' + esc(s.session_name) + " tickets check in here. Time is for reference and does not expire a valid ticket.</div>"
			: (activeCards().length > 1 ? "Select a session before scanning. A ticket for a different session will be refused." : "");
	}
	function volunteerSessionIds() {
		var picks = byId("volunteerSessionPicks");
		if (!picks) return [];
		var out = [];
		picks.querySelectorAll("input[type=checkbox]:checked").forEach(function (c) { out.push(c.value); });
		return out;
	}

	function configure(options) {
		Object.keys(options || {}).forEach(function (k) { if (typeof options[k] === "function") cfg[k] = options[k]; });
	}

	function init() {
		document.addEventListener("input", onBuilderInput, true);
		document.addEventListener("change", onBuilderInput, true);
		document.addEventListener("click", onBuilderClick, true);
		["input", "change", "click"].forEach(function (type) { document.addEventListener(type, onOverviewEvent); });
		document.addEventListener("change", function (ev) {
			if (ev.target && (ev.target.id === "evsessScanSelect" || ev.target.id === "cameraScanSessionSelect")) {
				setScanSession(ev.target.value || "");
			}
		});
		document.addEventListener("click", function (ev) {
			var btn = ev.target && ev.target.closest && ev.target.closest("#evsessDayList [data-sid]");
			if (!btn) return;
			setScanSession(btn.getAttribute("data-sid") || "");
		});
		renderBuilder();
		paintDayCards();
	}

	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
	else init();

	global.JodEventSessions = Object.assign({
		configure: configure,
		load: load,
		reset: reset,
		save: save,
		saveIfDirty: function () { return save(false); },
		refreshOverview: refreshOverview,
		scanSessionId: scanSessionId,
		scanSession: scanSession,
		needsScanSession: needsScanSession,
		setScanSession: setScanSession,
		paintCameraSession: paintCameraSession,
		volunteerSessionIds: volunteerSessionIds,
		hasSessions: function () { return activeCards().length > 0; }
	}, helpers);
})(typeof window !== "undefined" ? window : globalThis);
