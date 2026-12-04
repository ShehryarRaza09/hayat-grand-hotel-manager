"""First-run setup (accounts, rooms, settings, two users) and optional demo data."""
import datetime as dt
import os
import random
import secrets
import string

from db import DB_PATH, row, scalar, tx
from security import DEFAULT_MANAGER, encrypt, hash_password


def _password(n=14):
    alphabet = string.ascii_letters + string.digits
    while True:
        p = "".join(secrets.choice(alphabet) for _ in range(n))
        if any(c.isupper() for c in p) and any(c.islower() for c in p) and any(c.isdigit() for c in p):
            return p


def base_seed():
    if scalar("SELECT COUNT(*) FROM users"):
        return
    with tx() as c:
        for k, v in {"hotel_name": os.environ.get("HM_HOTEL_NAME", "Hayat Grand"),
                     "address": "F7/2 Street 20, House #10, Islamabad", "phone": "051 6103001",
                     "email": "", "website": "", "currency": "Rs", "default_tax": "0",
                     "device_lock": "1", "require_admin_2fa": "0"}.items():
            c.execute("INSERT OR IGNORE INTO settings VALUES (?,?)", (k, v))
        for m, (v, e) in DEFAULT_MANAGER.items():
            c.execute("INSERT OR IGNORE INTO role_permissions VALUES ('manager',?,?,?)", (m, v, e))
        for code, name, typ in [
            ("1001", "Cash in Hand", "asset"), ("1100", "Cash / Bank Transfer", "asset"), ("1200", "Accounts Receivable", "asset"),
            ("2001", "Accounts Payable", "liability"), ("3001", "Owner's Capital", "equity"),
            ("4001", "Room Revenue", "income"), ("4002", "Restaurant Sales", "income"), ("4003", "Service Income", "income"),
            ("4009", "Other Income", "income"),
            ("5001", "Purchases", "expense"), ("5002", "Salaries & Wages", "expense"), ("5003", "Utilities", "expense"),
            ("5004", "Repairs & Maintenance", "expense"), ("5005", "Marketing", "expense"), ("5006", "Rent", "expense"),
            ("5009", "Miscellaneous Expense", "expense")]:
            c.execute("INSERT OR IGNORE INTO chart_accounts (code, name, type) VALUES (?,?,?)", (code, name, typ))
        types = {"Standard": 6000, "Deluxe": 8000, "Executive": 10000, "Family Suite": 15000}
        for n, r in types.items():
            c.execute("INSERT OR IGNORE INTO room_types (name, base_rate, capacity) VALUES (?,?,?)", (n, r, 4 if "Suite" in n else 2))
        tid = {r[1]: r[0] for r in c.execute("SELECT id, name FROM room_types").fetchall()}
        plan = {"301": "Standard", "302": "Standard", "303": "Deluxe", "304": "Deluxe", "305": "Deluxe", "306": "Executive",
                "307": "Executive", "308": "Deluxe", "309": "Deluxe", "310": "Family Suite", "311": "Standard",
                "312": "Executive", "313": "Standard", "314": "Family Suite"}
        for num, t in plan.items():
            c.execute("INSERT OR IGNORE INTO rooms (number, room_type_id, floor, rate) VALUES (?,?,?,?)", (num, tid[t], "3", types[t]))
        c.execute("INSERT OR IGNORE INTO rooms (number, floor, rate, status, notes) VALUES ('Office','3',0,'closing','Not for sale')")
        for u in ["Piece", "Cup", "Plate", "Bottle", "Kg", "Litre", "Dozen", "Packet"]:
            c.execute("INSERT OR IGNORE INTO units (name) VALUES (?)", (u,))
        for cat in ["Beverages", "Breakfast", "Main Course", "Snacks", "Desserts"]:
            c.execute("INSERT OR IGNORE INTO menu_categories (name) VALUES (?)", (cat,))
        for t in ["BED", "Furniture", "Electronics", "Kitchen", "Linen"]:
            c.execute("INSERT OR IGNORE INTO asset_types (name) VALUES (?)", (t,))
        for s, p in [("Laundry", 500), ("Extra Bed", 1500), ("Airport Pickup", 3000), ("Late Checkout", 2000)]:
            c.execute("INSERT INTO services (name, price) VALUES (?,?)", (s, p))
        c.execute("INSERT INTO sms_templates (name, body) VALUES (?,?)",
                  ("Booking confirmation", "Dear {name}, your room {room} is confirmed for {checkin} to {checkout}. Thank you for choosing us."))

        creds = []
        for full, user, role in [("Administrator", "admin", "admin"), ("Hotel Manager", "manager", "manager")]:
            pw = os.environ.get(f"HM_{role.upper()}_PASSWORD") or _password(16 if role == "admin" else 12)
            c.execute("INSERT INTO users (full_name, username, role, password_hash, must_change_password) VALUES (?,?,?,?,1)",
                      (full, user, role, hash_password(pw, role)))
            creds.append(f"{role:8s} user ID: {user:8s} password: {pw}")
    path = os.path.join(os.path.dirname(os.path.abspath(DB_PATH)), "FIRST-LOGIN.txt")
    with open(path, "w") as f:
        f.write("First sign-in details (each user must change the password after signing in).\n"
                "DELETE THIS FILE once both passwords are changed.\n\n" + "\n".join(creds) + "\n")
    print(f"\n  First sign-in details were written to {path}\n")


