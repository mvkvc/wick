// Reads the Grok CLI's own OAuth credentials from ~/.grok/auth.json and
// refreshes the access token when stale, so we never have to store or prompt
// for the user's password. This is the same approach the codex provider uses,
// with one critical difference: x.ai rotates the refresh token on every
// exchange (verified live — the previous refresh token is invalidated
// immediately), so the rotated token MUST be written back to auth.json or the
// next refresh (ours or the CLI's) would fail. Writes go through
// GLib.file_set_contents, which is atomic (temp file + rename).
import GLib from 'gi://GLib';
import {postForm} from './http.js';

const AUTH_PATH = `${GLib.get_home_dir()}/.grok/auth.json`;
const TOKEN_URL = 'https://auth.x.ai/oauth2/token';
const MARGIN_MS = 5 * 60 * 1000;  // refresh 5 min before actual expiry

// The CLI stores accounts as flat entries keyed 'https://auth.x.ai::<uuid>'.
const ISSUER_PREFIX = 'https://auth.x.ai';

export function authExists() {
    return GLib.file_test(AUTH_PATH, GLib.FileTest.EXISTS);
}

function readAuthFile() {
    const [ok, contents] = GLib.file_get_contents(AUTH_PATH);
    if (!ok)
        return null;
    try {
        return JSON.parse(new TextDecoder().decode(contents));
    } catch {
        return null;
    }
}

// {entryKey, accessToken, refreshToken, clientId, expiresAt(ms)|0}
export function getAccount() {
    const auth = readAuthFile();
    if (!auth)
        return null;
    const entryKey = Object.keys(auth).find(k => k.startsWith(ISSUER_PREFIX));
    if (!entryKey)
        return null;
    const e = auth[entryKey];
    return {
        entryKey,
        accessToken: e.key ?? null,
        refreshToken: e.refresh_token ?? null,
        clientId: e.oidc_client_id ?? null,
        expiresAt: e.expires_at ? Date.parse(e.expires_at) : 0,
    };
}

// Persist a rotated token so neither we nor the grok CLI are locked out.
function persist(account, resp) {
    const auth = readAuthFile();
    if (!auth?.[account.entryKey])
        return;
    const e = auth[account.entryKey];
    e.key = resp.access_token;
    if (resp.refresh_token)
        e.refresh_token = resp.refresh_token;
    const expiresIn = Number(resp.expires_in);
    if (Number.isFinite(expiresIn) && expiresIn > 0)
        e.expires_at = new Date(Date.now() + expiresIn * 1000).toISOString();
    GLib.file_set_contents(AUTH_PATH, new TextEncoder().encode(JSON.stringify(auth, null, 2)));
}

// Returns {accessToken}. Refreshes via the x.ai OAuth token endpoint when the
// stored access token is missing or within MARGIN_MS of expiry, writing the
// rotated refresh token back to auth.json.
export async function getFreshAccessToken() {
    const acc = getAccount();
    if (!acc)
        throw new Error('No Grok login found (is ~/.grok/auth.json present?) — run `grok login`.');

    if (acc.accessToken && (acc.expiresAt - MARGIN_MS) > Date.now())
        return {accessToken: acc.accessToken};

    if (!acc.refreshToken || !acc.clientId)
        throw new Error('Grok token expired and no refresh_token available — run `grok login`.');

    const resp = await postForm(TOKEN_URL, {
        grant_type: 'refresh_token',
        client_id: acc.clientId,
        refresh_token: acc.refreshToken,
    });
    if (!resp.access_token)
        throw new Error(`Grok token refresh failed: ${resp.error ?? 'no access_token returned'}`);

    persist(acc, resp);
    return {accessToken: resp.access_token};
}
