#!/usr/bin/env python3
# /// script
# requires-python = ">=3.9"
# dependencies = ["cryptography>=42", "lz4>=4"]
# ///
"""Browser-session provider agent for Wick.

The single implementation behind wick's cookie-based providers: find the
provider's session in the local browser, call its usage endpoints, and print
the result as one JSON line. The desktop widgets (plasma/gnome) only config,
display, and run this script — all quota logic lives here. That split is not
just tidy: Qt's XHR refuses to send Cookie headers, so the plasma widget
could never make these calls itself.

This is the single source of truth: the plasma install and gnome zip recipes
copy it into their packages from shared/. It is a uv single-file script
(PEP 723): the widgets run it via `uv run`, which provisions the declared
dependencies (cryptography for the browser cookie crypto, lz4 for Firefox's
session store) into an on-demand environment — nothing needs to be installed
into the system python. A plain `python3 browser-providers.py` also works
when those two packages happen to be importable.

Usage:
  browser-providers.py --provider mimo [--cookie PASTED] [--profile DIR] [--cookie-only]

Output protocol (one line on stdout, exit 0 — the answer line is the
protocol; the frontends read the LAST non-empty line, tolerating tool noise):
  default       JSON usage: {"id", "plan", "current": {used, limit, percent,
                resetsAt, label}, ...}  or  {"error": "..."}
  --cookie-only the Cookie header (used by the fixture tests)

The browser scan never asks which browser: every profile root in BROWSERS is
probed and the first one that actually holds the session answers. Firefox
profiles merge two sources — cookies.sqlite (+WAL) for persisted cookies and
the session store (recovery.jsonlz4, rewritten every ~15s) for session-scoped
cookies, which Firefox never writes to cookies.sqlite at all (this is where
live console sessions live).

Extending: one PROVIDERS fetch function + one entry in the SPEC table. For
browsers beyond Firefox and Brave, one BROWSERS entry.
"""
import argparse
import glob
import hashlib
import json
import os
import re
import shutil
import sqlite3
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from contextlib import contextmanager
from datetime import datetime, timezone

from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
import lz4.block

TIMEOUT_S = 20
USER_AGENT = 'Mozilla/5.0 (X11; Linux) Wick-usage-agent'

PROVIDERS = {}


def provider(pid):
    def wrap(fn):
        fn.PROVIDER = pid
        PROVIDERS[pid] = fn
        return fn
    return wrap


# --- browser adapters ----------------------------------------------------------
#
# Each entry: 'profiles' → profile dirs to try, 'rows' → (name, value,
# container) tuples for one profile (None when unreadable). Browsers are
# tried in order and the first profile holding a usable session wins.

FIREFOX_ROOTS = ('.mozilla/firefox', '.config/mozilla/firefox',
                 '.var/app/org.mozilla.firefox/.mozilla/firefox')

# Chromium family (Brave here): cookie DBs are SQLite with the value
# encrypted. On KDE the os_crypt secrets live in KWallet, read via
# kwallet-query (libsecret/secret-tool would be the GNOME variant).
BRAVE_ROOTS = ('.config/BraveSoftware/Brave-Browser',
               '.var/app/com.brave.Browser/config/BraveSoftware/Brave-Browser')
KEYRING_ENV = {
    'brave': {'folder': 'Brave Keys', 'entry': 'Brave Safe Storage'},
}


def firefox_profiles():
    home = os.path.expanduser('~')
    profiles = []
    for root in FIREFOX_ROOTS:
        for path in sorted(glob.glob(os.path.join(home, root, '*'))):
            if os.path.isdir(path):
                profiles.append(path)
    return profiles


@contextmanager
def with_store_copy(db_path):
    """Context manager: a temp copy of the store (+ its -wal) to read from."""
    tmp = tempfile.mkdtemp(prefix='wick-cookies-')
    try:
        copy = os.path.join(tmp, os.path.basename(db_path))
        shutil.copy(db_path, copy)
        wal = db_path + '-wal'
        if os.path.exists(wal):
            shutil.copy(wal, copy + '-wal')
        yield copy
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


