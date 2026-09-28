#!/usr/bin/env python3
# /// script
# requires-python = ">=3.9"
# dependencies = ["cryptography>=42"]
# ///
"""Regenerate the cookie-store fixtures — synthetic Firefox and Brave
profiles for testing the shared browser-providers.py agent. No real profile
data ever touches this; values are fake.

Produces under tests/fixtures/:
- profile/: Firefox. cookies.sqlite + -wal with persistent cookies
  (serviceToken=v2:FIXTURE-token plus noise rows: other domain, expired
  token, container duplicate), a real SQLite WAL — written by a child that
  dies before checkpointing — rotating the token to v2:ROTATED-token, and a
  session store holding Cursor's session-scoped token (session cookies never
  reach cookies.sqlite).
- profile-brave/: Brave. A Cookies DB in the chromium layout whose values
  are genuinely AES-128-CBC encrypted (v10 blobs, 'peanuts' key) — proving
  the agent's PBKDF2/CBC path against real chromium ciphertext. The kwallet
  key is fixture-independent: the blobs use the fallback password on
  purpose.

Run:
    uv run tests/fixtures/generate.py
"""

import hashlib
import json
import os
import pathlib
import shutil
import sqlite3
import struct
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent

# Child that commits the rotation and dies without sqlite cleanup, leaving
# the -wal behind un-checkpointed — a real WAL with real checksums (a
# hand-built one is ignored by sqlite, which validates the checksum chain).
KEEP_WAL_SNIPPET = """
import os, sqlite3, sys
con = sqlite3.connect(sys.argv[1])
con.execute("UPDATE moz_cookies SET value = ? "
            "WHERE name = 'api-platform_serviceToken' AND originAttributes = ''",
            (sys.argv[2],))
con.commit()
os._exit(0)
"""

# The real Firefox layout (verified against a live profile): table
# moz_cookies, old-style rowid schema with an autoindex. Column access is
# name-driven, so newer schema variants need no code change.
SCHEMA = """CREATE TABLE moz_cookies (
    id INTEGER PRIMARY KEY,
    originAttributes TEXT NOT NULL DEFAULT '',
    name TEXT,
    value TEXT,
    host TEXT,
    path TEXT,
    expiry INTEGER,
    lastAccessed INTEGER,
    creationTime INTEGER,
    isSecure INTEGER,
    isHttpOnly INTEGER,
    inBrowserElement INTEGER DEFAULT 0,
    sameSite INTEGER,
    rawSameSite INTEGER,
    schemeMap INTEGER DEFAULT 0
)"""

FAR_FUTURE = 9999999999

# (name, value, host, originAttributes, expiry) — the serviceToken row uses
# the {TOKEN} placeholder so the WAL rotation can change only that value.
ROWS = [
    ("userId", "85292579", "platform.xiaomimimo.com", "", FAR_FUTURE),
    ("api-platform_serviceToken", "{TOKEN}", "platform.xiaomimimo.com", "", FAR_FUTURE),
    ("api-platform_ph", "ph-fixture", ".xiaomimimo.com", "", FAR_FUTURE),
    ("api-platform_slh", "slh-ünïcode", "platform.xiaomimimo.com", "", FAR_FUTURE),
    # noise: other domain, an expired mimo row, a container-tab duplicate
    ("session", "noise", ".example.com", "", FAR_FUTURE),
    ("api-platform_serviceToken", "expired-token", "platform.xiaomimimo.com", "", 1000),
    ("api-platform_serviceToken", "container-token", "platform.xiaomimimo.com",
     "^userContextId=3", FAR_FUTURE),
]

# Session-scoped cookies (sessionstore-backups/recovery.jsonlz4): the Cursor
# token lives ONLY here, plus an expired duplicate the reader must filter.
SESSION_COOKIES = [
    {"host": "cursor.com", "name": "WorkosCursorSessionToken",
     "value": "wst-fixture-7788", "path": "/", "secure": True, "httponly": True},
    {"host": ".cursor.com", "name": "WorkosCursorSessionToken",
     "value": "wst-expired", "path": "/", "expiry": 1000},
]


def make_db(token: str) -> bytes:
    fd, path = tempfile.mkstemp(suffix=".sqlite")
    os.close(fd)
    os.unlink(path)
    con = sqlite3.connect(path)
    # WAL mode leaves the wal-capable header on the fixture; the last
    # connection close checkpoints and removes the journal, and the test
    # ships its own hand-built WAL next to the file.
    con.execute("PRAGMA journal_mode=WAL")
    con.execute(SCHEMA)
    for name, value, host, oa, expiry in ROWS:
        con.execute(
            "INSERT INTO moz_cookies (originAttributes, name, value, host,"
            " path, expiry, lastAccessed, creationTime, isSecure, isHttpOnly,"
            " sameSite, rawSameSite, schemeMap) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (oa, name, value.replace("{TOKEN}", token), host, "/", expiry, 0, 0, 1, 1, 0, -1, 0),
        )
    con.commit()
    con.close()
    data = pathlib.Path(path).read_bytes()
    os.unlink(path)
    return data


