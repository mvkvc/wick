// OpenAI Codex subscription usage via the same internal endpoint the official
// Codex CLI uses (chatgpt.com/backend-api/wham/usage). We reuse the CLI's own
// OAuth credentials from ~/.codex/auth.json — no password handling.
//
// UNOFFICIAL: this endpoint is undocumented and may change.
.pragma library
.import "Http.js" as Http
.import "Auth.js" as Auth
.import "Model.js" as Model

var META = {id: 'openai-codex', name: 'OpenAI Codex', color: '#10a37f', source: 'unofficial'};
var ENDPOINT = 'https://chatgpt.com/backend-api/wham/usage';

// 5h ≈ 18000s; weekly ≈ 604800s. Fall back to "Usage" if unknown.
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

// Build a Window from a raw wham/usage window object, choosing a label from
// the actual window duration (limit_window_seconds) rather than its position,
// since the 5h vs weekly ordering differs per plan.
function toWindow(w) {
    if (!w)
        return null;
    var used = w.used ?? null;
    var limit = w.limit ?? null;
    var percent = w.used_percent ?? w.percent ?? null;
    if (percent == null && used != null && limit)
        percent = Math.round(used / limit * 100);
    var secs = w.limit_window_seconds ?? w.window_seconds ?? null;
    return Model.window(used, limit, percent, isoResetAt(w.reset_at), labelForSeconds(secs));
}

// The endpoint reports reset_at as epoch SECONDS; the UI renders resetsAt via
// new Date(), which wants ms. Values that already look like ms pass through.
function isoResetAt(value) {
    var n = Number(value);
    if (!Number.isFinite(n) || n <= 0)
        return null;
    return new Date(n > 1e12 ? n : n * 1000).toISOString();
}

function fetch(ctx) {
    var token = ctx.secrets['openai-codex'];

    // Prefer the CLI's own (fresh) token; fall back to a user-pasted one,
    // including when a login exists but refreshing its token fails.
    var authPromise = Auth.codexFreshAccessToken(ctx).catch(function(e) {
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
        return Http.getJson(ENDPOINT, headers);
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
            var win = toWindow(w);
            if (!win)
                return;
            var secs = w.limit_window_seconds ?? w.window_seconds ?? null;
            var bucket = bucketForSeconds(secs);
            // Place into the bucket; if duration unknown, prefer current then weekly.
            var target = bucket ?? (buckets.current ? 'weekly' : 'current');
            if (!buckets[target])
                buckets[target] = win;
        });

        return Model.usage({
            id: META.id,
            name: META.name,
            color: META.color,
            source: META.source,
            plan: data.plan_type ?? null,
            current: buckets.current,
            weekly: buckets.weekly,
            monthly: buckets.monthly,
        });
    });
}

function onError(e) {
    return Model.errorUsage({id: META.id, name: META.name, color: META.color,
        source: META.source, message: String(e?.message ?? e)});
}

// fetch() may throw synchronously before any promise exists (QML JS has no
// async functions), so the guard covers both paths.
function safeFetch(ctx) {
    try {
        return fetch(ctx).catch(onError);
    } catch (e) {
        return Promise.resolve(onError(e));
    }
}

var provider = {id: META.id, name: META.name, color: META.color, source: META.source, fetch: safeFetch};
