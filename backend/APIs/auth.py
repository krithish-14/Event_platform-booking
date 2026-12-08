"""
Authentication routes — register and login.
"""

import os
import re
import secrets
import json
import base64
from datetime import datetime, timedelta
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from pydantic import BaseModel, EmailStr, field_validator
from typing import Literal

from Models.base import get_db
from Models.user import User
from Models.email_otp import EmailOTP
from Services.auth_service import (
    get_password_hash,
    verify_password,
    create_access_token,
)
from Services.email import send_email
from Authentication.jwt_handler import ACCESS_TOKEN_EXPIRE_MINUTES, AUTH_COOKIE_NAME
from Authentication.dependencies import get_current_user
from Services.runtime_env import cookie_secure, expose_access_token_in_json, smtp_configured, auth_cookie_domain, local_dev_bypass_enabled
from Services.rate_limit import limit_login, limit_otp, limit_password_reset, limit_register
from Services.csrf import clear_csrf_cookie, set_csrf_cookie
from Services.turnstile import require_signup_turnstile, turnstile_public_config
from Services.client_meta import request_audit_meta
from Services import otp as otp_service
import random
from Models import UserSignup as UserSignupLog, UserLogin as UserLoginLog

router = APIRouter()

_GOOGLE_VERIFY_FAIL = "Failed to verify Google token with authentication server."
_GOOGLE_PLACEHOLDER_CLIENT_ID = "your-google-client-id.apps.googleusercontent.com"
_GOOGLE_ISSUERS = {"https://accounts.google.com", "accounts.google.com"}


def _google_client_id() -> str:
    return (os.getenv("GOOGLE_CLIENT_ID") or "").strip()


def _google_email_verified(value) -> bool:
    if value is True:
        return True
    if isinstance(value, str) and value.strip().lower() in ("true", "1", "yes"):
        return True
    return False


def _require_signed_google_jwt(token: str) -> None:
    """Reject unsigned/malformed JWTs locally. Identity is never taken from this decode."""
    parts = (token or "").split(".")
    if len(parts) != 3 or not parts[0] or not parts[1] or not parts[2]:
        raise HTTPException(status_code=400, detail=_GOOGLE_VERIFY_FAIL)
    try:
        padded = parts[0] + "=" * ((4 - len(parts[0]) % 4) % 4)
        header = json.loads(base64.urlsafe_b64decode(padded))
    except Exception:
        raise HTTPException(status_code=400, detail=_GOOGLE_VERIFY_FAIL)
    if not isinstance(header, dict):
        raise HTTPException(status_code=400, detail=_GOOGLE_VERIFY_FAIL)
    alg = str(header.get("alg") or "").strip().upper()
    if alg != "RS256":
        raise HTTPException(status_code=400, detail=_GOOGLE_VERIFY_FAIL)


def _verify_google_id_token_sync(token: str) -> dict:
    """Cryptographically verify a Google ID token. Never trust frontend identity claims."""
    token = (token or "").strip()
    client_id = _google_client_id()
    if not token or not client_id or client_id == _GOOGLE_PLACEHOLDER_CLIENT_ID:
        raise HTTPException(status_code=400, detail=_GOOGLE_VERIFY_FAIL)
    _require_signed_google_jwt(token)
    try:
        from google.auth.transport import requests as google_requests
        from google.oauth2 import id_token as google_id_token
    except Exception:
        raise HTTPException(status_code=400, detail=_GOOGLE_VERIFY_FAIL)
    try:
        info = google_id_token.verify_oauth2_token(
            token,
            google_requests.Request(),
            audience=client_id,
            clock_skew_in_seconds=10,
        )
    except Exception as exc:
        message = str(exc or "").lower()
        if "expired" in message or "exp" in message:
            raise HTTPException(
                status_code=400,
                detail="Your Google sign-in session has expired. Please try again.",
            )
        raise HTTPException(status_code=400, detail=_GOOGLE_VERIFY_FAIL)
    if not isinstance(info, dict):
        raise HTTPException(status_code=400, detail=_GOOGLE_VERIFY_FAIL)
    aud = str(info.get("aud") or info.get("audience") or "").strip()
    iss = str(info.get("iss") or info.get("issuer") or "").strip()
    email = str(info.get("email") or "").strip().lower()
    if (
        aud != client_id
        or iss not in _GOOGLE_ISSUERS
        or not email
        or not _google_email_verified(info.get("email_verified"))
    ):
        raise HTTPException(status_code=400, detail=_GOOGLE_VERIFY_FAIL)
    info["email"] = email
    return info


async def _verify_google_id_token(token: str) -> dict:
    import asyncio
    return await asyncio.to_thread(_verify_google_id_token_sync, token)