FIRST = ["Ahmed", "Bilal", "Hamza", "Usman", "Fahad", "Zain", "Ali", "Imran", "Saad", "Hassan", "Ayesha", "Sana", "Hira",
         "Mariam", "Noor", "Kashif", "Adeel", "Waqas", "Junaid", "Farhan", "Sara", "Omer", "Talha", "Rehan"]
LAST = ["Khan", "Malik", "Qureshi", "Butt", "Sheikh", "Chaudhry", "Raza", "Siddiqui", "Mirza", "Abbasi", "Javed", "Hashmi"]
CITIES = ["Lahore", "Karachi", "Islamabad", "Rawalpindi", "Multan", "Peshawar", "Faisalabad", "Quetta", "Sialkot", "Kohat"]
MENU = [("19 Litre Mineral Water Bottle", "Beverages", 350), ("Aloo Ki Bhujia", "Main Course", 650), ("Biscuit", "Snacks", 120),
        ("Black Coffee", "Beverages", 300), ("Black Tea With Milk", "Beverages", 200), ("Boil Egg", "Breakfast", 100),
        ("Brown Bread", "Breakfast", 180), ("Brown Rice", "Main Course", 550), ("Butter", "Breakfast", 120),
        ("Chicken Karahi", "Main Course", 1800), ("Daal Mash", "Main Course", 600), ("Paratha", "Breakfast", 120),
        ("Omelette", "Breakfast", 250), ("Club Sandwich", "Snacks", 750), ("French Fries", "Snacks", 400),
        ("Fresh Lime", "Beverages", 250), ("Kheer", "Desserts", 350), ("Gulab Jamun", "Desserts", 300)]


