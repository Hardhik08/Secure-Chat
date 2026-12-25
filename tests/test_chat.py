"""Server tests. They need a MySQL server they can create a database on:

    TEST_DB_PORT, TEST_DB_USER, TEST_DB_PASSWORD   (database: secure_chat_test)
"""
import json
import os
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import chat.events as events  # noqa: E402
from app import create_app  # noqa: E402
from config import Config  # noqa: E402
from database.connection import Database  # noqa: E402
from database.utilsDB import clean_id, new_id  # noqa: E402

if "TEST_DB_PORT" not in os.environ:
    pytest.skip("set TEST_DB_PORT to run the server tests", allow_module_level=True)

CFG = Config(
    db_port=int(os.environ["TEST_DB_PORT"]),
    db_user=os.environ.get("TEST_DB_USER", "root"),
    db_password=os.environ.get("TEST_DB_PASSWORD", ""),
    db_name="secure_chat_test",
    chat_grace=0.4,
    idle_grace=0.4,
)


class Person:
    def __init__(self, app, socketio, **resume):
        self.app, self.socketio = app, socketio
        self.client = socketio.test_client(app)
        self.hello = self.ask("hello", resume)
        self.id = self.hello.get("id") or resume.get("id")
        self.token = self.hello.get("token") or resume.get("token")

    def ask(self, event, data=None):
        return self.client.emit(event, data or {}, callback=True)

    def got(self, name):
        return [e["args"][0] for e in self.client.get_received() if e["name"] == name]

    def lose_connection(self):
        self.socketio.server._handle_eio_disconnect(self.client.eio_sid, "transport close")


@pytest.fixture
def join():
    # Every test client shares one address, so give each test fresh limits.
    app, socketio = create_app(CFG)
    return lambda **resume: Person(app, socketio, **resume)


def chatting(join):
    a, b = join(), join()
    assert a.ask("send_request", {"to": b.id})["ok"]
    request = b.got("request")[0]
    assert b.ask("answer_request", {"id": request["id"], "answer": "accept"})["ok"]
    assert a.got("chat_started") == [{"peer": b.id, "initiator": True}]
    assert b.got("chat_started") == [{"peer": a.id, "initiator": False}]
    return a, b


def rows(table):
    with Database(CFG).cursor() as cur:
        cur.execute(f"SELECT * FROM {table}")
        return cur.fetchall()


def test_ids_are_16_letters_and_digits():
    ids = {new_id() for _ in range(2000)}
    assert len(ids) == 2000
    for value in ids:
        assert len(value) == 16 and value.isalnum() and value.isascii()
        assert any(c.isdigit() for c in value) and any(c.isalpha() for c in value)


def test_typed_ids_are_cleaned():
    value = new_id()
    spaced = " ".join(value[i : i + 4] for i in range(0, 16, 4)).lower()
    assert clean_id(spaced) == value
    for bad in (None, 5, "", value[:-1], value + "A", value[:-1] + "0", "x" * 9999):
        assert clean_id(bad) is None


def test_messages_flow_only_after_acceptance(join):
    a, b = join(), join()
    message = {"kind": "msg", "n": 1, "data": "sealed"}
    assert a.ask("relay", message)["error"] == "no_chat"
    a.ask("send_request", {"to": b.id})
    assert a.ask("relay", message)["error"] == "no_chat"
    request = b.got("request")[0]
    b.ask("answer_request", {"id": request["id"], "answer": "accept"})
    assert a.ask("relay", message)["ok"] and b.got("relay") == [message]
    assert b.ask("relay", message)["ok"] and a.got("relay") == [message]


def test_nobody_else_can_answer_a_request(join):
    a, b, thief = join(), join(), join()
    a.ask("send_request", {"to": b.id})
    request = b.got("request")[0]
    for person in (thief, a):
        reply = person.ask("answer_request", {"id": request["id"], "answer": "accept"})
        assert reply["error"] == "gone"
    assert a.got("chat_started") == []


def test_outsiders_cannot_reach_a_chat(join):
    a, b = chatting(join)
    c = join()
    assert c.ask("send_request", {"to": a.id})["error"] == "unavailable"
    assert c.ask("relay", {"kind": "msg", "n": 1, "data": "x"})["error"] == "no_chat"
    assert a.got("relay") == [] and b.got("relay") == []


def test_decline_and_block(join):
    a, b = join(), join()
    a.ask("send_request", {"to": b.id})
    b.ask("answer_request", {"id": b.got("request")[0]["id"], "answer": "decline"})
    assert len(a.got("request_refused")) == 1
    assert a.ask("send_request", {"to": b.id})["ok"]
    b.ask("answer_request", {"id": b.got("request")[0]["id"], "answer": "block"})
    assert a.ask("send_request", {"to": b.id}) == a.ask("send_request", {"to": new_id()})
    assert b.got("request") == []