def _set_auth_cookie(response: Response, token: str) -> None:
    cookie_kwargs = {
        "path": "/",
        "samesite": "lax",
        "secure": cookie_secure(),
    }
    domain = auth_cookie_domain()
    if domain:
        cookie_kwargs["domain"] = domain
    response.set_cookie(
        key=AUTH_COOKIE_NAME,
        value=token,
        httponly=True,
        max_age=ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        **cookie_kwargs,
    )
    set_csrf_cookie(response)


def _auth_payload(token: str, user, extra: dict | None = None) -> dict:
    body = {
        "token_type": "bearer",
        "user": _serialize_user(user),
        "access_token": token if expose_access_token_in_json() else "",
    }
    if extra:
        body.update(extra)
    return body


def _email_taken(db: Session, email_clean: str) -> bool:
    if not email_clean:
        return False
    return db.query(User).filter(func.lower(func.trim(User.email)) == email_clean).first() is not None


def _username_taken(db: Session, username_clean: str) -> bool:
    if not username_clean:
        return False
    return (
        db.query(User).filter(func.lower(func.trim(User.username)) == username_clean.lower()).first()
        is not None
    )


# ── Availability Check (live validation) ─────────────────────────────────────
@router.get("/check")
def check_availability(request: Request, email: str = None, username: str = None, db: Session = Depends(get_db)):
    """Live form hint only. Does not disclose whether an account already exists."""
    limit_register(request)
    generic = "You can continue."
    result = {}
    if email:
        result["email_available"] = True
        result["email_message"] = generic
    if username:
        result["username_available"] = True
        result["username_message"] = generic
    return result


def generate_customer_id(db: Session) -> str:
    """Generate a unique customer ID (e.g. CUST-849201)."""
    while True:
        num = random.randint(100000, 999999)
        cid = f"CUST-{num}"
        existing = db.query(User).filter(User.customer_id == cid).first()
        if not existing:
            return cid


# ── Schemas ───────────────────────────────────────────────────────────────────
# Dial code → exact national number length (keep in sync with frontend/js/phone-email-rules.js)
_PHONE_COUNTRY_LENGTHS = {
    "91": 10,   # India
    "1": 10,    # US
    "44": 10,   # UK
    "971": 9,   # UAE
    "65": 8,    # Singapore
    "61": 9,    # Australia
    "966": 9,   # Saudi Arabia
    "974": 8,   # Qatar
    "60": 9,    # Malaysia
    "94": 9,    # Sri Lanka
    "880": 10,  # Bangladesh
    "977": 10,  # Nepal
    "49": 11,   # Germany
    "33": 9,    # France
    "92": 10,   # Pakistan
}


def _normalize_phone(value: str) -> str:
    digits = re.sub(r"\D", "", value or "")
    if not digits:
        raise ValueError("Phone number is required.")

    # Match longest dial code first
    for dial in sorted(_PHONE_COUNTRY_LENGTHS.keys(), key=len, reverse=True):
        length = _PHONE_COUNTRY_LENGTHS[dial]
        if digits.startswith(dial) and len(digits) == len(dial) + length:
            return f"+{digits}"

    # Legacy bare 10-digit Indian mobiles
    if len(digits) == 10:
        return f"+91{digits}"

    raise ValueError(
        "Enter a valid phone number with country code "
        "(e.g. India +91 requires exactly 10 digits)."
    )


