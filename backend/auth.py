"""Sign-in, users, role permissions, approved computers, settings and audit log."""
import datetime as dt
import os

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import JSONResponse

import events
from db import row, rows, scalar, setting, tx
from resources import public_meta
from security import (DEVICE_COOKIE, MODULES, ROLE_POLICY, SESSION_COOKIE, audit, check_password_policy, client_ip,
                      create_session, current_user, destroy_session, hash_password, now, permissions_for, public_user,
                      rate_limit, require, require_admin, resolve_device, totp_new_secret, totp_verify, ts, verify_password)

router = APIRouter(prefix="/api")
SECURE = os.environ.get("HM_SECURE_COOKIES") == "1" or bool(os.environ.get("VERCEL"))  # https only
_DUMMY = hash_password("timing-equaliser-0", "manager")


def _cookie(resp, name, value, max_age):
    resp.set_cookie(name, value, max_age=max_age, httponly=True, samesite="strict", secure=SECURE, path="/")


@router.post("/auth/login")
async def login(request: Request):
    ip = client_ip(request)
    rate_limit(ip)
    body = await request.json()
    username = (body.get("username") or "").strip()
    user = row("SELECT * FROM users WHERE username=?", (username,))
    if not user:
        verify_password(body.get("password") or "", _DUMMY)
        audit(None, "login_failed", "user", username, "unknown user", ip)
        raise HTTPException(401, "Wrong username or password")
    if user["status"] != "active":
        raise HTTPException(403, "This account is disabled")
    if user["locked_until"] and user["locked_until"] > ts():
        raise HTTPException(423, "Account locked after too many wrong passwords. Try again in 15 minutes.")
    if not verify_password(body.get("password") or "", user["password_hash"]):
        fails = user["failed_attempts"] + 1
        lock = ts(now() + dt.timedelta(minutes=15)) if fails >= 5 else None
        with tx() as c:
            c.execute("UPDATE users SET failed_attempts=?, locked_until=? WHERE id=?", (0 if lock else fails, lock, user["id"]))
        audit(user, "login_failed", "user", user["id"], "wrong password", ip)
        raise HTTPException(401, "Wrong username or password")
    if user["totp_secret"]:
        if not body.get("code"):
            return {"need_code": True}
        if not totp_verify(user["totp_secret"], body["code"]):
            audit(user, "login_failed", "user", user["id"], "wrong 2-step code", ip)
            raise HTTPException(401, "Wrong verification code")

    ua = request.headers.get("user-agent") or ""
    dev, new_key = resolve_device(user, request.cookies.get(DEVICE_COOKIE), ua)
    with tx() as c:
        c.execute("UPDATE devices SET last_seen=? WHERE id=?", (ts(), dev["id"]))
    lock_on = setting("device_lock", "1") == "1"
    if lock_on and dev["status"] != "approved":
        audit(user, "login_blocked", "device", dev["id"], f"{dev['status']} device {dev['name']}", ip)
        resp = JSONResponse({"detail": f"This computer is not approved for {user['full_name']} yet. "
                                       f"Ask the admin to approve “{dev['name']}” (#{dev['id']}) in User Management → Approved Computers."},
                            status_code=403)
        if new_key:
            _cookie(resp, DEVICE_COOKIE, new_key, 60 * 60 * 24 * 365 * 5)
        return resp

    token, csrf = create_session(user, dev["id"], request)
    audit(user, "login", "user", user["id"], dev["name"] or "", ip)
    resp = JSONResponse({"ok": True})
    _cookie(resp, SESSION_COOKIE, token, ROLE_POLICY[user["role"]]["session_hours"] * 3600)
    if new_key:
        _cookie(resp, DEVICE_COOKIE, new_key, 60 * 60 * 24 * 365 * 5)
    return resp


@router.post("/auth/logout")
def logout(request: Request):
    token = request.cookies.get(SESSION_COOKIE)
    try:
        u = current_user(request)
        audit(u, "logout", "user", u["id"], "", client_ip(request))
    except HTTPException:
        pass
    destroy_session(token)
    resp = JSONResponse({"ok": True})
    resp.delete_cookie(SESSION_COOKIE, path="/")
    return resp


@router.get("/auth/me")
def me(request: Request):
    u = current_user(request)
    return {
        "user": public_user(u), "perms": u["perms"], "csrf": u["csrf"],
        "modules": [{"key": k, "label": v} for k, v in MODULES],
        "resources": public_meta(u),
        "settings": _public_settings(),
        "policy": ROLE_POLICY[u["role"]],
        "needs_2fa_setup": u["role"] == "admin" and setting("require_admin_2fa", "0") == "1" and not u["totp_secret"],
    }


def _public_settings():
    keys = ("hotel_name", "address", "phone", "email", "website", "currency", "default_tax", "device_lock", "require_admin_2fa")
    return {k: setting(k, "") for k in keys}