def live_wal(db_bytes: bytes, token: str) -> bytes:
    """Run the rotation against a copy of the fixture DB in a child process
    that never closes the connection: the -wal survives with the rotated page
    while the main file bytes stay untouched (WAL mode never writes through)."""
    tmp = tempfile.mkdtemp()
    try:
        db = os.path.join(tmp, "cookies.sqlite")
        pathlib.Path(db).write_bytes(db_bytes)
        subprocess.run([sys.executable, "-c", KEEP_WAL_SNIPPET, db, token], check=True)
        wal = pathlib.Path(db + "-wal").read_bytes()
        return wal
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


def lz4_literal_block(data: bytes) -> bytes:
    """A valid LZ4 block that is all literals (no matches) — cheap to emit,
    fine for fixtures."""
    out = bytearray()
    n = len(data)
    if n < 15:
        out.append(n << 4)
    else:
        out.append(15 << 4)
        remaining = n - 15
        while remaining >= 255:
            out.append(255)
            remaining -= 255
        out.append(remaining)
    out += data
    return bytes(out)


def write_mozlz4(path: pathlib.Path, obj) -> None:
    payload = json.dumps(obj).encode()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b'mozLz40\0' + struct.pack('<I', len(payload)) +
                     lz4_literal_block(payload))


BRAVE_ROWS = [
    ("api-platform_serviceToken", "brave-mimo-token", "platform.xiaomimimo.com", FAR_FUTURE),
    ("userId", "85292579", "platform.xiaomimimo.com", FAR_FUTURE),
    ("api-platform_ph", "brave-ph", ".xiaomimimo.com", FAR_FUTURE),
    ("api-platform_slh", "brave-slh", "platform.xiaomimimo.com", FAR_FUTURE),
    ("WorkosCursorSessionToken", "brave-cursor-token", "cursor.com", FAR_FUTURE),
    ("session", "noise", ".example.com", FAR_FUTURE),
    ("api-platform_serviceToken", "expired-token", "platform.xiaomimimo.com", 1000),
]

# Chromium v10 blob: b'v10' + AES-128-CBC(value, PBKDF2-HMAC-SHA1('peanuts',
# 'saltysalt', 1 iter, 16B), IV=b' '*16, PKCS7).
CHROMIUM_SALT, CHROMIUM_IV = b'saltysalt', b' ' * 16


def chromium_encrypt(value: str, host: str, password: bytes = b'peanuts') -> bytes:
    """Chromium M131+ framing: plaintext = SHA256(host_key) + value, then
    AES-128-CBC with PBKDF2-HMAC-SHA1(password, 'saltysalt', 1 iter, 16B),
    spaces IV, PKCS7."""
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
    key = hashlib.pbkdf2_hmac('sha1', password, CHROMIUM_SALT, 1, 16)
    data = hashlib.sha256(host.encode()).digest() + value.encode()
    pad = 16 - len(data) % 16
    data += bytes([pad]) * pad
    enc = Cipher(algorithms.AES(key), modes.CBC(CHROMIUM_IV)).encryptor()
    return b'v10' + enc.update(data) + enc.finalize()


def make_brave_profile() -> None:
    profile = HERE / "profile-brave"
    shutil.rmtree(profile, ignore_errors=True)
    profile.mkdir(parents=True)
    con = sqlite3.connect(str(profile / "Cookies"))
    con.execute("CREATE TABLE cookies ("
                "creation_utc INTEGER NOT NULL, host_key TEXT NOT NULL, name TEXT NOT NULL, "
                "value TEXT NOT NULL, encrypted_value BLOB NOT NULL, path TEXT NOT NULL, "
                "expires_utc INTEGER NOT NULL, is_secure INTEGER NOT NULL, "
                "is_httponly INTEGER NOT NULL, last_access_utc INTEGER NOT NULL, "
                "has_expires INTEGER NOT NULL, is_persistent INTEGER NOT NULL)")
    epoch_1601_us = 11644473600000000
    for name, value, host, expiry in BRAVE_ROWS:
        expires_us = expiry * 1_000_000 + epoch_1601_us   # epoch-1601 µs
        con.execute("INSERT INTO cookies VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                    (0, host, name, "", chromium_encrypt(value, host), "/", expires_us, 1, 1, 0, 1, 1))
    con.commit()
    con.close()


def main() -> None:
    db = make_db("v2:FIXTURE-token")
    wal = live_wal(db, "v2:ROTATED-token")

    profile = HERE / "profile"
    shutil.rmtree(profile, ignore_errors=True)
    (profile / "sessionstore-backups").mkdir(parents=True)
    (profile / "cookies.sqlite").write_bytes(db)
    (profile / "cookies.sqlite-wal").write_bytes(wal)
    write_mozlz4(profile / "sessionstore-backups" / "recovery.jsonlz4",
                 {"version": ["sessionrestore", 1], "cookies": SESSION_COOKIES})

    make_brave_profile()

    for stale in ("cookies-fixture.sqlite", "cookies-fixture.sqlite-wal", "cookies-fixture.js"):
        (HERE / stale).unlink(missing_ok=True)
    print(f"wrote {profile}/ and {HERE}/profile-brave/ "
          f"(db {len(db)}B, wal {len(wal)}B)")


if __name__ == "__main__":
    main()
