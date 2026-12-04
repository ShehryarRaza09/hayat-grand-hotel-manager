"""Data sections described as plain dictionaries.

Each entry here automatically gets: a searchable, paged list screen, an Add/Edit form,
delete, CSV export, role checks and live sync. To add a new kind of data later,
create the table in db.py and add an entry below — that is all.

Field keys:  name, label, type (text|number|money|date|select|ref|textarea|email|phone|secret),
             required, options (for select), ref (resource name, for ref), list (show in table),
             default, admin_only (hidden from managers)
"""
import sqlite3

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import PlainTextResponse

from db import connect, row, rows, tx
from events import broadcast
from security import audit, client_ip, decrypt, encrypt, mask, require

STATUS = ["active", "inactive"]
ROOM_STATUS = ["available", "occupied", "reserved", "dirty", "unprepared", "prepared", "checkout", "closing"]

RESOURCES = {
    # ---------------- Room & Services
    "room_types": {
        "title": "Room Types", "module": "rooms", "table": "room_types", "label": "name", "order": "name",
        "fields": [
            {"name": "name", "label": "Name", "type": "text", "required": True},
            {"name": "base_rate", "label": "Base rate / night", "type": "money"},
            {"name": "capacity", "label": "Capacity", "type": "number", "default": 2},
            {"name": "description", "label": "Description", "type": "textarea", "list": False},
        ]},
    "rooms": {
        "title": "Rooms", "module": "rooms", "table": "rooms", "label": "number", "order": "number",
        "fields": [
            {"name": "number", "label": "Room no.", "type": "text", "required": True},
            {"name": "room_type_id", "label": "Room type", "type": "ref", "ref": "room_types"},
            {"name": "floor", "label": "Floor", "type": "text"},
            {"name": "rate", "label": "Rate / night", "type": "money"},
            {"name": "status", "label": "Status", "type": "select", "options": ROOM_STATUS, "default": "available"},
            {"name": "notes", "label": "Notes", "type": "textarea", "list": False},
        ]},
    "services": {
        "title": "Other Services", "module": "rooms", "table": "services", "label": "name", "order": "name",
        "fields": [
            {"name": "name", "label": "Service", "type": "text", "required": True},
            {"name": "price", "label": "Price", "type": "money"},
            {"name": "description", "label": "Description", "type": "textarea"},
            {"name": "status", "label": "Status", "type": "select", "options": STATUS, "default": "active"},
        ]},
    # ---------------- CRM
    "customers": {
        "title": "Customer List", "module": "crm", "table": "customers", "label": "name", "order": "id DESC",
        "search": ["name", "phone", "email", "address", "cnic_last4"],
        "fields": [
            {"name": "name", "label": "Name", "type": "text", "required": True},
            {"name": "phone", "label": "Contact no.", "type": "phone"},
            {"name": "email", "label": "Email", "type": "email"},
            {"name": "address", "label": "Address / City", "type": "text"},
            {"name": "cnic", "label": "NID / CNIC", "type": "secret"},
            {"name": "nationality", "label": "Nationality", "type": "text", "default": "Pakistani"},
            {"name": "notes", "label": "Notes", "type": "textarea", "list": False},
            {"name": "created_at", "label": "Added", "type": "date", "readonly": True},
        ]},
    "feedback": {
        "title": "Guest Feedback", "module": "crm", "table": "feedback", "order": "id DESC",
        "fields": [
            {"name": "customer_id", "label": "Guest", "type": "ref", "ref": "customers"},
            {"name": "rating", "label": "Rating (1-5)", "type": "select", "options": ["5", "4", "3", "2", "1"]},
            {"name": "comment", "label": "Comment", "type": "textarea"},
            {"name": "created_at", "label": "Date", "type": "date", "readonly": True},
        ]},
    # ---------------- Restaurant
    "menu_categories": {
        "title": "Menu Category", "module": "restaurant", "table": "menu_categories", "label": "name", "order": "name",
        "fields": [{"name": "name", "label": "Category", "type": "text", "required": True}]},
    "menu_subcategories": {
        "title": "Menu Subcategory", "module": "restaurant", "table": "menu_subcategories", "label": "name", "order": "name",
        "fields": [
            {"name": "name", "label": "Subcategory", "type": "text", "required": True},
            {"name": "category_id", "label": "Category", "type": "ref", "ref": "menu_categories"},
        ]},
    "units": {
        "title": "Unit Title Setup", "module": "restaurant", "table": "units", "label": "name", "order": "name",
        "fields": [{"name": "name", "label": "Unit", "type": "text", "required": True}]},
    "menu_items": {
        "title": "Menu List", "module": "restaurant", "table": "menu_items", "label": "name", "order": "name",
        "search": ["name", "barcode"],
        "fields": [
            {"name": "name", "label": "Name", "type": "text", "required": True},
            {"name": "barcode", "label": "Barcode", "type": "text"},
            {"name": "type", "label": "Type", "type": "select", "options": ["Finished Goods", "Raw Material"], "default": "Finished Goods"},
            {"name": "category_id", "label": "Category", "type": "ref", "ref": "menu_categories"},
            {"name": "subcategory_id", "label": "Subcategory", "type": "ref", "ref": "menu_subcategories", "list": False},
            {"name": "unit_id", "label": "Unit", "type": "ref", "ref": "units", "list": False},
            {"name": "price", "label": "Sale price", "type": "money"},
            {"name": "cost", "label": "Cost", "type": "money", "admin_only": True},
            {"name": "stock", "label": "Stock", "type": "number"},
            {"name": "reorder_level", "label": "Reorder level", "type": "number", "list": False},
            {"name": "status", "label": "Status", "type": "select", "options": STATUS, "default": "active"},
        ]},
    # ---------------- Purchase
    "suppliers": {
        "title": "Supplier Information", "module": "purchase", "table": "suppliers", "label": "name", "order": "name",
        "fields": [
            {"name": "name", "label": "Supplier", "type": "text", "required": True},
            {"name": "contact_person", "label": "Contact person", "type": "text"},
            {"name": "phone", "label": "Phone", "type": "phone"},
            {"name": "email", "label": "Email", "type": "email"},
            {"name": "address", "label": "Address", "type": "text"},
            {"name": "status", "label": "Status", "type": "select", "options": STATUS, "default": "active"},
        ]},
    "items": {
        "title": "Item List", "module": "purchase", "table": "items", "label": "name", "order": "name",
        "search": ["name", "code", "category"],
        "fields": [
            {"name": "name", "label": "Item", "type": "text", "required": True},
            {"name": "code", "label": "Code", "type": "text"},
            {"name": "category", "label": "Category", "type": "text"},
            {"name": "unit_id", "label": "Unit", "type": "ref", "ref": "units"},
            {"name": "cost", "label": "Last cost", "type": "money"},
            {"name": "stock", "label": "In stock", "type": "number"},
            {"name": "reorder_level", "label": "Reorder level", "type": "number"},
        ]},
    # ---------------- Accounts & Banking
    "chart_accounts": {
        "title": "Chart of Accounts", "module": "accounts", "table": "chart_accounts", "label": "name", "order": "code",
        "fields": [
            {"name": "code", "label": "Code", "type": "text", "required": True},
            {"name": "name", "label": "Account", "type": "text", "required": True},
            {"name": "type", "label": "Type", "type": "select", "options": ["income", "expense", "asset", "liability", "equity"]},
            {"name": "description", "label": "Description", "type": "textarea"},
        ]},
    "bank_accounts": {
        "title": "Bank Accounts", "module": "banking", "table": "bank_accounts", "label": "bank_name", "order": "bank_name",
        "fields": [
            {"name": "bank_name", "label": "Bank", "type": "text", "required": True},
            {"name": "account_title", "label": "Account title", "type": "text"},
            {"name": "account_no", "label": "Account no.", "type": "text"},
            {"name": "branch", "label": "Branch", "type": "text"},
            {"name": "opening_balance", "label": "Opening balance", "type": "money"},
            {"name": "status", "label": "Status", "type": "select", "options": STATUS, "default": "active"},
        ]},
    # ---------------- Assets
    "asset_types": {
        "title": "Asset Type", "module": "assets", "table": "asset_types", "label": "name", "order": "name",
        "fields": [{"name": "name", "label": "Asset type", "type": "text", "required": True}]},
    "assets": {
        "title": "Asset Information", "module": "assets", "table": "assets", "label": "name", "order": "name",
        "computed": {"total_cost": "quantity * unit_cost"},
        "fields": [
            {"name": "name", "label": "Name", "type": "text", "required": True},
            {"name": "type_id", "label": "Type", "type": "ref", "ref": "asset_types"},
            {"name": "source", "label": "Source", "type": "text"},
            {"name": "quantity", "label": "Quantity", "type": "number", "default": 1},
            {"name": "unit_cost", "label": "Unit cost", "type": "money"},
            {"name": "total_cost", "label": "Total cost", "type": "money", "readonly": True},
            {"name": "purchase_date", "label": "Purchase date", "type": "date"},
            {"name": "maturity", "label": "Maturity", "type": "text"},
            {"name": "status", "label": "Status", "type": "select", "options": STATUS, "default": "active"},
        ]},
    # ---------------- SMS
    "sms_templates": {
        "title": "SMS Templates", "module": "sms", "table": "sms_templates", "label": "name", "order": "name",
        "fields": [
            {"name": "name", "label": "Template", "type": "text", "required": True},
            {"name": "body", "label": "Message ({name}, {room}, {checkin}, {checkout}, {due})", "type": "textarea", "required": True},
        ]},
}

