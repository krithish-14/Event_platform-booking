"""Normalize registration form schema (legacy flat list vs sectioned v2)."""

from __future__ import annotations

from typing import Any, Dict, List, Optional, Tuple


def _clone_question(q: Any) -> Dict[str, Any]:
	if not isinstance(q, dict):
		return {}
	out = dict(q)
	if isinstance(q.get("options"), list):
		out["options"] = list(q["options"])
	show_if = q.get("show_if")
	if isinstance(show_if, dict):
		out["show_if"] = dict(show_if)
		if isinstance(show_if.get("values"), list):
			out["show_if"]["values"] = list(show_if["values"])
	return out


def default_section(
	*,
	section_id: str = "sec_main",
	title: str = "Registration",
	repeat_per_ticket: bool = False,
	questions: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
	return {
		"id": section_id,
		"title": title,
		"repeat_per_ticket": bool(repeat_per_ticket),
		"questions": list(questions or []),
	}


def normalize_schema(raw: Any) -> Dict[str, Any]:
	"""Return {sections: [...]} from flat list, section object, or wrapped meta."""
	if raw is None:
		return {"sections": [default_section()]}
	if isinstance(raw, str):
		import json
		try:
			raw = json.loads(raw)
		except Exception:
			raw = []
	if isinstance(raw, list):
		return {
			"sections": [
				default_section(
					questions=[_clone_question(q) for q in raw if isinstance(q, dict)]
				)
			]
		}
	if isinstance(raw, dict):
		sections = raw.get("sections")
		if isinstance(sections, list):
			out = []
			for idx, sec in enumerate(sections):
				if not isinstance(sec, dict):
					continue
				qs = sec.get("questions") if isinstance(sec.get("questions"), list) else []
				out.append(
					default_section(
						section_id=str(sec.get("id") or f"sec_{idx + 1}"),
						title=str(sec.get("title") or f"Section {idx + 1}"),
						repeat_per_ticket=bool(sec.get("repeat_per_ticket")),
						questions=[_clone_question(q) for q in qs if isinstance(q, dict)],
					)
				)
			if not out:
				out = [default_section()]
			return {"sections": out}
		if isinstance(raw.get("schema"), list):
			return normalize_schema(raw["schema"])
		if isinstance(raw.get("questions"), list):
			return normalize_schema(raw["questions"])
	return {"sections": [default_section()]}


def flatten_questions(raw: Any) -> List[Dict[str, Any]]:
	norm = normalize_schema(raw)
	out: List[Dict[str, Any]] = []
	for sec in norm["sections"]:
		for q in sec.get("questions") or []:
			item = _clone_question(q)
			item["section_id"] = sec.get("id")
			item["repeat_per_ticket"] = bool(sec.get("repeat_per_ticket"))
			out.append(item)
	return out


def questions_count(raw: Any) -> int:
	return len(flatten_questions(raw))


def once_and_repeat_questions(raw: Any) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
	norm = normalize_schema(raw)
	once: List[Dict[str, Any]] = []
	repeat: List[Dict[str, Any]] = []
	for sec in norm["sections"]:
		bucket = repeat if sec.get("repeat_per_ticket") else once
		for q in sec.get("questions") or []:
			bucket.append(_clone_question(q))
	# Legacy flat form: treat entire form as once (buyer) when no section marked repeat.
	if not repeat and once:
		return once, []
	return once, repeat
