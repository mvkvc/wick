// Local CLI credential files: ~/.codex/auth.json, ~/.grok/auth.json and
// ~/.config/muse/auth.json — the same files the GNOME version reads.
//
// QML has no sync file API we can rely on: XHR file:// reads are disabled by
// default in recent Qt (QML_XHR_ALLOW_FILE_READ), so every read goes through
// ctx.readFile(path) -> Promise<string> — the plasmoid implements it with the
// executable data engine (a `cat` shell-out).
//
// The Grok provider must write the rotated refresh token back (x.ai rotates
// on every exchange and invalidates the old one immediately, so skipping the
// write would lock out both us and the grok CLI). That goes through
// ctx.persist(path, contents), also a shell-out, with a base64 round-trip so
// the JSON never touches a shell parser.
.pragma library
.import "Http.js" as Http

var CODEX_PATH = '/.codex/auth.json';
var CODEX_TOKEN_URL = 'https://auth.openai.com/oauth/token';
var CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
var CODEX_STALE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

var GROK_PATH = '/.grok/auth.json';
var GROK_TOKEN_URL = 'https://auth.x.ai/oauth2/token';
var GROK_MARGIN_MS = 5 * 60 * 1000; // refresh 5 min before actual expiry
// The CLI stores accounts as flat entries keyed 'https://auth.x.ai::<uuid>'.
var GROK_ISSUER_PREFIX = 'https://auth.x.ai';

var MUSE_PATH = '/.config/muse/auth.json';

// Promise<parsed JSON|null> — a missing or unparseable file reads as null.
function readJsonFile(ctx, rel) {
    return ctx.readFile(ctx.home + rel).then(function(text) {
        if (!text)
            return null;
        try {
            return JSON.parse(text);
        } catch (e) {
            return null;
        }
    });
}

// --- OpenAI Codex -----------------------------------------------------------

// Promise<{accessToken, refreshToken, accountId, lastRefresh}|null>
function codexAccount(ctx) {
    return readJsonFile(ctx, CODEX_PATH).then(function(auth) {
        if (!auth)
            return null;
        // Codex CLI stores OAuth credentials under a nested `tokens` object.
        var t = auth.tokens ?? {};
        return {
            accessToken: t.access_token ?? null,
            refreshToken: t.refresh_token ?? null,
            accountId: t.account_id ?? null,
            lastRefresh: auth.last_refresh ? Date.parse(auth.last_refresh) : 0,
        };
    });
}

// Promise<{accessToken, accountId}>. Refreshes via the OpenAI OAuth token
// endpoint when the token is missing or older than CODEX_STALE_MS.
function codexFreshAccessToken(ctx) {
    return codexAccount(ctx).then(function(acc) {
        if (!acc)
            throw new Error('No Codex login found (is ~/.codex/auth.json present?)');

        if (acc.accessToken && (Date.now() - acc.lastRefresh) < CODEX_STALE_MS)
            return acc;

        if (!acc.refreshToken)
            throw new Error('Codex token expired and no refresh_token available — run `codex login`.');

        return Http.postJson(CODEX_TOKEN_URL, JSON.stringify({
            grant_type: 'refresh_token',
            client_id: CODEX_CLIENT_ID,
            refresh_token: acc.refreshToken,
            scope: 'openid profile email',
        }), {'Content-Type': 'application/json'}).then(function(resp) {
            if (!resp.access_token)
                throw new Error('OAuth refresh returned no access_token');
            return {
                accessToken: resp.access_token,
                accountId: acc.accountId,
                refreshToken: acc.refreshToken,
                lastRefresh: Date.now(),
            };
        });
    });
}

// --- SuperGrok ---------------------------------------------------------------

function grokAccount(ctx) {
    return readJsonFile(ctx, GROK_PATH).then(function(auth) {
        if (!auth)
            return null;
        var entryKey = Object.keys(auth).find(function(k) {
            return k.startsWith(GROK_ISSUER_PREFIX);
        });
        if (!entryKey)
            return null;
        var e = auth[entryKey];
        return {
            entryKey: entryKey,
            accessToken: e.key ?? null,
            refreshToken: e.refresh_token ?? null,
            clientId: e.oidc_client_id ?? null,
            expiresAt: e.expires_at ? Date.parse(e.expires_at) : 0,
        };
    });
}

// Persist a rotated token so neither we nor the grok CLI are locked out.
function persistGrok(ctx, account, resp) {
    return readJsonFile(ctx, GROK_PATH).then(function(auth) {
        if (!auth || !auth[account.entryKey] || !ctx.persist)
            return;
        var e = auth[account.entryKey];
        e.key = resp.access_token;
        if (resp.refresh_token)
            e.refresh_token = resp.refresh_token;
        var expiresIn = Number(resp.expires_in);
        if (Number.isFinite(expiresIn) && expiresIn > 0)
            e.expires_at = new Date(Date.now() + expiresIn * 1000).toISOString();
        ctx.persist(ctx.home + GROK_PATH, JSON.stringify(auth, null, 2));
    });
}

// Promise<{accessToken}>. Refreshes via the x.ai OAuth token endpoint when
// the stored access token is missing or within GROK_MARGIN_MS of expiry,
// writing the rotated refresh token back to auth.json.
function grokFreshAccessToken(ctx) {
    return grokAccount(ctx).then(function(acc) {
        if (!acc)
            throw new Error('No Grok login found (is ~/.grok/auth.json present?) — run `grok login`.');

        if (acc.accessToken && (acc.expiresAt - GROK_MARGIN_MS) > Date.now())
            return {accessToken: acc.accessToken};

        if (!acc.refreshToken || !acc.clientId)
            throw new Error('Grok token expired and no refresh_token available — run `grok login`.');

        return Http.postForm(GROK_TOKEN_URL, {
            grant_type: 'refresh_token',
            client_id: acc.clientId,
            refresh_token: acc.refreshToken,
        }).then(function(resp) {
            if (!resp.access_token)
                throw new Error('Grok token refresh failed: ' + (resp.error ?? 'no access_token returned'));
            return persistGrok(ctx, acc, resp).then(function() {
                return {accessToken: resp.access_token};
            });
        });
    });
}

// --- Meta Muse ---------------------------------------------------------------

// Promise<{apiKey, baseUrl}|null> — baseUrl falls back to the CLI default.
function museAccount(ctx) {
    return readJsonFile(ctx, MUSE_PATH).then(function(auth) {
        if (!auth)
            return null;
        // Muse Code stores credentials per provider under a `providers` object.
        var meta = auth.providers?.meta ?? {};
        return {
            apiKey: meta.api_key ?? null,
            accessToken: meta.access_token ?? null,
            baseUrl: meta.api_base_url ?? 'https://api.meta.ai/v1',
        };
    });
}