class UserRegisterRequest(BaseModel):
    email: EmailStr
    username: str
    full_name: str
    phone: str
    password: str
    avatar_url: str | None = None
    bio: str | None = None
    city: str | None = None
    location_pincode: str | None = None
    accepted_privacy_policy: Literal[True]
    turnstile_token: str | None = None

    @field_validator("full_name")
    @classmethod
    def validate_full_name(cls, v: str) -> str:
        v = (v or "").strip()
        if len(v) < 2:
            raise ValueError("Full name is required.")
        if len(v) > 200:
            raise ValueError("Full name must be at most 200 characters long.")
        return v

    @field_validator("phone")
    @classmethod
    def validate_phone(cls, v: str) -> str:
        return _normalize_phone(v)

    @field_validator("username")
    @classmethod
    def validate_username(cls, v: str) -> str:
        v = v.strip()
        if len(v) < 3:
            raise ValueError("Username must be at least 3 characters long.")
        if len(v) > 100:
            raise ValueError("Username must be at most 100 characters long.")
        if not re.match(r"^[a-zA-Z0-9_.@-]+$", v):
            raise ValueError(
                "Username can only contain letters, numbers, underscores, dots, hyphens, and @ symbols."
            )
        return v

    @field_validator("password")
    @classmethod
    def validate_password(cls, v: str) -> str:
        from Services.auth_service import PasswordTooLongError, assert_password_within_bcrypt_limit

        if len(v) < 8:
            raise ValueError("Password must be at least 8 characters long.")
        if len(v) > 255:
            raise ValueError("Password is too long.")
        try:
            assert_password_within_bcrypt_limit(v)
        except PasswordTooLongError as exc:
            raise ValueError(str(exc)) from exc
        if not re.search(r"[A-Za-z]", v):
            raise ValueError("Password must contain at least one letter.")
        if not re.search(r"[0-9]", v):
            raise ValueError("Password must contain at least one digit.")
        return v

    @field_validator("turnstile_token")
    @classmethod
    def validate_turnstile_token(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = str(v).strip()
        if not cleaned:
            return None
        if len(cleaned) > 2048:
            raise ValueError("Please complete the verification before signing up.")
        return cleaned


class GoogleAuthRequest(BaseModel):
    credential: str | None = None
    id_token: str | None = None
    intent: str | None = "login"
    city: str | None = None
    location_pincode: str | None = None


class UserResponse(BaseModel):
    id: str
    customer_id: str | None = None
    email: str
    username: str
    full_name: str | None
    phone: str | None = None
    avatar_url: str | None = None
    city: str | None = None
    location_pincode: str | None = None
    location_lat: float | None = None
    location_lon: float | None = None
    is_active: bool
    is_admin: bool
    is_super_admin: bool = False
    role: str = "attendee"
    auth_provider: str | None = None
    google_profile_complete: bool | None = None
    google_profile_required: bool = False
    must_set_password: bool = False

    class Config:
        from_attributes = True


class TokenResponse(BaseModel):
    token_type: str
    user: UserResponse
    access_token: str = ""


class GoogleTokenResponse(TokenResponse):
    location_required: bool = False
    google_profile_required: bool = False


class GoogleCompleteProfileRequest(BaseModel):
    username: str
    phone: str
    password: str

    @field_validator("username")
    @classmethod
    def validate_username(cls, v: str) -> str:
        return UserRegisterRequest.validate_username(v)

    @field_validator("phone")
    @classmethod
    def validate_phone(cls, v: str) -> str:
        return _normalize_phone(v)

    @field_validator("password")
    @classmethod
    def validate_password(cls, v: str) -> str:
        return UserRegisterRequest.validate_password(v)


def _google_profile_required(user) -> bool:
    provider = str(getattr(user, "auth_provider", None) or "").strip().lower()
    if provider != "google":
        return False
    # Only explicit False means the one-time Google profile popup is still needed.
    return getattr(user, "google_profile_complete", None) is False


def _serialize_user(user) -> dict:
    """Convert a User ORM object to a dict suitable for JSON/Pydantic."""
    if user is None:
        return None
    from APIs.admin_access import is_super_admin as _is_super_admin

    role = "admin" if bool(getattr(user, "is_admin", False)) else "attendee"
    gpc = getattr(user, "google_profile_complete", None)
    return {
        "id": str(getattr(user, "id", user.customer_id)),
        "customer_id": str(user.customer_id) if user.customer_id else None,
        "email": user.email,
        "username": user.username,
        "full_name": user.full_name,
        "phone": getattr(user, "phone", None),
        "avatar_url": getattr(user, "avatar_url", None),
        "city": getattr(user, "city", None),
        "location_pincode": getattr(user, "location_pincode", None),
        "location_lat": getattr(user, "location_lat", None) or getattr(user, "latitude", None),
        "location_lon": getattr(user, "location_lon", None) or getattr(user, "longitude", None),
        "is_active": bool(getattr(user, "is_active", True)),
        "is_admin": bool(getattr(user, "is_admin", False)),
        "is_super_admin": _is_super_admin(user),
        "role": role,
        "auth_provider": getattr(user, "auth_provider", None),
        "google_profile_complete": gpc if gpc is None else bool(gpc),
        "google_profile_required": _google_profile_required(user),
        "must_set_password": bool(getattr(user, "must_set_password", None)),
    }


# ── Routes ────────────────────────────────────────────────────────────────────
@router.post("/register", response_model=TokenResponse, status_code=status.HTTP_201_CREATED)
def register(payload: UserRegisterRequest, response: Response, request: Request, db: Session = Depends(get_db)):
    """Register a new user, store credentials in the database, and return an access token."""
    limit_register(request)
    require_signup_turnstile(payload.turnstile_token, request)
    email_clean = payload.email.strip().lower()
    username_clean = payload.username.strip()

    if _email_taken(db, email_clean) or _username_taken(db, username_clean):
        raise HTTPException(
            status_code=400,
            detail="Unable to create this account. If you already registered, log in.",
        )

    user = User(
        email=email_clean,
        username=username_clean,
        full_name=payload.full_name.strip() if payload.full_name else None,
        phone=payload.phone,
        hashed_password=get_password_hash(payload.password),
        auth_provider="local",
        avatar_url=payload.avatar_url,
        bio=payload.bio,
        city=payload.city,
        location_pin=payload.location_pincode,
    )
    try:
        db.add(user)
        db.commit()
        db.refresh(user)
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=400,
            detail="Unable to create this account. If you already registered, log in.",
        )

    # Record User Signup Audit Log in user_signups table
    try:
        signup_log = UserSignupLog(
            customer_id=user.customer_id,
            email=user.email,
            username=user.username,
            full_name=user.full_name,
            city=user.city,
            location_pin=user.location_pin,
        )
        db.add(signup_log)
        db.commit()
    except Exception:
        db.rollback()

    token = create_access_token(
        data={
            "sub": str(user.customer_id),
            "customer_id": str(user.customer_id),
            "email": user.email,
            "username": user.username,
        },
        expires_delta=timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    _set_auth_cookie(response, token)
    return _auth_payload(token, user)


@router.post("/login", response_model=TokenResponse)
def login(response: Response, request: Request, form: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    """Login with username/email + password against stored credentials. Returns a JWT token."""
    limit_login(request)
    identifier = form.username.strip().lower()
    user = db.query(User).filter(
        (func.lower(User.email) == identifier) | (func.lower(User.username) == identifier)
    ).first()

    if not user or not verify_password(form.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid email/username or password.",
            headers={"WWW-Authenticate": "Bearer"},
        )

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This account has been deactivated. Please contact support.",
        )

    # Ensure legacy users get a customer_id if missing
    if not user.customer_id:
        user.customer_id = generate_customer_id(db)
        db.commit()
        db.refresh(user)

    # Record User Login Audit Log in user_logins table
    try:
        meta = request_audit_meta(request)
        login_log = UserLoginLog(
            customer_id=user.customer_id,
            email=user.email,
            status="SUCCESS",
            ip_address=meta.get("ip_address"),
            user_agent=meta.get("user_agent"),
            region=meta.get("region"),
            login_at=meta.get("login_at"),
        )
        db.add(login_log)
        db.commit()
    except Exception:
        db.rollback()

    token = create_access_token(
        data={
            "sub": str(user.customer_id),
            "customer_id": str(user.customer_id),
            "email": user.email,
            "username": user.username,
        },
        expires_delta=timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    _set_auth_cookie(response, token)
    return _auth_payload(token, user)


@router.get("/turnstile/config")
def turnstile_config():
    """Public Turnstile site key only. The secret never leaves the server."""
    return turnstile_public_config()


@router.get("/google/config")
def google_config():
    """Return public Google OAuth configuration for frontend initialization."""
    client_id = _google_client_id()
    is_placeholder = not client_id or client_id == _GOOGLE_PLACEHOLDER_CLIENT_ID
    return {
        "client_id": client_id if not is_placeholder else "",
        "enabled": not is_placeholder,
    }


@router.get("/google/url")
def google_auth_url():
    """Legacy redirect-flow helper. GIS login uses POST /api/auth/google with a credential."""
    raise HTTPException(
        status_code=400,
        detail="Google sign-in uses Google Identity Services on this site. Open Login and choose Continue with Google.",
    )


@router.post("/google", response_model=GoogleTokenResponse)
async def google_auth(payload: GoogleAuthRequest, response: Response, request: Request, db: Session = Depends(get_db)):
    """Authenticate with a Google Identity Services ID token, then issue a JOD Events session."""
    limit_login(request)
    token = (payload.credential or payload.id_token or "").strip()
    if not token:
        raise HTTPException(status_code=400, detail="Google credential is required.")

    google_user_info = await _verify_google_id_token(token)

    email = google_user_info["email"].strip().lower()
    google_sub = str(google_user_info.get("sub") or "").strip()
    full_name = google_user_info.get("name") or google_user_info.get("given_name")
    avatar_url = google_user_info.get("picture")
    if not google_sub:
        raise HTTPException(status_code=400, detail=_GOOGLE_VERIFY_FAIL)

    user = db.query(User).filter(User.google_user_id == google_sub).first()
    if not user:
        user = db.query(User).filter(func.lower(func.trim(User.email)) == email).first()
        if user and getattr(user, "google_user_id", None) and user.google_user_id != google_sub:
            raise HTTPException(status_code=400, detail="Google sign-in failed. Please try again.")

    intent = (payload.intent or "login").strip().lower()
    if intent not in ("login", "signup"):
        intent = "login"

    if user:
        if not user.is_active:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="This account has been deactivated. Please contact support.",
            )
        changed = False
        if not getattr(user, "google_user_id", None):
            user.google_user_id = google_sub
            changed = True
        if avatar_url and not user.avatar_url:
            user.avatar_url = avatar_url
            changed = True
        if changed:
            db.commit()
            db.refresh(user)
    elif intent != "signup":
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No account found for this email. Please sign up first.",
        )
    else:
        base_username = email.split("@")[0]
        base_username = re.sub(r"[^a-zA-Z0-9_.@-]", "", base_username)
        if len(base_username) < 3:
            base_username = f"user_{base_username}"
        if len(base_username) > 80:
            base_username = base_username[:80]

        candidate_username = base_username
        counter = 1
        while db.query(User).filter(func.lower(User.username) == candidate_username.lower()).first():
            candidate_username = f"{base_username}{secrets.randbelow(9000) + 1000}"
            counter += 1
            if counter > 50:
                candidate_username = f"user_{secrets.token_hex(4)}"
                break

        random_password = secrets.token_urlsafe(32) + "A1!"
        user = User(
            customer_id=generate_customer_id(db),
            email=email,
            username=candidate_username,
            full_name=full_name.strip() if full_name else None,
            avatar_url=avatar_url,
            hashed_password=get_password_hash(random_password),
            google_user_id=google_sub,
            auth_provider="google",
            google_profile_complete=False,
            city=payload.city.strip() if payload.city else None,
            location_pincode=payload.location_pincode.strip() if payload.location_pincode else None,
        )
        try:
            db.add(user)
            db.commit()
            db.refresh(user)
        except IntegrityError:
            db.rollback()
            user = (
                db.query(User).filter(User.google_user_id == google_sub).first()
                or db.query(User).filter(func.lower(func.trim(User.email)) == email).first()
            )
            if not user:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Google sign-in failed. Please try again.",
                )

        try:
            signup_log = UserSignupLog(
                customer_id=user.customer_id,
                email=user.email,
                username=user.username,
                full_name=user.full_name,
                city=user.city,
                location_pin=user.location_pin,
            )
            db.add(signup_log)
            db.commit()
        except Exception:
            db.rollback()
            try:
                db.refresh(user)
            except Exception:
                pass

    # Record User Login Audit Log
    try:
        meta = request_audit_meta(request)
        login_log = UserLoginLog(
            customer_id=user.customer_id,
            email=user.email,
            status="SUCCESS",
            ip_address=meta.get("ip_address"),
            user_agent=meta.get("user_agent"),
            region=meta.get("region"),
            login_at=meta.get("login_at"),
        )
        db.add(login_log)
        db.commit()
    except Exception:
        db.rollback()
        try:
            db.refresh(user)
        except Exception:
            user = (
                db.query(User).filter(User.google_user_id == google_sub).first()
                or db.query(User).filter(func.lower(func.trim(User.email)) == email).first()
                or user
            )

    # 4. Generate access token
    token_str = create_access_token(
        data={
            "sub": str(user.customer_id),
            "customer_id": str(user.customer_id),
            "email": user.email,
            "username": user.username,
        },
        expires_delta=timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES),
    )

    location_required = not bool(user.city)
    google_profile_required = _google_profile_required(user)

    _set_auth_cookie(response, token_str)
    return _auth_payload(
        token_str,
        user,
        extra={
            "location_required": location_required,
            "google_profile_required": google_profile_required,
        },
    )