# Session-scoped cookies never reach cookies.sqlite — Firefox keeps them in
# memory and mirrors them into the session store instead: recovery.jsonlz4 is
# rewritten every ~15s while the browser runs, previous.jsonlz4 at shutdown,
# sessionstore.jsonlz4 for a closed-clean session.
SESSION_STORE_FILES = ('sessionstore-backups/recovery.jsonlz4',
                       'sessionstore-backups/previous.jsonlz4',
                       'sessionstore.jsonlz4')


def read_mozlz4_json(path):
    """mozLz4 = 8-byte magic + u32 uncompressed size + a raw LZ4 block."""
    data = open(path, 'rb').read()
    if data[:8] != b'mozLz40\0':
        raise ValueError('not a mozLz4 file')
    size = int.from_bytes(data[8:12], 'little')
    return json.loads(lz4.block.decompress(data[12:], uncompressed_size=size))


def host_matches(spec, host):
    suffix = spec['host_like'][1:]   # '%.example.com' -> '.example.com'
    return host in spec['hosts'] or host.endswith(suffix)


def sqlite_rows(db_path, spec, now):
    """Persisted cookies from cookies.sqlite → (name, value, container)
    rows; None when the store is unreadable or has no cookie table."""
    names_sql = ','.join('?' * len(spec['names']))
    hosts_sql = ','.join('?' * len(spec['hosts']))
    try:
        with with_store_copy(db_path) as copy:
            con = sqlite3.connect(copy)
            try:
                for table in ('moz_cookies', 'cookies'):
                    try:
                        raw = con.execute(
                            f'SELECT name, value, host, originAttributes FROM {table} '
                            f'WHERE name IN ({names_sql}) '
                            f'AND (host IN ({hosts_sql}) OR host LIKE ?) '
                            'AND (expiry <= 0 OR expiry > ?)',
                            (*spec['names'], *spec['hosts'], spec['host_like'], now),
                        ).fetchall()
                        break
                    except sqlite3.OperationalError:
                        continue   # no such table → try the other name
                else:
                    return None
            finally:
                con.close()
    except (OSError, sqlite3.Error):
        return None
    return [(name, value, container) for name, value, _host, container in raw]


def session_store_rows(profile, spec, now):
    """Session cookies for one profile from the freshest readable session
    store file → (name, value, '') rows ('' = default container)."""
    for rel in SESSION_STORE_FILES:
        path = os.path.join(profile, rel)
        if not os.path.isfile(path):
            continue
        try:
            state = read_mozlz4_json(path)
        except (OSError, ValueError, json.JSONDecodeError):
            continue   # torn write (rewritten every ~15s) — try the next file
        rows = []
        for cookie in state.get('cookies') or []:
            name = str(cookie.get('name') or '')
            host = str(cookie.get('host') or '')
            value = str(cookie.get('value') or '')
            if name not in spec['names'] or not value:
                continue
            if not host_matches(spec, host):
                continue
            expiry = cookie.get('expiry')
            if expiry and expiry <= now:
                continue
            rows.append((name, value, ''))
        if rows:
            return rows
    return None


def firefox_rows(profile, spec, now):
    """Combined (name, value, container) view of one profile: session-store
    rows first (freshest for session-scoped cookies, and dedupe in
    build_header keeps the first hit), then persisted cookies.sqlite rows.
    None when neither source yields anything readable."""
    rows = []
    session = session_store_rows(profile, spec, now)
    if session:
        rows.extend(session)
    db = os.path.join(profile, 'cookies.sqlite')
    if os.path.isfile(db):
        persisted = sqlite_rows(db, spec, now)
        if persisted:
            rows.extend(persisted)
    return rows or None