def demo_seed(days=75):
    """Fictional sample data so every screen and chart has something to show."""
    rnd = random.Random(7)
    admin = row("SELECT id FROM users WHERE role='admin'")["id"]
    today = dt.date.today()
    with tx() as c:
        cats = {r[1]: r[0] for r in c.execute("SELECT id, name FROM menu_categories").fetchall()}
        for i, (n, cat, p) in enumerate(MENU):
            c.execute("INSERT INTO menu_items (name, barcode, category_id, unit_id, price, cost, stock, reorder_level) VALUES (?,?,?,?,?,?,?,?)",
                      (n, f"M-{100 + i}", cats[cat], 1, p, round(p * 0.45), rnd.randint(3, 80), 10))
        for s in [("Al-Madina Traders", "Kashif"), ("Fresh Farm Supplies", "Imran"), ("City Linen House", "Sana")]:
            c.execute("INSERT INTO suppliers (name, contact_person, phone) VALUES (?,?,?)", (s[0], s[1], f"0300{rnd.randint(1000000, 9999999)}"))
        for n, cat, cost in [("Rice (Basmati)", "Kitchen", 380), ("Cooking Oil", "Kitchen", 520), ("Tea Leaves", "Kitchen", 1400),
                             ("Towels", "Housekeeping", 900), ("Bedsheets", "Housekeeping", 2500), ("Toiletry Kit", "Housekeeping", 150)]:
            c.execute("INSERT INTO items (name, category, cost, stock, reorder_level, unit_id) VALUES (?,?,?,?,?,1)", (n, cat, cost, rnd.randint(5, 60), 10))
        c.execute("INSERT INTO bank_accounts (bank_name, account_title, account_no, branch, opening_balance) VALUES (?,?,?,?,?)",
                  ("Meezan Bank", "Hotel Operations", "0102-XXXXXX-01", "F-7 Markaz", 250000))
        c.execute("INSERT INTO assets (name, type_id, source, quantity, unit_cost, purchase_date, status) VALUES (?,?,?,?,?,?,?)",
                  ("Washroom Kit", 1, "Room Service", 120, 450, "2025-06-10", "active"))
        c.execute("INSERT INTO assets (name, type_id, source, quantity, unit_cost, purchase_date, status) VALUES (?,?,?,?,?,?,?)",
                  ("LED TV 43\"", 3, "Purchase", 14, 68000, "2025-01-15", "active"))

        rooms = [dict(r) for r in c.execute("SELECT r.id, r.number, r.rate FROM rooms r WHERE status!='closing'").fetchall()]
        acc = {r[1]: r[0] for r in c.execute("SELECT id, code FROM chart_accounts").fetchall()}
        busy = {r["id"]: [] for r in rooms}
        seq = 4000
        tseq = 1

        def voucher(prefix):
            nonlocal tseq
            tseq += 1
            return f"{prefix}{today:%Y%m%d}-{tseq:05d}"

        for d_off in range(days, -6, -1):
            day = today - dt.timedelta(days=d_off)
            for _ in range(rnd.randint(1, 4)):
                stay = rnd.choice([1, 1, 2, 2, 3, 4])
                ci, co = day, day + dt.timedelta(days=stay)
                free = [r for r in rooms if all(not (ci < e and co > s) for s, e in busy[r["id"]])]
                if not free:
                    continue
                room = rnd.choice(free)
                busy[room["id"]].append((ci, co))
                name = f"{rnd.choice(FIRST)} {rnd.choice(LAST)}"
                cnic = f"{rnd.randint(10000, 99999)}-{rnd.randint(1000000, 9999999)}-{rnd.randint(1, 9)}"
                cur = c.execute("INSERT INTO customers (name, phone, address, cnic_enc, cnic_last4, nationality, created_at) VALUES (?,?,?,?,?,?,?)",
                                (name, f"03{rnd.randint(0, 4)}{rnd.randint(10000000, 99999999)}", rnd.choice(CITIES), encrypt(cnic),
                                 cnic.replace("-", "")[-4:], "Pakistani", f"{day} 12:00:00"))
                cid = cur.lastrowid
                seq += 1
                if co <= today:
                    status = "checked_out"
                elif ci <= today:
                    status = "checked_in"
                else:
                    status = "reserved"
                if status == "checked_in" and co <= today:
                    status = "checked_out"
                created = f"{ci - dt.timedelta(days=rnd.randint(0, 3))} {rnd.randint(8, 22):02d}:{rnd.randint(0, 59):02d}:00"
                cur = c.execute("""INSERT INTO bookings (order_no, customer_id, status, check_in, check_out, actual_check_in, actual_check_out,
                                   source, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                                (f"{ci:%Y%m%d}-{seq}", cid, status, ci.isoformat(), co.isoformat(),
                                 f"{ci} 14:{rnd.randint(10, 59)}:00" if status != "reserved" else None,
                                 f"{co} 11:{rnd.randint(10, 59)}:00" if status == "checked_out" else None,
                                 rnd.choice(["Walk-in", "Phone", "Booking.com", "Corporate"]), admin, created, created))
                bid = cur.lastrowid
                rate = room["rate"] - rnd.choice([0, 0, 500, 1000])
                c.execute("""INSERT INTO booking_items (booking_id, kind, room_id, title, qty, price, start_date, end_date)
                             VALUES (?,?,?,?,?,?,?,?)""", (bid, "room", room["id"], f"Room {room['number']}", stay, rate, ci.isoformat(), co.isoformat()))
                total = stay * rate
                if rnd.random() < 0.3:
                    c.execute("INSERT INTO booking_items (booking_id, kind, title, qty, price) VALUES (?,?,?,?,?)", (bid, "service", "Laundry", 1, 500))
                    total += 500
                if status == "checked_out" or (status == "checked_in" and rnd.random() < 0.6):
                    amt = total if status == "checked_out" else round(total * 0.5)
                    pay_day = co if status == "checked_out" else ci
                    method = rnd.choice(["cash", "cash", "card", "bank"])
                    c.execute("INSERT INTO payments (booking_id, amount, method, received_by, created_at) VALUES (?,?,?,?,?)",
                              (bid, amt, method, admin, f"{pay_day} 11:30:00"))
                    c.execute("""INSERT INTO transactions (voucher_no, date, direction, account_id, method, bank_account_id, party, amount,
                                 description, ref_type, ref_id, created_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                              (voucher("RV"), pay_day.isoformat(), "receive", acc["4001"], method, 1 if method != "cash" else None,
                               name, amt, f"Booking {ci:%Y%m%d}-{seq} payment", "booking", bid, admin))
            if day <= today:
                for _ in range(rnd.randint(3, 9)):
                    picks = rnd.sample(MENU, rnd.randint(1, 3))
                    sub = 0
                    cur = c.execute("INSERT INTO sales (sale_no, customer_name, table_no, payment_method, created_by, created_at) VALUES (?,?,?,?,?,?)",
                                    (voucher("RS"), "Walk-in", str(rnd.randint(1, 8)),
                                     rnd.choice(["cash", "cash", "card"]), admin, f"{day} {rnd.randint(8, 23):02d}:{rnd.randint(0, 59):02d}:00"))
                    sid = cur.lastrowid
                    for n, _, p in picks:
                        q = rnd.randint(1, 3)
                        mid = c.execute("SELECT id FROM menu_items WHERE name=?", (n,)).fetchone()[0]
                        c.execute("INSERT INTO sale_items (sale_id, menu_item_id, name, qty, price, total) VALUES (?,?,?,?,?,?)", (sid, mid, n, q, p, q * p))
                        sub += q * p
                    c.execute("UPDATE sales SET subtotal=?, total=? WHERE id=?", (sub, sub, sid))
                    c.execute("""INSERT INTO transactions (voucher_no, date, direction, account_id, method, party, amount, description, ref_type, ref_id, created_by)
                                 VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                              (voucher("RV"), day.isoformat(), "receive", acc["4002"], "cash", "Walk-in", sub, "Restaurant sale", "sale", sid, admin))
                if day.day in (1, 15):
                    for code, amt, party in [("5003", rnd.randint(40000, 90000), "IESCO / SNGPL"), ("5002", 180000, "Staff payroll")]:
                        if code == "5002" and day.day != 1:
                            continue
                        c.execute("""INSERT INTO transactions (voucher_no, date, direction, account_id, method, party, amount, description, ref_type, created_by)
                                     VALUES (?,?,?,?,?,?,?,?,?,?)""",
                                  (voucher("PV"), day.isoformat(), "pay", acc[code], "bank" if code == "5002" else "cash", party, amt,
                                   "Monthly bill", "manual", admin))
                if day.weekday() == 0:
                    amt = rnd.randint(15000, 45000)
                    cur = c.execute("""INSERT INTO purchase_orders (po_no, supplier_id, kind, status, order_date, received_date, total, paid, created_by)
                                       VALUES (?,?,?,?,?,?,?,1,?)""", (f"PO{day:%Y%m%d}-{tseq}", rnd.randint(1, 3), "direct", "received",
                                                                        day.isoformat(), day.isoformat(), amt, admin))
                    c.execute("INSERT INTO purchase_items (po_id, item_id, name, qty, price, total) VALUES (?,?,?,?,?,?)",
                              (cur.lastrowid, 1, "Rice (Basmati)", round(amt / 380), 380, amt))
                    c.execute("""INSERT INTO transactions (voucher_no, date, direction, account_id, method, party, amount, description, ref_type, ref_id, created_by)
                                 VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                              (voucher("PV"), day.isoformat(), "pay", acc["5001"], "cash", "Supplier", amt, "Weekly kitchen purchase", "purchase", cur.lastrowid, admin))
        # room live statuses
        for r in rooms:
            c.execute("UPDATE rooms SET status='available' WHERE id=?", (r["id"],))
        c.execute("""UPDATE rooms SET status='occupied' WHERE id IN (SELECT i.room_id FROM booking_items i JOIN bookings b ON b.id=i.booking_id
                     WHERE b.status='checked_in' AND i.kind='room')""")
        c.execute("UPDATE rooms SET status='dirty' WHERE number IN ('302','311') AND status='available'")
        c.execute("INSERT INTO purchase_orders (po_no, supplier_id, kind, status, order_date, total, created_by) VALUES (?,?,?,?,?,?,?)",
                  (f"PO{today:%Y%m%d}-9001", 3, "order", "pending", today.isoformat(), 25000, admin))
        c.execute("INSERT INTO purchase_items (po_id, item_id, name, qty, price, total) VALUES (last_insert_rowid(), 5, 'Bedsheets', 10, 2500, 25000)")
    print("  Demo data added.")