@router.post("/google/complete-profile", response_model=TokenResponse)
def complete_google_profile(
    payload: GoogleCompleteProfileRequest,
    response: Response,
    db: Session = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """One-time Google signup completion: username, phone, and password."""
    provider = str(getattr(current_user, "auth_provider", None) or "").strip().lower()
    if provider != "google":
        raise HTTPException(status_code=400, detail="This step is only for Google sign-up accounts.")
    if getattr(current_user, "google_profile_complete", None) is True:
        raise HTTPException(status_code=400, detail="Your Google profile is already complete.")

    username_clean = payload.username.strip()
    phone_clean = payload.phone
    taken = (
        db.query(User)
        .filter(func.lower(func.trim(User.username)) == username_clean.lower())
        .filter(User.customer_id != current_user.customer_id)
        .first()
    )
    if taken:
        raise HTTPException(status_code=400, detail="Username already taken.")

    current_user.username = username_clean
    current_user.phone = phone_clean
    current_user.hashed_password = get_password_hash(payload.password)
    current_user.google_profile_complete = True
    try:
        db.commit()
        db.refresh(current_user)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=400, detail="Username already taken.")

    token_str = create_access_token(
        data={
            "sub": str(current_user.customer_id),
            "customer_id": str(current_user.customer_id),
            "email": current_user.email,
            "username": current_user.username,
        },
        expires_delta=timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    _set_auth_cookie(response, token_str)
    set_csrf_cookie(response)
    return _auth_payload(token_str, current_user)


@router.get("/me", response_model=UserResponse)
def get_me(response: Response, current_user: User = Depends(get_current_user)):
    """Return the currently authenticated user's profile."""
    set_csrf_cookie(response)
    return _serialize_user(current_user)


@router.post("/logout")
def logout(response: Response):
    """Clear the httpOnly auth cookie using the same attributes used at set time."""
    cookie_kwargs = {
        "path": "/",
        "samesite": "lax",
        "secure": cookie_secure(),
    }
    domain = auth_cookie_domain()
    if domain:
        cookie_kwargs["domain"] = domain
    response.delete_cookie(
        key=AUTH_COOKIE_NAME,
        httponly=True,
        **cookie_kwargs,
    )
    clear_csrf_cookie(response)
    return {"message": "Logged out successfully."}


class ForgotPasswordRequest(BaseModel):
    email: EmailStr


class VerifyResetOtpRequest(BaseModel):
    email: EmailStr
    otp_code: str


class ResetPasswordRequest(BaseModel):
    email: EmailStr
    otp_code: str
    new_password: str

    @field_validator("otp_code")
    @classmethod
    def validate_otp(cls, v: str) -> str:
        code = (v or "").strip()
        if not re.fullmatch(r"\d{6}", code):
            raise ValueError("Enter the 6-digit verification code sent to your email.")
        return code

    @field_validator("new_password")
    @classmethod
    def validate_password(cls, v: str) -> str:
        from Services.auth_service import PasswordTooLongError, assert_password_within_bcrypt_limit

        if len(v) < 8:
            raise ValueError("Password must be at least 8 characters long.")
        if len(v) > 255:
            raise ValueError("Password is too long.")
        try:
            assert_password_within_bcrypt_limit(v)
        except PasswordTooLongError as exc:
            raise ValueError(str(exc)) from exc
        if not re.search(r"[A-Za-z]", v):
            raise ValueError("Password must contain at least one letter.")
        if not re.search(r"[0-9]", v):
            raise ValueError("Password must contain at least one digit.")
        return v


@router.post("/forgot-password")
def forgot_password(payload: ForgotPasswordRequest, request: Request, db: Session = Depends(get_db)):
    """Send a 6-digit OTP to the registered email so the user can reset their password."""
    email_clean = payload.email.strip().lower()
    limit_password_reset(request, email_clean)
    generic = "If an account exists for that email, a 6-digit verification code has been sent."
    user = db.query(User).filter(func.lower(User.email) == email_clean).first()
    if user:
        if not smtp_configured():
            print("[EMAIL] forgot-password skipped: SMTP_HOST is not configured on this server", flush=True)
        else:
            otp_code = otp_service.generate_otp()
            otp_service.store_otp(db, email_clean, "password_reset", otp_code)
            subject = "Your verification code to reset your password — JOD Events"
            text_body = (
                "This is your verification code to reset your password.\n\n"
                f"Your code: {otp_code}\n\n"
                "It expires in 10 minutes. Do not share this code.\n"
                "If you did not request a password reset, you can ignore this email."
            )
            html_body = (
                "<p><strong>This is your verification code to reset your password.</strong></p>"
                f"<p style=\"font-size:28px;letter-spacing:0.18em;font-weight:800;margin:16px 0;\">{otp_code}</p>"
                "<p>It expires in 10 minutes. Do not share this code.</p>"
                "<p style=\"color:#5c534a;font-size:13px;\">If you did not request a password reset, you can ignore this email.</p>"
            )
            sent = send_email(email_clean, subject, text_body, html_body)
            if not sent:
                print("[EMAIL] forgot-password SMTP delivery failed", flush=True)
    return {"message": generic}


@router.post("/verify-reset-otp")
def verify_reset_otp(payload: VerifyResetOtpRequest, request: Request, db: Session = Depends(get_db)):
    """Confirm the password-reset OTP before showing the new-password fields."""
    email_clean = payload.email.strip().lower()
    limit_otp(request, email_clean)
    otp_service.verify_otp(db, email_clean, payload.otp_code, "password_reset")
    return {"message": "Email verified. You can now set a new password.", "email": email_clean}


class GuestPhoneOtpRequest(BaseModel):
    phone: str
    email: EmailStr
    full_name: str = ""

    @field_validator("phone")
    @classmethod
    def validate_phone(cls, v: str) -> str:
        return _normalize_phone(v)

    @field_validator("full_name")
    @classmethod
    def validate_name(cls, v: str) -> str:
        return (v or "").strip()[:200]


class GuestPhoneVerifyRequest(GuestPhoneOtpRequest):
    otp_code: str


def _phone_otp_key(phone: str) -> str:
    return "phone:" + phone


def _unique_guest_username(db: Session, email_clean: str, phone: str) -> str:
    local = email_clean.split("@")[0]
    base = re.sub(r"[^a-z0-9]", "", local.lower())[:16] or "guest"
    if len(base) < 3:
        base = (base + "guest")[:16]
    candidate = base
    for n in range(1, 40):
        if not _username_taken(db, candidate):
            return candidate
        suffix = phone[-4:] if phone else str(n)
        candidate = f"{base}{suffix}{n}"[:30]
    return f"guest{secrets.token_hex(3)}"


def _deliver_guest_otp(phone: str, email_clean: str, otp_code: str) -> str:
    """Send the booking code to the registration email. WhatsApp stays off until a template is approved."""
    subject = "Your JOD Events verification code"
    text_body = (
        f"Your verification code is {otp_code}.\n\n"
        "It expires in 10 minutes. Do not share this code.\n"
        f"This confirms the phone number {phone} for your booking."
    )
    html_body = (
        "<p><strong>This is your verification code to continue your booking.</strong></p>"
        f"<p style=\"font-size:28px;letter-spacing:0.18em;font-weight:800;margin:16px 0;\">{otp_code}</p>"
        "<p>It expires in 10 minutes. Do not share this code.</p>"
        f"<p>Phone number being confirmed: {phone}</p>"
    )
    emailed = False
    try:
        emailed = bool(send_email(email_clean, subject, text_body, html_body))
    except Exception:
        emailed = False
    return "email" if emailed else ""


@router.post("/guest/phone-otp")
def send_guest_phone_otp(payload: GuestPhoneOtpRequest, request: Request, db: Session = Depends(get_db)):
    """Send a booking verification code before a guest account is created."""
    email_clean = payload.email.strip().lower()
    limit_otp(request, payload.phone)
    if email_clean.endswith("@guest.com"):
        raise HTTPException(status_code=400, detail="Enter the email address from your registration form.")
    otp_code = otp_service.generate_otp()
    otp_service.store_otp(db, _phone_otp_key(payload.phone), "guest_phone", otp_code)
    channel = _deliver_guest_otp(payload.phone, email_clean, otp_code)
    if not channel and local_dev_bypass_enabled():
        return {
            "message": "Verification code ready on this local workstation.",
            "channel": "local",
            "email": email_clean,
            "debug_code": otp_code,
        }
    if not channel:
        raise HTTPException(status_code=503, detail="Could not send the verification code. Try again.")
    return {"message": "Verification code sent.", "channel": channel, "email": email_clean}


@router.post("/guest/phone-verify", response_model=TokenResponse)
def verify_guest_phone_otp(
    payload: GuestPhoneVerifyRequest,
    response: Response,
    request: Request,
    db: Session = Depends(get_db),
):
    """Verify the phone code, create or resume the attendee account, and start the session."""
    email_clean = payload.email.strip().lower()
    limit_otp(request, payload.phone)
    otp_service.verify_otp(db, _phone_otp_key(payload.phone), payload.otp_code, "guest_phone", consume=True)
    phone = payload.phone
    user = db.query(User).filter(func.lower(func.trim(User.email)) == email_clean).first()
    phone_owner = db.query(User).filter(User.phone == phone).first()
    if phone_owner and (not user or phone_owner.customer_id != user.customer_id):
        raise HTTPException(status_code=409, detail="This phone number already belongs to another account. Log in to continue.")
    created = False
    if user:
        if user.phone and user.phone != phone:
            raise HTTPException(status_code=409, detail="This email already has an account. Log in to continue.")
        if user.is_active is False:
            raise HTTPException(status_code=403, detail="This account has been deactivated. Please contact support.")
        user.phone = phone
        if payload.full_name and not user.full_name:
            user.full_name = payload.full_name
    else:
        user = User(
            email=email_clean,
            username=_unique_guest_username(db, email_clean, phone),
            full_name=payload.full_name or None,
            phone=phone,
            hashed_password=get_password_hash(secrets.token_urlsafe(24)),
            auth_provider="phone",
        )
        db.add(user)
        created = True
    try:
        db.commit()
        db.refresh(user)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="This email already has an account. Log in to continue.")
    if created:
        try:
            db.add(UserSignupLog(
                customer_id=user.customer_id,
                email=user.email,
                username=user.username,
                full_name=user.full_name,
            ))
            db.commit()
        except Exception:
            db.rollback()
    token = create_access_token(
        data={
            "sub": str(user.customer_id),
            "customer_id": str(user.customer_id),
            "email": user.email,
            "username": user.username,
        },
        expires_delta=timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    _set_auth_cookie(response, token)
    set_csrf_cookie(response)
    return _auth_payload(token, user)


def _issue_guest_session(response: Response, user: User) -> dict:
    token = create_access_token(
        data={
            "sub": str(user.customer_id),
            "customer_id": str(user.customer_id),
            "email": user.email,
            "username": user.username,
        },
        expires_delta=timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES),
    )
    _set_auth_cookie(response, token)
    set_csrf_cookie(response)
    return _auth_payload(token, user)


