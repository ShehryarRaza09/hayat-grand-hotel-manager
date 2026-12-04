"""SQLite database: connection handling and schema.

Every table lives here so the whole data model can be read in one place.
To add a new data section later: add a CREATE TABLE below, then describe it
in resources.py (for list/add/edit/delete screens) — no frontend code needed.
"""
import os
import sqlite3
import threading
from contextlib import contextmanager

# Load settings from the project's .env file (KEY=value lines) if present.
_ENV = os.path.join(os.path.dirname(__file__), "..", ".env")
if os.path.exists(_ENV):
    for _line in open(_ENV, encoding="utf-8"):
        _line = _line.strip()
        if _line and not _line.startswith("#") and "=" in _line:
            _k, _v = _line.split("=", 1)
            os.environ.setdefault(_k.strip(), _v.strip())

# The hotel's clock. Servers (Vercel, Turso) run on UTC, so dates are always
# calculated in this timezone: "today", booking numbers, report periods.
# (Windows keeps its own clock settings: TZ names only work on Linux/macOS.)
if hasattr(__import__("time"), "tzset"):
    os.environ["TZ"] = os.environ.get("HM_TIMEZONE", "Asia/Karachi")
    __import__("time").tzset()

DB_PATH = os.environ.get("HM_DB_PATH", os.path.join(os.path.dirname(__file__), "..", "data", "hotel.db"))
# Hosted database (Turso). When set, every computer and every Vercel instance
# shares this one database. When empty, a local SQLite file is used.
TURSO_URL = os.environ.get("TURSO_DATABASE_URL", "").strip()
TURSO_TOKEN = os.environ.get("TURSO_AUTH_TOKEN", "").strip()
USE_LIBSQL = bool(TURSO_URL) or os.environ.get("HM_DB_DRIVER") == "libsql"
ON_VERCEL = bool(os.environ.get("VERCEL"))

_local = threading.local()


class Row(tuple):
    """A result row readable both as row[0] and row["column"], like sqlite3.Row."""
    def __new__(cls, values, cols):
        r = super().__new__(cls, values)
        r._cols = cols
        return r

    def __getitem__(self, k):
        if isinstance(k, str):
            return tuple.__getitem__(self, self._cols[k])
        return tuple.__getitem__(self, k)

    def keys(self):
        return list(self._cols)


def _to_sqlite_error(e: Exception) -> Exception:
    msg = str(e)
    if "constraint failed" in msg.lower():
        return sqlite3.IntegrityError(msg)
    return sqlite3.OperationalError(msg)


class _Cursor:
    def __init__(self, cur):
        self._c = cur
        d = cur.description or ()
        self._cols = {x[0]: i for i, x in enumerate(d)}
        self.description = d

    def _wrap(self, r):
        return None if r is None else Row(r, self._cols)

    def fetchone(self):
        return self._wrap(self._c.fetchone())

    def fetchall(self):
        return [Row(r, self._cols) for r in self._c.fetchall()]

    def __iter__(self):
        return iter(self.fetchall())

    @property
    def lastrowid(self):
        return self._c.lastrowid

    @property
    def rowcount(self):
        return self._c.rowcount


class _LibsqlConn:
    """Makes a libsql (Turso) connection behave like the sqlite3 one the app expects."""
    def __init__(self):
        self._open()

    def _open(self):
        import libsql
        if TURSO_URL:
            self._c = libsql.connect(TURSO_URL, auth_token=TURSO_TOKEN)
        else:
            os.makedirs(os.path.dirname(os.path.abspath(DB_PATH)), exist_ok=True)
            self._c = libsql.connect(DB_PATH)
        try:
            self._c.execute("PRAGMA foreign_keys = ON")
        except Exception:
            pass

    @property
    def in_transaction(self):
        return bool(self._c.in_transaction)

    def execute(self, sql, params=()):
        params = tuple(params)
        try:
            return _Cursor(self._c.execute(sql, params))
        except ValueError as e:
            err = _to_sqlite_error(e)
            # A dropped network stream: reconnect once, but only outside a transaction.
            if isinstance(err, sqlite3.OperationalError) and not self.in_transaction and "syntax" not in str(e).lower()                     and "no such" not in str(e).lower():
                try:
                    self._open()
                    return _Cursor(self._c.execute(sql, params))
                except ValueError as e2:
                    raise _to_sqlite_error(e2) from e2
            raise err from e

    def executescript(self, script):
        try:
            self._c.executescript(script)
        except ValueError as e:
            raise _to_sqlite_error(e) from e

    def commit(self):
        try:
            self._c.commit()
        except ValueError as e:
            raise _to_sqlite_error(e) from e

    def rollback(self):
        try:
            self._c.rollback()
        except ValueError:
            pass


