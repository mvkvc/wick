// Wick shared provider core — the single implementation of every provider's
// endpoints, response parsing and credential handling. Both frontends load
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
//         {method, url, headers, cookie, body, contentType}
//           -> Promise<{status, text}>     // (libsoup in gnome, XHR in plasma)
//     readFile(path) -> Promise<string>,   // '' when the file is missing
//     persist(path, contents),             // atomic write (Grok token rotation)
//     runBrowserImport(provider, pasted)   // Promise<string> — one agent line
//   }                                      // (the python cookie agent)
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

    // --- HTTP helpers on ctx.request ------------------------------------------

    function getText(ctx, url, headers, cookie) {
        return ctx.request({method: 'GET', url: url, headers: headers || {}, cookie: cookie || null})
            .then(function(r) {
                if (r.status !== 200)
                    throw new Error('HTTP ' + r.status + ' for ' + url);
                return r.text;
            });
    }

    function getJson(ctx, url, headers, cookie) {
        return getText(ctx, url, headers, cookie).then(JSON.parse);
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

    // GET expecting a JSON document, surfacing the body's own error message
    // on non-200 (the OpenAI-style {"error": {"message": …}} envelope the
    // bearer-token quota APIs use). A non-JSON error body still reports the
    // status and URL, never a bare "no answer".
    function apiJson(ctx, url, headers) {
        return ctx.request({method: 'GET', url: url, headers: headers || {}})
            .then(function(r) {
                if (r.status === 200)
                    return JSON.parse(r.text);
                var detail = '';
                try {
                    detail = JSON.parse(r.text)?.error?.message ?? '';
                } catch (e) {}
                throw new Error('HTTP ' + r.status + ' for ' + url +
                    (detail ? ': ' + detail : ''));
            });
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

    // ~/.codex/auth.json, ~/.grok/auth.json, ~/.config/muse/auth.json — every
    // read goes through ctx.readFile (QML has no sync file API; gnome wraps
    // GLib.file_get_contents). A missing or unparseable file reads as null.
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
                refresh_token: acc.refresh_token,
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

    // --- python cookie agent (MiMo) ---------------------------------------------

    // Bridge to the shared python provider agent (browser-providers.py): the
    // agent finds the browser session, makes the usage requests (Qt's XHR
    // cannot send Cookie headers) and prints one JSON line; ctx.runBrowserImport
    // runs it and resolves the raw output. A pasted secret wins over the
    // browser session — the caller passes it through and the agent handles the
    // precedence.

    // One agent output line → Usage. Transport failures arrive as "error: …"
    // lines (the frontend wrapper folds in the exit code and stderr), provider
    // answers as JSON: a usage object or {"error": "…"}. The agent's answer is
    // the LAST non-empty line — uv may print provisioning noise before it on
    // first run.
    function fromAgentLine(text, meta) {
        var lines = String(text ?? '').split('\n').map(function(l) { return l.trim(); })
            .filter(function(l) { return l; });
        var line = lines.length ? lines[lines.length - 1] : '';
        if (!line)
            return errorUsage({id: meta.id, name: meta.name, color: meta.color,
                source: meta.source,
                message: 'The provider agent produced no answer — install uv (or python3 with ' +
                    'the cryptography and lz4 packages) and make sure it is on PATH.'});
        if (line.indexOf('error: ') === 0)
            return errorUsage({id: meta.id, name: meta.name, color: meta.color,
                source: meta.source, message: line.slice('error: '.length)});

        var raw;
        try {
            raw = JSON.parse(line);
        } catch (e) {
            return errorUsage({id: meta.id, name: meta.name, color: meta.color,
                source: meta.source,
                message: 'Provider agent sent an unreadable answer: ' + line.slice(0, 120)});
        }
        if (raw.error)
            return errorUsage({id: meta.id, name: meta.name, color: meta.color,
                source: meta.source, message: String(raw.error)});

        var win = function(w) { return w ? window(
            w.used ?? null, w.limit ?? null, w.percent ?? null,
            w.resetsAt ?? null, w.label ?? null) : null; };
        return usage({
            id: meta.id, name: meta.name, color: meta.color, source: meta.source,
            plan: raw.plan ?? null,
            current: win(raw.current), weekly: win(raw.weekly), monthly: win(raw.monthly),
        });
    }

    // Run the agent for one provider and resolve to a Usage (never rejects).
    function agentFetch(ctx, provider, meta, pasted) {
        if (!ctx.runBrowserImport)
            return Promise.resolve(errorUsage({id: meta.id, name: meta.name,
                color: meta.color, source: meta.source,
                message: 'This context cannot run the provider agent.'}));
        return ctx.runBrowserImport(provider, pasted || null)
            .then(function(line) { return fromAgentLine(line, meta); },
                  function(e) {
                      return errorUsage({id: meta.id, name: meta.name, color: meta.color,
                          source: meta.source, message: String(e?.message ?? e)});
                  });
    }

    // --- OpenAI Codex ------------------------------------------------------------
    // Subscription usage via the same internal endpoint the official Codex CLI
    // uses (chatgpt.com/backend-api/wham/usage). Credentials: the CLI's own
    // OAuth token from ~/.codex/auth.json (preferred) or a pasted access token.
    //
    // UNOFFICIAL: this endpoint is undocumented and may change.

    var CODEX_META = {id: 'openai-codex', name: 'OpenAI Codex', color: '#10a37f', source: 'unofficial'};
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
                plan: data.plan_type ?? null,
                current: buckets.current,
                weekly: buckets.weekly,
                monthly: buckets.monthly,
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

    var X_META = {id: 'x', name: 'X subscription', color: '#ef4444', source: 'unofficial'};
    var GROK_ENDPOINT = 'https://cli-chat-proxy.grok.com/v1/billing?format=credits';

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

            return getJson(ctx, GROK_ENDPOINT, {
                Authorization: 'Bearer ' + token,
                Accept: 'application/json',
                'x-xai-token-auth': 'xai-grok-cli',
            });
        }).then(function(resp) {
            var cfg = resp?.config ?? resp;
            var percent = grokUsagePercent(cfg);
            if (percent == null)
                throw new Error('Unexpected X subscription response shape (keys: ' +
                    Object.keys(resp ?? {}).join(',') + ')');

            return usage({
                id: X_META.id,
                name: X_META.name,
                color: X_META.color,
                source: X_META.source,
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

    var ZAI_META = {id: 'zai', name: 'Z.ai (International)', color: '#3872e0', source: 'api'};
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

    // --- Ollama Cloud --------------------------------------------------------------------
    // Usage via the official /api/usage JSON endpoint. Auth is an API key (Bearer
    // token) from ollama.com/settings/keys. The response gives session (5h) and
    // weekly usage as fractions (0.034 = 3.4%).
    //
    // Verified response shape:
    //   { limits: { session: { usage: 0.034, models: [...] },
    //               weekly: { usage: 0.13,  models: [...] } } }

    var OLLAMA_META = {id: 'ollama', name: 'Ollama Cloud', color: '#f0b429', source: 'api'};
    var OLLAMA_URL = 'https://ollama.com/api/usage';

    function fracToPercent(frac) {
        if (frac == null)
            return null;
        return Math.round(frac * 100);
    }

    function ollamaFetch(ctx) {
        var key = ctx.secrets.ollama;
        if (!key)
            return Promise.reject(new Error(
                'No Ollama API key: paste your key from ollama.com/settings/keys in Wick settings.'));

        return getJson(ctx, OLLAMA_URL, {Authorization: 'Bearer ' + key}).then(function(data) {
            var limits = data?.limits ?? {};
            var session = limits.session;
            var weekly = limits.weekly;

            return usage({
                id: OLLAMA_META.id,
                name: OLLAMA_META.name,
                color: OLLAMA_META.color,
                source: OLLAMA_META.source,
                current: session
                    ? window(null, null, fracToPercent(session.usage), null, 'Session (5h)')
                    : null,
                weekly: weekly
                    ? window(null, null, fracToPercent(weekly.usage), null, 'Weekly')
                    : null,
            });
        });
    }

    // --- OpenCode Go ------------------------------------------------------------------------
    // Usage via the zen gateway's usage endpoint (undocumented, first-party). Auth is
    // the opencode-go API key — the same `sk-...` key the opencode CLI stores in
    // ~/.local/share/opencode/auth.json and the console shows on the workspace Keys page.
    //
    // Real response shape (verified 2026-09-20):
    //   { usage: {
    //       rolling: { status: 'ok',           percent: 0,   resetsAt: '2026-09-20T17:43:16.861Z' },
    //       weekly:  { status: 'ok',           percent: 0,   resetsAt: '2026-09-21T00:00:00.000Z' },
    //       monthly: { status: 'rate-limited', percent: 100, resetsAt: '2026-09-23T20:16:15.000Z' } } }

    var OPENCODE_META = {id: 'opencode-go', name: 'OpenCode Go', color: '#7c3aed', source: 'api'};
    var OPENCODE_URL = 'https://opencode.ai/zen/go/v1/usage';

    function normalizeOpencodeKey(value) {
        var key = String(value ?? '').trim();
        if (!key)
            throw new Error('No OpenCode API key: paste your opencode-go key (sk-...) in Wick settings.');
        if (key.toLowerCase().indexOf('bearer ') === 0)
            key = key.slice('bearer '.length).trim();
        if (key.indexOf('Fe26.2**') === 0 || /^auth=/i.test(key))
            throw new Error(
                'That looks like the old dashboard cookie, which stopped working when OpenCode ' +
                'moved login to auth.opencode.ai. Paste the opencode-go API key (sk-...) instead — ' +
                'run `opencode auth login`, or copy it from the console workspace Keys page.');
        return key;
    }

    function opencodeWindow(w, cap, label) {
        if (!w)
            return null;
        return window(null, cap, w.percent ?? null, w.resetsAt ?? null, label, 'usd');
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
                plan: 'Go',
                current: opencodeWindow(windows.rolling, 12, '5-hour window'),
                weekly: opencodeWindow(windows.weekly, 30, 'Weekly'),
                monthly: opencodeWindow(windows.monthly, 60, 'Monthly'),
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

    var MUSE_META = {id: 'meta-muse', name: 'Meta Muse', color: '#0866FF', source: 'unofficial'};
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

    // --- Xiaomi MiMo ------------------------------------------------------------------------------
    // All quota logic lives in the python agent (browser-providers.py — session
    // discovery, the undocumented console endpoints, retry-on-rotation); this only
    // carries the identity and runs the agent. A pasted secret wins over the browser
    // session; without one, log in at platform.xiaomimimo.com in your browser.
    //
    // UNOFFICIAL: the console endpoints are undocumented and may change.

    var MIMO_META = {id: 'xiaomi-mimo', name: 'Xiaomi MiMo', color: '#ff6900', source: 'unofficial'};

    function mimoFetch(ctx) {
        var pasted = String(ctx.secrets['xiaomi-mimo'] ?? '').trim();
        return agentFetch(ctx, 'mimo', MIMO_META, pasted || null);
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

    // --- DeepSeek ---------------------------------------------------------------------------
    // Account balance via the official user endpoint: GET /user/balance with
    // Bearer auth on api.deepseek.com (api-docs.deepseek.com, "Get User
    // Balance"). DeepSeek exposes no spend/usage endpoint at all — the API
    // never says how much the account started with — so the window carries
    // the remaining amount in its label and deliberately no percent: any
    // "used" number would have to be faked. Official API.
    //
    // Documented response shape:
    //   { is_available: true,
    //     balance_infos: [
    //       { currency: 'CNY', total_balance: '110.00',
    //         granted_balance: '10.00', topped_up_balance: '100.00' } ] }
    //
    // The amounts are decimal STRINGS. balance_infos is an array (CNY | USD,
    // one entry per currency — the first entry wins).

    var DEEPSEEK_META = {id: 'deepseek', name: 'DeepSeek', color: '#4d6bfe', source: 'api'};
    var DEEPSEEK_URL = 'https://api.deepseek.com/user/balance';

    function moneyText(amount, currency) {
        var cur = String(currency ?? '').trim();
        if (cur === 'CNY')
            return '¥' + amount;
        if (cur === 'USD')
            return '$' + amount;
        return cur ? amount + ' ' + cur : amount;
    }

    // Settings numbers arrive as strings (plasma entry fields) or gdoubles;
    // anything that is not a positive finite number reads as "off".
    function positiveNumber(value) {
        var n = Number(String(value ?? '').trim());
        return Number.isFinite(n) && n > 0 ? n : null;
    }

    // A balance-only provider has no spend endpoint — the API never reveals
    // a starting balance — so the bar is drawn against a user-set target:
    // the balance is read as draining from the target down to zero, and the
    // window shows the drained share. The label spells out both numbers so
    // the percent is never the only story. No target → no percent,
    // balance-only row.
    function balanceUsage(meta, balance, currency, target) {
        var finite = Number.isFinite(balance);
        var label = 'Balance ' + (finite ? moneyText(balance.toFixed(2), currency) : '—');
        var percent = null;
        if (target != null && finite) {
            // Two-decimal rounding: float dust (1 - 35/50 is not exactly
            // 0.3) must not leak into the bar, and 99.996% must not round
            // up into the >= 100 "blocked" test while balance remains.
            // Clamped: an overfunded balance reads as "nothing drained".
            percent = Math.max(0, Math.min(100,
                Math.round((1 - balance / target) * 10000) / 100));
            label += ' · target ' + moneyText(target.toFixed(2), currency);
        }
        return usage({
            id: meta.id,
            name: meta.name,
            color: meta.color,
            source: meta.source,
            monthly: window(null, null, percent, null, label),
        });
    }

    // {balance, currency} from a parsed /user/balance body.
    function parseUserBalance(resp) {
        var infos = resp?.balance_infos;
        if (!Array.isArray(infos) || infos.length === 0)
            throw new Error('Unexpected DeepSeek response shape (keys: ' +
                Object.keys(resp ?? {}).join(',') + ')');
        var balance = Number(infos[0]?.total_balance);
        if (!Number.isFinite(balance))
            throw new Error('DeepSeek balance carried no usable number (' +
                JSON.stringify(infos[0]?.total_balance) + ')');
        return {balance: balance, currency: String(infos[0]?.currency ?? '')};
    }

    function deepseekFetch(ctx) {
        var key = String(ctx.secrets?.deepseek ?? '').trim();
        if (!key)
            return Promise.reject(new Error(
                'No DeepSeek key: paste your API key from platform.deepseek.com in Wick settings.'));

        return apiJson(ctx, DEEPSEEK_URL, {
            Authorization: 'Bearer ' + key,
            Accept: 'application/json',
        }).then(function(resp) {
            var parsed = parseUserBalance(resp);
            return balanceUsage(DEEPSEEK_META, parsed.balance, parsed.currency,
                positiveNumber(ctx.settings?.target));
        });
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
                    return fetch(ctx).catch(onError);
                } catch (e) {
                    return Promise.resolve(onError(e));
                }
            },
        };
    }

    var ALL = [
        guarded(CODEX_META, codexFetch),
        guarded(X_META, grokFetch),
        guarded(ZAI_META, zaiFetch),
        guarded(OLLAMA_META, ollamaFetch),
        guarded(OPENCODE_META, opencodeFetch),
        guarded(MUSE_META, museFetch),
        guarded(MIMO_META, mimoFetch),
        guarded(MINIMAX_META, minimaxFetch),
        guarded(DEEPSEEK_META, deepseekFetch),
    ];

    // Declaration order = default order for new installs and for the settings list.
    var KNOWN_IDS = ALL.map(function(p) { return p.id; });

    // Stored settings that predate a rename: 'supergrok' rows keep resolving
    // as the X subscription row.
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
        model: {window: window, usage: usage, errorUsage: errorUsage},
        fromAgentLine: fromAgentLine,
        all: all,
        byId: byId,
        KNOWN_IDS: KNOWN_IDS,
        resolveOrder: resolveOrder,
        normalizeId: normalizeId,
        // Test hooks (plasma smoke suite): parsers with verified fixtures.
        testables: {
            normalizeOpencodeKey: normalizeOpencodeKey,
            parseTokenPlanRemains: parseTokenPlanRemains,
            parseUserBalance: parseUserBalance,
            balanceUsage: balanceUsage,
            musePercent: musePercent,
        },
    };
}
