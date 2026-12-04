"""Hotel workflows: front desk, bookings, restaurant POS, purchase, accounts, banking,
reports, dashboard and SMS."""
import datetime as dt
import json
import os
import urllib.parse
import urllib.request

from fastapi import APIRouter, HTTPException, Request

from db import connect, next_number, row, rows, scalar, setting, tx
from events import broadcast
from security import audit, client_ip, decrypt, encrypt, mask, require, ts

router = APIRouter(prefix="/api")

ACTIVE = ("reserved", "checked_in")
TRANSFER_CODE = "1100"


def today():
    return dt.date.today().isoformat()


def month_range(frm: str | None, to: str | None):
    d = dt.date.today()
    return frm or d.replace(day=1).isoformat(), to or d.isoformat()


def nights(a: str, b: str) -> int:
    return max(1, (dt.date.fromisoformat(b[:10]) - dt.date.fromisoformat(a[:10])).days)


def acct(code: str) -> int | None:
    return scalar("SELECT id FROM chart_accounts WHERE code=?", (code,))


def post_tx(c, direction, code, amount, method, party, desc, ref_type, ref_id, user, bank_account_id=None, date=None, account_id=None):
    vno = ("RV" if direction == "receive" else "PV") + next_number("", "transactions", "voucher_no")
    c.execute("""INSERT INTO transactions (voucher_no, date, direction, account_id, method, bank_account_id, party,
                 amount, description, ref_type, ref_id, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
              (vno, date or today(), direction, account_id or acct(code), method, bank_account_id, party, round(amount, 2),
               desc, ref_type, ref_id, user["id"]))
    return vno


# =================================================================== bookings
def booking_totals(bid: int) -> dict:
    t = {"room_rent": 0.0, "service": 0.0, "restaurant": 0.0, "discount": 0.0, "tax": 0.0}
    for it in rows("SELECT * FROM booking_items WHERE booking_id=?", (bid,)):
        gross = it["qty"] * it["price"]
        disc = gross * (it["discount_pct"] or 0) / 100
        tax = (gross - disc) * (it["tax_pct"] or 0) / 100
        key = {"room": "room_rent", "service": "service", "restaurant": "restaurant"}[it["kind"]]
        t[key] += gross - disc
        t["discount"] += disc
        t["tax"] += tax
    t["total"] = t["room_rent"] + t["service"] + t["restaurant"] + t["tax"]
    t["paid"] = scalar("SELECT COALESCE(SUM(amount),0) FROM payments WHERE booking_id=?", (bid,))
    t["due"] = t["total"] - t["paid"]
    return {k: round(v, 2) for k, v in t.items()}


def booking_summary_sql():
    return """SELECT b.*, c.name AS customer_name, c.phone AS customer_phone, c.address AS customer_address,
              (SELECT GROUP_CONCAT(r.number, ', ') FROM booking_items i JOIN rooms r ON r.id=i.room_id
                 WHERE i.booking_id=b.id AND i.kind='room') AS rooms
              FROM bookings b LEFT JOIN customers c ON c.id=b.customer_id"""


def room_busy(room_id, start, end, exclude_booking=None):
    return row("""SELECT b.order_no FROM booking_items i JOIN bookings b ON b.id=i.booking_id
                  WHERE i.kind='room' AND i.room_id=? AND b.status IN ('reserved','checked_in')
                  AND i.start_date < ? AND i.end_date > ? AND b.id IS NOT ?""",
               (room_id, end, start, exclude_booking))


def _upsert_customer(c, cust: dict) -> int:
    if cust.get("id"):
        cid = int(cust["id"])
        upd = {k: cust[k] for k in ("name", "phone", "email", "address", "nationality") if cust.get(k)}
        if cust.get("cnic") and "•" not in cust["cnic"]:
            upd["cnic_enc"] = encrypt(cust["cnic"])
            upd["cnic_last4"] = "".join(ch for ch in cust["cnic"] if ch.isdigit())[-4:]
        if upd:
            c.execute(f"UPDATE customers SET {', '.join(k + '=?' for k in upd)} WHERE id=?", list(upd.values()) + [cid])
        return cid
    if not (cust.get("name") or "").strip():
        raise HTTPException(400, "Guest name is required")
    digits = "".join(ch for ch in (cust.get("cnic") or "") if ch.isdigit())
    cur = c.execute("INSERT INTO customers (name, phone, email, address, cnic_enc, cnic_last4, nationality) VALUES (?,?,?,?,?,?,?)",
                    (cust["name"].strip(), cust.get("phone"), cust.get("email"), cust.get("address"),
                     encrypt(cust.get("cnic")), digits[-4:] or None, cust.get("nationality")))
    return cur.lastrowid


@router.get("/bookings")
def list_bookings(request: Request, status: str = "", q: str = "", frm: str = "", to: str = "", page: int = 1,
                  size: int = 25, by: str = "check_in"):
    require(request, "bookings")
    where, p = [], []
    if status:
        where.append("b.status IN (%s)" % ",".join("?" * len(status.split(","))))
        p += status.split(",")
    if q:
        where.append("(b.order_no LIKE ? OR c.name LIKE ? OR c.phone LIKE ?)")
        p += [f"%{q}%"] * 3
    col = {"check_in": "b.check_in", "check_out": "COALESCE(b.actual_check_out, b.check_out)", "created": "b.created_at"}.get(by, "b.check_in")
    if frm:
        where.append(f"substr({col},1,10) >= ?"); p.append(frm)
    if to:
        where.append(f"substr({col},1,10) <= ?"); p.append(to)
    w = (" WHERE " + " AND ".join(where)) if where else ""
    total = scalar(f"SELECT COUNT(*) FROM bookings b LEFT JOIN customers c ON c.id=b.customer_id{w}", p)
    size = max(1, min(size, 2000))
    items = rows(booking_summary_sql() + w + " ORDER BY b.id DESC LIMIT ? OFFSET ?", p + [size, (page - 1) * size])
    sums = {"room_rent": 0, "service": 0, "restaurant": 0, "total": 0, "paid": 0, "due": 0, "tax": 0}
    for b in items:
        b["totals"] = booking_totals(b["id"])
        for k in sums:
            sums[k] += b["totals"][k]
    return {"items": items, "total": total, "page": page, "size": size, "sums": {k: round(v, 2) for k, v in sums.items()}}


@router.get("/bookings/{bid}")
def get_booking(bid: int, request: Request):
    user = require(request, "bookings")
    b = row(booking_summary_sql() + " WHERE b.id=?", (bid,))
    if not b:
        raise HTTPException(404, "Booking not found")
    cust = row("SELECT * FROM customers WHERE id=?", (b["customer_id"],)) or {}
    enc = cust.pop("cnic_enc", None)
    cust["cnic"] = decrypt(enc) if user["role"] == "admin" else mask(cust.get("cnic_last4"))
    b["customer"] = cust
    b["items"] = rows("""SELECT i.*, r.number AS room_number FROM booking_items i LEFT JOIN rooms r ON r.id=i.room_id
                         WHERE booking_id=? ORDER BY i.id""", (bid,))
    for it in b["items"]:
        gross = it["qty"] * it["price"]
        disc = gross * it["discount_pct"] / 100
        it["total"] = round(gross - disc + (gross - disc) * it["tax_pct"] / 100, 2)
    b["payments"] = rows("SELECT p.*, u.full_name AS received_by_name FROM payments p LEFT JOIN users u ON u.id=p.received_by WHERE booking_id=? ORDER BY p.id", (bid,))
    b["totals"] = booking_totals(bid)
    return b


@router.post("/bookings")
async def create_booking(request: Request):
    user = require(request, "bookings", edit=True)
    body = await request.json()
    ci, co = body.get("check_in"), body.get("check_out")
    if not ci or not co or co[:10] <= ci[:10]:
        raise HTTPException(400, "Check-out must be after check-in")
    room_list = body.get("rooms") or []
    if not room_list:
        raise HTTPException(400, "Select at least one room")
    status = "checked_in" if body.get("status") == "checked_in" else "reserved"
    disc, tax = float(body.get("discount_pct") or 0), float(body.get("tax_pct") or setting("default_tax", "0"))
    n = nights(ci, co)
    with tx() as c:
        for r in room_list:
            busy = room_busy(int(r["room_id"]), ci[:10], co[:10])
            if busy:
                num = scalar("SELECT number FROM rooms WHERE id=?", (r["room_id"],))
                raise HTTPException(409, f"Room {num} is already booked on these dates ({busy['order_no']})")
        cid = _upsert_customer(c, body.get("customer") or {})
        order_no = next_number("", "bookings", "order_no")
        cur = c.execute("""INSERT INTO bookings (order_no, customer_id, status, check_in, check_out, actual_check_in, adults,
                           source, notes, created_by) VALUES (?,?,?,?,?,?,?,?,?,?)""",
                        (order_no, cid, status, ci[:10], co[:10], ts() if status == "checked_in" else None,
                         int(body.get("adults") or 1), body.get("source") or "Walk-in", body.get("notes"), user["id"]))
        bid = cur.lastrowid
        for r in room_list:
            room = row("SELECT r.*, t.name AS type_name FROM rooms r LEFT JOIN room_types t ON t.id=r.room_type_id WHERE r.id=?", (r["room_id"],))
            rate = float(r.get("rate") or room["rate"])
            c.execute("""INSERT INTO booking_items (booking_id, kind, room_id, title, qty, price, discount_pct, tax_pct, start_date, end_date)
                         VALUES (?,?,?,?,?,?,?,?,?,?)""",
                      (bid, "room", room["id"], f"Room {room['number']} ({room['type_name'] or 'Room'})", n, rate, disc, tax, ci[:10], co[:10]))
            if status == "checked_in":
                c.execute("UPDATE rooms SET status='occupied' WHERE id=?", (room["id"],))
        adv = float(body.get("advance") or 0)
        if adv > 0:
            _add_payment(c, bid, order_no, adv, body.get("method") or "cash", body.get("reference"), user)
    audit(user, "create", "booking", order_no, f"{len(room_list)} room(s) {ci}→{co}", client_ip(request))
    broadcast("bookings", "bookings", "created", user, f"Booking {order_no}")
    broadcast("frontdesk", "rooms", "updated", user)
    return {"id": bid, "order_no": order_no}


def _add_payment(c, bid, order_no, amount, method, reference, user):
    if method not in ("cash", "card", "bank", "cheque"):
        method = "cash"
    c.execute("INSERT INTO payments (booking_id, amount, method, reference, received_by) VALUES (?,?,?,?,?)",
              (bid, amount, method, reference, user["id"]))
    guest = scalar("SELECT c.name FROM bookings b LEFT JOIN customers c ON c.id=b.customer_id WHERE b.id=?", (bid,))
    bank = scalar("SELECT id FROM bank_accounts WHERE status='active' ORDER BY id LIMIT 1") if method in ("bank", "card", "cheque") else None
    post_tx(c, "receive", "4001", amount, method, guest, f"Booking {order_no} payment", "booking", bid, user, bank)


def _booking_or_404(bid):
    b = row("SELECT * FROM bookings WHERE id=?", (bid,))
    if not b:
        raise HTTPException(404, "Booking not found")
    return b


def _room_ids(bid):
    return [r["room_id"] for r in rows("SELECT room_id FROM booking_items WHERE booking_id=? AND kind='room'", (bid,))]


def _changed(user, b, what):
    broadcast("bookings", "bookings", "updated", user, f"{what} · {b['order_no']}")
    broadcast("frontdesk", "rooms", "updated", user)


@router.post("/bookings/{bid}/checkin")
def checkin(bid: int, request: Request):
    user = require(request, "frontdesk", edit=True)
    b = _booking_or_404(bid)
    if b["status"] != "reserved":
        raise HTTPException(400, "Only reserved bookings can be checked in")
    with tx() as c:
        c.execute("UPDATE bookings SET status='checked_in', actual_check_in=?, updated_at=? WHERE id=?", (ts(), ts(), bid))
        for rid in _room_ids(bid):
            c.execute("UPDATE rooms SET status='occupied' WHERE id=?", (rid,))
    audit(user, "checkin", "booking", b["order_no"], "", client_ip(request))
    _changed(user, b, "Checked in")
    return {"ok": True}


@router.post("/bookings/{bid}/checkout")
async def checkout(bid: int, request: Request):
    user = require(request, "frontdesk", edit=True)
    body = await request.json()
    b = _booking_or_404(bid)
    if b["status"] != "checked_in":
        raise HTTPException(400, "Only checked-in guests can be checked out")
    due = booking_totals(bid)["due"]
    if due > 0.5 and not body.get("force"):
        raise HTTPException(400, f"Balance of {due:,.0f} is still due. Collect payment first.")
    with tx() as c:
        c.execute("UPDATE bookings SET status='checked_out', actual_check_out=?, updated_at=? WHERE id=?", (ts(), ts(), bid))
        for rid in _room_ids(bid):
            c.execute("UPDATE rooms SET status='dirty' WHERE id=?", (rid,))
    audit(user, "checkout", "booking", b["order_no"], f"due={due}", client_ip(request))
    _changed(user, b, "Checked out")
    return {"ok": True}


@router.post("/bookings/{bid}/cancel")
def cancel(bid: int, request: Request):
    user = require(request, "bookings", edit=True)
    b = _booking_or_404(bid)
    if b["status"] != "reserved":
        raise HTTPException(400, "Only reservations that are not checked in can be cancelled")
    with tx() as c:
        c.execute("UPDATE bookings SET status='cancelled', updated_at=? WHERE id=?", (ts(), bid))
    audit(user, "cancel", "booking", b["order_no"], "", client_ip(request))
    _changed(user, b, "Cancelled")
    return {"ok": True}


@router.post("/bookings/{bid}/items")
async def add_item(bid: int, request: Request):
    user = require(request, "frontdesk", edit=True)
    body = await request.json()
    b = _booking_or_404(bid)
    if b["status"] not in ACTIVE:
        raise HTTPException(400, "Booking is closed")
    title = (body.get("title") or "").strip()
    if body.get("service_id"):
        s = row("SELECT * FROM services WHERE id=?", (body["service_id"],))
        title = title or s["name"]
        price = float(body.get("price") or s["price"])
    else:
        price = float(body.get("price") or 0)
    if not title or price <= 0:
        raise HTTPException(400, "Enter a service and a price")
    with tx() as c:
        c.execute("INSERT INTO booking_items (booking_id, kind, ref_id, title, qty, price, tax_pct) VALUES (?,?,?,?,?,?,?)",
                  (bid, "service", body.get("service_id"), title, float(body.get("qty") or 1), price, float(body.get("tax_pct") or 0)))
    _changed(user, b, f"Added {title}")
    return {"ok": True}


@router.delete("/bookings/{bid}/items/{iid}")
def delete_item(bid: int, iid: int, request: Request):
    user = require(request, "frontdesk", edit=True)
    b = _booking_or_404(bid)
    it = row("SELECT * FROM booking_items WHERE id=? AND booking_id=?", (iid, bid))
    if not it or it["kind"] == "room":
        raise HTTPException(400, "Room charges cannot be removed — use Room Change or Cancel")
    if user["role"] != "admin" and it["kind"] == "restaurant":
        raise HTTPException(403, "Only the admin can remove restaurant charges")
    with tx() as c:
        c.execute("DELETE FROM booking_items WHERE id=?", (iid,))
    audit(user, "remove_charge", "booking", b["order_no"], it["title"], client_ip(request))
    _changed(user, b, "Charge removed")
    return {"ok": True}


@router.post("/bookings/{bid}/payments")
async def pay(bid: int, request: Request):
    user = require(request, "frontdesk", edit=True)
    body = await request.json()
    b = _booking_or_404(bid)
    amount = float(body.get("amount") or 0)
    if amount <= 0:
        raise HTTPException(400, "Enter an amount")
    with tx() as c:
        _add_payment(c, bid, b["order_no"], amount, body.get("method") or "cash", body.get("reference"), user)
    audit(user, "payment", "booking", b["order_no"], str(amount), client_ip(request))
    _changed(user, b, f"Payment {amount:,.0f}")
    broadcast("accounts", "transactions", "created", user)
    return {"ok": True}


@router.post("/bookings/{bid}/room-change")
async def room_change(bid: int, request: Request):
    user = require(request, "frontdesk", edit=True)
    body = await request.json()
    b = _booking_or_404(bid)
    old, new = int(body["old_room_id"]), int(body["new_room_id"])
    it = row("SELECT * FROM booking_items WHERE booking_id=? AND room_id=? AND kind='room'", (bid, old))
    if not it:
        raise HTTPException(400, "That room is not part of this booking")
    if room_busy(new, it["start_date"], it["end_date"], bid):
        raise HTTPException(409, "The new room is not free on these dates")
    room = row("SELECT r.*, t.name AS type_name FROM rooms r LEFT JOIN room_types t ON t.id=r.room_type_id WHERE r.id=?", (new,))
    with tx() as c:
        c.execute("UPDATE booking_items SET room_id=?, title=?, price=? WHERE id=?",
                  (new, f"Room {room['number']} ({room['type_name'] or 'Room'})", float(body.get("rate") or it["price"]), it["id"]))
        if b["status"] == "checked_in":
            c.execute("UPDATE rooms SET status='dirty' WHERE id=?", (old,))
            c.execute("UPDATE rooms SET status='occupied' WHERE id=?", (new,))
    audit(user, "room_change", "booking", b["order_no"], f"{old}->{new}", client_ip(request))
    _changed(user, b, f"Room changed to {room['number']}")
    return {"ok": True}


@router.post("/bookings/{bid}/extend")
async def extend(bid: int, request: Request):
    user = require(request, "frontdesk", edit=True)
    body = await request.json()
    b = _booking_or_404(bid)
    new_out = body.get("check_out", "")[:10]
    if not new_out or new_out <= b["check_in"]:
        raise HTTPException(400, "Invalid check-out date")
    for it in rows("SELECT * FROM booking_items WHERE booking_id=? AND kind='room'", (bid,)):
        if room_busy(it["room_id"], it["start_date"], new_out, bid):
            raise HTTPException(409, "A room is booked by someone else in the extended dates")
    with tx() as c:
        c.execute("UPDATE bookings SET check_out=?, updated_at=? WHERE id=?", (new_out, ts(), bid))
        c.execute("UPDATE booking_items SET end_date=?, qty=? WHERE booking_id=? AND kind='room'", (new_out, nights(b["check_in"], new_out), bid))
    _changed(user, b, "Stay dates changed")
    return {"ok": True}


# =================================================================== front desk & availability
@router.get("/frontdesk")
def frontdesk(request: Request, date: str = ""):
    require(request, "frontdesk")
    d = date or today()
    rooms_ = rows("""SELECT r.*, t.name AS type_name FROM rooms r LEFT JOIN room_types t ON t.id=r.room_type_id
                     ORDER BY CAST(r.number AS INTEGER), r.number""")
    for r in rooms_:
        bk = row("""SELECT b.id, b.order_no, b.status, b.check_in, b.check_out, c.name AS guest, c.phone FROM booking_items i
                    JOIN bookings b ON b.id=i.booking_id LEFT JOIN customers c ON c.id=b.customer_id
                    WHERE i.kind='room' AND i.room_id=? AND b.status IN ('reserved','checked_in')
                    AND i.start_date <= ? AND i.end_date > ? ORDER BY b.status='checked_in' DESC LIMIT 1""", (r["id"], d, d))
        due_out = row("""SELECT b.id FROM booking_items i JOIN bookings b ON b.id=i.booking_id
                         WHERE i.kind='room' AND i.room_id=? AND b.status='checked_in' AND i.end_date <= ?""", (r["id"], d))
        r["booking"] = bk
        st = r["status"]
        if due_out:
            st = "checkout"
        elif bk and bk["status"] == "checked_in":
            st = "occupied"
        elif bk and bk["status"] == "reserved":
            st = "reserved"
        elif st in ("occupied", "reserved"):
            st = "available"
        r["live_status"] = st
    counts = {}
    for r in rooms_:
        counts[r["live_status"]] = counts.get(r["live_status"], 0) + 1
    running = rows(booking_summary_sql() + " WHERE b.status IN ('checked_in','reserved') ORDER BY b.status='checked_in' DESC, b.check_in")
    return {"date": d, "rooms": rooms_, "counts": counts, "running": running}


@router.put("/rooms/{rid}/status")
async def set_room_status(rid: int, request: Request):
    user = require(request, "frontdesk", edit=True)
    body = await request.json()
    st = body.get("status")
    if st not in ("available", "dirty", "unprepared", "prepared", "closing"):
        raise HTTPException(400, "Invalid housekeeping status")
    with tx() as c:
        c.execute("UPDATE rooms SET status=? WHERE id=?", (st, rid))
    num = scalar("SELECT number FROM rooms WHERE id=?", (rid,))
    broadcast("frontdesk", "rooms", "updated", user, f"Room {num} → {st}")
    return {"ok": True}


@router.get("/availability")
def availability(request: Request, frm: str = "", to: str = ""):
    require(request, "bookings")
    frm = frm or today()
    to = to or (dt.date.fromisoformat(frm) + dt.timedelta(days=1)).isoformat()
    out = []
    for r in rows("""SELECT r.*, t.name AS type_name, t.capacity FROM rooms r LEFT JOIN room_types t ON t.id=r.room_type_id
                     ORDER BY CAST(r.number AS INTEGER)"""):
        busy = room_busy(r["id"], frm, to)
        r["available"] = not busy and r["status"] != "closing"
        r["busy_with"] = busy["order_no"] if busy else None
        out.append(r)
    # 14-day grid
    days = [(dt.date.fromisoformat(frm) + dt.timedelta(days=i)).isoformat() for i in range(14)]
    grid = {}
    for r in out:
        grid[r["id"]] = [bool(room_busy(r["id"], d, (dt.date.fromisoformat(d) + dt.timedelta(days=1)).isoformat())) for d in days]
    return {"rooms": out, "days": days, "grid": grid, "from": frm, "to": to}


# =================================================================== restaurant POS
@router.post("/pos/sales")
async def pos_sale(request: Request):
    user = require(request, "restaurant", edit=True)
    body = await request.json()
    lines = body.get("items") or []
    if not lines:
        raise HTTPException(400, "Add at least one item")
    method = body.get("payment_method") or "cash"
    subtotal, out_lines = 0.0, []
    for ln in lines:
        m = row("SELECT * FROM menu_items WHERE id=?", (ln["menu_item_id"],))
        if not m:
            raise HTTPException(400, "Unknown menu item")
        q = float(ln.get("qty") or 1)
        out_lines.append((m, q))
        subtotal += q * m["price"]
    discount = float(body.get("discount") or 0)
    tax = round((subtotal - discount) * float(body.get("tax_pct") or 0) / 100, 2)
    total = round(subtotal - discount + tax, 2)
    booking_id = int(body["booking_id"]) if method == "room" and body.get("booking_id") else None
    if method == "room" and not booking_id:
        raise HTTPException(400, "Select the guest room to charge")
    with tx() as c:
        sale_no = next_number("RS", "sales", "sale_no")
        cur = c.execute("""INSERT INTO sales (sale_no, booking_id, customer_name, table_no, subtotal, discount, tax, total,
                           payment_method, status, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                        (sale_no, booking_id, body.get("customer_name"), body.get("table_no"), subtotal, discount, tax, total,
                         method, "charged_to_room" if booking_id else "paid", user["id"]))
        sid = cur.lastrowid
        for m, q in out_lines:
            c.execute("INSERT INTO sale_items (sale_id, menu_item_id, name, qty, price, total) VALUES (?,?,?,?,?,?)",
                      (sid, m["id"], m["name"], q, m["price"], q * m["price"]))
            c.execute("UPDATE menu_items SET stock = COALESCE(stock,0) - ? WHERE id=?", (q, m["id"]))
        if booking_id:
            c.execute("INSERT INTO booking_items (booking_id, kind, ref_id, title, qty, price) VALUES (?,?,?,?,?,?)",
                      (booking_id, "restaurant", sid, f"Restaurant {sale_no}", 1, total))
        else:
            post_tx(c, "receive", "4002", total, method if method in ("cash", "card", "bank") else "cash",
                    body.get("customer_name") or "Walk-in", f"Restaurant sale {sale_no}", "sale", sid, user)
    broadcast("restaurant", "sales", "created", user, f"Sale {sale_no} · {total:,.0f}")
    if booking_id:
        broadcast("bookings", "bookings", "updated", user)
    return {"id": sid, "sale_no": sale_no, "total": total}


@router.get("/pos/sales")
def sales_history(request: Request, frm: str = "", to: str = "", q: str = "", page: int = 1, size: int = 25):
    require(request, "restaurant")
    frm, to = month_range(frm, to)
    p = [frm, to]
    w = "WHERE substr(s.created_at,1,10) BETWEEN ? AND ?"
    if q:
        w += " AND (s.sale_no LIKE ? OR s.customer_name LIKE ?)"
        p += [f"%{q}%"] * 2
    total = scalar(f"SELECT COUNT(*) FROM sales s {w}", p)
    items = rows(f"""SELECT s.*, u.full_name AS cashier, b.order_no FROM sales s LEFT JOIN users u ON u.id=s.created_by
                    LEFT JOIN bookings b ON b.id=s.booking_id {w} ORDER BY s.id DESC LIMIT ? OFFSET ?""", p + [size, (page - 1) * size])
    sums = row(f"SELECT COUNT(*) n, COALESCE(SUM(total),0) total, COALESCE(SUM(discount),0) discount, COALESCE(SUM(tax),0) tax FROM sales s {w}", p)
    return {"items": items, "total": total, "page": page, "size": size, "sums": sums}


@router.get("/pos/sales/{sid}")
def sale_detail(sid: int, request: Request):
    require(request, "restaurant")
    s = row("SELECT s.*, u.full_name AS cashier FROM sales s LEFT JOIN users u ON u.id=s.created_by WHERE s.id=?", (sid,))
    if not s:
        raise HTTPException(404, "Not found")
    s["items"] = rows("SELECT * FROM sale_items WHERE sale_id=?", (sid,))
    return s


@router.get("/inventory")
def inventory(request: Request):
    user = require(request, "restaurant")
    menu = rows("""SELECT m.id, m.name, m.barcode, m.type, m.stock, m.reorder_level, m.price, c.name AS category, u.name AS unit
                   FROM menu_items m LEFT JOIN menu_categories c ON c.id=m.category_id LEFT JOIN units u ON u.id=m.unit_id ORDER BY m.name""")
    store = rows("""SELECT i.id, i.name, i.code AS barcode, i.category AS type, i.stock, i.reorder_level, i.cost AS price, u.name AS unit
                    FROM items i LEFT JOIN units u ON u.id=i.unit_id ORDER BY i.name""") if user["perms"]["purchase"]["view"] else []
    for x in menu + store:
        x["low"] = (x["stock"] or 0) <= (x["reorder_level"] or 0)
    return {"menu": menu, "store": store}


# =================================================================== purchase
@router.post("/purchases")
async def create_purchase(request: Request):
    user = require(request, "purchase", edit=True)
    body = await request.json()
    kind = "direct" if body.get("kind") == "direct" else "order"
    lines = [l for l in (body.get("items") or []) if l.get("item_id") and float(l.get("qty") or 0) > 0]
    if not lines:
        raise HTTPException(400, "Add at least one item with quantity")
    total = sum(float(l["qty"]) * float(l.get("price") or 0) for l in lines)
    with tx() as c:
        po_no = next_number("PO", "purchase_orders", "po_no")
        cur = c.execute("""INSERT INTO purchase_orders (po_no, supplier_id, kind, status, order_date, total, notes, created_by)
                           VALUES (?,?,?,?,?,?,?,?)""",
                        (po_no, body.get("supplier_id") or None, kind, "pending", body.get("order_date") or today(), total,
                         body.get("notes"), user["id"]))
        pid = cur.lastrowid
        for l in lines:
            name = scalar("SELECT name FROM items WHERE id=?", (l["item_id"],))
            c.execute("INSERT INTO purchase_items (po_id, item_id, name, qty, price, total) VALUES (?,?,?,?,?,?)",
                      (pid, l["item_id"], name, float(l["qty"]), float(l.get("price") or 0), float(l["qty"]) * float(l.get("price") or 0)))
        if kind == "direct":
            _receive(c, pid, body.get("pay_method") or "cash", user)
    broadcast("purchase", "purchases", "created", user, f"{'Direct purchase' if kind == 'direct' else 'Purchase order'} {po_no}")
    return {"id": pid, "po_no": po_no}


def _receive(c, pid, pay_method, user):
    po = dict(c.execute("SELECT * FROM purchase_orders WHERE id=?", (pid,)).fetchone())
    for l in c.execute("SELECT * FROM purchase_items WHERE po_id=?", (pid,)).fetchall():
        c.execute("UPDATE items SET stock=COALESCE(stock,0)+?, cost=? WHERE id=?", (l["qty"], l["price"], l["item_id"]))
    c.execute("UPDATE purchase_orders SET status='received', received_date=?, paid=? WHERE id=?",
              (today(), 0 if pay_method == "credit" else 1, pid))
    if pay_method != "credit":
        sup = scalar("SELECT name FROM suppliers WHERE id=?", (po["supplier_id"],)) if po["supplier_id"] else "Supplier"
        bank = scalar("SELECT id FROM bank_accounts WHERE status='active' ORDER BY id LIMIT 1") if pay_method in ("bank", "cheque") else None
        post_tx(c, "pay", "5001", po["total"], pay_method if pay_method in ("cash", "bank", "cheque", "card") else "cash",
                sup, f"Purchase {po['po_no']}", "purchase", pid, user, bank)


@router.get("/purchases")
def list_purchases(request: Request, status: str = "", kind: str = "", frm: str = "", to: str = "", page: int = 1, size: int = 25):
    require(request, "purchase")
    w, p = ["1=1"], []
    if status:
        w.append("po.status=?"); p.append(status)
    if kind:
        w.append("po.kind=?"); p.append(kind)
    if frm:
        w.append("po.order_date>=?"); p.append(frm)
    if to:
        w.append("po.order_date<=?"); p.append(to)
    ws = " AND ".join(w)
    total = scalar(f"SELECT COUNT(*) FROM purchase_orders po WHERE {ws}", p)
    items = rows(f"""SELECT po.*, s.name AS supplier, (SELECT COUNT(*) FROM purchase_items WHERE po_id=po.id) AS lines
                     FROM purchase_orders po LEFT JOIN suppliers s ON s.id=po.supplier_id WHERE {ws}
                     ORDER BY po.id DESC LIMIT ? OFFSET ?""", p + [size, (page - 1) * size])
    return {"items": items, "total": total, "page": page, "size": size,
            "sum": scalar(f"SELECT COALESCE(SUM(total),0) FROM purchase_orders po WHERE {ws}", p)}


@router.get("/purchases/{pid}")
def purchase_detail(pid: int, request: Request):
    require(request, "purchase")
    po = row("SELECT po.*, s.name AS supplier FROM purchase_orders po LEFT JOIN suppliers s ON s.id=po.supplier_id WHERE po.id=?", (pid,))
    if not po:
        raise HTTPException(404, "Not found")
    po["items"] = rows("SELECT * FROM purchase_items WHERE po_id=?", (pid,))
    return po


@router.post("/purchases/{pid}/receive")
async def receive_po(pid: int, request: Request):
    user = require(request, "purchase", edit=True)
    body = await request.json()
    po = row("SELECT * FROM purchase_orders WHERE id=?", (pid,))
    if not po or po["status"] != "pending":
        raise HTTPException(400, "Only pending orders can be received")
    with tx() as c:
        _receive(c, pid, body.get("pay_method") or "cash", user)
    broadcast("purchase", "purchases", "updated", user, f"Received {po['po_no']}")
    return {"ok": True}


@router.post("/purchases/{pid}/cancel")
def cancel_po(pid: int, request: Request):
    user = require(request, "purchase", edit=True)
    with tx() as c:
        c.execute("UPDATE purchase_orders SET status='cancelled' WHERE id=? AND status='pending'", (pid,))
    broadcast("purchase", "purchases", "updated", user)
    return {"ok": True}


# =================================================================== accounts & banking
@router.post("/transactions")
async def add_transaction(request: Request):
    user = require(request, "accounts", edit=True)
    b = await request.json()
    direction = b.get("direction")
    if direction not in ("receive", "pay"):
        raise HTTPException(400, "Choose receive or pay")
    amount = float(b.get("amount") or 0)
    if amount <= 0 or not b.get("account_id"):
        raise HTTPException(400, "Account and amount are required")
    method = b.get("method") or "cash"
    if method in ("bank", "cheque") and not b.get("bank_account_id"):
        raise HTTPException(400, "Choose the bank account for bank / cheque entries")
    with tx() as c:
        vno = post_tx(c, direction, None, amount, method, b.get("party"), b.get("description"), "manual", None, user,
                      b.get("bank_account_id") or None, b.get("date") or today(), int(b["account_id"]))
        if b.get("cheque_no"):
            c.execute("UPDATE transactions SET cheque_no=? WHERE voucher_no=?", (b["cheque_no"], vno))
    audit(user, "create", "transaction", vno, f"{direction} {amount}", client_ip(request))
    broadcast("accounts", "transactions", "created", user, f"Voucher {vno}")
    broadcast("banking", "transactions", "created", user)
    return {"voucher_no": vno}


@router.get("/transactions")
def list_transactions(request: Request, direction: str = "", method: str = "", account_id: str = "", frm: str = "", to: str = "",
                      q: str = "", page: int = 1, size: int = 25):
    require(request, "accounts")
    frm, to = month_range(frm, to)
    w, p = ["t.date BETWEEN ? AND ?"], [frm, to]
    for col, v in (("t.direction", direction), ("t.method", method), ("t.account_id", account_id)):
        if v:
            w.append(f"{col}=?"); p.append(v)
    if q:
        w.append("(t.voucher_no LIKE ? OR t.party LIKE ? OR t.description LIKE ?)"); p += [f"%{q}%"] * 3
    ws = " AND ".join(w)
    items = rows(f"""SELECT t.*, a.name AS account, a.code AS account_code, ba.bank_name, u.full_name AS created_by_name
                     FROM transactions t LEFT JOIN chart_accounts a ON a.id=t.account_id LEFT JOIN bank_accounts ba ON ba.id=t.bank_account_id
                     LEFT JOIN users u ON u.id=t.created_by WHERE {ws} ORDER BY t.date DESC, t.id DESC LIMIT ? OFFSET ?""",
                 p + [size, (page - 1) * size])
    s = row(f"""SELECT COUNT(*) n, COALESCE(SUM(CASE WHEN direction='receive' THEN amount END),0) received,
                COALESCE(SUM(CASE WHEN direction='pay' THEN amount END),0) paid FROM transactions t WHERE {ws}""", p)
    return {"items": items, "total": s["n"], "page": page, "size": size, "sums": s}


@router.delete("/transactions/{tid}")
def delete_transaction(tid: int, request: Request):
    user = require(request, "accounts", edit=True)
    t = row("SELECT * FROM transactions WHERE id=?", (tid,))
    if not t:
        raise HTTPException(404, "Not found")
    if t["ref_type"] not in ("manual", "transfer") and user["role"] != "admin":
        raise HTTPException(403, "Automatic entries (bookings, sales, purchases) can only be removed by the admin")
    with tx() as c:
        c.execute("DELETE FROM transactions WHERE id=?", (tid,))
    audit(user, "delete", "transaction", t["voucher_no"], str(t["amount"]), client_ip(request))
    broadcast("accounts", "transactions", "deleted", user)
    return {"ok": True}


def _ledger(where, params, frm, to):
    opening = scalar(f"SELECT COALESCE(SUM(CASE WHEN direction='receive' THEN amount ELSE -amount END),0) FROM transactions WHERE {where} AND date < ?",
                     params + [frm])
    entries = rows(f"""SELECT t.*, a.name AS account FROM transactions t LEFT JOIN chart_accounts a ON a.id=t.account_id
                       WHERE {where} AND t.date BETWEEN ? AND ? ORDER BY t.date, t.id""", params + [frm, to])
    bal = opening
    for e in entries:
        bal += e["amount"] if e["direction"] == "receive" else -e["amount"]
        e["balance"] = round(bal, 2)
    return opening, entries, bal


@router.get("/cashbook")
def cashbook(request: Request, frm: str = "", to: str = ""):
    require(request, "accounts")
    frm, to = month_range(frm, to)
    opening, entries, closing = _ledger("method='cash'", [], frm, to)
    return {"from": frm, "to": to, "opening": opening, "entries": entries, "closing": closing,
            "received": sum(e["amount"] for e in entries if e["direction"] == "receive"),
            "paid": sum(e["amount"] for e in entries if e["direction"] == "pay")}


@router.get("/receipts-payments")
def receipts_payments(request: Request, frm: str = "", to: str = ""):
    require(request, "accounts")
    frm, to = month_range(frm, to)
    data = rows("""SELECT a.code, a.name, a.type, t.direction, SUM(t.amount) AS amount, COUNT(*) AS n FROM transactions t
                   LEFT JOIN chart_accounts a ON a.id=t.account_id WHERE t.date BETWEEN ? AND ?
                   GROUP BY a.id, t.direction ORDER BY a.code""", (frm, to))
    rec = [d for d in data if d["direction"] == "receive"]
    pay = [d for d in data if d["direction"] == "pay"]
    return {"from": frm, "to": to, "receipts": rec, "payments": pay,
            "total_receipts": sum(d["amount"] for d in rec), "total_payments": sum(d["amount"] for d in pay)}


@router.get("/banking/summary")
def bank_summary(request: Request):
    require(request, "banking")
    out = rows("SELECT * FROM bank_accounts ORDER BY bank_name")
    for b in out:
        mv = scalar("SELECT COALESCE(SUM(CASE WHEN direction='receive' THEN amount ELSE -amount END),0) FROM transactions WHERE bank_account_id=?", (b["id"],))
        b["balance"] = round(b["opening_balance"] + mv, 2)
    cash = scalar("SELECT COALESCE(SUM(CASE WHEN direction='receive' THEN amount ELSE -amount END),0) FROM transactions WHERE method='cash'")
    return {"accounts": out, "cash_in_hand": round(cash, 2), "total_bank": round(sum(b["balance"] for b in out), 2)}


@router.get("/banking/ledger")
def bank_ledger(request: Request, bank_account_id: int, frm: str = "", to: str = ""):
    require(request, "banking")
    frm, to = month_range(frm, to)
    ba = row("SELECT * FROM bank_accounts WHERE id=?", (bank_account_id,))
    if not ba:
        raise HTTPException(404, "Bank account not found")
    opening, entries, closing = _ledger("bank_account_id=?", [bank_account_id], frm, to)
    return {"account": ba, "opening": opening + ba["opening_balance"], "entries": [
        {**e, "balance": e["balance"] + ba["opening_balance"]} for e in entries], "closing": closing + ba["opening_balance"]}


@router.post("/banking/transfer")
async def bank_transfer(request: Request):
    user = require(request, "banking", edit=True)
    b = await request.json()
    amount = float(b.get("amount") or 0)
    if amount <= 0 or not b.get("bank_account_id"):
        raise HTTPException(400, "Bank account and amount are required")
    deposit = b.get("type") != "withdraw"
    date = b.get("date") or today()
    ref = b.get("reference") or ""
    with tx() as c:
        post_tx(c, "pay" if deposit else "receive", TRANSFER_CODE, amount, "cash", "Bank", f"{'Deposit to' if deposit else 'Withdrawal from'} bank {ref}",
                "transfer", None, user, None, date)
        post_tx(c, "receive" if deposit else "pay", TRANSFER_CODE, amount, "bank", "Cash", f"{'Cash deposit' if deposit else 'Cash withdrawal'} {ref}",
                "transfer", None, user, int(b["bank_account_id"]), date)
    audit(user, "bank_transfer", "bank", b["bank_account_id"], f"{'deposit' if deposit else 'withdraw'} {amount}", client_ip(request))
    broadcast("banking", "transactions", "created", user, f"Bank {'deposit' if deposit else 'withdrawal'} {amount:,.0f}")
    broadcast("accounts", "transactions", "created", user)
    return {"ok": True}


# =================================================================== reports
def _finance(request):
    u = require(request, "reports")
    if not u["perms"]["finance_figures"]["view"]:
        raise HTTPException(403, "Financial statements are restricted for your role")
    return u


@router.get("/reports/sales")
def report_sales(request: Request, frm: str = "", to: str = ""):
    require(request, "reports")
    frm, to = month_range(frm, to)
    daily = rows("""SELECT substr(created_at,1,10) AS day, COUNT(*) AS orders, SUM(total) AS total, SUM(discount) AS discount, SUM(tax) AS tax
                    FROM sales WHERE substr(created_at,1,10) BETWEEN ? AND ? GROUP BY day ORDER BY day""", (frm, to))
    top = rows("""SELECT si.name, SUM(si.qty) AS qty, SUM(si.total) AS total FROM sale_items si JOIN sales s ON s.id=si.sale_id
                  WHERE substr(s.created_at,1,10) BETWEEN ? AND ? GROUP BY si.name ORDER BY total DESC LIMIT 15""", (frm, to))
    by_method = rows("""SELECT payment_method AS method, COUNT(*) n, SUM(total) total FROM sales
                        WHERE substr(created_at,1,10) BETWEEN ? AND ? GROUP BY payment_method""", (frm, to))
    rooms_rev = rows("""SELECT substr(created_at,1,10) AS day, SUM(amount) AS total FROM payments
                        WHERE substr(created_at,1,10) BETWEEN ? AND ? GROUP BY day ORDER BY day""", (frm, to))
    return {"from": frm, "to": to, "daily": daily, "top": top, "by_method": by_method, "room_payments": rooms_rev,
            "total": sum(d["total"] or 0 for d in daily), "orders": sum(d["orders"] for d in daily)}


@router.get("/reports/purchases")
def report_purchases(request: Request, frm: str = "", to: str = ""):
    require(request, "reports")
    frm, to = month_range(frm, to)
    by_supplier = rows("""SELECT COALESCE(s.name,'(none)') AS supplier, COUNT(*) AS orders, SUM(po.total) AS total FROM purchase_orders po
                          LEFT JOIN suppliers s ON s.id=po.supplier_id WHERE po.status='received' AND po.order_date BETWEEN ? AND ?
                          GROUP BY po.supplier_id ORDER BY total DESC""", (frm, to))
    by_item = rows("""SELECT pi.name, SUM(pi.qty) AS qty, SUM(pi.total) AS total FROM purchase_items pi JOIN purchase_orders po ON po.id=pi.po_id
                      WHERE po.status='received' AND po.order_date BETWEEN ? AND ? GROUP BY pi.name ORDER BY total DESC LIMIT 20""", (frm, to))
    pending = scalar("SELECT COALESCE(SUM(total),0) FROM purchase_orders WHERE status='pending'")
    return {"from": frm, "to": to, "by_supplier": by_supplier, "by_item": by_item, "pending_total": pending,
            "total": sum(x["total"] or 0 for x in by_supplier)}


@router.get("/reports/expenses")
def report_expenses(request: Request, frm: str = "", to: str = ""):
    _finance(request)
    frm, to = month_range(frm, to)
    by_acct = rows("""SELECT a.name, a.code, SUM(t.amount) AS total, COUNT(*) n FROM transactions t JOIN chart_accounts a ON a.id=t.account_id
                      WHERE t.direction='pay' AND a.type='expense' AND t.date BETWEEN ? AND ? GROUP BY a.id ORDER BY total DESC""", (frm, to))
    entries = rows("""SELECT t.date, t.voucher_no, a.name AS account, t.party, t.description, t.method, t.amount FROM transactions t
                      JOIN chart_accounts a ON a.id=t.account_id WHERE t.direction='pay' AND a.type='expense' AND t.date BETWEEN ? AND ?
                      ORDER BY t.date DESC""", (frm, to))
    return {"from": frm, "to": to, "by_account": by_acct, "entries": entries, "total": sum(x["total"] for x in by_acct)}


@router.get("/reports/cashflow")
def report_cashflow(request: Request, frm: str = "", to: str = ""):
    _finance(request)
    d = dt.date.today()
    frm = frm or d.replace(month=1, day=1).isoformat()
    to = to or d.isoformat()
    monthly = rows("""SELECT substr(date,1,7) AS month,
                      SUM(CASE WHEN direction='receive' THEN amount ELSE 0 END) AS inflow,
                      SUM(CASE WHEN direction='pay' THEN amount ELSE 0 END) AS outflow
                      FROM transactions t WHERE ref_type IS NOT 'transfer' AND date BETWEEN ? AND ? GROUP BY month ORDER BY month""", (frm, to))
    by_acct = rows("""SELECT a.name, t.direction, SUM(t.amount) total FROM transactions t LEFT JOIN chart_accounts a ON a.id=t.account_id
                      WHERE ref_type IS NOT 'transfer' AND date BETWEEN ? AND ? GROUP BY a.id, t.direction ORDER BY total DESC""", (frm, to))
    opening = scalar("SELECT COALESCE(SUM(CASE WHEN direction='receive' THEN amount ELSE -amount END),0) FROM transactions WHERE date < ?", (frm,))
    inflow = sum(m["inflow"] for m in monthly)
    outflow = sum(m["outflow"] for m in monthly)
    return {"from": frm, "to": to, "monthly": monthly, "by_account": by_acct, "opening": opening, "inflow": inflow,
            "outflow": outflow, "closing": opening + inflow - outflow}


@router.get("/reports/pnl")
def report_pnl(request: Request, frm: str = "", to: str = ""):
    _finance(request)
    frm, to = month_range(frm, to)
    data = rows("""SELECT a.code, a.name, a.type, SUM(CASE WHEN t.direction='receive' THEN t.amount ELSE -t.amount END) AS net
                   FROM transactions t JOIN chart_accounts a ON a.id=t.account_id
                   WHERE a.type IN ('income','expense') AND t.date BETWEEN ? AND ? GROUP BY a.id ORDER BY a.code""", (frm, to))
    income = [d for d in data if d["type"] == "income"]
    expense = [{**d, "net": -d["net"]} for d in data if d["type"] == "expense"]
    ti, te = sum(d["net"] for d in income), sum(d["net"] for d in expense)
    # accrual view: what was billed in the period (even if not yet collected)
    billed = scalar("""SELECT COALESCE(SUM(i.qty*i.price*(1-i.discount_pct/100.0)),0) FROM booking_items i JOIN bookings b ON b.id=i.booking_id
                       WHERE b.status!='cancelled' AND b.check_in BETWEEN ? AND ?""", (frm, to))
    return {"from": frm, "to": to, "income": income, "expense": expense, "total_income": ti, "total_expense": te,
            "net": ti - te, "billed_rooms": billed}


# =================================================================== dashboard
PERIODS = {"today": 1, "7d": 7, "30d": 30}


def _period(period: str):
    t = dt.date.today()
    if period == "month":
        start = t.replace(day=1)
    else:
        start = t - dt.timedelta(days=PERIODS.get(period, 30) - 1)
    days = (t - start).days + 1
    prev_end = start - dt.timedelta(days=1)
    prev_start = prev_end - dt.timedelta(days=days - 1)
    return start, t, prev_start, prev_end


def _daily_metrics(start: dt.date, end: dt.date, total_rooms: int):
    """Per-day room nights, room revenue (accrual), restaurant sales, collections, new bookings."""
    days = [(start + dt.timedelta(days=i)) for i in range((end - start).days + 1)]
    idx = {d.isoformat(): i for i, d in enumerate(days)}
    out = [{"day": d.isoformat(), "nights": 0, "room_rev": 0.0, "restaurant": 0.0, "collected": 0.0, "bookings": 0} for d in days]
    for it in rows("""SELECT i.start_date, i.end_date, i.price, i.discount_pct FROM booking_items i JOIN bookings b ON b.id=i.booking_id
                      WHERE i.kind='room' AND b.status!='cancelled' AND i.start_date <= ? AND i.end_date > ?""", (end.isoformat(), start.isoformat())):
        d0 = max(dt.date.fromisoformat(it["start_date"]), start)
        d1 = min(dt.date.fromisoformat(it["end_date"]), end + dt.timedelta(days=1))
        rate = it["price"] * (1 - (it["discount_pct"] or 0) / 100)
        while d0 < d1:
            o = out[idx[d0.isoformat()]]
            o["nights"] += 1
            o["room_rev"] += rate
            d0 += dt.timedelta(days=1)
    for r in rows("SELECT substr(created_at,1,10) d, SUM(total) v FROM sales WHERE substr(created_at,1,10) BETWEEN ? AND ? GROUP BY d", (start.isoformat(), end.isoformat())):
        out[idx[r["d"]]]["restaurant"] = r["v"] or 0
    for r in rows("""SELECT date d, SUM(amount) v FROM transactions WHERE direction='receive' AND ref_type IS NOT 'transfer'
                     AND date BETWEEN ? AND ? GROUP BY d""", (start.isoformat(), end.isoformat())):
        out[idx[r["d"]]]["collected"] = r["v"] or 0
    for r in rows("""SELECT substr(created_at,1,10) d, COUNT(*) v FROM bookings WHERE status!='cancelled'
                     AND substr(created_at,1,10) BETWEEN ? AND ? GROUP BY d""", (start.isoformat(), end.isoformat())):
        out[idx[r["d"]]]["bookings"] = r["v"]
    for o in out:
        o["occupancy"] = round(100 * o["nights"] / total_rooms, 1) if total_rooms else 0
        o["adr"] = round(o["room_rev"] / o["nights"]) if o["nights"] else 0
        o["revpar"] = round(o["room_rev"] / total_rooms) if total_rooms else 0
    return out


def _summ(series, total_rooms):
    n = sum(s["nights"] for s in series)
    rev = sum(s["room_rev"] for s in series)
    days = len(series) or 1
    return {"occupancy": round(100 * n / (total_rooms * days), 1) if total_rooms else 0, "nights": n,
            "adr": round(rev / n) if n else 0, "revpar": round(rev / (total_rooms * days)) if total_rooms else 0,
            "room_rev": round(rev), "restaurant": round(sum(s["restaurant"] for s in series)),
            "collected": round(sum(s["collected"] for s in series)), "bookings": sum(s["bookings"] for s in series)}


DUE_SQL = """SELECT b.id, b.order_no, b.status, b.check_out, c.name AS customer_name, c.phone AS customer_phone,
  (SELECT GROUP_CONCAT(r.number, ', ') FROM booking_items i JOIN rooms r ON r.id=i.room_id WHERE i.booking_id=b.id AND i.kind='room') AS rooms,
  (SELECT COALESCE(SUM(qty*price*(1-discount_pct/100.0)*(1+tax_pct/100.0)),0) FROM booking_items WHERE booking_id=b.id)
   - (SELECT COALESCE(SUM(amount),0) FROM payments WHERE booking_id=b.id) AS due
  FROM bookings b LEFT JOIN customers c ON c.id=b.customer_id WHERE b.status IN ('checked_in','checked_out')"""


@router.get("/dashboard")
def dashboard(request: Request, period: str = "30d"):
    user = require(request, "dashboard")
    fin = user["perms"]["finance_figures"]["view"]
    d = today()
    start, end, pstart, pend = _period(period)
    total_rooms = scalar("SELECT COUNT(*) FROM rooms WHERE status!='closing'") or 1
    occupied_rooms = scalar("""SELECT COUNT(DISTINCT i.room_id) FROM booking_items i JOIN bookings b ON b.id=i.booking_id
                               WHERE i.kind='room' AND b.status='checked_in'""")
    series = _daily_metrics(start, end, total_rooms)
    prev = _daily_metrics(pstart, pend, total_rooms)
    cur_s, prev_s = _summ(series, total_rooms), _summ(prev, total_rooms)
    stay = row("""SELECT AVG(julianday(check_out)-julianday(check_in)) s FROM bookings WHERE status!='cancelled' AND check_in BETWEEN ? AND ?""",
               (start.isoformat(), end.isoformat()))["s"] or 0
    stats = {
        "current_guests": scalar("SELECT COUNT(*) FROM bookings WHERE status='checked_in'"),
        "upcoming": scalar("SELECT COUNT(*) FROM bookings WHERE status='reserved' AND check_in >= ?", (d,)),
        "total_checkout": scalar("SELECT COUNT(*) FROM bookings WHERE status='checked_out'"),
        "arrivals_today": scalar("SELECT COUNT(*) FROM bookings WHERE status='reserved' AND check_in<=?", (d,)),
        "departures_today": scalar("SELECT COUNT(*) FROM bookings WHERE status='checked_in' AND check_out<=?", (d,)),
        "occupancy_now": round(100 * occupied_rooms / total_rooms), "rooms_total": total_rooms, "rooms_occupied": occupied_rooms,
        "dirty_rooms": scalar("SELECT COUNT(*) FROM rooms WHERE status='dirty'"),
        "low_stock": scalar("SELECT COUNT(*) FROM menu_items WHERE COALESCE(stock,0) <= COALESCE(reorder_level,0) AND status='active'"),
        "pending_po": scalar("SELECT COUNT(*) FROM purchase_orders WHERE status='pending'"),
        "avg_stay": round(stay, 1),
        "orders": scalar("SELECT COUNT(*) FROM sales WHERE substr(created_at,1,10) BETWEEN ? AND ?", (start.isoformat(), end.isoformat())),
    }
    kpi_keys = ["occupancy", "nights", "bookings"] + (["adr", "revpar", "room_rev", "restaurant", "collected"] if fin else [])
    kpis = {k: {"value": cur_s[k], "prev": prev_s[k], "series": [s[k if k != "room_rev" else "room_rev"] for s in series]} for k in kpi_keys}
    out = {"stats": stats, "finance": fin, "period": {"key": period, "from": start.isoformat(), "to": end.isoformat(),
                                                       "prev_from": pstart.isoformat(), "prev_to": pend.isoformat()},
           "kpis": kpis}
    out["trend"] = [{"day": s["day"], "occupancy": s["occupancy"], "nights": s["nights"],
                     **({"rooms": round(s["room_rev"]), "restaurant": round(s["restaurant"]), "collected": round(s["collected"])} if fin else {})}
                    for s in (series if len(series) >= 7 else _daily_metrics(end - dt.timedelta(days=6), end, total_rooms))]
    # forecast: next 14 days, in-house vs reserved room nights
    fc = []
    for i in range(14):
        day = (dt.date.today() + dt.timedelta(days=i)).isoformat()
        r = row("""SELECT SUM(b.status='checked_in') ih, SUM(b.status='reserved') rs FROM booking_items i JOIN bookings b ON b.id=i.booking_id
                   WHERE i.kind='room' AND b.status IN ('checked_in','reserved') AND i.start_date<=? AND i.end_date>?""", (day, day))
        fc.append({"day": day, "in_house": r["ih"] or 0, "reserved": r["rs"] or 0})
    out["forecast"] = fc
    # live room map
    rm = rows("""SELECT r.id, r.number, r.status, t.name AS type_name FROM rooms r LEFT JOIN room_types t ON t.id=r.room_type_id
                 ORDER BY CAST(r.number AS INTEGER), r.number""")
    for r in rm:
        bk = row("""SELECT b.status, c.name FROM booking_items i JOIN bookings b ON b.id=i.booking_id LEFT JOIN customers c ON c.id=b.customer_id
                    WHERE i.kind='room' AND i.room_id=? AND b.status IN ('checked_in','reserved') AND i.start_date<=? AND i.end_date>?
                    ORDER BY b.status='checked_in' DESC LIMIT 1""", (r["id"], d, d))
        r["guest"] = bk["name"] if bk else None
        r["live"] = ("occupied" if bk["status"] == "checked_in" else "reserved") if bk else ("available" if r["status"] in ("occupied", "reserved") else r["status"])
    out["room_map"] = rm
    out["sources"] = rows("""SELECT COALESCE(source,'Other') label, COUNT(*) n FROM bookings WHERE status!='cancelled'
                             AND check_in BETWEEN ? AND ? GROUP BY label ORDER BY n DESC""", (start.isoformat(), end.isoformat()))
    out["top_menu"] = rows("""SELECT si.name, SUM(si.qty) qty FROM sale_items si JOIN sales s ON s.id=si.sale_id
                              WHERE substr(s.created_at,1,10) BETWEEN ? AND ? GROUP BY si.name ORDER BY qty DESC LIMIT 6""", (start.isoformat(), end.isoformat()))
    board_sql = booking_summary_sql()
    out["board"] = {
        "arrivals": rows(board_sql + " WHERE b.status='reserved' AND b.check_in<=? ORDER BY b.check_in LIMIT 8", (d,)),
        "departures": rows(board_sql + " WHERE b.status='checked_in' AND b.check_out<=? ORDER BY b.check_out LIMIT 8", (d,)),
        "upcoming": rows(board_sql + " WHERE b.status='reserved' AND b.check_in>? ORDER BY b.check_in LIMIT 8", (d,)),
    }
    last = rows(board_sql + " ORDER BY b.id DESC LIMIT 8")
    for b in last:
        b["price"] = booking_totals(b["id"])["total"] if fin else None
    out["last_orders"] = last
    # activity feed (latest bookings, payments, sales, purchases)
    feed = rows("""SELECT * FROM (
        SELECT b.created_at AS at, 'booking' AS kind, 'New booking ' || b.order_no || ' · ' || COALESCE(c.name,'') AS text, NULL AS amount, u.full_name AS who
          FROM bookings b LEFT JOIN customers c ON c.id=b.customer_id LEFT JOIN users u ON u.id=b.created_by
        UNION ALL SELECT b.actual_check_in, 'checkin', 'Checked in · ' || COALESCE(c.name,''), NULL, NULL FROM bookings b LEFT JOIN customers c ON c.id=b.customer_id WHERE b.actual_check_in IS NOT NULL
        UNION ALL SELECT b.actual_check_out, 'checkout', 'Checked out · ' || COALESCE(c.name,''), NULL, NULL FROM bookings b LEFT JOIN customers c ON c.id=b.customer_id WHERE b.actual_check_out IS NOT NULL
        UNION ALL SELECT p.created_at, 'payment', 'Payment received (' || p.method || ')', p.amount, u.full_name FROM payments p LEFT JOIN users u ON u.id=p.received_by
        UNION ALL SELECT s.created_at, 'sale', 'Restaurant sale ' || s.sale_no, s.total, u.full_name FROM sales s LEFT JOIN users u ON u.id=s.created_by
        UNION ALL SELECT CASE WHEN po.order_date < substr(po.created_at,1,10) THEN po.order_date || ' 09:00:00' ELSE po.created_at END, 'purchase', 'Purchase ' || po.po_no || ' (' || po.status || ')', po.total, NULL FROM purchase_orders po
      ) WHERE at <= ? ORDER BY at DESC LIMIT 12""", (ts(),))
    if not fin:
        for f in feed:
            f["amount"] = None
    out["feed"] = feed
    if fin:
        dues = rows(DUE_SQL)
        dues = sorted([x for x in dues if x["due"] > 0.5], key=lambda x: -x["due"])
        out["dues"] = {"total": round(sum(x["due"] for x in dues)), "count": len(dues), "items": dues[:6]}
        out["payment_methods"] = rows("""SELECT method AS label, SUM(amount) n FROM transactions WHERE direction='receive'
                                         AND ref_type IS NOT 'transfer' AND date BETWEEN ? AND ? GROUP BY method ORDER BY n DESC""",
                                      (start.isoformat(), end.isoformat()))
        out["expenses"] = scalar("""SELECT COALESCE(SUM(t.amount),0) FROM transactions t JOIN chart_accounts a ON a.id=t.account_id
                                    WHERE t.direction='pay' AND a.type='expense' AND t.date BETWEEN ? AND ?""", (start.isoformat(), end.isoformat()))
    return out


@router.get("/guests/current")
def current_guests(request: Request):
    require(request, "bookings")
    items = rows(booking_summary_sql() + " WHERE b.status='checked_in' ORDER BY b.check_out")
    for b in items:
        b["totals"] = booking_totals(b["id"])
    return {"items": items}


# =================================================================== SMS
@router.post("/sms/send")
async def sms_send(request: Request):
    user = require(request, "sms", edit=True)
    b = await request.json()
    msg = (b.get("message") or "").strip()
    phones = [p.strip() for p in (b.get("to") or "").replace("\n", ",").split(",") if p.strip()]
    for cid in b.get("customer_ids") or []:
        ph = scalar("SELECT phone FROM customers WHERE id=?", (cid,))
        if ph:
            phones.append(ph)
    if not msg or not phones:
        raise HTTPException(400, "Enter at least one number and a message")
    gateway = os.environ.get("HM_SMS_URL")  # e.g. https://api.provider.pk/send?key=XXX&to={to}&text={text}
    results = []
    for ph in dict.fromkeys(phones):
        status, resp = "queued", "No SMS gateway configured (set HM_SMS_URL)"
        if gateway:
            try:
                url = gateway.replace("{to}", urllib.parse.quote(ph)).replace("{text}", urllib.parse.quote(msg))
                with urllib.request.urlopen(url, timeout=15) as r:
                    resp = r.read(300).decode(errors="ignore")
                status = "sent"
            except Exception as e:
                status, resp = "failed", str(e)[:300]
        with tx() as c:
            c.execute("INSERT INTO sms_messages (to_phone, message, status, response, created_by) VALUES (?,?,?,?,?)",
                      (ph, msg, status, resp, user["id"]))
        results.append({"to": ph, "status": status})
    broadcast("sms", "sms_messages", "created", user, f"{len(results)} SMS")
    return {"results": results}


@router.get("/sms/history")
def sms_history(request: Request, page: int = 1, size: int = 25):
    require(request, "sms")
    return {"items": rows("""SELECT m.*, u.full_name AS sender FROM sms_messages m LEFT JOIN users u ON u.id=m.created_by
                             ORDER BY m.id DESC LIMIT ? OFFSET ?""", (size, (page - 1) * size)),
            "total": scalar("SELECT COUNT(*) FROM sms_messages"), "page": page, "size": size}
