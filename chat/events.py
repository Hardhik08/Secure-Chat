"""Socket events.

The server decides who a socket belongs to; it never trusts an ID sent by the
browser. Chat traffic arrives already encrypted and is passed straight on.
"""
from flask import request
from flask_socketio import SocketIO, disconnect

from database.utilsDB import clean_id

# What two browsers may pass to each other through 'relay'.
RELAY_KINDS = {"commit", "key", "reveal", "msg", "got", "read"}
MAX_RELAY = 8192


def register_events(socketio: SocketIO, hub, store, limiter, cfg):
    def tell(user, event, data=None):
        sid = hub.sid_for(user) if user else None
        if sid:
            socketio.emit(event, data or {}, to=sid)

    def withdraw(user):
        """Cancel every pending request involving this user."""
        for request_id, sender, receiver in store.clear_requests(user):
            if sender == user:
                tell(receiver, "request_gone", {"id": request_id})
            else:
                tell(sender, "request_refused")

    def finish(user, reason):
        """End a user's session and, if they are chatting, their partner's too."""
        for gone, sid in hub.remove(user):
            withdraw(gone)
            store.delete_user(gone)
            if sid:
                socketio.emit("over", {"by_you": gone == user, "reason": reason}, to=sid)

    def expire(user, ticket, seconds):
        socketio.sleep(seconds)
        if hub.still_gone(user, ticket):
            finish(user, "lost")

    def on(event):
        """Register a handler that gets (user, data) and only runs for known users."""

        def wrap(handler):
            @socketio.on(event)
            def inner(data=None):
                user = hub.user_for(request.sid)
                if user is None:
                    return {"ok": False, "error": "no_session"}
                return handler(user, data if isinstance(data, dict) else {})

            return handler

        return wrap

    @socketio.on("hello")
    def hello(data=None):
        """Get a new ID, or reclaim one after a dropped connection."""
        data = data if isinstance(data, dict) else {}
        if hub.user_for(request.sid):
            return {"ok": False, "error": "already"}

        if data.get("id"):
            user = data["id"]
            if not limiter.allow(("resume", request.remote_addr), 60, 60):
                return {"ok": False, "error": "slow_down"}
            if not store.check_token(user, data.get("token")):
                return {"ok": False, "error": "no_session"}
            old = hub.bind(user, request.sid)
            if old:
                disconnect(old)
            tell(hub.peer_of(user), "peer_back")
            return {"ok": True, "in_chat": hub.peer_of(user) is not None}

        if not limiter.allow(("new", request.remote_addr), 20, 60):
            return {"ok": False, "error": "slow_down"}
        user, token = store.create_user()
        hub.bind(user, request.sid)
        return {"ok": True, "id": user, "token": token}

    @socketio.on("disconnect")
    def dropped(reason=None):
        lost = hub.drop(request.sid)
        if lost is None:
            return
        user, ticket = lost
        if reason == SocketIO.reason.CLIENT_DISCONNECT:
            finish(user, "closed")
            return
        peer = hub.peer_of(user)
        tell(peer, "peer_away")
        grace = cfg.chat_grace if peer else cfg.idle_grace
        socketio.start_background_task(expire, user, ticket, grace)

    def ask(sender, receiver):
        # One answer for offline, busy, blocked and made-up IDs, so nobody can
        # use requests to find out which it was.
        no = {"ok": False, "error": "unavailable"}
        if not receiver or receiver == sender:
            return no
        if not hub.is_free(sender) or not hub.is_free(receiver):
            return no
        request_id = store.create_request(sender, receiver, cfg.request_ttl)
        if request_id is None:
            return no
        tell(receiver, "request", {"id": request_id, "from": sender, "expires_in": cfg.request_ttl})
        return {"ok": True, "expires_in": cfg.request_ttl}

    @on("send_request")
    def send_request(user, data):
        if not limiter.allow(("ask", request.remote_addr), 10, 60):
            return {"ok": False, "error": "slow_down"}
        return ask(user, clean_id(data.get("to")))

    @on("cancel_request")
    def cancel_request(user, data):
        for request_id, _, receiver in store.clear_requests(user, sent_only=True):
            tell(receiver, "request_gone", {"id": request_id})
        return {"ok": True}

    @on("answer_request")
    def answer_request(user, data):
        request_id, answer = data.get("id"), data.get("answer")
        if not isinstance(request_id, int) or answer not in ("accept", "decline", "block"):
            return {"ok": False, "error": "bad_request"}
        sender = store.take_request(request_id, user)
        if sender is None:
            return {"ok": False, "error": "gone"}
        if answer == "block":
            store.block(user, sender)
        if answer != "accept":
            tell(sender, "request_refused")
            return {"ok": True}
        if not hub.start_chat(sender, user):
            return {"ok": False, "error": "gone"}
        withdraw(user)
        withdraw(sender)
        tell(user, "chat_started", {"peer": sender, "initiator": False})
        tell(sender, "chat_started", {"peer": user, "initiator": True})
        return {"ok": True}

    @on("create_invite")
    def create_invite(user, data):
        if not limiter.allow(("invite", user), 10, 60):
            return {"ok": False, "error": "slow_down"}
        return {
            "ok": True,
            "token": store.create_invite(user, cfg.invite_ttl),
            "expires_in": cfg.invite_ttl,
        }

    @on("use_invite")
    def use_invite(user, data):
        """Opening a link sends a request; its owner still has to accept."""
        if not limiter.allow(("use", request.remote_addr), 10, 60):
            return {"ok": False, "error": "slow_down"}
        return ask(user, store.use_invite(data.get("token")))

    @on("relay")
    def relay(user, data):
        peer = hub.peer_of(user)
        if peer is None:
            return {"ok": False, "error": "no_chat"}
        kind, n, body = data.get("kind"), data.get("n"), data.get("data")
        if (
            kind not in RELAY_KINDS
            or not isinstance(n, int)
            or not isinstance(body, str)
            or len(body) > MAX_RELAY
        ):
            return {"ok": False, "error": "bad_request"}
        if not limiter.allow(("relay", user), 100, 10):
            return {"ok": False, "error": "slow_down"}
        if hub.sid_for(peer) is None:
            return {"ok": False, "error": "away"}
        tell(peer, "relay", {"kind": kind, "n": n, "data": body})
        return {"ok": True}

    return finish