@router.post("/auth/password")
async def change_password(request: Request):
    u = current_user(request)
    b = await request.json()
    if not verify_password(b.get("current") or "", u["password_hash"]):
        raise HTTPException(400, "Current password is wrong")
    check_password_policy(b.get("new") or "", u["role"])
    with tx() as c:
        c.execute("UPDATE users SET password_hash=?, must_change_password=0 WHERE id=?", (hash_password(b["new"], u["role"]), u["id"]))
        c.execute("DELETE FROM sessions WHERE user_id=? AND token_hash != ?", (u["id"], _token_hash(request)))
    audit(u, "password_changed", "user", u["id"], "", client_ip(request))
    return {"ok": True}


def _token_hash(request):
    from security import sha
    return sha(request.cookies.get(SESSION_COOKIE, ""))


@router.post("/auth/totp/setup")
def totp_setup(request: Request):
    u = current_user(request)
    secret = totp_new_secret()
    hotel = setting("hotel_name", "Hotel")
    return {"secret": secret, "uri": f"otpauth://totp/{hotel}:{u['username']}?secret={secret}&issuer={hotel}"}


@router.post("/auth/totp/enable")
async def totp_enable(request: Request):
    u = current_user(request)
    b = await request.json()
    if not totp_verify(b.get("secret") or "", b.get("code") or ""):
        raise HTTPException(400, "The code does not match. Check the time on your phone and try again.")
    with tx() as c:
        c.execute("UPDATE users SET totp_secret=? WHERE id=?", (b["secret"], u["id"]))
    audit(u, "2fa_enabled", "user", u["id"], "", client_ip(request))
    return {"ok": True}


@router.post("/auth/totp/disable")
async def totp_disable(request: Request):
    u = current_user(request)
    b = await request.json()
    if not verify_password(b.get("password") or "", u["password_hash"]):
        raise HTTPException(400, "Password is wrong")
    with tx() as c:
        c.execute("UPDATE users SET totp_secret=NULL WHERE id=?", (u["id"],))
    audit(u, "2fa_disabled", "user", u["id"], "", client_ip(request))
    return {"ok": True}


# ------------------------------------------------------------------ users
@router.get("/users")
def list_users(request: Request, q: str = "", status: str = ""):
    require(request, "users")
    w, p = ["1=1"], []
    if q:
        w.append("(full_name LIKE ? OR username LIKE ? OR phone LIKE ? OR email LIKE ?)"); p += [f"%{q}%"] * 4
    if status:
        w.append("status=?"); p.append(status)
    return {"items": [public_user(u) for u in rows(f"SELECT * FROM users WHERE {' AND '.join(w)} ORDER BY role, full_name", p)]}


@router.post("/users")
async def create_user(request: Request):
    admin = require_admin(request)
    b = await request.json()
    role = b.get("role") if b.get("role") in ("admin", "manager") else "manager"
    if not (b.get("full_name") and b.get("username")):
        raise HTTPException(400, "Full name and user ID are required")
    check_password_policy(b.get("password") or "", role)
    if row("SELECT 1 FROM users WHERE username=?", (b["username"].strip(),)):
        raise HTTPException(409, "This user ID is taken")
    with tx() as c:
        cur = c.execute("""INSERT INTO users (full_name, username, phone, email, role, password_hash, status, must_change_password)
                           VALUES (?,?,?,?,?,?,?,1)""",
                        (b["full_name"].strip(), b["username"].strip(), b.get("phone"), b.get("email"), role,
                         hash_password(b["password"], role), b.get("status") or "active"))
    audit(admin, "create", "user", cur.lastrowid, f"{b['username']} ({role})", client_ip(request))
    events.broadcast("users", "users", "created", admin, b["full_name"])
    return {"id": cur.lastrowid}


@router.put("/users/{uid}")
async def update_user(uid: int, request: Request):
    admin = require_admin(request)
    b = await request.json()
    target = row("SELECT * FROM users WHERE id=?", (uid,))
    if not target:
        raise HTTPException(404, "Not found")
    upd = {k: b[k] for k in ("full_name", "phone", "email", "status") if k in b}
    if b.get("role") in ("admin", "manager"):
        upd["role"] = b["role"]
    if uid == admin["id"] and (upd.get("status", "active") != "active" or upd.get("role", "admin") != "admin"):
        raise HTTPException(400, "You cannot disable or demote your own admin account")
    if b.get("password"):
        check_password_policy(b["password"], upd.get("role", target["role"]))
        upd["password_hash"] = hash_password(b["password"], upd.get("role", target["role"]))
        upd["must_change_password"] = 1
        upd["failed_attempts"], upd["locked_until"] = 0, None
    if upd:
        with tx() as c:
            c.execute(f"UPDATE users SET {', '.join(k + '=?' for k in upd)} WHERE id=?", list(upd.values()) + [uid])
            if "password_hash" in upd or upd.get("status") == "inactive" or "role" in upd:
                c.execute("DELETE FROM sessions WHERE user_id=?", (uid,))
    audit(admin, "update", "user", uid, ", ".join(k for k in upd if k != "password_hash"), client_ip(request))
    events.broadcast("users", "users", "updated", admin, target["full_name"])
    return {"ok": True}