def connect():
    conn = getattr(_local, "conn", None)
    if conn is None:
        if USE_LIBSQL:
            conn = _LibsqlConn()
        else:
            os.makedirs(os.path.dirname(os.path.abspath(DB_PATH)), exist_ok=True)
            conn = sqlite3.connect(DB_PATH, check_same_thread=False, timeout=30)
            conn.row_factory = sqlite3.Row
            conn.execute("PRAGMA foreign_keys = ON")
            conn.execute("PRAGMA journal_mode = WAL")
        _local.conn = conn
    return conn


@contextmanager
def tx():
    conn = connect()
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def rows(sql, params=()):
    return [dict(r) for r in connect().execute(sql, params).fetchall()]


def row(sql, params=()):
    r = connect().execute(sql, params).fetchone()
    return dict(r) if r else None


def scalar(sql, params=()):
    r = connect().execute(sql, params).fetchone()
    return r[0] if r else None


SCHEMA = """
-- ---------- security ----------
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  full_name TEXT NOT NULL,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT, email TEXT,
  role TEXT NOT NULL CHECK (role IN ('admin','manager')),
  password_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  totp_secret TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  last_login TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_id INTEGER,
  csrf TEXT NOT NULL,
  created_at TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT, user_agent TEXT
);
CREATE TABLE IF NOT EXISTS devices (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_hash TEXT NOT NULL,
  name TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','revoked')),
  user_agent TEXT,
  first_seen TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  last_seen TEXT,
  UNIQUE (user_id, key_hash)
);
CREATE TABLE IF NOT EXISTS role_permissions (
  role TEXT NOT NULL, module TEXT NOT NULL,
  can_view INTEGER NOT NULL DEFAULT 0, can_edit INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (role, module)
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  user_id INTEGER, username TEXT,
  action TEXT NOT NULL, entity TEXT, entity_id TEXT, detail TEXT, ip TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- ---------- rooms & services ----------
CREATE TABLE IF NOT EXISTS room_types (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE, base_rate REAL NOT NULL DEFAULT 0,
  capacity INTEGER DEFAULT 2, description TEXT
);
CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY, number TEXT NOT NULL UNIQUE,
  room_type_id INTEGER REFERENCES room_types(id), floor TEXT, rate REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'available', notes TEXT
);
CREATE TABLE IF NOT EXISTS services (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, price REAL NOT NULL DEFAULT 0, description TEXT,
  status TEXT NOT NULL DEFAULT 'active'
);

-- ---------- CRM ----------
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT, email TEXT, address TEXT,
  cnic_enc TEXT, cnic_last4 TEXT, nationality TEXT, notes TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
  rating INTEGER, comment TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- ---------- bookings ----------
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER PRIMARY KEY, order_no TEXT NOT NULL UNIQUE,
  customer_id INTEGER REFERENCES customers(id),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','checked_in','checked_out','cancelled')),
  check_in TEXT NOT NULL, check_out TEXT NOT NULL,
  actual_check_in TEXT, actual_check_out TEXT,
  adults INTEGER DEFAULT 1, source TEXT, notes TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS booking_items (
  id INTEGER PRIMARY KEY, booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('room','service','restaurant')),
  room_id INTEGER REFERENCES rooms(id), ref_id INTEGER,
  title TEXT NOT NULL, qty REAL NOT NULL DEFAULT 1, price REAL NOT NULL DEFAULT 0,
  discount_pct REAL NOT NULL DEFAULT 0, tax_pct REAL NOT NULL DEFAULT 0,
  start_date TEXT, end_date TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, booking_id INTEGER REFERENCES bookings(id) ON DELETE CASCADE,
  amount REAL NOT NULL, method TEXT NOT NULL DEFAULT 'cash', reference TEXT,
  received_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- ---------- restaurant ----------
CREATE TABLE IF NOT EXISTS menu_categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS menu_subcategories (
  id INTEGER PRIMARY KEY, category_id INTEGER REFERENCES menu_categories(id), name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS units (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS menu_items (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, barcode TEXT,
  type TEXT NOT NULL DEFAULT 'Finished Goods',
  category_id INTEGER REFERENCES menu_categories(id),
  subcategory_id INTEGER REFERENCES menu_subcategories(id),
  unit_id INTEGER REFERENCES units(id),
  price REAL NOT NULL DEFAULT 0, cost REAL DEFAULT 0, stock REAL DEFAULT 0, reorder_level REAL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active'
);
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY, sale_no TEXT NOT NULL UNIQUE,
  booking_id INTEGER REFERENCES bookings(id), customer_name TEXT, table_no TEXT,
  subtotal REAL NOT NULL DEFAULT 0, discount REAL NOT NULL DEFAULT 0, tax REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL DEFAULT 0, payment_method TEXT, status TEXT NOT NULL DEFAULT 'paid',
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id) ON DELETE CASCADE,
  menu_item_id INTEGER REFERENCES menu_items(id), name TEXT NOT NULL,
  qty REAL NOT NULL, price REAL NOT NULL, total REAL NOT NULL
);

-- ---------- purchase ----------
CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, contact_person TEXT, phone TEXT, email TEXT, address TEXT,
  status TEXT NOT NULL DEFAULT 'active'
);
CREATE TABLE IF NOT EXISTS items (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, code TEXT, unit_id INTEGER REFERENCES units(id),
  category TEXT, cost REAL DEFAULT 0, stock REAL DEFAULT 0, reorder_level REAL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS purchase_orders (
  id INTEGER PRIMARY KEY, po_no TEXT NOT NULL UNIQUE,
  supplier_id INTEGER REFERENCES suppliers(id),
  kind TEXT NOT NULL DEFAULT 'order' CHECK (kind IN ('order','direct')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','received','cancelled')),
  order_date TEXT NOT NULL, received_date TEXT, total REAL NOT NULL DEFAULT 0,
  paid INTEGER NOT NULL DEFAULT 0, notes TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);
CREATE TABLE IF NOT EXISTS purchase_items (
  id INTEGER PRIMARY KEY, po_id INTEGER NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  item_id INTEGER REFERENCES items(id), name TEXT NOT NULL,
  qty REAL NOT NULL, price REAL NOT NULL, total REAL NOT NULL
);

-- ---------- accounts & banking ----------
CREATE TABLE IF NOT EXISTS chart_accounts (
  id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('asset','liability','equity','income','expense')),
  description TEXT
);
CREATE TABLE IF NOT EXISTS bank_accounts (
  id INTEGER PRIMARY KEY, bank_name TEXT NOT NULL, account_title TEXT, account_no TEXT,
  branch TEXT, opening_balance REAL NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'active'
);
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY, voucher_no TEXT NOT NULL UNIQUE,
  date TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('receive','pay')),
  account_id INTEGER REFERENCES chart_accounts(id),
  method TEXT NOT NULL DEFAULT 'cash' CHECK (method IN ('cash','cheque','bank','card')),
  bank_account_id INTEGER REFERENCES bank_accounts(id),
  cheque_no TEXT, party TEXT, amount REAL NOT NULL, description TEXT,
  ref_type TEXT, ref_id INTEGER,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

-- ---------- assets ----------
CREATE TABLE IF NOT EXISTS asset_types (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE IF NOT EXISTS assets (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, type_id INTEGER REFERENCES asset_types(id),
  source TEXT, quantity REAL NOT NULL DEFAULT 1, unit_cost REAL NOT NULL DEFAULT 0,
  purchase_date TEXT, maturity TEXT, status TEXT NOT NULL DEFAULT 'active'
);

-- ---------- SMS ----------
CREATE TABLE IF NOT EXISTS sms_templates (id INTEGER PRIMARY KEY, name TEXT NOT NULL, body TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sms_messages (
  id INTEGER PRIMARY KEY, to_phone TEXT NOT NULL, message TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued', response TEXT,
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
);

CREATE INDEX IF NOT EXISTS ix_bookings_dates ON bookings(check_in, check_out);
CREATE INDEX IF NOT EXISTS ix_items_booking ON booking_items(booking_id);
CREATE INDEX IF NOT EXISTS ix_tx_date ON transactions(date);
CREATE INDEX IF NOT EXISTS ix_sales_date ON sales(created_at);

-- ---------- live sync & login protection (shared by every server instance) ----------
CREATE TABLE IF NOT EXISTS live_events (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL,
  module TEXT NOT NULL, entity TEXT, action TEXT, label TEXT,
  by_name TEXT, by_role TEXT, by_id INTEGER
);
CREATE TABLE IF NOT EXISTS login_attempts (ip TEXT NOT NULL, at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS ix_login_attempts ON login_attempts(ip, at);
"""


def _local_modifier() -> str:
    """SQL time modifier giving hotel-local time on any server."""
    if not USE_LIBSQL and not ON_VERCEL:
        return "'localtime'"
    import datetime as _dt
    mins = int(_dt.datetime.now().astimezone().utcoffset().total_seconds() // 60)
    return f"'{mins:+d} minutes'"


def init_schema():
    with tx() as c:
        c.executescript(SCHEMA.replace("'localtime'", _local_modifier()))


def setting(key, default=None):
    v = scalar("SELECT value FROM settings WHERE key=?", (key,))
    return default if v is None else v


def next_number(prefix: str, table: str, column: str) -> str:
    """Daily running numbers like 20261204-4075 (same style as the old system)."""
    import datetime as _dt
    day = _dt.date.today().strftime("%Y%m%d")
    last = scalar(f"SELECT MAX(id) FROM {table}") or 0
    return f"{prefix}{day}-{4000 + last + 1}"
