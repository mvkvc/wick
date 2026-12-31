// Wick shared provider core — the single implementation of every provider's
// endpoints, response parsing and credential handling. All frontends load
// this exact file: plasma/ imports it from QML (.import), gnome/ wraps it as
// an ES module at packaging time (one `export default` line appended). It is
// deliberately written in the dialect both JS engines accept: no import/
// export statements, no async/await — Promise chains only.
//
// Everything frontend-specific arrives in the ctx passed to each fetch:
//   {
//     home,                                // absolute path to $HOME
//     secrets,                             // {providerId: pasted credential}
//     settings,                            // frontend settings (zaiHost, …)
//     request(opts),                       // HTTP transport:
//         {method, url, headers, body, contentType}
//           -> Promise<{status, text}>     // (libsoup in gnome, XHR in plasma)
//     readFile(path) -> Promise<string>,   // '' when the file is missing
//     readInferenceBalance?() -> Promise<string>, // inf --json team credit-balance
//     readAntigravityQuota?() -> Promise<string>, // agy /usage JSON
//     readAntigravityPlan?() -> Promise<string>,  // Google AI Pro/Ultra/Free
//     cache,                               // per-refresh memo (Antigravity rows share one agy read)
//     persist(path, contents)              // atomic write (Grok token rotation)
//   }
//
// A fetch NEVER rejects: every provider resolves to the normalized Usage
// shape (model.usage / model.errorUsage), so one broken provider can never
// take down the others.
function wickProvidersCore() {

    // --- normalized shape ----------------------------------------------------

    function window(used, limit, percent, resetsAt, label, unit) {
        return {
            used: used === undefined ? null : used,
            limit: limit === undefined ? null : limit,
            percent: percent === undefined ? null : percent,
            resetsAt: resetsAt === undefined ? null : resetsAt,
            label: label === undefined ? null : label,
            unit: unit === undefined ? 'tokens' : unit,
        };
    }

    function usage(o) {
        return {
            id: o.id,
            name: o.name,
            color: o.color,
            source: o.source,
            plan: o.plan === undefined ? null : o.plan,
            summary: o.summary ?? null,
            windows: {
                current: o.current === undefined ? null : o.current,
                weekly: o.weekly === undefined ? null : o.weekly,
                monthly: o.monthly === undefined ? null : o.monthly,
            },
            error: o.error === undefined ? null : o.error,
        };
    }

    function errorUsage(o) {
        return {
            id: o.id,
            name: o.name,
            color: o.color,
            source: o.source,
            plan: null,
            windows: {current: null, weekly: null, monthly: null},
            error: o.message,
        };
    }

    // Plasma and Cinnamon share a compact, single-line tooltip per account.
    // Keep errors short so a long message cannot hide the following accounts.
    function tooltipLine(u) {
        var head = u.name + (u.entryLabel ? ' (' + u.entryLabel + ')' : '')
            + (u.plan ? ' · ' + u.plan : '') + ' — ';
        if (u.error) {
            var message = String(u.error).split(' — ')[0].replace(/\s+/g, ' ');
            return head + '⚠ ' + (message.length > 60 ? message.slice(0, 57) + '…' : message);
        }
        var parts = u.summary ? [u.summary] : [];
        var labels = {current: '5h', weekly: 'Wk', monthly: 'Mo'};
        if (u.windows.current?.label === 'Allowance used')
            labels.current = 'Used';
        else if (u.windows.current?.label === 'Daily quota')
            labels.current = 'Day';
        ['current', 'weekly', 'monthly'].forEach(function(key) {
            var w = u.windows[key];
            if (w)
                parts.push(labels[key] + ' ' + (w.percent != null ? Math.round(w.percent) + '%' : '—'));
        });
        return head + parts.join(' · ');
    }

    // --- HTTP helpers on ctx.request ------------------------------------------

    function getText(ctx, url, headers) {
        return ctx.request({method: 'GET', url: url, headers: headers || {}})
            .then(function(r) {
                if (r.status !== 200)
                    throw new Error('HTTP ' + r.status + ' for ' + url);
                return r.text;
            });
    }

    function getJson(ctx, url, headers) {
        return getText(ctx, url, headers).then(JSON.parse);
    }

    function postJson(ctx, url, body, headers) {
        return ctx.request({method: 'POST', url: url, headers: headers || {}, body: body})
            .then(function(r) {
                // OAuth token endpoints may return 200; accept 2xx for safety.
                if (r.status < 200 || r.status >= 300)
                    throw new Error('HTTP ' + r.status + ' for ' + url);
                return JSON.parse(r.text);
            });
    }

    // Raw POST returning {status, text} — for responses that are not a single
    // JSON document (e.g. SSE streams). Callers interpret the status.
    function postText(ctx, url, body, headers) {
        return ctx.request({method: 'POST', url: url, headers: headers || {}, body: body});
    }

    // Form-encoded POST — used by OAuth token endpoints (e.g. auth.x.ai) that
    // reject JSON bodies with HTTP 415.
    function postForm(ctx, url, params, headers) {
        var encode = function(value) {
            return encodeURIComponent(String(value)).replace(/%20/g, '+');
        };
        var pairs = [];
        for (var key in params)
            pairs.push(encode(key) + '=' + encode(params[key]));
        return ctx.request({method: 'POST', url: url, headers: headers || {},
            body: pairs.join('&'), contentType: 'application/x-www-form-urlencoded'})
            .then(function(r) {
                if (r.status < 200 || r.status >= 300)
                    throw new Error('HTTP ' + r.status + ' for ' + url);
                return JSON.parse(r.text);
            });
    }

    // --- CLI credential files ---------------------------------------------------

    // ~/.codex/auth.json, ~/.claude/.credentials.json, ~/.grok/auth.json,
    // ~/.config/muse/auth.json — every read goes through ctx.readFile (QML has
    // no sync file API; gnome wraps GLib.file_get_contents). A missing or
    // unparseable file reads as null.
    var CODEX_PATH = '/.codex/auth.json';
    var CODEX_TOKEN_URL = 'https://auth.openai.com/oauth/token';
    var CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
    var CODEX_STALE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

    var GROK_PATH = '/.grok/auth.json';
    var GROK_TOKEN_URL = 'https://auth.x.ai/oauth2/token';
    var GROK_MARGIN_MS = 5 * 60 * 1000; // refresh 5 min before actual expiry
    // The CLI stores accounts as flat entries keyed 'https://auth.x.ai::<uuid>'.
    var GROK_ISSUER_PREFIX = 'https://auth.x.ai';

    var CLAUDE_PATH = '/.claude/.credentials.json';
    var CLAUDE_TOKEN_URL = 'https://platform.claude.com/v1/oauth/token';
    var CLAUDE_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
    var CLAUDE_MARGIN_MS = 60 * 1000; // refresh once the token is at/past expiry

    var MUSE_PATH = '/.config/muse/auth.json';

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

    // --- OpenAI Codex ---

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

            return postJson(ctx, CODEX_TOKEN_URL, JSON.stringify({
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

    // --- Claude (Pro / Max) ---

    // Promise<{accessToken, refreshToken, expiresAt, subscriptionType,
    //          rateLimitTier}|null>. Claude Code nests the OAuth credentials
    // under `claudeAiOauth`; accept a flat object too (older/manual setups).
    function claudeAccount(ctx) {
        return readJsonFile(ctx, CLAUDE_PATH).then(function(auth) {
            if (!auth)
                return null;
            var o = auth.claudeAiOauth && typeof auth.claudeAiOauth === 'object'
                ? auth.claudeAiOauth : auth;
            var expiresAt = Number(o.expiresAt) || 0;
            if (expiresAt > 0 && expiresAt < 1e12)  // tolerate epoch seconds
                expiresAt = expiresAt * 1000;
            return {
                accessToken: o.accessToken ?? null,
                refreshToken: o.refreshToken ?? null,
                expiresAt: expiresAt,
                subscriptionType: o.subscriptionType ?? null,
                rateLimitTier: o.rateLimitTier ?? null,
            };
        });
    }

    // Persist a rotated access token: Claude rotates the refresh token on every
    // exchange, so failing to write it back locks both Wick and the CLI out of
    // the next refresh. Fire-and-forget like the Grok write-back.
    function persistClaude(ctx, resp) {
        return readJsonFile(ctx, CLAUDE_PATH).then(function(auth) {
            if (!auth || !ctx.persist)
                return;
            var wrapped = !!(auth.claudeAiOauth && typeof auth.claudeAiOauth === 'object');
            var o = wrapped ? auth.claudeAiOauth : auth;
            o.accessToken = resp.access_token;
            if (resp.refresh_token)
                o.refreshToken = resp.refresh_token;
            var expiresIn = Number(resp.expires_in);
            if (Number.isFinite(expiresIn) && expiresIn > 0)
                o.expiresAt = Date.now() + expiresIn * 1000;
            try {
                ctx.persist(ctx.home + CLAUDE_PATH,
                    JSON.stringify(wrapped ? auth : o, null, 2));
            } catch (err) {
                // Logged by the frontend if it cares; the fetch still succeeds.
            }
        });
    }

    // Promise<{accessToken, subscriptionType, rateLimitTier}>. Refreshes via
    // Claude Code's own OAuth token endpoint once the stored token is at or past
    // expiry — refreshing earlier would race the CLI's rotation. The rotated
    // token is written back to .credentials.json.
    function claudeFreshAccessToken(ctx) {
        return claudeAccount(ctx).then(function(acc) {
            if (!acc)
                throw new Error('No Claude login found (is ~/.claude/.credentials.json present?) — run `claude`, then `/login`.');

            if (acc.accessToken &&
                (!acc.expiresAt || acc.expiresAt - CLAUDE_MARGIN_MS > Date.now()))
                return acc;

            if (!acc.refreshToken)
                throw new Error('Claude token expired and no refresh_token available — run `claude` to refresh, or paste an access token in Wick settings.');

            return postJson(ctx, CLAUDE_TOKEN_URL, JSON.stringify({
                grant_type: 'refresh_token',
                refresh_token: acc.refreshToken,
                client_id: CLAUDE_CLIENT_ID,
            }), {
                'Content-Type': 'application/json',
                Accept: 'application/json',
            }).then(function(resp) {
                if (!resp.access_token)
                    throw new Error('Claude token refresh returned no access_token');
                return persistClaude(ctx, resp).then(function() {
                    return {
                        accessToken: resp.access_token,
                        subscriptionType: acc.subscriptionType,
                        rateLimitTier: acc.rateLimitTier,
                    };
                });
            }).catch(function(e) {
                throw new Error('Claude token refresh failed (' + (e?.message ?? e) +
                    ') — run `claude` to refresh, or paste an access token in Wick settings.');
            });
        });
    }

    // --- Grok (X subscription) ---

    function grokAccount(ctx) {
        return readJsonFile(ctx, GROK_PATH).then(function(auth) {
            if (!auth)
                return null;
            var entryKey = null;
            for (var k in auth) {
                if (String(k).indexOf(GROK_ISSUER_PREFIX) === 0) {
                    entryKey = k;
                    break;
                }
            }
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

    // Persist a rotated token so neither us nor the grok CLI are locked out.
    // Fire-and-forget (plasma's persist is a shell-out; gnome's is GLib) —
    // a write failure must not fail the usage fetch.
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
            try {
                ctx.persist(ctx.home + GROK_PATH, JSON.stringify(auth, null, 2));
            } catch (err) {
                // Logged by the frontend if it cares; the fetch still succeeds.
            }
        });
    }

    // Promise<{accessToken}>. Refreshes via the x.ai OAuth token endpoint when
    // the stored access token is missing or within GROK_MARGIN_MS of expiry,
    // writing the rotated refresh token back to auth.json (x.ai rotates on
    // every exchange and invalidates the old one immediately).
    function grokFreshAccessToken(ctx) {
        return grokAccount(ctx).then(function(acc) {
            if (!acc)
                throw new Error('No Grok login found (is ~/.grok/auth.json present?) — run `grok login`.');

            if (acc.accessToken && (acc.expiresAt - GROK_MARGIN_MS) > Date.now())
                return {accessToken: acc.accessToken};

            if (!acc.refreshToken || !acc.clientId)
                throw new Error('Grok token expired and no refresh_token available — run `grok login`.');

            return postForm(ctx, GROK_TOKEN_URL, {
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

    // --- Meta Muse ---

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

    // --- OpenAI Codex ------------------------------------------------------------
    // Subscription usage via the same internal endpoint the official Codex CLI
    // uses (chatgpt.com/backend-api/wham/usage). Credentials: the CLI's own
    // OAuth token from ~/.codex/auth.json (preferred) or a pasted access token.
    //
    // UNOFFICIAL: this endpoint is undocumented and may change.

    var CODEX_META = {id: 'openai-codex', name: 'ChatGPT', color: '#10a37f', source: 'unofficial'};
    var CODEX_ENDPOINT = 'https://chatgpt.com/backend-api/wham/usage';

    // 5h ≈ 18000s; weekly ≈ 604800s. Fall back to null if unknown.
    function labelForSeconds(secs) {
        if (secs == null)
            return null;
        if (secs <= 21600)  // <= 6h
            return '5-hour window';
        if (secs <= 700000)  // <= ~8 days
            return 'Weekly';
        return null;
    }

    // Classify a window into our current(5h)/weekly/monthly buckets by duration.
    function bucketForSeconds(secs) {
        if (secs == null)
            return null;
        if (secs <= 21600)
            return 'current';
        if (secs <= 700000)
            return 'weekly';
        return 'monthly';
    }

    // The endpoint reports reset_at as epoch SECONDS; the UI renders resetsAt
    // via new Date(), which wants ms. Values that already look like ms pass through.
    function isoResetAt(value) {
        var n = Number(value);
        if (!Number.isFinite(n) || n <= 0)
            return null;
        return new Date(n > 1e12 ? n : n * 1000).toISOString();
    }

    // Build a Window from a raw wham/usage window object, choosing a label from
    // the actual window duration (limit_window_seconds) rather than its position,
    // since the 5h vs weekly ordering differs per plan.
    function codexToWindow(w) {
        if (!w)
            return null;
        var used = w.used ?? null;
        var limit = w.limit ?? null;
        var percent = w.used_percent ?? w.percent ?? null;
        if (percent == null && used != null && limit)
            percent = Math.round(used / limit * 100);
        var secs = w.limit_window_seconds ?? w.window_seconds ?? null;
        return window(used, limit, percent, isoResetAt(w.reset_at), labelForSeconds(secs));
    }

    function codexFetch(ctx) {
        var token = ctx.secrets['openai-codex'];

        // Prefer the CLI's own (fresh) token; fall back to a user-pasted one,
        // including when a login exists but refreshing its token fails.
        var authPromise = codexFreshAccessToken(ctx).catch(function(e) {
            if (token)
                return null;
            throw e;
        });

        return authPromise.then(function(acc) {
            if (acc?.accessToken)
                token = acc.accessToken;
            if (!token)
                throw new Error('No Codex login: run `codex login` or paste an access token in Wick settings.');

            var headers = {
                Authorization: 'Bearer ' + token,
                'User-Agent': 'codex-cli/1.0',
            };
            // ChatGPT-Account-Id improves accuracy when we know it.
            if (acc?.accountId)
                headers['ChatGPT-Account-Id'] = acc.accountId;
            return getJson(ctx, CODEX_ENDPOINT, headers);
        }).then(function(data) {
            // Collect every window object we can find in the response, then bucket
            // each by its actual duration (limit_window_seconds) into
            // current(5h)/weekly.
            var rl = data.rate_limit ?? data;
            var rawWindows = [];
            ['primary_window', 'primary', 'secondary_window', 'secondary',
             'rate_limit', 'window', 'windows'].forEach(function(key) {
                var w = rl[key];
                if (Array.isArray(w))
                    rawWindows.push.apply(rawWindows, w);
                else if (w)
                    rawWindows.push(w);
            });
            // Fall back to rl itself if it looks like a single window.
            if (rawWindows.length === 0 && (rl.used_percent != null || rl.used != null))
                rawWindows.push(rl);

            var buckets = {current: null, weekly: null, monthly: null};
            rawWindows.forEach(function(w) {
                var win = codexToWindow(w);
                if (!win)
                    return;
                var secs = w.limit_window_seconds ?? w.window_seconds ?? null;
                var bucket = bucketForSeconds(secs);
                // Place into the bucket; if duration unknown, prefer current then weekly.
                var target = bucket ?? (buckets.current ? 'weekly' : 'current');
                if (!buckets[target])
                    buckets[target] = win;
            });

            return usage({
                id: CODEX_META.id,
                name: CODEX_META.name,
                color: CODEX_META.color,
                source: CODEX_META.source,
                plan: codexPlanName(data.plan_type),
                current: buckets.current,
                weekly: buckets.weekly,
                monthly: buckets.monthly,
            });
        });
    }

    function codexPlanName(plan) {
        if (typeof plan !== 'string' || !plan)
            return null;
        if (plan.toLowerCase() === 'prolite')
            return 'Pro Lite';
        if (/^(free|go|plus|pro|team|business|enterprise|edu)$/i.test(plan))
            return plan[0].toUpperCase() + plan.slice(1).toLowerCase();
        return plan;
    }

    // --- Claude (Pro / Max) ---------------------------------------------------------
    // Subscription usage via Claude Code's own OAuth usage endpoint — the
    // backend behind the CLI's `/usage` view. Credentials: the CLI's OAuth
    // token from ~/.claude/.credentials.json (preferred, refreshed and written
    // back) or a pasted access token.
    //
    // UNOFFICIAL: this endpoint is undocumented and may change.
    //
    // Current response carries a `limits` array:
    //   { limits: [
    //       {kind: 'session',     percent: 22, resets_at: '2026-…'},
    //       {kind: 'weekly_all',  percent: 3,  resets_at: '2026-…'},
    //       {kind: 'weekly_scoped', percent: 59, scope: {model: …}} ] }
    // Older payloads instead have five_hour / seven_day objects whose
    // `utilization` was a 0–1 fraction (current responses report whole
    // percentages). `limits` wins when present.

    var CLAUDE_META = {id: 'claude', name: 'Claude', color: '#d97757', source: 'unofficial'};
    var CLAUDE_USAGE_URL = 'https://api.anthropic.com/api/oauth/usage';

    // Plan label from the CLI's credential metadata (subscriptionType /
    // rateLimitTier); pasted tokens carry no metadata, so the plan stays null.
    function claudePlan(account) {
        var tier = String(account?.rateLimitTier ?? '').toLowerCase();
        var sub = String(account?.subscriptionType ?? '').toLowerCase();
        if (tier.indexOf('max_20x') >= 0)
            return 'Max (20×)';
        if (tier.indexOf('max_5x') >= 0)
            return 'Max (5×)';
        if (sub === 'pro' || tier.indexOf('_pro') >= 0)
            return 'Pro';
        if (sub === 'max' || tier.indexOf('_max') >= 0)
            return 'Max';
        return sub ? sub.charAt(0).toUpperCase() + sub.slice(1) : null;
    }

    function claudePercent(value, fraction) {
        if (value == null || value === '')
            return null;
        var n = Number(value);
        if (!Number.isFinite(n) || n < 0)
            return null;
        // `limits[].percent` is already 0–100. Legacy utilization is 0–1;
        // only scale it when the whole legacy payload looks fractional.
        return fraction && n > 0 && n <= 1 ? n * 100 : n;
    }

    // Resets arrive as ISO strings today; accept epoch seconds/milliseconds too.
    function claudeResetAt(value) {
        if (value == null || value === '')
            return null;
        if (typeof value === 'string')
            return value;
        var n = Number(value);
        if (!Number.isFinite(n) || n <= 0)
            return null;
        return new Date(n > 1e12 ? n : n * 1000).toISOString();
    }

    function claudeWindow(raw, label, fraction) {
        if (!raw)
            return null;
        return window(null, null,
            claudePercent(raw.percent ?? raw.utilization, fraction),
            claudeResetAt(raw.resets_at ?? raw.resetsAt), label);
    }

    // {current, weekly} from a parsed usage payload. Only the two plan-wide
    // windows are shown: the API's per-model `weekly_scoped` rows would compete
    // for the single weekly slot, and the 5h/weekly pair is what `/usage` shows.
    function parseClaudeUsage(payload) {
        var session = null;
        var weekly = null;
        var limits = Array.isArray(payload?.limits) ? payload.limits : [];

        limits.forEach(function(lim) {
            if (!lim)
                return;
            var kind = String(lim.kind ?? lim.group ?? '');
            if (kind === 'session' && !session)
                session = lim;
            else if ((kind === 'weekly_all' || kind === 'weekly') && !weekly)
                weekly = lim;
        });

        var fh = payload?.five_hour;
        var sd = payload?.seven_day;
        if (!session && fh)
            session = fh;
        if (!weekly && sd)
            weekly = sd;

        // Legacy fallback: five_hour/seven_day.utilization was fractional when
        // every reported value is <= 1. Current responses already use percents.
        var fraction = false;
        if (!limits.length) {
            var values = [fh?.utilization, sd?.utilization]
                .map(Number)
                .filter(function(n) { return Number.isFinite(n); });
            fraction = values.length > 0 &&
                values.every(function(n) { return n <= 1; });
        }

        return {
            current: claudeWindow(session, '5-hour window', fraction),
            weekly: claudeWindow(weekly, 'Weekly', fraction),
        };
    }

    function claudeFetch(ctx) {
        // Prefer the CLI's own token (refreshed when expired); fall back to a
        // pasted access token, including when the CLI refresh fails.
        var pasted = ctx.secrets.claude;
        var account = null;

        var authPromise = claudeFreshAccessToken(ctx).then(function(acc) {
            account = acc;
            return acc;
        }).catch(function(e) {
            if (pasted)
                return null;
            throw e;
        });

        return authPromise.then(function(acc) {
            var token = acc?.accessToken ?? pasted;
            if (!token)
                throw new Error('No Claude login: run `claude`, then `/login`, or paste an access token in Wick settings.');

            return ctx.request({method: 'GET', url: CLAUDE_USAGE_URL, headers: {
                Authorization: 'Bearer ' + token,
                'anthropic-beta': 'oauth-2025-04-20',
                Accept: 'application/json',
                'User-Agent': 'wick',
            }});
        }).then(function(resp) {
            if (resp.status === 401 || resp.status === 403)
                throw new Error('Claude rejected the token — run `claude` to refresh it, or paste a new access token in Wick settings.');
            if (resp.status === 429)
                throw new Error('Claude usage endpoint is rate-limited (HTTP 429) — try again in a few minutes.');
            if (resp.status !== 200)
                throw new Error('Claude API error: HTTP ' + resp.status);

            var data;
            try {
                data = JSON.parse(resp.text);
            } catch (e) {
                throw new Error('Unexpected Claude usage response (not JSON)');
            }

            var wins = parseClaudeUsage(data);
            if (!wins.current && !wins.weekly)
                throw new Error('Unexpected Claude usage response shape (keys: ' +
                    Object.keys(data ?? {}).join(',') + ')');

            return usage({
                id: CLAUDE_META.id,
                name: CLAUDE_META.name,
                color: CLAUDE_META.color,
                source: CLAUDE_META.source,
                plan: claudePlan(account),
                current: wins.current,
                weekly: wins.weekly,
            });
        });
    }

    // --- X subscription (Grok) ------------------------------------------------------
    // The plan is now sold as an X subscription (x.ai folded SuperGrok into X),
    // but the billing surface is unchanged: the same one the grok CLI uses. The
    // `format=credits` variant returns the shared weekly usage pool percentage —
    // the number grok.com shows in Settings → Usage — as plain JSON.
    // Credentials: the CLI's own OAuth token from ~/.grok/auth.json (preferred,
    // with rotation write-back) or a pasted access token.
    //
    // UNOFFICIAL: this endpoint is undocumented and may change.
    //
    // Real response shape (verified):
    //   { config: {
    //       currentPeriod: {type: 'USAGE_PERIOD_TYPE_WEEKLY', start, end},
    //       creditUsagePercent: 19.0,
    //       productUsage: [{product: 'GrokBuild', usagePercent: 19.0}],
    //       isUnifiedBillingUser: true, ... } }

    var X_META = {id: 'x', name: 'SpaceXSI', color: '#ef4444', source: 'unofficial'};
    var GROK_ENDPOINT = 'https://cli-chat-proxy.grok.com/v1/billing?format=credits';
    var GROK_SETTINGS_URL = 'https://cli-chat-proxy.grok.com/v1/settings';

    function numberValue(value) {
        if (value && typeof value === 'object')
            value = value.val ?? value.value;
        var number = Number(value);
        return Number.isFinite(number) ? number : null;
    }

    function grokUsagePercent(cfg) {
        var explicit = numberValue(cfg?.creditUsagePercent ?? cfg?.credit_usage_percent);
        if (explicit != null)
            return explicit;

        var onDemandUsed = numberValue(cfg?.onDemandUsed ?? cfg?.on_demand_used);
        var onDemandCap = numberValue(cfg?.onDemandCap ?? cfg?.on_demand_cap);
        if (onDemandUsed != null && onDemandCap > 0)
            return onDemandUsed / onDemandCap * 100;

        var used = numberValue(cfg?.used ?? cfg?.totalUsed ?? cfg?.includedUsed);
        var limit = numberValue(cfg?.monthlyLimit ?? cfg?.monthly_limit);
        if (used != null && limit > 0)
            return used / limit * 100;

        // The credits endpoint omits proto3 zero fields. A current period with no
        // usage value is therefore a valid zero-usage response, not a shape error.
        if (cfg?.currentPeriod || cfg?.current_period ||
            cfg?.billingPeriodEnd || cfg?.billing_period_end)
            return 0;
        return null;
    }

    function grokFetch(ctx) {
        // The pasted-token key moved from 'supergrok' to 'x'; fall back to the
        // old one so a stored credential survives the rename.
        var token = ctx.secrets.x ?? ctx.secrets.supergrok;

        // Prefer the CLI's own (fresh) token; fall back to a user-pasted one,
        // including when a login exists but refreshing its token fails (e.g. an
        // expired/revoked refresh token).
        var authPromise = grokFreshAccessToken(ctx).catch(function(e) {
            if (token)
                return null;
            throw e;
        });

        return authPromise.then(function(acc) {
            if (acc?.accessToken)
                token = acc.accessToken;
            if (!token)
                throw new Error('No Grok login: run `grok login` or paste an access token in Wick settings.');

            var headers = {
                Authorization: 'Bearer ' + token,
                Accept: 'application/json',
                'x-xai-token-auth': 'xai-grok-cli',
            };
            return Promise.all([
                getJson(ctx, GROK_ENDPOINT, headers),
                getJson(ctx, GROK_SETTINGS_URL, headers).catch(function() { return null; }),
            ]);
        }).then(function(responses) {
            var resp = responses[0];
            var tier = responses[1]?.subscription_tier_display ?? responses[1]?.subscription_tier;
            var cfg = resp?.config ?? resp;
            var percent = grokUsagePercent(cfg);
            if (percent == null)
                throw new Error('Unexpected SpaceXSI response shape (keys: ' +
                    Object.keys(resp ?? {}).join(',') + ')');

            return usage({
                id: X_META.id,
                name: X_META.name,
                color: X_META.color,
                source: X_META.source,
                plan: typeof tier === 'string' ? tier.trim() || null : null,
                weekly: window(null, null, percent,
                    cfg?.currentPeriod?.end ?? cfg?.current_period?.end ??
                        cfg?.billingPeriodEnd ?? cfg?.billing_period_end ?? null, 'Weekly'),
            });
        });
    }

    // --- Z.ai / Zhipu ------------------------------------------------------------------
    // Coding-plan usage via the official quota API. Auth is the raw token (no
    // Bearer prefix), as used by Z.ai's own Claude Code plugin. Host override
    // via ctx.settings.zaiHost (gnome prefs offers the mainland host).
    //
    // Real response shape (verified):
    //   { code: 200, data: { limits: [
    //       { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage, nextResetTime },  // 5h window
    //       { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage, nextResetTime },  // weekly window
    //       { type: 'TIME_LIMIT',  unit: 5, number: 1, usage, currentValue, remaining,
    //         percentage, nextResetTime, usageDetails }                               // MCP calls
    //   ], level: 'pro' }, success: true }
    //
    // The GLM Coding Plan has exactly two quotas — the 5-hour and the weekly token
    // window (docs.z.ai/devpack/faq). The TIME_LIMIT entry is a separate monthly
    // allowance for the MCP tools (usageDetails: search-prime, web-reader, zread)
    // and is not a plan window, so it is not reported.

    var ZAI_META = {id: 'zai', name: 'Z.ai', color: '#3872e0', source: 'api'};
    var ZAI_PATH = '/api/monitor/usage/quota/limit';

    function msToIso(ms) {
        if (ms == null)
            return null;
        var n = Number(ms);
        if (!isFinite(n))
            return null;
        return new Date(n).toISOString();
    }

    function zaiFetch(ctx) {
        var token = ctx.secrets.zai;
        if (!token)
            return Promise.reject(new Error('No Z.ai token: paste your coding-plan token in Wick settings.'));

        var host = ctx.settings?.zaiHost ?? 'https://api.z.ai';
        return getJson(ctx, host + ZAI_PATH, {Authorization: token}).then(function(resp) {
            if (resp?.success === false || (resp?.code != null && resp.code !== 200))
                throw new Error('Z.ai API error: ' + (resp?.msg ?? 'unknown') +
                    ' (code ' + (resp?.code ?? '?') + ')');

            // Drill into the limits array regardless of nesting: it may be at
            // resp.limits, resp.data.limits, or resp.data being the array itself.
            var limits = null;
            if (Array.isArray(resp?.data?.limits))
                limits = resp.data.limits;
            else if (Array.isArray(resp?.limits))
                limits = resp.limits;
            else if (Array.isArray(resp?.data))
                limits = resp.data;
            else if (Array.isArray(resp))
                limits = resp;
            else
                throw new Error('Unexpected Z.ai response shape (keys: ' +
                    Object.keys(resp ?? {}).join(',') + ')');

            var plan = resp?.data?.level ?? resp?.level ?? null;

            // TOKENS_LIMIT entries are the plan's only quotas: the soonest-resetting
            // one is the 5-hour window, the next is the weekly window.
            var tokenWindows = limits
                .filter(function(l) { return l.type === 'TOKENS_LIMIT'; })
                .sort(function(a, b) { return (a.nextResetTime ?? 0) - (b.nextResetTime ?? 0); });

            var fiveHour = tokenWindows[0];
            var weekly = tokenWindows[1];

            return usage({
                id: ZAI_META.id,
                name: ZAI_META.name,
                color: ZAI_META.color,
                source: ZAI_META.source,
                plan: plan,
                current: fiveHour
                    ? window(null, null, fiveHour.percentage ?? null,
                        msToIso(fiveHour.nextResetTime), '5-hour window')
                    : null,
                weekly: weekly
                    ? window(null, null, weekly.percentage ?? null,
                        msToIso(weekly.nextResetTime), 'Weekly')
                    : null,
            });
        });
    }

    // --- Credit balances and allowances --------------------------------------------------
    var creditDefaults = {ollama: 60, deepseek: 20, near: 20, inference: 20};

    // Older configurations omit the allowance or store zero.
    function creditTarget(id, value) {
        if (value == null || value === '' || Number(value) === 0)
            return creditDefaults[id];
        var amount = Number(value);
        if (!Number.isFinite(amount) || amount < 0.01)
            throw new Error('Set a positive allowance in Wick settings');
        return amount;
    }

    // A balance is a snapshot, not a spending history. Use the same bar
    // direction as native quotas and keep the actual balance in the summary.
    function creditUsage(meta, target, remaining, currency) {
        var symbol = currency === 'USD' ? '$' : '¥';
        var used = Math.max(0, target - remaining);
        var pct = Math.min(100, used / target * 100);
        var summary = symbol + remaining.toFixed(2) + ' left of ' + symbol + target.toFixed(2);
        if (remaining < 0 || remaining > target)
            summary = (remaining < 0 ? '-' : '') + symbol + Math.abs(remaining).toFixed(2)
                + ' balance · ' + symbol + target.toFixed(2) + ' allowance';
        return usage({
            id: meta.id, name: meta.name, color: meta.color, source: meta.source,
            summary: summary,
            current: window(used, target, pct, null, 'Allowance used', currency),
        });
    }

    var DEEPSEEK_META = {id: 'deepseek', name: 'DeepSeek', color: '#4d6bfe', source: 'api'};

    function deepseekFetch(ctx) {
        var key = ctx.secrets.deepseek;
        if (!key)
            throw new Error('Add a DeepSeek API key in Wick settings');
        var target = creditTarget('deepseek', ctx.settings?.deepseekTarget);
        return getJson(ctx, 'https://api.deepseek.com/user/balance',
            {Authorization: 'Bearer ' + key}).then(function(data) {
            var balances = data?.balance_infos;
            if (!Array.isArray(balances) || balances.length !== 1)
                throw new Error('Expected one DeepSeek account currency');
            var info = balances[0];
            var value = info?.total_balance;
            if (!['USD', 'CNY'].includes(info?.currency) ||
                typeof value !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(value) || !Number.isFinite(Number(value)))
                throw new Error('Invalid DeepSeek balance or currency');
            return creditUsage(DEEPSEEK_META, target, Number(value), info.currency);
        });
    }

    var NEAR_META = {id: 'near', name: 'NEAR AI Cloud', color: '#2ac99c', source: 'api'};

    function nearFetch(ctx) {
        var token = ctx.secrets.near;
        if (!token || /^(sk-|rt_)/.test(token))
            throw new Error('Add a NEAR AI Cloud Platform access token');
        var org = String(ctx.settings?.nearOrg ?? '').trim();
        if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(org))
            throw new Error('Set the NEAR AI organization UUID');
        var target = creditTarget('near', ctx.settings?.nearTarget);
        return getJson(ctx, 'https://cloud-platform.near.ai/v1/organizations/' + org + '/usage/balance',
            {Authorization: 'Bearer ' + token}).then(function(data) {
            if (!Number.isSafeInteger(data?.remaining))
                throw new Error('No finite NEAR AI credit balance returned');
            return creditUsage(NEAR_META, target, data.remaining / 1e9, 'USD');
        });
    }

    // The active team wallet is separate from Inference Pass plan quotas.
    var PASS_META = {id: 'inference-pass', name: 'Inference.net Pass', color: '#7859ff', source: 'api'};
    var INFERENCE_META = {id: 'inference', name: 'Inference.net', color: '#7859ff', source: 'cli'};

    function inferencePassFetch(ctx) {
        var key = ctx.secrets['inference-pass'];
        if (!key)
            throw new Error('Add an Inference.net plan key');
        return getJson(ctx, 'https://api.inference.net/v1/usage',
            {Authorization: 'Bearer ' + key}).then(function(data) {
            var result = usage(Object.assign({}, PASS_META, {plan: data?.plan?.plan}));
            if (Array.isArray(data?.allowances)) {
                data.allowances.forEach(function(a) {
                    if (!['week', 'month'].includes(a?.window) || !Number.isFinite(a.used_percent))
                        return;
                    var weekly = a.window === 'week';
                    result.windows[weekly ? 'weekly' : 'monthly'] =
                        window(null, null, a.used_percent, a.resets_at, weekly ? 'Weekly' : 'Monthly');
                });
            }
            if (!result.windows.weekly && !result.windows.monthly)
                throw new Error('No Inference Pass allowance returned');
            return result;
        });
    }

    // The CLI does not document a stable JSON schema. Accept explicit
    // currency fields only and never interpret a missing field as zero.
    function inferenceBalanceUsd(output) {
        var raw;
        try { raw = JSON.parse(output); } catch (e) {
            throw new Error('Run inf auth login and check inf --json team credit-balance');
        }
        var data = raw?.data ?? raw;
        var usd = data?.balanceUsd ?? data?.creditBalanceUsd ?? data?.spendableBalanceUsd ??
            data?.availableBalanceUsd ?? data?.balance_usd;
        var nano = data?.balanceNanocredits ?? data?.creditBalanceNanocredits ??
            data?.spendableBalanceNanocredits ?? data?.availableBalanceNanocredits;
        if (usd == null && nano == null && data?.currency === 'USD')
            usd = data.balance;
        var value = usd ?? nano;
        if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value))
            value = Number(value);
        if (!Number.isFinite(value))
            throw new Error('Unrecognized Inference.net credit balance');
        return usd == null ? value / 1e9 : value;
    }

    function inferenceFetch(ctx) {
        if (!ctx.readInferenceBalance)
            throw new Error('Install the inf CLI and run inf auth login');
        var target = creditTarget('inference', ctx.settings?.inferenceTarget);
        return ctx.readInferenceBalance().then(function(output) {
            return creditUsage(INFERENCE_META, target, inferenceBalanceUsd(output), 'USD');
        });
    }

    // https://docs.ollama.com/api/balance
    var OLLAMA_META = {id: 'ollama', name: 'Ollama Cloud', color: '#f0b429', source: 'api'};

    function ollamaWindow(quota, label) {
        if (!quota)
            return null;
        var remaining = quota.remaining_percent;
        if (!Number.isFinite(remaining) || remaining < 0 || remaining > 100)
            throw new Error('Invalid Ollama remaining percentage');
        return window(null, null, 100 - remaining, quota.resets_at, label);
    }

    function ollamaFetch(ctx) {
        var key = ctx.secrets.ollama;
        if (!key)
            throw new Error('Add an Ollama API key from ollama.com/settings/keys');
        return getJson(ctx, 'https://ollama.com/api/balance', {Authorization: 'Bearer ' + key})
            .then(function(data) {
                var included = data?.included;
                var purchased = data?.purchased?.balance_usd;
                if (included?.session || included?.weekly) {
                    return usage(Object.assign({}, OLLAMA_META, {
                        current: ollamaWindow(included.session, 'Session (5h)'),
                        weekly: ollamaWindow(included.weekly, 'Weekly'),
                        summary: Number.isFinite(purchased) && purchased > 0
                            ? '$' + purchased.toFixed(2) + ' purchased' : null,
                    }));
                }
                if (!Number.isFinite(included?.balance_usd) || !Number.isFinite(purchased))
                    throw new Error('Incomplete Ollama credit balance');
                var target = creditTarget('ollama', ctx.settings?.ollamaTarget);
                return creditUsage(OLLAMA_META, target, included.balance_usd + purchased, 'USD');
            });
    }

    // --- OpenCode Go ------------------------------------------------------------------------
    // https://opencode.ai/docs/console/go/#usage
    var OPENCODE_META = {id: 'opencode-go', name: 'OpenCode', color: '#7c3aed', source: 'api'};
    var OPENCODE_URL = 'https://opencode.ai/inference/go/v1/usage';

    function normalizeOpencodeKey(value) {
        var key = String(value ?? '').trim();
        if (!key)
            throw new Error('Paste an OpenCode Go API key in Wick settings.');
        if (key.toLowerCase().indexOf('bearer ') === 0)
            key = key.slice('bearer '.length).trim();
        if (key.indexOf('Fe26.2**') === 0 || /^auth=/i.test(key))
            throw new Error(
                'That looks like a dashboard cookie. Paste an OpenCode Go API key instead.');
        return key;
    }

    function opencodeWindow(w, label) {
        return window(null, null, w.percent ?? null, w.resetsAt ?? null, label);
    }

    function opencodeFetch(ctx) {
        var key = normalizeOpencodeKey(ctx.secrets['opencode-go']);
        return getJson(ctx, OPENCODE_URL, {Authorization: 'Bearer ' + key}).then(function(resp) {
            var windows = resp?.usage;
            if (!windows?.rolling || !windows?.weekly || !windows?.monthly)
                throw new Error('Unexpected OpenCode usage response (keys: ' +
                    Object.keys(resp ?? {}).join(',') + ')');

            return usage({
                id: OPENCODE_META.id,
                name: OPENCODE_META.name,
                color: OPENCODE_META.color,
                source: OPENCODE_META.source,
                current: opencodeWindow(windows.rolling, '5-hour window'),
                weekly: opencodeWindow(windows.weekly, 'Weekly'),
                monthly: opencodeWindow(windows.monthly, 'Monthly'),
            });
        });
    }

    // --- Meta Muse -----------------------------------------------------------------------------
    // Meta exposes no usage REST endpoint — the CLI receives usage in-band, as an SSE
    // event frame on its own streaming model requests. Wick sends a minimal request
    // (16 tokens, the API minimum) and reads the same frame. The key comes from the
    // Muse Code CLI's ~/.config/muse/auth.json (run `muse login` once); a pasted Meta
    // API key works too.
    //
    // UNOFFICIAL: this frame is undocumented and may change. Accounts without a
    // Muse Code subscription receive no frame at all — surfaced as an error
    // rather than faked numbers.
    //
    // Real frame (verified live):
    //   event: response.subscription_usage
    //   data: {"subscription":{
    //       "tier":"27681527378179523",
    //       "weekly":{"resets_at":1789344000,"used_percent":1},
    //       "window":{"resets_at":1788997190,"used_percent":0,
    //                  "window_duration_mins":300}}}
    // (`resets_at` is a unix timestamp in seconds.)

    var MUSE_META = {id: 'meta-muse', name: 'Muse', color: '#0866FF', source: 'unofficial'};
    var MUSE_MODEL = 'muse-spark-1.3';
    var MUSE_MIN_OUTPUT_TOKENS = 16;  // the API rejects max_output_tokens < 16

    function isoFromUnix(secs) {
        var n = Number(secs);
        return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null;
    }

    // Meta floors used_percent at 99 — it never reports 100, even when the
    // window is spent: a probe small enough to fit under the remaining sliver
    // can still come back 200. So a reported 99 IS an exhausted window and
    // reads as a full bar, whether or not the probe was rejected.
    function musePercent(p) {
        return Number(p) >= 99 ? 100 : p;
    }

    // Walk the SSE lines; the usage snapshot is the data payload of the
    // `response.subscription_usage` event.
    function parseSubscriptionFrame(text) {
        var eventName = null;
        var lines = text.split('\n');
        for (var i = 0; i < lines.length; i++) {
            var line = lines[i];
            if (line.indexOf('event:') === 0)
                eventName = line.slice('event:'.length).trim();
            else if (line.indexOf('data:') === 0 && eventName === 'response.subscription_usage') {
                var data = line.slice('data:'.length).trim();
                if (data === '[DONE]')
                    continue;
                try {
                    return JSON.parse(data)?.subscription ?? null;
                } catch (e) {
                    return null;
                }
            }
        }
        return null;
    }

    function museFetch(ctx) {
        // Prefer the CLI's own key; fall back to a user-pasted one.
        return museAccount(ctx).then(function(account) {
            var key = account?.apiKey ?? ctx.secrets['meta-muse'] ?? null;
            if (!key)
                throw new Error(
                    'No Muse login: run `muse login` or paste a Meta API key (LLM|…) in Wick settings.');

            var base = account?.baseUrl ?? 'https://api.meta.ai/v1';
            return postText(ctx, base + '/responses', JSON.stringify({
                model: MUSE_MODEL,
                input: 'hi',
                max_output_tokens: MUSE_MIN_OUTPUT_TOKENS,
                stream: true,
            }), {
                Authorization: 'Bearer ' + key,
                'Content-Type': 'application/json',
                Accept: 'text/event-stream',
            }).then(function(resp) {
                if (resp.status === 401)
                    throw new Error('Meta rejected the key — run `muse login` again or re-paste the API key.');
                if (resp.status === 429) {
                    // Out of quota: the error envelope may carry the reset time; if the
                    // frame still arrived (it precedes the error), use it.
                    var sub429 = parseSubscriptionFrame(resp.text);
                    var resetsAt429 = isoFromUnix(sub429?.window?.resets_at);
                    return usage({
                        id: MUSE_META.id,
                        name: MUSE_META.name,
                        color: MUSE_META.color,
                        source: MUSE_META.source,
                        current: window(null, null, 100, resetsAt429, '5-hour window'),
                        weekly: sub429?.weekly
                            ? window(null, null, musePercent(sub429.weekly.used_percent),
                                isoFromUnix(sub429.weekly.resets_at), 'Weekly')
                            : null,
                    });
                }
                if (resp.status < 200 || resp.status >= 300) {
                    var message = 'HTTP ' + resp.status;
                    try {
                        message = JSON.parse(resp.text)?.error?.message ?? message;
                    } catch (e) {}
                    throw new Error('Meta API error: ' + message);
                }

                var sub = parseSubscriptionFrame(resp.text);
                if (!sub?.window)
                    throw new Error('No subscription usage in the response — is a Muse Code plan active on this account?');

                var hours = Math.round((Number(sub.window.window_duration_mins) || 300) / 60);
                return usage({
                    id: MUSE_META.id,
                    name: MUSE_META.name,
                    color: MUSE_META.color,
                    source: MUSE_META.source,
                    current: window(null, null, musePercent(sub.window.used_percent),
                        isoFromUnix(sub.window.resets_at), hours + '-hour window'),
                    weekly: sub.weekly
                        ? window(null, null, musePercent(sub.weekly.used_percent),
                            isoFromUnix(sub.weekly.resets_at), 'Weekly')
                        : null,
                });
            });
        });
    }

    // --- Devin ---------------------------------------------------------------------------------------
    // Account quota (the daily/weekly ACU percentages shown in Devin's own
    // Usage settings) via the same internal billing endpoints app.devin.ai
    // calls. Credentials: the Devin CLI's session token from
    // ~/.local/share/devin/credentials.toml (preferred), or a pasted token —
    // either that session token or a `cog_` personal access token.
    //
    // The token alone is enough: /v3/self reports the organization, so a
    // pasted credential needs no org-id field. The CLI's config.json org id is
    // only a fallback when /v3/self is unavailable.
    //
    // UNOFFICIAL: these billing endpoints are undocumented and may change.

    var DEVIN_META = {id: 'devin', name: 'Devin', color: '#14b8a6', source: 'unofficial'};
    var DEVIN_API = 'https://api.devin.ai';
    var DEVIN_CREDS_PATH = '/.local/share/devin/credentials.toml';
    var DEVIN_CONFIG_PATH = '/.config/devin/config.json';

    // The CLI writes a flat TOML file (key = "value"), so a real TOML parser
    // would be overkill. Unknown/malformed lines are ignored.
    function parseDevinCredentials(text) {
        var out = {};
        String(text ?? '').split(/\r?\n/).forEach(function(line) {
            var m = /^\s*([A-Za-z0-9_-]+)\s*=\s*"(.*)"\s*$/.exec(line);
            if (!m)
                return;
            try {
                out[m[1]] = JSON.parse('"' + m[2] + '"');
            } catch (e) {
                out[m[1]] = m[2];
            }
        });
        return out;
    }

    // Promise<{token, api, orgId}|null> from the Devin CLI's own files.
    function devinCliCredential(ctx) {
        return Promise.all([
            ctx.readFile(ctx.home + DEVIN_CREDS_PATH),
            ctx.readFile(ctx.home + DEVIN_CONFIG_PATH),
        ]).then(function(files) {
            var creds = parseDevinCredentials(files[0]);
            var token = creds.windsurf_api_key ?? null;
            if (!token)
                return null;

            var orgId = null;
            try {
                orgId = JSON.parse(files[1] || '{}')?.devin?.org_id ?? null;
            } catch (e) {
                // Missing or malformed config.json: /v3/self still resolves it.
            }
            return {
                token: token,
                api: String(creds.devin_api_url || DEVIN_API).replace(/\/+$/, ''),
                orgId: orgId,
            };
        });
    }

    function devinIsAuthError(e) {
        return /HTTP 40[13]|Unauthorized|Forbidden/i.test(String(e?.message ?? e));
    }

    // The API returns the used percentage (not remaining), and the UI's
    // wording is "daily quota is N% used". A quota plan without a daily
    // window sets hide_daily_quota, so that window is omitted rather than
    // rendered as 0%.
    function devinQuotaWindow(percent, resetsAt, label) {
        var n = Number(percent);
        if (percent == null || !Number.isFinite(n))
            return null;
        return window(null, null, n, resetsAt ?? null, label);
    }

    function parseDevinQuotaUsage(resp) {
        if (!resp || typeof resp !== 'object')
            throw new Error('Unexpected Devin quota response.');
        return {
            current: resp.hide_daily_quota
                ? null
                : devinQuotaWindow(resp.daily_percentage, resp.daily_reset_at, 'Daily quota'),
            weekly: devinQuotaWindow(resp.weekly_percentage, resp.weekly_reset_at, 'Weekly quota'),
        };
    }

    function devinPlanName(slug) {
        if (!slug)
            return null;
        var s = String(slug);
        return s.charAt(0).toUpperCase() + s.slice(1);
    }

    function devinFetchWithCredential(ctx, cred) {
        var headers = {Authorization: 'Bearer ' + cred.token, Accept: 'application/json'};

        // Ask /v3/self first: primary_billing_org_id is the org whose quota
        // this account actually draws on, which can differ from the CLI's
        // currently selected org. The config org id is only a fallback.
        return getJson(ctx, cred.api + '/v3/self', headers).then(function(self) {
            var org = self?.primary_billing_org_id ?? self?.org_id ?? self?.devin_sessions_org_id;
            if (!org)
                throw new Error('Devin did not report an organization for this token.');
            return org;
        }).catch(function(e) {
            if (cred.orgId)
                return cred.orgId;
            throw e;
        }).then(function(orgId) {
            var base = cred.api + '/' + encodeURIComponent(orgId);
            return Promise.all([
                getJson(ctx, base + '/billing/quota/usage', headers),
                // Plan name is cosmetic; never fail the quota fetch over it.
                getJson(ctx, base + '/billing/status', headers).catch(function() { return null; }),
            ]);
        }).then(function(responses) {
            var wins = parseDevinQuotaUsage(responses[0]);
            if (!wins.current && !wins.weekly)
                throw new Error('This Devin plan has no quota allocation (billing uses credits).');
            return usage({
                id: DEVIN_META.id,
                name: DEVIN_META.name,
                color: DEVIN_META.color,
                source: DEVIN_META.source,
                plan: devinPlanName(responses[1]?.plan_slug),
                current: wins.current,
                weekly: wins.weekly,
            });
        });
    }

    function devinFetch(ctx) {
        var pasted = String(ctx.secrets?.devin ?? '').trim();

        return devinCliCredential(ctx).then(function(cli) {
            var candidates = [];
            if (cli?.token)
                candidates.push(cli);
            if (pasted)
                candidates.push({token: pasted, api: DEVIN_API, orgId: null});
            if (candidates.length === 0)
                throw new Error(
                    'No Devin login: run `devin auth login` or paste a token in Wick settings.');

            // CLI token first; a pasted token is the fallback when the CLI's
            // session has expired (same preference as the other providers).
            return devinFetchWithCredential(ctx, candidates[0]).catch(function(e) {
                if (candidates.length < 2 || !devinIsAuthError(e))
                    throw e;
                return devinFetchWithCredential(ctx, candidates[1]);
            });
        }).catch(function(e) {
            if (devinIsAuthError(e))
                throw new Error('Devin rejected the token or it lacks account-quota access — ' +
                    'run `devin auth login` or re-paste it.');
            throw e;
        });
    }

    // --- MiniMax -------------------------------------------------------------------------------------
    // M Plan usage via the official quota endpoint the MiniMax CLI itself uses
    // (github.com/MiniMax-AI/cli): GET /v1/token_plan/remains with Bearer auth.
    // M Plan replaced the Token Plan on 2026-10-01; keys are generated at
    // platform.minimax.io. Whatever the user pastes is sent as-is — key-type
    // policing is MiniMax's job; errors surface verbatim. Official API.
    //
    // Real response shape (verified via tokscale's fixtures):
    //   { model_remains: [
    //       { model_name: 'general',
    //         current_interval_remaining_percent: 98,     // remaining, not used
    //         end_time: 1781852400000,                    // epoch ms (sometimes seconds)
    //         current_weekly_status: 1,                   // 1 = active, 0 = plan has no weekly limit
    //         current_weekly_remaining_percent: 67,
    //         weekly_end_time: 1782057600000 },
    //       ... ],                                        // one row per model
    //     base_resp: { status_code: 0, status_msg: 'success' } }
    //
    // Rows are per-model; each window reports the most-used model (the binding one).

    var MINIMAX_META = {id: 'minimax', name: 'MiniMax', color: '#d7264d', source: 'api'};
    var MINIMAX_HOST = 'https://api.minimax.io';
    var MINIMAX_PATH = '/v1/token_plan/remains';

    // The payload mixes epoch seconds and milliseconds across fields; the UI
    // renders resetsAt via new Date(), which wants ms.
    function epochMsToIso(value) {
        var n = Number(value);
        if (!Number.isFinite(n) || n <= 0)
            return null;
        if (n < 1e12)
            n = n * 1000;
        return new Date(n).toISOString();
    }

    // {current, weekly} from a parsed token_plan/remains body. The percents in
    // the payload are REMAINING quota; wick reports used = 100 - remaining.
    // An inactive weekly status (status 0 = plan without a weekly limit) must
    // not render as 100% used, so that window is dropped.
    function parseTokenPlanRemains(resp) {
        var status = resp?.base_resp?.status_code;
        if (status != null && status !== 0) {
            if (status === 1004)
                throw new Error('MiniMax rejected the key (status 1004) — check it at platform.minimax.io.');
            throw new Error('MiniMax API error: ' + (resp?.base_resp?.status_msg ?? 'status_code ' + status));
        }

        var rows = resp?.model_remains;
        if (!Array.isArray(rows) || rows.length === 0)
            throw new Error('Unexpected MiniMax response shape (keys: ' +
                Object.keys(resp ?? {}).join(',') + ')');

        // Most-used model per window type = the binding constraint.
        var current = null;
        var weekly = null;
        rows.forEach(function(row) {
            var remaining = row?.current_interval_remaining_percent;
            if (remaining != null && (current === null || remaining < current.remaining))
                current = {remaining: remaining, resetsAt: epochMsToIso(row.end_time)};
            if (Number(row?.current_weekly_status) !== 0) {
                var wkRemaining = row?.current_weekly_remaining_percent;
                if (wkRemaining != null && (weekly === null || wkRemaining < weekly.remaining))
                    weekly = {remaining: wkRemaining, resetsAt: epochMsToIso(row.weekly_end_time)};
            }
        });

        return {
            current: current
                ? window(null, null, 100 - current.remaining, current.resetsAt, '5-hour window')
                : null,
            weekly: weekly
                ? window(null, null, 100 - weekly.remaining, weekly.resetsAt, 'Weekly')
                : null,
        };
    }

    function minimaxFetch(ctx) {
        var key = String(ctx.secrets?.minimax ?? '').trim();
        if (!key)
            return Promise.reject(new Error(
                'No MiniMax key: paste your API key from platform.minimax.io in Wick settings.'));

        return getJson(ctx, MINIMAX_HOST + MINIMAX_PATH, {
            Authorization: 'Bearer ' + key,
            Accept: 'application/json',
        }).then(function(resp) {
            var wins = parseTokenPlanRemains(resp);
            return usage({
                id: MINIMAX_META.id,
                name: MINIMAX_META.name,
                color: MINIMAX_META.color,
                source: MINIMAX_META.source,
                current: wins.current,
                weekly: wins.weekly,
            });
        });
    }

    // --- Vercel Token Pass ----------------------------------------------------------------
    // Token Pass usage via Vercel AI Gateway's official credits endpoint.
    // Any AI Gateway credential works (standard API key, Token Pass-scoped
    // key, or OIDC token), sent as a Bearer token. The response reports the
    // team's Token Pass allowance in USD: `token_pass.remaining` and
    // `resets_at` for the monthly pass, plus a `window` with `limit`, `used`,
    // `started_at` and `resets_at` for the fixed 5-hour window on Token Pass.
    // Token Pass Plus has no 5-hour window. The live API also reports the
    // monthly `granted` amount (undocumented); when absent, the documented
    // 5-hour cap (20% of the monthly grant) lets us derive the monthly grant.
    //
    // Documented response shape:
    //   { balance: '95.50', total_used: '4.50', token_pass: {
    //       granted: '20', remaining: '12.34', resets_at: '2026-12-01T00:00:00.000Z',
    //       window: { limit: '4.00', used: '1.25',
    //                 started_at: '2026-11-15T12:00:00.000Z',
    //                 resets_at: '2026-11-15T17:00:00.000Z' } } }

    var VERCEL_META = {id: 'vercel', name: 'Vercel Token Pass', color: '#000000', source: 'api'};
    var VERCEL_CREDITS_URL = 'https://ai-gateway.vercel.sh/v1/credits';

    function vercelUsd(value) {
        if (typeof value === 'string') {
            var text = value.trim();
            if (!/^\d+(?:\.\d+)?$/.test(text))
                return null;
            value = Number(text);
        }
        if (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
            return null;
        return value;
    }

    function vercelPercent(used, limit) {
        if (!(limit > 0))
            return null;
        return Math.max(0, Math.min(100, used / limit * 100));
    }

    function parseVercelCredits(resp) {
        if (!resp || typeof resp !== 'object' || Array.isArray(resp))
            throw new Error('Unexpected Vercel AI Gateway credits response.');
        var pass = resp.token_pass;
        if (pass == null)
            throw new Error('No active Vercel Token Pass on this team (or the key cannot read it).');
        if (typeof pass !== 'object' || Array.isArray(pass))
            throw new Error('Unexpected Vercel Token Pass response.');

        var rawWindow = pass.window && typeof pass.window === 'object' &&
            !Array.isArray(pass.window) ? pass.window : null;
        var windowLimit = rawWindow ? vercelUsd(rawWindow.limit) : null;
        var windowUsed = rawWindow ? vercelUsd(rawWindow.used) : null;

        var current = null;
        if (rawWindow && windowLimit != null && windowLimit > 0 && windowUsed != null) {
            current = window(windowUsed, windowLimit,
                vercelPercent(windowUsed, windowLimit),
                resetIso(rawWindow.resets_at), '5-hour window', 'usd');
        }

        var granted = vercelUsd(pass.granted);
        if ((granted == null || granted <= 0) && windowLimit != null && windowLimit > 0)
            granted = windowLimit * 5;
        var remaining = vercelUsd(pass.remaining);

        var monthly = null;
        if (granted != null && granted > 0 && remaining != null) {
            var monthlyUsed = Math.max(granted - remaining, 0);
            monthly = window(monthlyUsed, granted,
                vercelPercent(monthlyUsed, granted),
                resetIso(pass.resets_at), 'Monthly', 'usd');
        }

        if (!current && !monthly)
            throw new Error('Vercel Token Pass response had no usable usage windows.');
        return {current: current, monthly: monthly};
    }

    function vercelFetch(ctx) {
        var key = String(ctx.secrets?.vercel ?? '').trim();
        if (key.toLowerCase().indexOf('bearer ') === 0)
            key = key.slice('bearer '.length).trim();
        if (!key)
            return Promise.reject(new Error(
                'No Vercel AI Gateway API key: paste a team AI Gateway key in Wick settings.'));

        return ctx.request({method: 'GET', url: VERCEL_CREDITS_URL, headers: {
            Authorization: 'Bearer ' + key,
            Accept: 'application/json',
        }}).then(function(resp) {
            if (resp.status === 401 || resp.status === 403)
                throw new Error('Vercel AI Gateway rejected the API key (HTTP ' + resp.status +
                    ') — use a team AI Gateway API key and paste it in Wick settings.');
            if (resp.status !== 200)
                throw new Error('Vercel AI Gateway API error: HTTP ' + resp.status);

            var data;
            try {
                data = JSON.parse(resp.text);
            } catch (e) {
                throw new Error('Unexpected Vercel AI Gateway response (not JSON).');
            }
            var wins = parseVercelCredits(data);
            return usage({
                id: VERCEL_META.id,
                name: VERCEL_META.name,
                color: VERCEL_META.color,
                source: VERCEL_META.source,
                current: wins.current,
                monthly: wins.monthly,
            });
        });
    }

    // --- Synthetic ---------------------------------------------------------------------------
    // Subscription quota via Synthetic's official GET /v2/quotas endpoint.
    // API keys (`syn_...`) are created at synthetic.new and sent as a Bearer
    // token. Current plans expose a single weekly credit allowance as
    // planWeeklyLimit.percentRemaining (percentage points, 0-100); older
    // responses used rollingFiveHourLimit + weeklyTokenLimit, and legacy
    // responses used subscription. Search has its own hourly quota, which is
    // not a plan window and is ignored here.
    //
    // Real response shapes (verified):
    //   {"planWeeklyLimit":{"nextRegenAt":"…","percentRemaining":82.5,"nextRegenPercent":12.5}}
    //   {"rollingFiveHourLimit":{"remaining":40,"max":135,"nextTickAt":"…",
    //                            "tickPercent":0.1,"limited":false},
    //    "weeklyTokenLimit":{"nextRegenAt":"…","percentRemaining":75}}
    //   {"subscription":{"limit":135,"requests":33,"renewsAt":"…"}}
    //   {"search":{"hourly":{"limit":250,"requests":10,"renewsAt":"…"}}}

    var SYNTHETIC_META = {id: 'synthetic', name: 'Synthetic', color: '#6366f1', source: 'api'};
    var SYNTHETIC_URL = 'https://api.synthetic.new/v2/quotas';

    function syntheticNumber(value) {
        if (value && typeof value === 'object')
            value = value.val ?? value.value;
        if (value == null || value === '')
            return null;
        var n = Number(value);
        return Number.isFinite(n) ? n : null;
    }

    function syntheticPercent(value) {
        var n = syntheticNumber(value);
        if (n == null)
            return null;
        return Math.max(0, Math.min(100, n));
    }

    function syntheticResetAt(value) {
        if (value == null || value === '')
            return null;
        if (typeof value === 'string') {
            var text = value.trim();
            if (!text)
                return null;
            var ms = Date.parse(text);
            return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
        }
        var n = syntheticNumber(value);
        if (n == null || n <= 0)
            return null;
        return new Date(n < 1e12 ? n * 1000 : n).toISOString();
    }

    // Quota payloads are reported as what REMAINS; Wick stores used percent.
    // percentRemaining is already in percentage points even below 1%, so do
    // not treat small values as fractions.
    function syntheticUsedFromRemaining(record) {
        if (!record || typeof record !== 'object')
            return null;
        var remaining = syntheticPercent(
            record.percentRemaining ?? record.remainingPercent ??
            record.remaining_percent ?? record.percent_remaining);
        if (remaining != null)
            return syntheticPercent(100 - remaining);
        return syntheticPercent(
            record.percentUsed ?? record.usedPercent ??
            record.used_percent ?? record.percent_used ??
            record.percent);
    }

    function parseSyntheticQuota(resp) {
        if (!resp || typeof resp !== 'object' || Array.isArray(resp))
            throw new Error('Unexpected Synthetic usage response (not a JSON object)');

        var data = resp.data && typeof resp.data === 'object' && !Array.isArray(resp.data)
            ? resp.data : {};
        function slot(name) {
            var value = resp[name];
            if (value === undefined || value === null)
                value = data[name];
            return value;
        }
        function pickString(obj, keys) {
            for (var i = 0; i < keys.length; i++) {
                var value = obj?.[keys[i]];
                if (typeof value === 'string' && value.trim())
                    return value.trim();
            }
            return null;
        }

        var planWeekly = slot('planWeeklyLimit');
        var rolling = slot('rollingFiveHourLimit');
        var weeklyToken = slot('weeklyTokenLimit');
        var subscription = slot('subscription');

        var current = null;
        var weekly = null;

        var planUsed = syntheticUsedFromRemaining(planWeekly);
        if (planUsed != null) {
            weekly = window(null, null, planUsed,
                syntheticResetAt(planWeekly.nextRegenAt ?? planWeekly.next_regen_at ??
                    planWeekly.renewsAt ?? planWeekly.renew_at),
                'Weekly');
        } else {
            if (rolling && typeof rolling === 'object') {
                var rollingUsed = null;
                if (rolling.limited === true) {
                    rollingUsed = 100;
                } else {
                    var max = syntheticNumber(rolling.max);
                    var remaining = syntheticNumber(rolling.remaining);
                    if (max != null && max > 0 && remaining != null)
                        rollingUsed = syntheticPercent((max - remaining) / max * 100);
                    else
                        rollingUsed = syntheticPercent(rolling.percent);
                }
                if (rollingUsed != null) {
                    current = window(null, null, rollingUsed,
                        syntheticResetAt(rolling.nextTickAt ?? rolling.next_tick_at ??
                            rolling.nextRegenAt ?? rolling.renewsAt),
                        '5-hour window');
                }
            }
            var weeklyUsed = syntheticUsedFromRemaining(weeklyToken);
            if (weeklyUsed != null) {
                weekly = window(null, null, weeklyUsed,
                    syntheticResetAt(weeklyToken.nextRegenAt ?? weeklyToken.next_regen_at ??
                        weeklyToken.renewsAt ?? weeklyToken.renew_at),
                    'Weekly');
            }
            // Legacy responses counted subscription requests over the billing
            // period; only use that counter when no newer window was reported.
            if (!current && !weekly && subscription && typeof subscription === 'object') {
                var limit = syntheticNumber(
                    subscription.limit ?? subscription.max ??
                    subscription.total ?? subscription.requestLimit);
                var requests = syntheticNumber(
                    subscription.requests ?? subscription.used ??
                    subscription.usedRequests ?? subscription.requestCount);
                if (requests == null && limit != null)
                    requests = 0;
                if (limit != null && limit > 0 && requests != null) {
                    current = window(requests, limit,
                        syntheticPercent(requests / limit * 100),
                        syntheticResetAt(subscription.renewsAt ?? subscription.renews_at ??
                            subscription.resetAt ?? subscription.resetsAt),
                        '5-hour window');
                }
            }
        }

        var planKeys = ['plan', 'planName', 'plan_name', 'tier',
            'subscriptionPlan', 'subscription_plan', 'package'];
        var plan = pickString(resp, planKeys) || pickString(data, planKeys);
        return {current: current, weekly: weekly, plan: plan};
    }

    function syntheticFetch(ctx) {
        var key = String(ctx.secrets?.synthetic ?? '').trim();
        if (key.toLowerCase().indexOf('bearer ') === 0)
            key = key.slice('bearer '.length).trim();
        if (!key)
            return Promise.reject(new Error(
                'No Synthetic API key: paste your key from synthetic.new in Wick settings.'));

        return ctx.request({method: 'GET', url: SYNTHETIC_URL, headers: {
            Authorization: 'Bearer ' + key,
            Accept: 'application/json',
        }}).then(function(resp) {
            if (resp.status === 401 || resp.status === 403)
                throw new Error('Synthetic rejected the API key — check it at synthetic.new ' +
                    'or paste a new key in Wick settings.');
            if (resp.status === 429)
                throw new Error('Synthetic usage endpoint is rate-limited (HTTP 429) — ' +
                    'try again in a few minutes.');
            if (resp.status !== 200)
                throw new Error('Synthetic API error: HTTP ' + resp.status);

            var data;
            try {
                data = JSON.parse(resp.text);
            } catch (e) {
                throw new Error('Unexpected Synthetic usage response (not JSON)');
            }
            if (data?.error) {
                var message = typeof data.error === 'string'
                    ? data.error : (data.error.message ?? 'unknown error');
                throw new Error('Synthetic API error: ' + message);
            }

            var wins = parseSyntheticQuota(data);
            if (!wins.current && !wins.weekly)
                throw new Error('Unexpected Synthetic usage response shape (keys: ' +
                    Object.keys(data ?? {}).join(',') + ')');

            return usage({
                id: SYNTHETIC_META.id,
                name: SYNTHETIC_META.name,
                color: SYNTHETIC_META.color,
                source: SYNTHETIC_META.source,
                plan: wins.plan,
                current: wins.current,
                weekly: wins.weekly,
            });
        });
    }

    // --- Google Antigravity ---------------------------------------------------
    // agy /usage returns account quota without exposing the CLI's credentials.
    // Two independent pools are reported: the shared Gemini Models pool and the
    // third-party Claude/GPT pool. They have separate 5-hour and weekly limits,
    // so each is exposed as its own provider entry (and panel bar).
    var AGY_META = {id: 'antigravity', name: 'Antigravity (Gemini)', color: '#4285F4', source: 'cli'};
    var AGY_3P_META = {id: 'antigravity-3p', name: 'Antigravity (3P)',
        color: '#a142f4', source: 'cli'};

    function resetIso(value) {
        if (!value)
            return null;
        var n = Date.parse(String(value));
        // The API reports an epoch-zero reset for an untouched pool. That is
        // "no reset scheduled", not a 1970 date.
        if (!Number.isFinite(n) || n <= 0)
            return null;
        return new Date(n).toISOString();
    }

    // {current, weekly} for one Antigravity pool. remaining_fraction is
    // remaining quota (0–1); Wick stores used percent, same as the other plan
    // providers. A plan with no 5-hour bucket (free tier) leaves current null.
    function parseAntigravityPool(data, currentId, weeklyId, missingMessage) {
        var groups = data && data.groups;
        if (!Array.isArray(groups) || groups.length === 0)
            throw new Error('Unexpected Antigravity quota shape (keys: ' +
                Object.keys(data ?? {}).join(',') + ')');

        var current = null;
        var weekly = null;
        groups.forEach(function(group) {
            (group?.buckets || []).forEach(function(bucket) {
                // Bucket IDs identify the pool independently of group order.
                // (Older agy reports called the field bucketId.)
                var id = bucket?.id ?? bucket?.bucketId;
                if (id !== currentId && id !== weeklyId)
                    return;
                var fraction = bucket.remaining_fraction;
                if (fraction == null)
                    fraction = bucket.remainingFraction;
                if (bucket.disabled || !Number.isFinite(fraction) || fraction < 0 || fraction > 1)
                    return;
                var used = Math.round((1 - fraction) * 100);
                var reset = resetIso(bucket.reset_time ?? bucket.resetTime);
                if (id === currentId && !current)
                    current = window(null, null, used, reset, '5-hour window');
                if (id === weeklyId && !weekly)
                    weekly = window(null, null, used, reset, 'Weekly');
            });
        });

        if (!current && !weekly)
            throw new Error(missingMessage);
        return {current: current, weekly: weekly};
    }

    // Shared Gemini Models pool (the original Antigravity row).
    function parseAntigravitySummary(data) {
        return parseAntigravityPool(data, 'gemini-5h', 'gemini-weekly',
            'Antigravity quota response had no Gemini 5-hour or weekly buckets');
    }

    // Third-party Claude/GPT pool, reported by agy as the 3p-* buckets.
    function parseAntigravityThirdPartySummary(data) {
        return parseAntigravityPool(data, '3p-5h', '3p-weekly',
            'Antigravity (3P) quota response had no 5-hour or weekly buckets');
    }

    // Both Antigravity rows read the same agy report. Coalesce that read per
    // frontend refresh when the caller provides ctx.cache (all three frontends
    // do), so enabling both rows runs agy once, not twice.
    function antigravityQuotaText(ctx, unavailable) {
        var cache = ctx.cache;
        if (cache && cache.antigravityQuota)
            return cache.antigravityQuota;
        if (!ctx.readAntigravityQuota)
            throw new Error(unavailable);
        var pending = ctx.readAntigravityQuota();
        if (cache)
            cache.antigravityQuota = pending;
        return pending;
    }

    // The plan label (Google AI Pro / Ultra / Free) is not in /usage. The
    // frontends probe it separately via the CLI's verbose loadCodeAssist log,
    // so a missing/failed probe must never fail the quota fetch.
    function antigravityPlan(ctx) {
        if (!ctx.readAntigravityPlan)
            return Promise.resolve(null);
        var cache = ctx.cache;
        if (cache && cache.antigravityPlan)
            return cache.antigravityPlan;
        var pending;
        try {
            pending = Promise.resolve(ctx.readAntigravityPlan());
        } catch (e) {
            pending = Promise.resolve(null);
        }
        pending = pending.then(function(plan) {
            return plan ? String(plan) : null;
        }, function() {
            return null;
        });
        if (cache)
            cache.antigravityPlan = pending;
        return pending;
    }

    function antigravityFetchPool(ctx, meta, parse) {
        var unavailable = 'Antigravity quota unavailable: install agy, sign in, and check /usage.';

        return Promise.all([
            antigravityQuotaText(ctx, unavailable),
            antigravityPlan(ctx),
        ]).then(function(results) {
            var text = results[0];
            var plan = results[1];
            if (!text)
                throw new Error(unavailable);
            var report;
            try {
                report = JSON.parse(text);
            } catch (e) {
                throw new Error(unavailable);
            }
            var errMsg = report?.error || report?.command?.error;
            if (errMsg || String(report?.status ?? '').toUpperCase() === 'ERROR') {
                if (/auth/i.test(String(errMsg ?? '')))
                    throw new Error('Antigravity authentication required — run `agy` to sign in.');
                throw new Error('Antigravity error: ' + (errMsg || 'status ERROR'));
            }
            if (!report?.command?.data)
                throw new Error('Unexpected Antigravity report shape (keys: ' +
                    Object.keys(report ?? {}).join(',') + ')');
            var wins = parse(report.command.data);
            return usage({
                id: meta.id,
                name: meta.name,
                color: meta.color,
                source: meta.source,
                plan: plan,
                current: wins.current,
                weekly: wins.weekly,
            });
        }, function() {
            throw new Error(unavailable);
        });
    }

    function antigravityFetch(ctx) {
        return antigravityFetchPool(ctx, AGY_META, parseAntigravitySummary);
    }

    function antigravityThirdPartyFetch(ctx) {
        return antigravityFetchPool(ctx, AGY_3P_META, parseAntigravityThirdPartySummary);
    }

    // --- registry ---------------------------------------------------------------------------------

    // Each provider: fetch(ctx) -> Promise<Usage> that never rejects — the
    // synchronous-throw guard covers throws before any promise exists (QML JS
    // has no async functions, so every body is a promise chain that can still
    // throw synchronously on bad credentials).
    function guarded(meta, fetch) {
        function onError(e) {
            return errorUsage({id: meta.id, name: meta.name, color: meta.color,
                source: meta.source, message: String(e?.message ?? e)});
        }
        return {
            id: meta.id, name: meta.name, color: meta.color, source: meta.source,
            fetch: function(ctx) {
                try {
                    return fetch(ctx).then(function(result) {
                        var w = result.windows;
                        if (!result.error && !result.summary && !w.current && !w.weekly && !w.monthly)
                            throw new Error('No usage data returned');
                        return result;
                    }).catch(onError);
                } catch (e) {
                    return Promise.resolve(onError(e));
                }
            },
        };
    }

    var ALL = [
        guarded(CODEX_META, codexFetch),
        guarded(CLAUDE_META, claudeFetch),
        guarded(X_META, grokFetch),
        guarded(ZAI_META, zaiFetch),
        guarded(OLLAMA_META, ollamaFetch),
        guarded(DEEPSEEK_META, deepseekFetch),
        guarded(NEAR_META, nearFetch),
        guarded(PASS_META, inferencePassFetch),
        guarded(INFERENCE_META, inferenceFetch),
        guarded(OPENCODE_META, opencodeFetch),
        guarded(MUSE_META, museFetch),
        guarded(MINIMAX_META, minimaxFetch),
        guarded(DEVIN_META, devinFetch),
        guarded(AGY_META, antigravityFetch),
        guarded(AGY_3P_META, antigravityThirdPartyFetch),
        guarded(VERCEL_META, vercelFetch),
        guarded(SYNTHETIC_META, syntheticFetch),
    ];

    // Declaration order = default order for new installs and for the settings list.
    var KNOWN_IDS = ALL.map(function(p) { return p.id; });

    // Stored settings that predate a rename: 'supergrok' rows keep resolving
    // as the SpaceXSI row.
    var LEGACY_IDS = {supergrok: 'x'};

    function normalizeId(id) {
        return LEGACY_IDS[id] ?? id;
    }

    function all() {
        return ALL;
    }

    function byId(id) {
        var found = null;
        var wanted = normalizeId(id);
        ALL.forEach(function(p) { if (p.id === wanted) found = p; });
        return found;
    }

    // Resolve the effective provider order: settings value, otherwise the
    // declaration order. Unknown ids (e.g. after a provider is removed in a
    // future version) are dropped; missing known ids are appended.
    function resolveOrder(settingValue) {
        var known = new Set(KNOWN_IDS);
        var order = (settingValue ?? []).map(normalizeId)
            .filter(function(id) { return known.has(id); });
        KNOWN_IDS.forEach(function(id) {
            if (!order.includes(id))
                order.push(id);
        });
        return order;
    }

    return {
        creditDefaults: creditDefaults,
        tooltipLine: tooltipLine,
        model: {window: window, usage: usage, errorUsage: errorUsage},
        all: all,
        byId: byId,
        KNOWN_IDS: KNOWN_IDS,
        resolveOrder: resolveOrder,
        normalizeId: normalizeId,
        // Test hooks (plasma smoke suite): parsers with verified fixtures.
        testables: {
            normalizeOpencodeKey: normalizeOpencodeKey,
            parseTokenPlanRemains: parseTokenPlanRemains,
            parseAntigravitySummary: parseAntigravitySummary,
            parseAntigravityThirdPartySummary: parseAntigravityThirdPartySummary,
            parseClaudeUsage: parseClaudeUsage,
            musePercent: musePercent,
            parseDevinCredentials: parseDevinCredentials,
            parseDevinQuotaUsage: parseDevinQuotaUsage,
            parseVercelCredits: parseVercelCredits,
            parseSyntheticQuota: parseSyntheticQuota,
        },
    };
}