# --- Brave (chromium family) -------------------------------------------------------
#
# Cookies live in <profile>/Cookies (or <profile>/Network/Cookies on newer
# builds). Two generations of encryption coexist (Chromium os_crypt):
#
# Legacy (v10): PBKDF2-HMAC-SHA1('peanuts', 'saltysalt', 1 iter, 16 bytes) →
# AES-128-CBC, IV = 16 space bytes, PKCS7 padding.
#
# Modern (v11, the Secret-portal scheme of Chromium's os_crypt/async —
# verified against secret_portal_key_provider.cc / encryptor.cc): the browser
# fetches a per-app secret from org.freedesktop.portal.Secret (the desktop
# portal persists it in the user's keyring — on KDE that lands in KWallet via
# qtkeychain, folder '<App> Keys', entry '<App> Safe Storage'), derives the
# key with HKDF-SHA-256(secret, salt='fdo_portal_secret_salt',
# info='HKDF-SHA-256 AES-256-GCM', 32 bytes) and encrypts AES-256-GCM:
# blob = 'v11' + 12-byte nonce + ciphertext + 16-byte tag.
#
# expires_utc is µs since 1601-01-01; 0 = session cookie (valid until the
# browser exits — and readable from the DB while it runs, which is exactly
# what a live console session needs).
#
# Decryption helpers on top of the cryptography package (declared in the
# PEP 723 header above — uv provisions them, nothing to install system-wide).

CHROMIUM_CBC_IV = b' ' * 16   # 16 space bytes, per os_crypt_linux.cc


def pbkdf2_cbc_decrypt(blob, password):
    """Legacy v10 scheme: PBKDF2-HMAC-SHA1(password, 'saltysalt', 1 iter,
    16 bytes) -> AES-128-CBC, PKCS7 padding."""
    key = hashlib.pbkdf2_hmac('sha1', password, b'saltysalt', 1, 16)
    dec = Cipher(algorithms.AES(key), modes.CBC(CHROMIUM_CBC_IV)).decryptor()
    out = dec.update(blob) + dec.finalize()
    pad = out[-1]
    if 1 <= pad <= 16 and out[-pad:] == bytes([pad]) * pad:
        out = out[:-pad]
    return bytes(out)


def portal_gcm_key(secret):
    """AES-256-GCM key for the Secret-portal scheme: HKDF-SHA-256 over the
    portal secret with Chromium's fixed salt/info."""
    hk = HKDF(algorithm=hashes.SHA256(), length=32,
              salt=PORTAL_HKDF_SALT, info=PORTAL_HKDF_INFO)
    return hk.derive(secret)


def gcm_decrypt(key, nonce, ciphertext_with_tag):
    """AES-256-GCM decrypt with tag verification; None when the tag fails."""
    try:
        return AESGCM(key).decrypt(nonce, ciphertext_with_tag, None)
    except Exception:
        return None


# Chromium's os_crypt/async constants (secret_portal_key_provider.cc).
PORTAL_HKDF_SALT = b'fdo_portal_secret_salt'
PORTAL_HKDF_INFO = b'HKDF-SHA-256 AES-256-GCM'
PORTAL_WALLET_FOLDER = 'xdg-desktop-portal'

_KEYRING_CACHE = {}


def _busctl(*args):
    try:
        return subprocess.run(['busctl', '--user', 'call', 'org.kde.kwalletd6',
                               '/modules/kwalletd6', 'org.kde.KWallet', *args],
                              capture_output=True, text=True, timeout=10).stdout
    except (OSError, subprocess.SubprocessError):
        return ''


def kwalletd_portal_secrets():
    """The Secret-portal per-app secrets as kwalletd's Secret portal
    implementation stores them: wallet folder 'xdg-desktop-portal', one
    binary entry per app-id (the entry is a Stream, not a password — that is
    why kwallet-query can't see it). Reads every entry and returns the raw
    bytes; HKDF turns each into an AES-256-GCM key."""
    open_out = _busctl('open', 'sxs', 'kdewallet', '0', 'wick-agent').split()
    if len(open_out) < 2 or open_out[0] != 'i':
        return []
    handle = open_out[1]
    listing = _busctl('entryList', 'iss', handle, PORTAL_WALLET_FOLDER,
                      'wick-agent')
    names = re.findall(r'"([^"]+)"', listing)
    secrets = []
    for name in names:
        out = _busctl('readEntry', 'isss', handle, PORTAL_WALLET_FOLDER,
                      name, 'wick-agent').split()
        if out[:1] != ['ay']:
            continue
        count = int(out[1])
        try:
            secrets.append(bytes(int(b) for b in out[2:2 + count]))
        except ValueError:
            continue
    return secrets


