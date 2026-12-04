"""Maintenance commands.

Local install: run them on the server. Vercel + Turso: run them on any computer
whose .env holds TURSO_DATABASE_URL and TURSO_AUTH_TOKEN (the live database).
This is also how to recover if the admin forgets their password.

  python backend/manage.py demo                 add fictional demo data (empty system only)
  python backend/manage.py reset-password admin  set a new password for a user (prints it)
  python backend/manage.py approve-devices admin approve every pending computer of a user
  python backend/manage.py device-lock off       turn computer approval off/on
  python backend/manage.py backup                copy the database to data/backups/
"""
import datetime as dt
import os
import shutil
import sys

sys.path.insert(0, os.path.dirname(__file__))
from db import DB_PATH, TURSO_URL, connect, init_schema, row, rows, scalar, tx  # noqa: E402
from seed import _password, base_seed, demo_seed  # noqa: E402
from security import hash_password  # noqa: E402


def main(argv):
    init_schema()
    base_seed()
    cmd = argv[1] if len(argv) > 1 else ""
    if cmd == "demo":
        if scalar("SELECT COUNT(*) FROM bookings"):
            print("Bookings already exist — demo data is only for an empty system.")
            return
        demo_seed()
    elif cmd == "reset-password" and len(argv) > 2:
        u = row("SELECT * FROM users WHERE username=?", (argv[2],))
        if not u:
            print("No such user"); return
        pw = _password(16)
        with tx() as c:
            c.execute("UPDATE users SET password_hash=?, must_change_password=1, failed_attempts=0, locked_until=NULL, totp_secret=NULL WHERE id=?",
                      (hash_password(pw, u["role"]), u["id"]))
            c.execute("DELETE FROM sessions WHERE user_id=?", (u["id"],))
        print(f"New temporary password for {u['username']}: {pw}\n(2-step verification was also switched off for this user.)")
    elif cmd == "approve-devices" and len(argv) > 2:
        with tx() as c:
            n = c.execute("UPDATE devices SET status='approved' WHERE status='pending' AND user_id=(SELECT id FROM users WHERE username=?)",
                          (argv[2],)).rowcount
        print(f"Approved {n} computer(s).")
    elif cmd == "device-lock" and len(argv) > 2:
        with tx() as c:
            c.execute("INSERT OR REPLACE INTO settings VALUES ('device_lock', ?)", ("0" if argv[2] == "off" else "1",))
        print(f"Computer approval is now {'off' if argv[2] == 'off' else 'on'}.")
    elif cmd == "backup":
        dest = os.path.join(os.path.dirname(os.path.abspath(DB_PATH)), "backups")
        os.makedirs(dest, exist_ok=True)
        import sqlite3
        target = os.path.join(dest, f"hotel-{dt.datetime.now():%Y%m%d-%H%M%S}.db")
        if TURSO_URL:  # copy every table from the hosted database into a local file
            out = sqlite3.connect(target)
            for t in rows("SELECT name, sql FROM sqlite_master WHERE type='table' AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%'"):
                out.execute(t["sql"])
                data = [tuple(r) for r in connect().execute(f'SELECT * FROM "{t['name']}"').fetchall()]
                if data:
                    out.executemany(f'INSERT INTO "{t['name']}" VALUES ({",".join("?" * len(data[0]))})', data)
            out.commit(); out.close()
            print(f"Backup saved: {target}")
            return
        src = sqlite3.connect(DB_PATH)
        out = sqlite3.connect(target)
        src.backup(out)
        out.close(); src.close()
        print(f"Backup saved: {target}")
    else:
        print(__doc__)


if __name__ == "__main__":
    main(sys.argv)
