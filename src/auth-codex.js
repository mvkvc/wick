// Reads the OpenAI Codex CLI's own OAuth credentials from ~/.codex/auth.json
// and refreshes the access token when it is stale, so we never have to store
// or prompt for the user's password. This is the same approach CodexBar uses.
import GLib from 'gi://GLib';
import {postJson} from './http.js';

const AUTH_PATH = `${GLib.get_home_dir()}/.codex/auth.json`;
const CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const STALE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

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

export function getAccount() {
    const auth = readAuthFile();
    if (!auth)
        return null;
    // Codex CLI stores OAuth credentials under a nested `tokens` object.
    const t = auth.tokens ?? {};
    return {
        accessToken: t.access_token ?? null,
        refreshToken: t.refresh_token ?? null,
        accountId: t.account_id ?? null,
        lastRefresh: auth.last_refresh ? Date.parse(auth.last_refresh) : 0,
    };
}

// Returns {accessToken, accountId}. Refreshes via the OpenAI OAuth token
// endpoint when the token is missing or older than STALE_MS.
export async function getFreshAccessToken() {
    const acc = getAccount();
    if (!acc)
        throw new Error('No Codex login found (is ~/.codex/auth.json present?)');

    const now = Date.now();
    if (acc.accessToken && (now - acc.lastRefresh) < STALE_MS)
        return acc;

    if (!acc.refreshToken)
        throw new Error('Codex token expired and no refresh_token available — run `codex login`.');

    const resp = await postJson('https://auth.openai.com/oauth/token', JSON.stringify({
        grant_type: 'refresh_token',
        client_id: CLIENT_ID,
        refresh_token: acc.refreshToken,
        scope: 'openid profile email',
    }), {'Content-Type': 'application/json'});

    if (!resp.access_token)
        throw new Error('OAuth refresh returned no access_token');
    return {
        accessToken: resp.access_token,
        accountId: acc.accountId,
        refreshToken: acc.refreshToken,
        lastRefresh: now,
    };
}
