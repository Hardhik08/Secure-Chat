"""MySQL connection pool."""
import threading
from contextlib import contextmanager

import mysql.connector
from mysql.connector.pooling import MySQLConnectionPool

from database.tables import TABLES

POOL_SIZE = 8


class Database:
    def __init__(self, cfg):
        login = {
            "host": cfg.db_host,
            "port": cfg.db_port,
            "user": cfg.db_user,
            "password": cfg.db_password,
        }
        self._create_database(login, cfg.db_name)
        self._pool = MySQLConnectionPool(
            pool_name="secure_chat", pool_size=POOL_SIZE, database=cfg.db_name, **login
        )
        # The pool raises when it is empty; waiting for a free slot is kinder.
        self._slots = threading.BoundedSemaphore(POOL_SIZE)
        with self.cursor() as cur:
            for statement in TABLES:
                cur.execute(statement)

    @staticmethod
    def _create_database(login, name):
        conn = mysql.connector.connect(**login)
        try:
            cur = conn.cursor()
            cur.execute("SHOW DATABASES LIKE %s", (name.replace("_", r"\_"),))
            if cur.fetchone() is None:
                cur.execute(f"CREATE DATABASE `{name}` CHARACTER SET utf8mb4")
            cur.close()
        finally:
            conn.close()

    @contextmanager
    def cursor(self):
        """One transaction: commits on success, rolls back on any error."""
        with self._slots:
            conn = self._pool.get_connection()
            try:
                cur = conn.cursor()
                try:
                    yield cur
                    conn.commit()
                finally:
                    cur.close()
            except BaseException:
                conn.rollback()
                raise
            finally:
                conn.close()