@router.post("/guest/continue", response_model=TokenResponse)
def continue_guest_checkout(
    payload: GuestPhoneOtpRequest,
    response: Response,
    request: Request,
    db: Session = Depends(get_db),
):
    """Match email and phone to an account, or create one, then start the payment session."""
    email_clean = payload.email.strip().lower()
    limit_register(request)
    if email_clean.endswith("@guest.com"):
        raise HTTPException(status_code=400, detail="Enter the email address from your registration form.")
    phone = payload.phone
    user = db.query(User).filter(func.lower(func.trim(User.email)) == email_clean).first()
    phone_owner = db.query(User).filter(User.phone == phone).first()
    if user and phone_owner and phone_owner.customer_id != user.customer_id:
        raise HTTPException(
            status_code=409,
            detail="This phone number and email belong to different accounts. Log in to continue.",
        )
    if phone_owner and not user:
        raise HTTPException(
            status_code=409,
            detail="This phone number already belongs to another account. Log in to continue.",
        )
    created = False
    if user:
        if user.is_active is False:
            raise HTTPException(status_code=403, detail="This account has been deactivated. Please contact support.")
        if user.phone and user.phone != phone:
            raise HTTPException(
                status_code=409,
                detail="This email already uses a different phone number. Log in to continue.",
            )
        if not user.phone:
            user.phone = phone
        if payload.full_name and not user.full_name:
            user.full_name = payload.full_name
    else:
        user = User(
            email=email_clean,
            username=_unique_guest_username(db, email_clean, phone),
            full_name=payload.full_name or None,
            phone=phone,
            hashed_password=get_password_hash(secrets.token_urlsafe(24)),
            auth_provider="phone",
            must_set_password=True,
        )
        db.add(user)
        created = True
    try:
        db.commit()
        db.refresh(user)
    except IntegrityError:
        db.rollback()
        raise HTTPException(status_code=409, detail="This email already has an account. Log in to continue.")
    if created:
        try:
            db.add(UserSignupLog(
                customer_id=user.customer_id,
                email=user.email,
                username=user.username,
                full_name=user.full_name,
            ))
            db.commit()
        except Exception:
            db.rollback()
    return _issue_guest_session(response, user)


