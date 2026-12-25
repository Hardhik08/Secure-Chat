"""Who is connected and who is talking to whom. Held in memory only."""
import threading
import time
from collections import deque


class Hub:
    def __init__(self):
        self._lock = threading.Lock()
        self._sid = {}  # user -> socket, or None while disconnected
        self._user = {}  # socket -> user
        self._peer = {}  # user -> user, both directions
        self._drops = {}  # user -> number of the latest disconnect

    def bind(self, user, sid):
        """Attach a socket to a user. Returns the socket it replaces, if any."""
        with self._lock:
            old = self._sid.get(user)
            if old:
                self._user.pop(old, None)
            self._sid[user] = sid
            self._user[sid] = user
            return old

    def user_for(self, sid):
        with self._lock:
            return self._user.get(sid)

    def sid_for(self, user):
        with self._lock:
            return self._sid.get(user)

    def peer_of(self, user):
        with self._lock:
            return self._peer.get(user)

    def drop(self, sid):
        """A socket went away. Returns (user, ticket), or None if it was stale."""
        with self._lock:
            user = self._user.pop(sid, None)
            if user is None:
                return None
            self._sid[user] = None
            self._drops[user] = self._drops.get(user, 0) + 1
            return user, self._drops[user]

    def still_gone(self, user, ticket):
        """True if the user has not come back since that particular drop."""
        with self._lock:
            return (
                user in self._sid
                and self._sid[user] is None
                and self._drops.get(user) == ticket
            )

    def is_free(self, user):
        with self._lock:
            return self._free(user)

    def _free(self, user):
        return self._sid.get(user) is not None and user not in self._peer

    def start_chat(self, a, b):
        with self._lock:
            if a == b or not self._free(a) or not self._free(b):
                return False
            self._peer[a], self._peer[b] = b, a
            return True

    def remove(self, user):
        """Forget a user and their chat partner. Returns [(user, socket), ...]."""
        with self._lock:
            if user not in self._sid:
                return []
            gone = [user]
            peer = self._peer.get(user)
            if peer:
                gone.append(peer)
            out = []
            for u in gone:
                sid = self._sid.pop(u, None)
                self._user.pop(sid, None)
                self._peer.pop(u, None)
                self._drops.pop(u, None)
                out.append((u, sid))
            return out


class Limiter:
    """Allow `count` actions per `seconds` for each key."""

    def __init__(self):
        self._lock = threading.Lock()
        self._hits = {}

    def allow(self, key, count, seconds):
        now = time.monotonic()
        with self._lock:
            if len(self._hits) > 10_000:
                self._hits = {k: q for k, q in self._hits.items() if q and q[-1] > now - 60}
            hits = self._hits.setdefault(key, deque())
            while hits and hits[0] <= now - seconds:
                hits.popleft()
            if len(hits) >= count:
                return False
            hits.append(now)
            return True