@router.post("/users/{uid}/reset-2fa")
def reset_2fa(uid: int, request: Request):
    admin = require_admin(request)
    with tx() as c:
        c.execute("UPDATE users SET totp_secret=NULL WHERE id=?", (uid,))
    audit(admin, "2fa_reset", "user", uid, "", client_ip(request))
    return {"ok": True}


# ------------------------------------------------------------------ roles
@router.get("/roles")
def get_roles(request: Request):
    require_admin(request)
    return {"modules": [{"key": k, "label": v} for k, v in MODULES], "manager": permissions_for("manager"),
            "admin": permissions_for("admin")}


@router.put("/roles/manager")
async def set_roles(request: Request):
    admin = require_admin(request)
    b = await request.json()
    with tx() as c:
        for key, _ in MODULES:
            p = b.get(key) or {}
            c.execute("INSERT OR REPLACE INTO role_permissions (role, module, can_view, can_edit) VALUES ('manager',?,?,?)",
                      (key, int(bool(p.get("view"))), int(bool(p.get("edit")) and bool(p.get("view")))))
    audit(admin, "update", "role_permissions", "manager", "", client_ip(request))
    events.broadcast("*", "permissions", "updated", admin, "Permissions changed — reload to apply")
    return {"ok": True}


# ------------------------------------------------------------------ approved computers
@router.get("/devices")
def list_devices(request: Request):
    require_admin(request)
    return {"items": rows("""SELECT d.id, d.name, d.status, d.user_agent, d.first_seen, d.last_seen, u.full_name, u.role, u.username
                             FROM devices d JOIN users u ON u.id=d.user_id ORDER BY d.status='pending' DESC, d.last_seen DESC""")}


@router.put("/devices/{did}")
async def update_device(did: int, request: Request):
    admin = require_admin(request)
    b = await request.json()
    upd = {}
    if b.get("status") in ("approved", "revoked", "pending"):
        upd["status"] = b["status"]
    if b.get("name"):
        upd["name"] = b["name"][:60]
    if upd:
        with tx() as c:
            c.execute(f"UPDATE devices SET {', '.join(k + '=?' for k in upd)} WHERE id=?", list(upd.values()) + [did])
            if upd.get("status") == "revoked":
                c.execute("DELETE FROM sessions WHERE device_id=?", (did,))
    audit(admin, "device_" + upd.get("status", "renamed"), "device", did, "", client_ip(request))
    return {"ok": True}


@router.delete("/devices/{did}")
def delete_device(did: int, request: Request):
    admin = require_admin(request)
    with tx() as c:
        c.execute("DELETE FROM sessions WHERE device_id=?", (did,))
        c.execute("DELETE FROM devices WHERE id=?", (did,))
    audit(admin, "device_deleted", "device", did, "", client_ip(request))
    return {"ok": True}


@router.get("/sessions")
def list_sessions(request: Request):
    require_admin(request)
    return {"items": rows("""SELECT s.created_at, s.last_seen, s.expires_at, s.ip, u.full_name, u.role, d.name AS device
                             FROM sessions s JOIN users u ON u.id=s.user_id LEFT JOIN devices d ON d.id=s.device_id
                             WHERE s.expires_at > ? ORDER BY s.last_seen DESC""", (ts(),))}


# ------------------------------------------------------------------ settings & audit
@router.get("/settings")
def get_settings(request: Request):
    current_user(request)
    return _public_settings()


@router.put("/settings")
async def put_settings(request: Request):
    admin = require_admin(request)
    b = await request.json()
    allowed = ("hotel_name", "address", "phone", "email", "website", "currency", "default_tax", "device_lock", "require_admin_2fa")
    with tx() as c:
        for k in allowed:
            if k in b:
                c.execute("INSERT OR REPLACE INTO settings (key, value) VALUES (?,?)", (k, str(b[k])))
    audit(admin, "update", "settings", "", ", ".join(k for k in b if k in allowed), client_ip(request))
    events.broadcast("*", "settings", "updated", admin, "Hotel settings updated")
    return {"ok": True}


@router.get("/audit")
def audit_log(request: Request, q: str = "", page: int = 1, size: int = 50):
    require_admin(request)
    w, p = "1=1", []
    if q:
        w = "(username LIKE ? OR action LIKE ? OR entity LIKE ? OR detail LIKE ?)"
        p = [f"%{q}%"] * 4
    return {"items": rows(f"SELECT * FROM audit_log WHERE {w} ORDER BY id DESC LIMIT ? OFFSET ?", p + [size, (page - 1) * size]),
            "total": scalar(f"SELECT COUNT(*) FROM audit_log WHERE {w}", p), "page": page, "size": size}


# ------------------------------------------------------------------ live events
@router.get("/changes")
def changes(request: Request, after: int | None = None):
    """Screens call this every few seconds to pick up changes made elsewhere."""
    user = current_user(request, touch=False)
    return events.since(user, after)
