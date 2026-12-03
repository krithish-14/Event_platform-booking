"""Feature flag for the movie / theatre product.

Pages and code stay in the repo; public booking and theatre registration stay
off until CINEMA_LIVE is enabled in the environment.
"""

from __future__ import annotations

import os

from fastapi import HTTPException


def cinema_live() -> bool:
    flag = os.getenv("CINEMA_LIVE", "0").strip().lower()
    return flag in ("1", "true", "yes", "on")


def require_cinema_live() -> None:
    if cinema_live():
        return
    raise HTTPException(
        status_code=503,
        detail="Movie ticket booking is not available yet. Event tickets remain open on JOD Events.",
    )
