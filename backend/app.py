"""Hotel Manager — web server entry point.

Run:  python backend/app.py            (or run.bat on Windows)
"""
import os
import sys
import threading

sys.path.insert(0, os.path.dirname(__file__))

from fastapi import FastAPI, Request  # noqa: E402
from fastapi.responses import FileResponse, JSONResponse  # noqa: E402
from fastapi.staticfiles import StaticFiles  # noqa: E402

from auth import router as auth_router  # noqa: E402
from db import init_schema  # noqa: E402
from hotel import router as hotel_router  # noqa: E402
from resources import router as res_router  # noqa: E402
from seed import base_seed  # noqa: E402

FRONTEND = os.path.join(os.path.dirname(__file__), "..", "frontend")


_ready = False
_ready_lock = threading.Lock()


def ensure_ready():
    """Create tables and the first accounts once per server start.
    Done on the first request (Vercel does not run startup hooks reliably)."""
    global _ready
    if _ready:
        return
    with _ready_lock:
        if not _ready:
            init_schema()
            base_seed()
            _ready = True


# FastAPI telemetry clashes with Vercel's built-in tracing, so it is switched off.
app = FastAPI(title="Hotel Manager", docs_url=None, redoc_url=None, openapi_url=None,
              telemetry={"tracing": False, "metrics": False, "logs": False})
app.include_router(auth_router)
app.include_router(hotel_router)
app.include_router(res_router)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    if request.url.path.startswith("/api/") and not _ready:
        from starlette.concurrency import run_in_threadpool
        await run_in_threadpool(ensure_ready)
    resp = await call_next(request)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "same-origin"
    resp.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
    resp.headers["Content-Security-Policy"] = (
        "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; "
        "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
    if request.url.path.startswith("/api/"):
        resp.headers["Cache-Control"] = "no-store"
    if os.environ.get("HM_SECURE_COOKIES") == "1" or os.environ.get("VERCEL"):
        resp.headers["Strict-Transport-Security"] = "max-age=31536000"
    return resp


@app.exception_handler(ValueError)
async def value_error(_, exc):
    return JSONResponse({"detail": str(exc) or "Invalid value"}, status_code=400)


app.mount("/assets", StaticFiles(directory=os.path.join(FRONTEND, "assets")), name="assets")


@app.get("/{path:path}", include_in_schema=False)
def spa(path: str):
    if path.startswith("api/"):
        return JSONResponse({"detail": "Not found"}, status_code=404)
    return FileResponse(os.path.join(FRONTEND, "index.html"), headers={"Cache-Control": "no-cache"})


if __name__ == "__main__":
    import uvicorn
    host = os.environ.get("HM_HOST", "127.0.0.1")
    port = int(os.environ.get("HM_PORT", "8000"))
    print(f"\n  Hotel Manager running on http://{host}:{port}\n")
    uvicorn.run(app, host=host, port=port, proxy_headers=True, forwarded_allow_ips="127.0.0.1", log_level="warning")