def test_cancel_leaves_incoming_requests_alone(join):
    a, b, c = join(), join(), join()
    a.ask("send_request", {"to": b.id})
    c.ask("send_request", {"to": a.id})
    incoming = a.got("request")[0]
    a.ask("cancel_request")
    assert len(b.got("request_gone")) == 1
    assert c.got("request_refused") == []
    assert a.ask("answer_request", {"id": incoming["id"], "answer": "accept"})["ok"]


def test_requests_expire(join, monkeypatch):
    monkeypatch.setattr(CFG, "request_ttl", 0)
    a, b = join(), join()
    a.ask("send_request", {"to": b.id})
    request = b.got("request")[0]
    time.sleep(0.05)
    assert b.ask("answer_request", {"id": request["id"], "answer": "accept"})["error"] == "gone"


def test_invite_works_once_and_still_needs_acceptance(join):
    a, b, c = join(), join(), join()
    token = a.ask("create_invite")["token"]
    assert b.ask("use_invite", {"token": token})["ok"]
    assert b.got("chat_started") == []
    assert a.got("request")[0]["from"] == b.id
    assert c.ask("use_invite", {"token": token})["error"] == "unavailable"


def test_closing_ends_both_sides_at_once(join):
    a, b = chatting(join)
    a.client.disconnect()
    assert b.got("over") == [{"by_you": False, "reason": "closed"}]
    assert b.ask("send_request", {"to": new_id()})["error"] == "no_session"
    assert rows("users") == []


def test_tab_close_beacon(join):
    a, b = chatting(join)
    http = a.app.test_client()
    assert http.post("/leave", data=json.dumps({"id": a.id, "token": "wrong"})).status_code == 204
    assert b.got("over") == []
    http.post("/leave", data=json.dumps({"id": a.id, "token": a.token}))
    assert b.got("over") == [{"by_you": False, "reason": "closed"}]
    for junk in ("", "[]", "3", '{"id": 1}'):
        assert http.post("/leave", data=junk).status_code == 400


def test_short_drop_can_come_back(join):
    a, b = chatting(join)
    a.lose_connection()
    assert len(b.got("peer_away")) == 1
    assert b.ask("relay", {"kind": "msg", "n": 1, "data": "x"})["error"] == "away"
    back = join(id=a.id, token=a.token)
    assert back.hello == {"ok": True, "in_chat": True}
    assert len(b.got("peer_back")) == 1
    time.sleep(0.7)
    assert b.ask("relay", {"kind": "msg", "n": 1, "data": "x"})["ok"]
    assert back.got("relay") == [{"kind": "msg", "n": 1, "data": "x"}]


def test_long_drop_ends_both(join):
    a, b = chatting(join)
    a.lose_connection()
    time.sleep(0.9)
    assert b.got("over") == [{"by_you": False, "reason": "lost"}]
    assert join(id=a.id, token=a.token).hello["error"] == "no_session"
    assert rows("users") == []


def test_id_cannot_be_taken_without_its_token(join):
    a = join()
    assert join(id=a.id, token="guess").hello["error"] == "no_session"
    assert a.ask("create_invite")["ok"]


def test_database_never_sees_messages_or_plain_ids(join):
    a, b = chatting(join)
    c, d = join(), join()
    c.ask("send_request", {"to": d.id})
    c.ask("create_invite")
    a.ask("relay", {"kind": "msg", "n": 1, "data": "UNIQUE-MARKER"})
    with Database(CFG).cursor() as cur:
        cur.execute("SHOW TABLES")
        tables = sorted(row[0] for row in cur.fetchall())
    assert tables == ["blocks", "invites", "requests", "users"]
    everything = b"".join(bytes(str(v), "utf8") if not isinstance(v, (bytes, bytearray)) else bytes(v)
                          for t in tables for row in rows(t) for v in row)
    for secret in (a.id, b.id, c.id, d.id, a.token, "UNIQUE-MARKER"):
        assert secret.encode() not in everything
    # The accepted request is gone too, so there is no record of who talked.
    assert len(rows("requests")) == 1


def test_bad_input_is_refused(join):
    a, _ = chatting(join)
    for bad in (
        None, [], "x", {"kind": "evil", "n": 1, "data": "x"}, {"kind": "msg", "n": "1", "data": "x"},
        {"kind": "msg", "n": 1, "data": 5}, {"kind": "msg", "n": 1, "data": "x" * (events.MAX_RELAY + 1)},
    ):
        assert a.ask("relay", bad)["error"] == "bad_request"
    assert a.ask("answer_request", {"id": "1 OR 1=1", "answer": "accept"})["error"] == "bad_request"


def test_limits(join):
    a = join()
    replies = [a.ask("send_request", {"to": new_id()})["error"] for _ in range(11)]
    assert replies == ["unavailable"] * 10 + ["slow_down"]


def test_page_headers(join):
    http = join().app.test_client()
    page = http.get("/")
    assert page.status_code == 200
    assert "script-src 'self'" in page.headers["Content-Security-Policy"]
    assert page.headers["Cache-Control"] == "no-store"