def _kwallet_password(folder, entry):
    """A password-style kwallet entry (string); for legacy CBC candidates."""
    try:
        raw = subprocess.run(['kwallet-query', '-f', folder, '-r', entry, 'kdewallet'],
                             capture_output=True, text=True, timeout=10).stdout.rstrip('\n')
    except (OSError, subprocess.SubprocessError):
        return []
    if not raw:
        return []
    import base64
    out = [raw.encode()]
    try:
        decoded = base64.b64decode(raw, validate=True)
        if decoded:
            out.insert(0, decoded)
    except Exception:
        pass
    return out


def chromium_gcm_keys(browser):
    """HKDF-derived AES-256-GCM keys for v11 portal blobs, cached."""
    if browser in _KEYRING_CACHE:
        return _KEYRING_CACHE[browser]
    keys = [portal_gcm_key(s) for s in kwalletd_portal_secrets()]
    _KEYRING_CACHE[browser] = keys
    return keys


def chromium_cbc_passwords(browser):
    """Passwords for the legacy PBKDF2/AES-128-CBC path: the browser's
    '<App> Safe Storage' keyring password (older v11 writers), then the
    'peanuts' fallback. Cached."""
    cache_key = browser + ':cbc'
    if cache_key in _KEYRING_CACHE:
        return _KEYRING_CACHE[cache_key]
    passwords = []
    env = KEYRING_ENV.get(browser)
    if env:
        passwords.extend(_kwallet_password(env['folder'], env['entry']))
    passwords.append(b'peanuts')
    _KEYRING_CACHE[cache_key] = passwords
    return passwords


def chromium_cookie_db(profile):
    for rel in ('Network/Cookies', 'Cookies'):
        path = os.path.join(profile, rel)
        if os.path.isfile(path):
            return path
    return None


def chromium_profiles(browser, roots):
    home = os.path.expanduser('~')
    profiles = []
    for root in roots:
        for path in sorted(glob.glob(os.path.join(home, root, '*'))):
            if os.path.isdir(path) and chromium_cookie_db(path):
                profiles.append(path)
    return profiles


def chromium_rows(browser, roots, profile, spec, now):
    """(name, value, '') rows from one chromium profile's cookie DB; None
    when unreadable. Since Chromium M131 the plaintext carries a 32-byte
    SHA256(host_key) integrity prefix, which doubles as a tag-exact
    verification that the right keyring password was used."""
    db_path = chromium_cookie_db(profile)
    if not db_path:
        return None
    names_sql = ','.join('?' * len(spec['names']))
    hosts_sql = ','.join('?' * len(spec['hosts']))
    try:
        with with_store_copy(db_path) as copy:
            con = sqlite3.connect(copy)
            try:
                raw = con.execute(
                    f'SELECT name, value, encrypted_value, host_key FROM cookies '
                    f'WHERE name IN ({names_sql}) '
                    f'AND (host_key IN ({hosts_sql}) OR host_key LIKE ?)',
                    (*spec['names'], *spec['hosts'], spec['host_like']),
                ).fetchall()
            finally:
                con.close()
    except (OSError, sqlite3.Error):
        return None

    passwords = chromium_cbc_passwords(browser)
    gcm_keys = chromium_gcm_keys(browser)
    rows = []
    for name, plain, encrypted, host_key in raw:
        if plain:
            rows.append((name, plain, ''))
            continue
        blob = bytes(encrypted)
        if len(blob) < 4:
            continue
        domain_hash = hashlib.sha256(host_key.encode()).digest()
        # Modern v12: 'v12' + 12-byte nonce + AES-256-GCM ct + 16-byte tag,
        # key = HKDF-SHA256(Secret-portal per-app secret). Tag verification
        # makes a wrong key unambiguous.
        if blob[:3] == b'v12':
            for key in gcm_keys:
                value = gcm_decrypt(key, blob[3:15], blob[15:])
                if value is not None and value.startswith(domain_hash):
                    rows.append((name, value[32:].decode('utf-8', 'strict'), ''))
                    break
            continue
        # v11/v10: PBKDF2-SHA1(password, 'saltysalt', 1, 16) -> AES-128-CBC,
        # spaces IV, PKCS7. The password is the '<App> Safe Storage' keyring
        # entry (v11) or the 'peanuts' fallback (v10). The SHA256(host_key)
        # plaintext prefix verifies the password — garbage never matches.
        for password in passwords:
            value = pbkdf2_cbc_decrypt(blob[3:], password)
            if value.startswith(domain_hash):
                rows.append((name, value[32:].decode('utf-8', 'strict'), ''))
                break
    return rows or None