router = APIRouter(prefix="/api")


def _res(name):
    r = RESOURCES.get(name)
    if not r:
        raise HTTPException(404, "Unknown section")
    return r


def _visible_fields(res, user):
    return [f for f in res["fields"] if not (f.get("admin_only") and user["role"] != "admin")]


def public_meta(user):
    out = {}
    for name, r in RESOURCES.items():
        if user["perms"].get(r["module"], {}).get("view"):
            out[name] = {"title": r["title"], "module": r["module"], "label": r.get("label", "id"),
                         "fields": _visible_fields(r, user),
                         "can_edit": user["perms"][r["module"]]["edit"]}
    return out


def _select_sql(res):
    t = res["table"]
    cols = [f"{t}.*"]
    for f in res["fields"]:
        if f["type"] == "ref":
            ref = RESOURCES[f["ref"]]
            cols.append(f"(SELECT {ref.get('label', 'id')} FROM {ref['table']} x WHERE x.id = {t}.{f['name']}) AS {f['name']}__label")
    for k, expr in res.get("computed", {}).items():
        cols.append(f"({expr}) AS {k}")
    return f"SELECT {', '.join(cols)} FROM {t}"


def _shape(res, rec, user):
    rec = dict(rec)
    if res["table"] == "customers":
        enc = rec.pop("cnic_enc", None)
        rec["cnic"] = decrypt(enc) if user["role"] == "admin" else mask(rec.get("cnic_last4"))
    for f in res["fields"]:
        if f.get("admin_only") and user["role"] != "admin":
            rec.pop(f["name"], None)
    return rec


