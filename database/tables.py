"""Table definitions.

There is deliberately no messages table. Every *_key column is a keyed hash of
an ID, never the ID itself (see utilsDB.Store). Deleting a user removes every
row that mentions them.
"""

TABLES = [
    """
    CREATE TABLE IF NOT EXISTS users (
        user_key   BINARY(32) PRIMARY KEY,
        token_hash BINARY(32) NOT NULL
    ) ENGINE=InnoDB
    """,
    # sender_key is unique: one outgoing request at a time.
    """
    CREATE TABLE IF NOT EXISTS requests (
        id           BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        sender_key   BINARY(32) NOT NULL UNIQUE,
        receiver_key BINARY(32) NOT NULL,
        expires_at   DATETIME(3) NOT NULL,
        FOREIGN KEY (sender_key)   REFERENCES users(user_key) ON DELETE CASCADE,
        FOREIGN KEY (receiver_key) REFERENCES users(user_key) ON DELETE CASCADE
    ) ENGINE=InnoDB
    """,
    # owner_key is unique: making a new link cancels the old one.
    """
    CREATE TABLE IF NOT EXISTS invites (
        token_hash BINARY(32) PRIMARY KEY,
        owner_key  BINARY(32) NOT NULL UNIQUE,
        expires_at DATETIME(3) NOT NULL,
        FOREIGN KEY (owner_key) REFERENCES users(user_key) ON DELETE CASCADE
    ) ENGINE=InnoDB
    """,
    """
    CREATE TABLE IF NOT EXISTS blocks (
        blocker_key BINARY(32) NOT NULL,
        blocked_key BINARY(32) NOT NULL,
        PRIMARY KEY (blocker_key, blocked_key),
        FOREIGN KEY (blocker_key) REFERENCES users(user_key) ON DELETE CASCADE,
        FOREIGN KEY (blocked_key) REFERENCES users(user_key) ON DELETE CASCADE
    ) ENGINE=InnoDB
    """,
]