def brave_profiles():
    return chromium_profiles('brave', BRAVE_ROOTS)


def brave_rows(profile, spec, now):
    return chromium_rows('brave', BRAVE_ROOTS, profile, spec, now)


BROWSERS = (
    {'name': 'brave', 'profiles': brave_profiles, 'rows': brave_rows},
    {'name': 'firefox', 'profiles': firefox_profiles, 'rows': firefox_rows},
)


# --- cookie assembly -------------------------------------------------------------

def normalize_pasted(spec, raw):
    """A pasted Cookie header (or bare value pile) → header with the
    provider's known cookies, in spec order."""
    text = str(raw or '').strip()
    if not text:
        return None
    text = text.removeprefix('Cookie:').removeprefix('cookie:').strip()
    if spec['names'][0] not in text and ';' not in text:
        return f"{spec['names'][0]}={text}"
    pairs = {}
    for part in text.split(';'):
        eq = part.find('=')
        if eq <= 0:
            continue
        name = part[:eq].strip()
        value = part[eq + 1:].strip()
        if name in spec['names'] and value and name not in pairs:
            pairs[name] = value
    missing = [name for name in spec['required'] if not pairs.get(name)]
    if missing:
        raise LookupError(f'Pasted credentials are missing {missing[0]}.')
    return '; '.join(f'{name}={pairs[name]}' for name in spec['names'] if name in pairs)


def build_header(spec, rows):
    if not rows:
        return None
    # Default container wins over container-tab duplicates ("^userContextId=…");
    # a repeated name keeps the first remaining hit — Firefox holds both a
    # host-only and a domain row for some cookies.
    rows.sort(key=lambda r: 0 if not r[2] else 1)
    pairs = {}
    for name, value, _container in rows:
        if value:
            pairs.setdefault(name, value)
    missing = [name for name in spec['required'] if not pairs.get(name)]
    if missing:
        raise LookupError(
            f"Your browser has a {spec['site']} session without {missing[0]} — "
            f"log out and back in at {spec['site']} in your browser.")
    return '; '.join(f'{name}={pairs[name]}' for name in spec['names'] if name in pairs)


def find_cookie(spec, now, profile_dir=None):
    """Scan browsers/profiles for the session → Cookie header. Raises
    LookupError with login guidance when nothing usable turns up."""
    for browser in BROWSERS:
        profiles = [profile_dir] if profile_dir else browser['profiles']()
        for profile in profiles:
            try:
                rows = browser['rows'](profile, spec, now)
            except LookupError:
                continue   # partial session in this profile — try the next
            if rows:
                return build_header(spec, rows)
    raise LookupError(f"No browser session for {spec['site']} — log in at "
                      f"{spec['site']} in your browser.")


# --- HTTP ------------------------------------------------------------------------

