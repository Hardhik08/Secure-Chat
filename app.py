"""Secure Chat: two people, moving dots, nothing kept.

Run with:  python app.py
"""
import json
import logging

from flask import Flask, render_template, request
from flask_socketio import SocketIO
from werkzeug.middleware.proxy_fix import ProxyFix

from chat.events import register_events
from chat.hub import Hub, Limiter
from config import from_env
from database.connection import Database
from database.utilsDB import Store

HEADERS = {
    "Content-Security-Policy": (
        "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; "
        "img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; "
        "frame-ancestors 'none'"
    ),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Permissions-Policy": "display-capture=(), camera=(), microphone=(), geolocation=()",
    "Cross-Origin-Opener-Policy": "same-origin",
}


def create_app(cfg):
    app = Flask(__name__)
    app.config["MAX_CONTENT_LENGTH"] = 16 * 1024
    if cfg.trusted_proxies:
        n = cfg.trusted_proxies
        app.wsgi_app = ProxyFix(app.wsgi_app, x_for=n, x_proto=n, x_host=n)

    # No cors_allowed_origins: only pages from this site may connect.
    socketio = SocketIO(
        app,
        async_mode="threading",
        ping_interval=5,
        ping_timeout=8,
        max_http_buffer_size=16 * 1024,
    )
    store = Store(Database(cfg))
    finish = register_events(socketio, Hub(), store, Limiter(), cfg)

    @app.get("/")
    def index():
        return render_template("index.html")

    @app.get("/demo")
    def demo():
        return render_template("demo.html")

    @app.post("/leave")
    def leave():
        """Sent by the browser as a tab closes, so the chat ends straight away."""
        try:
            data = json.loads(request.get_data(as_text=True))
            user, token = data["id"], data["token"]
        except (ValueError, KeyError, TypeError):
            return "", 400
        if store.check_token(user, token):
            finish(user, "closed")
        return "", 204

    @app.after_request
    def add_headers(response):
        response.headers.update(HEADERS)
        if request.endpoint != "static":
            response.headers["Cache-Control"] = "no-store"
        return response

    return app, socketio


def main():
    cfg = from_env()
    # The default server log writes every visitor's IP address. Keep errors only.
    logging.getLogger("werkzeug").setLevel(logging.ERROR)
    app, socketio = create_app(cfg)
    scheme = "https" if cfg.https else "http"
    print(f"Secure Chat is running at {scheme}://{cfg.host}:{cfg.port}", flush=True)
    options = {"ssl_context": "adhoc"} if cfg.https else {}
    socketio.run(app, host=cfg.host, port=cfg.port, allow_unsafe_werkzeug=True, **options)


if __name__ == "__main__":
    main()
