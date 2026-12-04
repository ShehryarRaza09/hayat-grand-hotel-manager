"""Authentication, sessions, device lock, field encryption, 2FA and permissions.

Security levels per role
------------------------
                     admin                      manager
password min length  12 (+ upper/lower/digit)   8 (+ letter/digit)
password hashing     scrypt N=2^15              scrypt N=2^14
session lifetime     8 h, 30 min idle timeout   12 h (a shift), 2 h idle
2-step code (TOTP)   can be made mandatory      optional
CNIC / NID           full value (decrypted)     masked (last 4 digits)
"""
import base64
import datetime as dt
import hashlib
import hmac
import os
import secrets
import struct
import time

from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import HTTPException, Request

from db import DB_PATH, row, rows, setting, tx

# ------------------------------------------------------------------ modules
# Every navigation section is a permission "module". Admin always has all.
MODULES = [
    ("dashboard", "Dashboard"), ("frontdesk", "Front Desk"), ("users", "User Management"),
    ("accounts", "Accounts"), ("assets", "Assets"), ("banking", "Banking"),
    ("bookings", "Booking Systems"), ("rooms", "Room & Services"), ("restaurant", "Restaurant"),
    ("crm", "CRM"), ("purchase", "Purchase"), ("reports", "Report"), ("sms", "SMS"),
    ("finance_figures", "Revenue figures on dashboard"),
]
DEFAULT_MANAGER = {
    "dashboard": (1, 0), "frontdesk": (1, 1), "users": (0, 0), "accounts": (0, 0),
    "assets": (1, 0), "banking": (0, 0), "bookings": (1, 1), "rooms": (1, 0),
    "restaurant": (1, 1), "crm": (1, 1), "purchase": (1, 1), "reports": (1, 0), "sms": (1, 1),
    "finance_figures": (0, 0),
}

ROLE_POLICY = {
    "admin": {"min_len": 12, "scrypt_n": 2 ** 15, "session_hours": 8, "idle_minutes": 30},
    "manager": {"min_len": 8, "scrypt_n": 2 ** 14, "session_hours": 12, "idle_minutes": 120},
}

SESSION_COOKIE = "hm_session"
DEVICE_COOKIE = "hm_device"


def now():
    return dt.datetime.now()


def ts(d=None):
    return (d or now()).strftime("%Y-%m-%d %H:%M:%S")


# ------------------------------------------------------------------ passwords
def hash_password(pw: str, role: str = "manager") -> str:
    n = ROLE_POLICY[role]["scrypt_n"]
    salt = secrets.token_bytes(16)
    h = hashlib.scrypt(pw.encode(), salt=salt, n=n, r=8, p=1, maxmem=128 * 1024 * 1024, dklen=32)
    return f"scrypt${n}$8$1${base64.b64encode(salt).decode()}${base64.b64encode(h).decode()}"


def verify_password(pw: str, stored: str) -> bool:
    try:
        _, n, r, p, salt, h = stored.split("$")
        calc = hashlib.scrypt(pw.encode(), salt=base64.b64decode(salt), n=int(n), r=int(r), p=int(p),
                              maxmem=128 * 1024 * 1024, dklen=32)
        return hmac.compare_digest(calc, base64.b64decode(h))
    except Exception:
        return False


def check_password_policy(pw: str, role: str):
    pol = ROLE_POLICY[role]
    if len(pw) < pol["min_len"]:
        raise HTTPException(400, f"Password must be at least {pol['min_len']} characters for {role} accounts.")
    has_digit = any(c.isdigit() for c in pw)
    has_alpha = any(c.isalpha() for c in pw)
    if not (has_digit and has_alpha):
        raise HTTPException(400, "Password must contain letters and numbers.")
    if role == "admin" and not (any(c.isupper() for c in pw) and any(c.islower() for c in pw)):
        raise HTTPException(400, "Admin password needs both upper- and lower-case letters.")


# ------------------------------------------------------------------ field encryption (CNIC etc.)
def _data_key() -> bytes:
    env = os.environ.get("HM_DATA_KEY")
    if env:
        return base64.b64decode(env)
    if os.environ.get("VERCEL") or os.environ.get("TURSO_DATABASE_URL"):
        raise RuntimeError("HM_DATA_KEY is not set. Add it in Vercel → Settings → Environment Variables.")
    path = os.path.join(os.path.dirname(os.path.abspath(DB_PATH)), "secret.key")
    if not os.path.exists(path):
        with open(path, "w") as f:
            f.write(base64.b64encode(AESGCM.generate_key(bit_length=256)).decode())
    with open(path) as f:
        return base64.b64decode(f.read().strip())


