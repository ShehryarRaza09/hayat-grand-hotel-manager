"""Live sync: every change is recorded, and each open screen checks for new
changes every few seconds (works on Vercel, where servers can't hold a
connection open).

When the Admin adds or edits something, the Manager's open page refreshes by
itself, and vice-versa. Each event says which module changed, so a screen only
reloads data that the viewer's role is allowed to see.
"""
import datetime as dt
import random

from db import connect, rows, scalar, tx


def broadcast(module: str, entity: str, action: str, by: dict | None = None, label: str = ""):
    at = dt.datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    vals = (at, module, entity, action, label, by["full_name"] if by else "", by["role"] if by else "", by["id"] if by else None)
    sql = "INSERT INTO live_events (at, module, entity, action, label, by_name, by_role, by_id) VALUES (?,?,?,?,?,?,?,?)"
    conn = connect()
    if conn.in_transaction:          # called inside a change: saved together with it
        conn.execute(sql, vals)
    else:
        with tx() as c:
            c.execute(sql, vals)
            if random.random() < 0.02:  # keep the table small
                c.execute("DELETE FROM live_events WHERE at < ?", ((dt.datetime.now() - dt.timedelta(days=2)).strftime("%Y-%m-%d %H:%M:%S"),))


def since(user: dict, after: int | None) -> dict:
    last = scalar("SELECT COALESCE(MAX(id), 0) FROM live_events") or 0
    if after is None or after > last:
        return {"last": last, "items": []}
    items = []
    for e in rows("SELECT * FROM live_events WHERE id > ? ORDER BY id LIMIT 200", (after,)):
        if e["module"] != "*" and not user["perms"].get(e["module"], {}).get("view"):
            continue
        items.append({"module": e["module"], "entity": e["entity"], "action": e["action"], "label": e["label"],
                      "by": e["by_name"], "by_role": e["by_role"], "by_id": e["by_id"]})
    return {"last": last, "items": items}