@router.get("/r/{name}")
def list_records(name: str, request: Request, q: str = "", page: int = 1, size: int = 25, sort: str = "", export: int = 0):
    res = _res(name)
    user = require(request, res["module"])
    t = res["table"]
    where, params = [], []
    search = res.get("search") or [f["name"] for f in res["fields"] if f["type"] in ("text", "phone", "email")]
    if q:
        where.append("(" + " OR ".join(f"{t}.{c} LIKE ?" for c in search) + ")")
        params += [f"%{q}%"] * len(search)
    for f in res["fields"]:  # exact filters ?status=active&room_type_id=2
        v = request.query_params.get(f["name"])
        if v not in (None, "") and f["type"] in ("select", "ref"):
            where.append(f"{t}.{f['name']} = ?")
            params.append(v)
    sql = _select_sql(res) + (" WHERE " + " AND ".join(where) if where else "")
    total = connect().execute(f"SELECT COUNT(*) FROM {t}" + (" WHERE " + " AND ".join(where) if where else ""), params).fetchone()[0]
    names = {f["name"] for f in res["fields"]} | {"id"}
    order = res.get("order", "id")
    if sort.lstrip("-") in names:
        order = f"{sort.lstrip('-')} {'DESC' if sort.startswith('-') else 'ASC'}"
    sql += f" ORDER BY {order}"
    if export:
        data = [_shape(res, r, user) for r in rows(sql, params)]
        return _csv(res, data, user)
    size = max(1, min(size, 500))
    sql += " LIMIT ? OFFSET ?"
    data = [_shape(res, r, user) for r in rows(sql, params + [size, (max(page, 1) - 1) * size])]
    return {"items": data, "total": total, "page": page, "size": size}