def get_json(url, cookie):
    """GET → (status, parsed JSON). Non-JSON bodies come back as
    (status, None)."""
    req = urllib.request.Request(url, headers={
        'Accept': 'application/json',
        'Cookie': cookie,
        'User-Agent': USER_AGENT,
    })
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as resp:
            body = resp.read().decode('utf-8', 'replace')
            try:
                return resp.status, json.loads(body)
            except json.JSONDecodeError:
                return resp.status, None
    except urllib.error.HTTPError as e:
        return e.code, None


def clamp_percent(used, limit, fraction=None):
    if used is not None and limit:
        return max(0.0, min(100.0, used / limit * 100.0))
    if fraction is not None:
        return max(0.0, min(100.0, fraction * 100.0))
    return None


def utc_to_iso(value):
    """"2026-06-27 23:59:59" and "2026-06-27T23:59:59" are UTC without a
    zone marker; zoned strings pass through with their own zone."""
    if not value:
        return None
    value = str(value).strip()
    try:
        dt = datetime.fromisoformat(value[:-1] if value.endswith('Z') else value)
    except ValueError:
        try:
            dt = datetime.strptime(value, '%Y-%m-%d %H:%M:%S')
        except ValueError:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.isoformat()


def expired_error(spec):
    return LookupError(
        f"Session expired — log in again at {spec['site']} in your browser.")


# --- providers --------------------------------------------------------------------

@provider('mimo')
def mimo_fetch(spec, cookie, now):
    """Xiaomi MiMo Token Plan: the console's own account routes. The plan's
    API key reaches only the inference gateways (no quota surface there), so
    the web session is the only way in. Single metered quota per plan period;
    `plan_total_token` is the console's "Current plan usage" row and its
    percent is a 0-1 fraction that can overshoot when the plan is exhausted —
    used/limit is preferred for that reason. The envelope answers inside
    HTTP 200: a body `code` of 401/403 there also means the session is dead.
    `monthUsage` mixes in compensation credits and is deliberately ignored."""
    status, body = get_json(f"{spec['base']}/tokenPlan/usage", cookie)
    if status in (401, 403):
        raise expired_error(spec)
    if status == 429:
        raise LookupError('The console rate-limited the request — Wick retries on the next refresh.')
    if status != 200 or not isinstance(body, dict):
        raise LookupError(f'MiMo usage request failed: HTTP {status}')
    code = body.get('code')
    if code in (401, 403):
        raise expired_error(spec)
    if code not in (None, 0):
        raise LookupError(f"MiMo API error: {body.get('message') or f'code {code}'}")

    items = ((body.get('data') or {}).get('usage') or {}).get('items') or []
    plan = next((i for i in items if i.get('name') == 'plan_total_token'), None)
    if plan is None:
        if not items:
            raise LookupError('No Token Plan on this account — subscribe at '
                              f"{spec['site']}/token-plan.")
        raise LookupError('MiMo usage response has no plan_total_token — '
                          'unexpected console response shape.')
    used, limit = plan.get('used'), plan.get('limit')
    percent = clamp_percent(used, limit, plan.get('percent'))
    if percent is None:
        raise LookupError('MiMo plan usage carried no usable numbers.')

    # Detail (plan name + reset time) is best-effort: without it the row
    # still renders, just with no plan name and no reset time.
    plan_name, resets_at = None, None
    dstatus, dbody = get_json(f"{spec['base']}/tokenPlan/detail", cookie)
    detail = dbody.get('data') if dstatus == 200 and isinstance(dbody, dict) else None
    if detail:
        if detail.get('expired') is True:
            raise LookupError('Token Plan expired — renew it at '
                              f"{spec['site']}/token-plan.")
        for key in ('planName', 'planCode'):
            if isinstance(detail.get(key), str) and detail[key].strip():
                plan_name = detail[key].strip()
                break
        resets_at = utc_to_iso(detail.get('currentPeriodEnd') or
                               detail.get('current_period_end'))

    return {
        'id': 'xiaomi-mimo',
        'plan': plan_name,
        'current': {'used': used, 'limit': limit, 'percent': percent,
                    'resetsAt': resets_at, 'label': 'Token Plan'},
    }


