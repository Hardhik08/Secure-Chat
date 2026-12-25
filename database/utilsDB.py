"""All SQL lives here.

MySQL keeps its own logs, so a deleted row can survive in a log file. To stop
those logs from showing who contacted whom, IDs are stored only as HMACs made
with a key that exists in this process's memory and changes on every start.
"""
import hashlib
import hmac
import secrets
import threading

from mysql.connector import IntegrityError

ID_LENGTH = 16
# No 0/O or 1/I, so an ID can be read aloud or copied by hand.
ID_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def new_id() -> str:
    while True:
        value = "".join(secrets.choice(ID_ALPHABET) for _ in range(ID_LENGTH))
        if any(c.isdigit() for c in value) and any(c.isalpha() for c in value):
            return value


def clean_id(value) -> str | None:
    """Accept an ID typed with spaces, dashes or lower case."""
    if not isinstance(value, str) or len(value) > 64:
        return None
    value = "".join(c for c in value.upper() if c not in " -")
    if len(value) == ID_LENGTH and all(c in ID_ALPHABET for c in value):
        return value
    return None


def _token_hash(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


class Store:
    def __init__(self, db):
        self._db = db
        self._pepper = secrets.token_bytes(32)
        self._names = {}  # user_key -> ID, for users who exist right now
        self._lock = threading.Lock()
        # IDs never outlive the server process.
        with db.cursor() as cur:
            cur.execute("DELETE FROM users")

    def _key(self, user_id: str) -> bytes:
        return hmac.digest(self._pepper, user_id.encode(), "sha256")

    def _name(self, key) -> str | None:
        with self._lock:
            return self._names.get(bytes(key))

    # users

    def create_user(self) -> tuple[str, str]:
        user_id, token = new_id(), secrets.token_urlsafe(32)
        key = self._key(user_id)
        with self._db.cursor() as cur:
            cur.execute(
                "INSERT INTO users (user_key, token_hash) VALUES (%s, %s)",
                (key, _token_hash(token)),
            )
        with self._lock:
            self._names[key] = user_id
        return user_id, token

    def check_token(self, user_id, token) -> bool:
        if not isinstance(user_id, str) or not isinstance(token, str):
            return False
        with self._db.cursor() as cur:
            cur.execute(
                "SELECT token_hash FROM users WHERE user_key = %s", (self._key(user_id),)
            )
            row = cur.fetchone()
        return row is not None and hmac.compare_digest(bytes(row[0]), _token_hash(token))

    def delete_user(self, user_id: str):
        key = self._key(user_id)
        with self._db.cursor() as cur:
            cur.execute("DELETE FROM users WHERE user_key = %s", (key,))
        with self._lock:
            self._names.pop(key, None)

    # requests

    def create_request(self, sender: str, receiver: str, ttl: int) -> int | None:
        """Return the request number, or None if it can't be made."""
        s, r = self._key(sender), self._key(receiver)
        try:
            with self._db.cursor() as cur:
                cur.execute(
                    "DELETE FROM requests WHERE sender_key = %s AND expires_at <= UTC_TIMESTAMP(3)",
                    (s,),
                )
                cur.execute(
                    "SELECT 1 FROM blocks WHERE blocker_key = %s AND blocked_key = %s", (r, s)
                )
                if cur.fetchone():
                    return None
                cur.execute(
                    "INSERT INTO requests (sender_key, receiver_key, expires_at) "
                    "VALUES (%s, %s, UTC_TIMESTAMP(3) + INTERVAL %s SECOND)",
                    (s, r, ttl),
                )
                return cur.lastrowid
        except IntegrityError:
            return None  # already has a request out, or the receiver just left

    def take_request(self, request_id: int, receiver: str) -> str | None:
        """Use up a live request addressed to `receiver`; return its sender."""
        with self._db.cursor() as cur:
            cur.execute(
                "SELECT sender_key FROM requests WHERE id = %s AND receiver_key = %s "
                "AND expires_at > UTC_TIMESTAMP(3) FOR UPDATE",
                (request_id, self._key(receiver)),
            )
            row = cur.fetchone()
            if row is None:
                return None
            cur.execute("DELETE FROM requests WHERE id = %s", (request_id,))
        return self._name(row[0])

    def clear_requests(self, user_id: str, sent_only=False) -> list[tuple]:
        """Remove a user's requests; return each as (id, sender, receiver)."""
        key = self._key(user_id)
        # With sent_only, both halves of the OR check the sender.
        other = "sender_key" if sent_only else "receiver_key"
        with self._db.cursor() as cur:
            cur.execute(
                "SELECT id, sender_key, receiver_key FROM requests "
                f"WHERE sender_key = %s OR {other} = %s FOR UPDATE",
                (key, key),
            )
            rows = cur.fetchall()
            for row in rows:
                cur.execute("DELETE FROM requests WHERE id = %s", (row[0],))
        return [(row[0], self._name(row[1]), self._name(row[2])) for row in rows]

    # invites

    def create_invite(self, owner: str, ttl: int) -> str:
        token = secrets.token_urlsafe(16)
        with self._db.cursor() as cur:
            cur.execute(
                "REPLACE INTO invites (token_hash, owner_key, expires_at) "
                "VALUES (%s, %s, UTC_TIMESTAMP(3) + INTERVAL %s SECOND)",
                (_token_hash(token), self._key(owner), ttl),
            )
        return token

    def use_invite(self, token) -> str | None:
        """Use up an invite; return its owner. Works once."""
        if not isinstance(token, str):
            return None
        hashed = _token_hash(token)
        with self._db.cursor() as cur:
            cur.execute(
                "SELECT owner_key FROM invites WHERE token_hash = %s "
                "AND expires_at > UTC_TIMESTAMP(3) FOR UPDATE",
                (hashed,),
            )
            row = cur.fetchone()
            if row is None:
                return None
            cur.execute("DELETE FROM invites WHERE token_hash = %s", (hashed,))
        return self._name(row[0])

    # blocks

    def block(self, blocker: str, blocked: str):
        with self._db.cursor() as cur:
            cur.execute(
                "INSERT IGNORE INTO blocks (blocker_key, blocked_key) VALUES (%s, %s)",
                (self._key(blocker), self._key(blocked)),
            )