def _csv(res, data, user):
    import csv, io
    buf = io.StringIO()
    fields = _visible_fields(res, user)
    w = csv.writer(buf)
    w.writerow([f["label"] for f in fields])
    for r in data:
        w.writerow([r.get(f["name"] + "__label", r.get(f["name"], "")) for f in fields])
    return PlainTextResponse(buf.getvalue(), media_type="text/csv",
                             headers={"Content-Disposition": f'attachment; filename="{res["table"]}.csv"'})


@router.get("/r/{name}/options")
def options(name: str, request: Request):
    res = _res(name)
    require(request, res["module"])
    lab = res.get("label", "id")
    return rows(f"SELECT id, {lab} AS label FROM {res['table']} ORDER BY {lab}")


@router.get("/r/{name}/{rid}")
def get_record(name: str, rid: int, request: Request):
    res = _res(name)
    user = require(request, res["module"])
    rec = row(_select_sql(res) + f" WHERE {res['table']}.id=?", (rid,))
    if not rec:
        raise HTTPException(404, "Not found")
    return _shape(res, rec, user)


def _clean(res, body: dict, user):
    data = {}
    for f in res["fields"]:
        n = f["name"]
        if f.get("readonly") or n not in body:
            continue
        if f.get("admin_only") and user["role"] != "admin":
            continue
        v = body[n]
        if isinstance(v, str):
            v = v.strip()
        if v in ("", None):
            v = None
        elif f["type"] in ("number", "money"):
            try:
                v = float(v)
            except ValueError:
                raise HTTPException(400, f"{f['label']} must be a number")
        elif f["type"] == "ref":
            v = int(v)
        elif f["type"] == "select" and str(v) not in f["options"]:
            raise HTTPException(400, f"Invalid {f['label']}")
        if f.get("required") and v is None:
            raise HTTPException(400, f"{f['label']} is required")
        if f["type"] == "secret":
            digits = "".join(ch for ch in (v or "") if ch.isdigit())
            data["cnic_enc"] = encrypt(v)
            data["cnic_last4"] = digits[-4:] if digits else None
            continue
        data[n] = v
    return data


@router.post("/r/{name}")
async def create(name: str, request: Request):
    res = _res(name)
    user = require(request, res["module"], edit=True)
    body = await request.json()
    for f in res["fields"]:
        if f.get("required") and not str(body.get(f["name"], "") or "").strip():
            raise HTTPException(400, f"{f['label']} is required")
    data = _clean(res, body, user)
    try:
        with tx() as c:
            cur = c.execute(f"INSERT INTO {res['table']} ({', '.join(data)}) VALUES ({', '.join('?' * len(data))})",
                            list(data.values()))
    except sqlite3.IntegrityError as e:
        raise HTTPException(409, _integrity_msg(e))
    audit(user, "create", name, cur.lastrowid, str(body.get(res.get("label", "id"), "")), client_ip(request))
    broadcast(res["module"], name, "created", user, str(body.get(res.get("label", "id"), "")))
    return {"id": cur.lastrowid}


@router.put("/r/{name}/{rid}")
async def update(name: str, rid: int, request: Request):
    res = _res(name)
    user = require(request, res["module"], edit=True)
    body = await request.json()
    data = _clean(res, body, user)
    if not data:
        return {"ok": True}
    try:
        with tx() as c:
            c.execute(f"UPDATE {res['table']} SET {', '.join(k + '=?' for k in data)} WHERE id=?", list(data.values()) + [rid])
    except sqlite3.IntegrityError as e:
        raise HTTPException(409, _integrity_msg(e))
    audit(user, "update", name, rid, "", client_ip(request))
    broadcast(res["module"], name, "updated", user, str(body.get(res.get("label", "id"), "")))
    return {"ok": True}


@router.delete("/r/{name}/{rid}")
def delete(name: str, rid: int, request: Request):
    res = _res(name)
    user = require(request, res["module"], edit=True)
    try:
        with tx() as c:
            c.execute(f"DELETE FROM {res['table']} WHERE id=?", (rid,))
    except sqlite3.IntegrityError:
        raise HTTPException(409, "This record is in use elsewhere and cannot be deleted. Mark it inactive instead.")
    audit(user, "delete", name, rid, "", client_ip(request))
    broadcast(res["module"], name, "deleted", user)
    return {"ok": True}


def _integrity_msg(e):
    s = str(e)
    if "UNIQUE" in s:
        return "A record with this value already exists."
    return "This change conflicts with other records."