_aes = None


def encrypt(value: str | None) -> str | None:
    global _aes
    if not value:
        return None
    _aes = _aes or AESGCM(_data_key())
    nonce = secrets.token_bytes(12)
    return base64.b64encode(nonce + _aes.encrypt(nonce, value.encode(), None)).decode()


def decrypt(value: str | None) -> str | None:
    global _aes
    if not value:
        return None
    _aes = _aes or AESGCM(_data_key())
    raw = base64.b64decode(value)
    try:
        return _aes.decrypt(raw[:12], raw[12:], None).decode()
    except Exception:
        return "[unreadable]"


def mask(last4: str | None) -> str:
    return f"•••••-•••••••-{last4}" if last4 else ""


# ------------------------------------------------------------------ TOTP (2-step verification)
def totp_new_secret() -> str:
    return base64.b32encode(secrets.token_bytes(20)).decode().rstrip("=")


def totp_code(secret: str, t: float | None = None) -> str:
    key = base64.b32decode(secret + "=" * (-len(secret) % 8))
    counter = int((t or time.time()) // 30)
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    o = digest[-1] & 0x0F
    code = (struct.unpack(">I", digest[o:o + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{code:06d}"


def totp_verify(secret: str, code: str) -> bool:
    code = (code or "").strip().replace(" ", "")
    t = time.time()
    return any(hmac.compare_digest(totp_code(secret, t + w * 30), code) for w in (-1, 0, 1))


# ------------------------------------------------------------------ login rate limit (per IP)
def rate_limit(ip: str, limit=10, window=300):
    """Stored in the database so it holds across all server instances."""
    cutoff = (now() - dt.timedelta(seconds=window)).strftime("%Y-%m-%d %H:%M:%S")
    with tx() as c:
        c.execute("DELETE FROM login_attempts WHERE at < ?", (cutoff,))
        n = c.execute("SELECT COUNT(*) FROM login_attempts WHERE ip=?", (ip,)).fetchone()[0]
        if n >= limit:
            raise HTTPException(429, "Too many login attempts. Please wait a few minutes.")
        c.execute("INSERT INTO login_attempts (ip, at) VALUES (?, ?)", (ip, ts()))


def client_ip(request: Request) -> str:
    if os.environ.get("HM_TRUST_PROXY") == "1" or os.environ.get("VERCEL"):  # Vercel sets the real visitor IP
        fwd = request.headers.get("x-forwarded-for")
        if fwd:
            return fwd.split(",")[0].strip()
    return request.client.host if request.client else "?"


def sha(s: str) -> str:
    return hashlib.sha256(s.encode()).hexdigest()


# ------------------------------------------------------------------ device lock
def resolve_device(user: dict, device_key: str | None, user_agent: str):
    """Returns (device_row, new_key_or_None). Device lock = only approved computers can sign in.

    First computer a user ever signs in from is approved automatically (trust on first use).
    Any further computer is stored as 'pending' until an admin approves it.
    """
    new_key = None
    dev = row("SELECT * FROM devices WHERE key_hash=? AND user_id=?", (sha(device_key), user["id"])) if device_key else None
    if not dev:
        new_key = device_key or secrets.token_urlsafe(32)
        has_any = row("SELECT 1 FROM devices WHERE user_id=? AND status='approved'", (user["id"],))
        status = "pending" if has_any else "approved"
        with tx() as c:
            cur = c.execute(
                "INSERT INTO devices (user_id, key_hash, name, status, user_agent, last_seen) VALUES (?,?,?,?,?,?)",
                (user["id"], sha(new_key), _device_name(user_agent), status, user_agent[:250], ts()))
        dev = row("SELECT * FROM devices WHERE id=?", (cur.lastrowid,))
    return dev, new_key


def _device_name(ua: str) -> str:
    os_ = "Windows" if "Windows" in ua else "Mac" if "Mac OS" in ua else "Linux" if "Linux" in ua else "Device"
    br = "Edge" if "Edg/" in ua else "Chrome" if "Chrome" in ua else "Firefox" if "Firefox" in ua else "Browser"
    return f"{br} on {os_}"


# ------------------------------------------------------------------ sessions
def create_session(user: dict, device_id: int | None, request: Request) -> tuple[str, str]:
    pol = ROLE_POLICY[user["role"]]
    token = secrets.token_urlsafe(32)
    csrf = secrets.token_urlsafe(24)
    with tx() as c:
        c.execute("DELETE FROM sessions WHERE expires_at < ?", (ts(),))
        c.execute(
            "INSERT INTO sessions VALUES (?,?,?,?,?,?,?,?,?)",
            (sha(token), user["id"], device_id, csrf, ts(), ts(),
             ts(now() + dt.timedelta(hours=pol["session_hours"])), client_ip(request),
             (request.headers.get("user-agent") or "")[:250]))
        c.execute("UPDATE users SET last_login=?, failed_attempts=0, locked_until=NULL WHERE id=?", (ts(), user["id"]))
    return token, csrf


def destroy_session(token: str | None):
    if token:
        with tx() as c:
            c.execute("DELETE FROM sessions WHERE token_hash=?", (sha(token),))


def permissions_for(role: str) -> dict:
    if role == "admin":
        return {m: {"view": True, "edit": True} for m, _ in MODULES}
    perms = {m: {"view": bool(v), "edit": bool(e)} for m, (v, e) in DEFAULT_MANAGER.items()}
    for r in rows("SELECT * FROM role_permissions WHERE role=?", (role,)):
        perms[r["module"]] = {"view": bool(r["can_view"]), "edit": bool(r["can_edit"] and r["can_view"])}
    return perms


def current_user(request: Request, touch: bool = True) -> dict:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise HTTPException(401, "Not signed in")
    s = row("SELECT * FROM sessions WHERE token_hash=?", (sha(token),))
    if not s or s["expires_at"] < ts():
        raise HTTPException(401, "Session expired")
    user = row("SELECT * FROM users WHERE id=?", (s["user_id"],))
    if not user or user["status"] != "active":
        destroy_session(token)
        raise HTTPException(401, "Account disabled")
    pol = ROLE_POLICY[user["role"]]
    if dt.datetime.strptime(s["last_seen"], "%Y-%m-%d %H:%M:%S") < now() - dt.timedelta(minutes=pol["idle_minutes"]):
        destroy_session(token)
        raise HTTPException(401, "Signed out after inactivity")
    if setting("device_lock", "1") == "1" and s["device_id"]:
        dev = row("SELECT status FROM devices WHERE id=?", (s["device_id"],))
        if not dev or dev["status"] != "approved":
            destroy_session(token)
            raise HTTPException(401, "This computer is no longer approved")
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        if not hmac.compare_digest(request.headers.get("x-csrf-token", ""), s["csrf"]):
            raise HTTPException(403, "Security token missing — reload the page")
    if touch:  # background checks for updates don't count as activity
        with tx() as c:
            c.execute("UPDATE sessions SET last_seen=? WHERE token_hash=?", (ts(), sha(token)))
    user["perms"] = permissions_for(user["role"])
    user["csrf"] = s["csrf"]
    return user


def require(request: Request, module: str, edit: bool = False) -> dict:
    user = current_user(request)
    p = user["perms"].get(module, {"view": False, "edit": False})
    if not p["view"] or (edit and not p["edit"]):
        raise HTTPException(403, "Your role does not have access to this")
    return user


def require_admin(request: Request) -> dict:
    user = current_user(request)
    if user["role"] != "admin":
        raise HTTPException(403, "Admin only")
    return user


def audit(user: dict | None, action: str, entity: str = "", entity_id="", detail: str = "", ip: str = ""):
    with tx() as c:
        c.execute("INSERT INTO audit_log (user_id, username, action, entity, entity_id, detail, ip) VALUES (?,?,?,?,?,?,?)",
                  (user["id"] if user else None, user["username"] if user else None, action, entity,
                   str(entity_id), detail[:500], ip))


def public_user(u: dict) -> dict:
    return {k: u[k] for k in ("id", "full_name", "username", "phone", "email", "role", "status", "last_login", "created_at")} | {
        "totp_enabled": bool(u.get("totp_secret")), "must_change_password": bool(u.get("must_change_password"))}