@provider('cursor')
def cursor_fetch(spec, cookie, now):
    """Cursor subscription usage: the internal endpoint the dashboard uses
    (undocumented). No 5h/weekly window — the billing-cycle percent drives
    the bar."""
    status, body = get_json(spec['base'] + '/api/usage-summary', cookie)
    if status in (401, 403):
        raise expired_error(spec)
    if status != 200 or not isinstance(body, dict):
        raise LookupError(f'Cursor usage request failed: HTTP {status}')
    plan_usage = (body.get('individualUsage') or {}).get('plan') or {}
    percent = plan_usage.get('totalPercentUsed')
    if not isinstance(percent, (int, float)) or percent < 0:
        raise LookupError('Unexpected Cursor response shape.')
    membership = body.get('membershipType')
    return {
        'id': 'cursor',
        'plan': membership if isinstance(membership, str) else None,
        'current': {'used': None, 'limit': None, 'percent': percent,
                    'resetsAt': utc_to_iso(body.get('billingCycleEnd')),
                    'label': 'Included usage (billing cycle)'},
    }


# --- main --------------------------------------------------------------------------

def attach_specs():
    """The per-provider table: site, endpoints and cookie expectations, wired
    onto the fetch functions."""
    table = {
        'mimo': {
            'site': 'platform.xiaomimimo.com',
            'base': 'https://platform.xiaomimimo.com/api/v1',
            'hosts': ('platform.xiaomimimo.com', '.xiaomimimo.com'),
            'host_like': '%.xiaomimimo.com',
            'names': ('api-platform_serviceToken', 'userId',
                      'api-platform_ph', 'api-platform_slh'),
            'required': ('api-platform_serviceToken', 'userId'),
        },
        'cursor': {
            'site': 'cursor.com',
            'base': 'https://cursor.com',
            'hosts': ('cursor.com', '.cursor.com'),
            'host_like': '%.cursor.com',
            'names': ('WorkosCursorSessionToken',),
            'required': ('WorkosCursorSessionToken',),
        },
    }
    for pid, fn in PROVIDERS.items():
        fn.SPEC = table[pid]


def main():
    attach_specs()
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('--provider', default='mimo', choices=sorted(PROVIDERS))
    parser.add_argument('--cookie', help='pasted credential; wins over the browser session')
    parser.add_argument('--profile', help='read this one Firefox profile dir instead of discovering')
    parser.add_argument('--cookie-only', action='store_true',
                        help='print just the Cookie header (fixture tests)')
    args = parser.parse_args()

    fetch = PROVIDERS[args.provider]
    spec = fetch.SPEC
    now = int(time.time())

    # Exit 0 on purpose for every line printed here: the answer line IS the
    # protocol. Non-zero exits stay reserved for transport failures (missing
    # python3, crashes) that the frontends surface via the exit code.
    if args.cookie_only:
        try:
            header = normalize_pasted(spec, args.cookie) if args.cookie else \
                find_cookie(spec, now, args.profile)
        except LookupError as e:
            print(f'error: {e}')
            return
        if header:
            print(header)
        else:
            print(f"error: No browser session for {spec['site']} — log in at "
                  f"{spec['site']} in your browser.")
        return

    try:
        cookie = normalize_pasted(spec, args.cookie) if args.cookie else \
            find_cookie(spec, now, args.profile)
        try:
            result = fetch(spec, cookie, now)
        except LookupError as e:
            if args.cookie or 'expired' not in str(e):
                raise
            # Browser-sourced session died: it may have been rotated since we
            # read it — re-scan once before giving up.
            cookie = find_cookie(spec, now, args.profile)
            result = fetch(spec, cookie, now)
        print(json.dumps(result))
    except LookupError as e:
        print(json.dumps({'error': str(e)}))


if __name__ == '__main__':
    main()