class GuestSetPasswordRequest(BaseModel):
    password: str

    @field_validator("password")
    @classmethod
    def validate_password(cls, v: str) -> str:
        return UserRegisterRequest.validate_password(v)


@router.post("/guest/set-password")
def set_guest_password(
    payload: GuestSetPasswordRequest,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Save the password chosen after a guest checkout payment."""
    if not bool(getattr(current_user, "must_set_password", None)):
        raise HTTPException(status_code=400, detail="This account already has a password.")
    current_user.hashed_password = get_password_hash(payload.password)
    current_user.must_set_password = False
    if str(getattr(current_user, "auth_provider", "") or "").strip().lower() == "phone":
        current_user.auth_provider = "local"
    db.commit()
    db.refresh(current_user)
    return {"message": "Password saved. You can log in with it next time.", "user": _serialize_user(current_user)}


@router.post("/reset-password")
def reset_password(payload: ResetPasswordRequest, request: Request, db: Session = Depends(get_db)):
    """Reset user password after a verified OTP."""
    email_clean = payload.email.strip().lower()
    limit_password_reset(request, email_clean)
    generic_fail = "Unable to reset the password. Request a new code and try again."
    try:
        otp_service.verify_otp(db, email_clean, payload.otp_code, "password_reset")
    except HTTPException:
        raise HTTPException(status_code=400, detail=generic_fail)
    user = db.query(User).filter(func.lower(User.email) == email_clean).first()
    if not user:
        raise HTTPException(status_code=400, detail=generic_fail)
    user.hashed_password = get_password_hash(payload.new_password)
    user.must_set_password = False
    db.query(EmailOTP).filter(
        EmailOTP.email == email_clean,
        EmailOTP.purpose == "password_reset",
    ).delete(synchronize_session=False)
    db.commit()
    return {"message": "Password reset successfully. You can now log in with your new password."}
