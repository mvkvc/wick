// Xiaomi MiMo Token Plan usage via the platform console's own account routes.
// The plan's API key only reaches the inference gateways (token-plan-cn/ams/
// sgp.xiaomimimo.com), which expose no quota surface — third parties tested a
// real key against the console and still got 401. Quota lives behind the
// Xiaomi account web session, so auth is the browser Cookie header pasted in
// Wick settings (the Cursor pattern). Every gateway region shares this one
// console, so there is no region setting: cn/ams/sgp are inference hosts
// only, not separate accounts or storefronts.
//
// UNOFFICIAL: undocumented console endpoints; they may change without notice.
//
// Real response shapes (verified by multiple independent clients; the
// envelope answers even inside HTTP 200 — a body `code` of 401/403 there also
// means the session is dead):
//   GET /api/v1/tokenPlan/usage ->
//     { code: 0, message: "", data: { usage: { items: [
//         { name: "plan_total_token", used: 4841862467, limit: 11000000000,
//           percent: 0.44 },                     // percent is a 0-1 FRACTION
//         { name: "compensation_total_token", ... } ] } } }
//   GET /api/v1/tokenPlan/detail ->
//     { code: 0, data: { planName, planCode, expired,
//                        currentPeriodEnd: "2026-06-27 23:59:59" } }  // UTC
// `plan_total_token` is the console's "Current plan usage" row; `monthUsage`
// mixes in compensation credits and is deliberately ignored. An empty items
// array is an account with no plan (pay-as-you-go only) — a complete answer,
// reported as an error rather than a fake 0%.
.pragma library
.import "Http.js" as Http
.import "Model.js" as Model

var META = {id: 'xiaomi-mimo', name: 'Xiaomi MiMo', color: '#ff6900', source: 'unofficial'};
var BASE = 'https://platform.xiaomimimo.com/api/v1';
// The console checks these four; everything else in a copied header (analytics,
// preferences) is dropped rather than shipped to the API on every poll.
var COOKIE_NAMES = ['api-platform_serviceToken', 'userId', 'api-platform_ph', 'api-platform_slh'];
var REQUIRED_COOKIES = ['api-platform_serviceToken', 'userId'];

function sessionExpired() {
    return new Error(
        'Xiaomi session expired: log in at platform.xiaomimimo.com and re-paste the Cookie header in Wick settings.');
}

// Reduce a pasted Cookie header (or a bare value pile) to the four cookies the
// console recognizes. A repeated name keeps the first — browsers routinely
// hold both a host-only and a domain row for one cookie.
function normalizeCookie(value) {
    var raw = String(value ?? '').trim();
    if (!raw)
        throw new Error(
            'No Xiaomi login: paste the Cookie header from a logged-in platform.xiaomimimo.com request in Wick settings.');
    raw = raw.replace(/^cookie:/i, '').trim();
    if (/[\r\n]/.test(raw))
        throw new Error('That cookie value contains a line break — copy the Cookie header again as a single line.');

    var pairs = new Map();
    raw.split(';').forEach(function(part) {
        var eq = part.indexOf('=');
        if (eq <= 0)
            return;
        var name = part.slice(0, eq).trim();
        var val = part.slice(eq + 1).trim();
        if (COOKIE_NAMES.includes(name) && val && !pairs.has(name))
            pairs.set(name, val);
    });
    for (var i = 0; i < REQUIRED_COOKIES.length; i++) {
        var required = REQUIRED_COOKIES[i];
        if (!pairs.has(required))
            throw new Error(
                'Missing ' + required + ' — copy the whole Cookie header from a logged-in request ' +
                'on platform.xiaomimimo.com (DevTools → Network → any /api/v1 request).');
    }
    var out = [];
    pairs.forEach(function(val, name) {
        out.push(name + '=' + val);
    });
    return out.join('; ');
}

function number(value) {
    if (typeof value === 'number' && Number.isFinite(value))
        return value;
    if (typeof value === 'string' && value.trim()) {
        var n = Number(value);
        if (Number.isFinite(n))
            return n;
    }
    return null;
}

// `percent` is a 0-1 ratio and can overshoot 1 when the request that exhausts
// the plan pushes used past limit — never scale-sniff it. Prefer used/limit,
// which carries no ambiguity at all.
function usedPercent(item) {
    var used = number(item.used);
    var limit = number(item.limit);
    if (used != null && limit != null && limit > 0)
        return Math.max(0, Math.min(100, used / limit * 100));
    var frac = number(item.percent);
    if (frac != null)
        return Math.max(0, Math.min(100, frac * 100));
    return null;
}

// Read the HTTP status and the {code, message, data} envelope together: an
// expired session arrives as 401/403, a redirect to the login flow, or as
// code 401/403 inside an HTTP 200.
function parseJson(resp, what) {
    if (resp.status === 401 || resp.status === 403 || (resp.status >= 300 && resp.status < 400))
        throw sessionExpired();
    if (resp.status === 429)
        throw new Error('Xiaomi console rate-limited the request — let Wick retry on the next refresh.');
    if (resp.status < 200 || resp.status >= 300)
        throw new Error('MiMo ' + what + ' request failed: HTTP ' + resp.status);

    var body;
    try {
        body = JSON.parse(resp.text);
    } catch (e) {
        throw new Error('MiMo ' + what + ' response was not JSON');
    }
    var code = body?.code == null ? 0 : Number(body.code);
    if (code === 401 || code === 403)
        throw sessionExpired();
    if (code !== 0)
        throw new Error('MiMo API error: ' + (body?.message || ('code ' + body.code)));
    return body.data ?? {};
}

function parseUsage(data) {
    var items = data?.usage?.items;
    if (!Array.isArray(items))
        throw new Error('Unexpected MiMo usage response (data keys: ' +
            Object.keys(data ?? {}).join(',') + ')');
    if (items.length === 0)
        throw new Error('No Token Plan on this account — subscribe at platform.xiaomimimo.com/token-plan.');
    var plan = items.find(function(i) { return i?.name === 'plan_total_token'; });
    if (!plan)
        throw new Error('MiMo usage response has no plan_total_token — unexpected console response shape.');
    var percent = usedPercent(plan);
    if (percent == null)
        throw new Error('MiMo plan usage carried no usable numbers.');
    return {used: number(plan.used), limit: number(plan.limit), percent: percent};
}

// "2026-06-27 23:59:59" is UTC without a zone marker; ISO strings pass
// through with their own zone.
function periodEnd(value) {
    if (typeof value !== 'string' || !value.trim())
        return null;
    var s = value.trim();
    if (!/[zZ]$|[+-]\d\d:?\d\d$/.test(s))
        s = s.includes('T') ? s + 'Z' : s.replace(' ', 'T') + 'Z';
    var t = Date.parse(s);
    return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function fetch(ctx) {
    var cookie = normalizeCookie(ctx.secrets['xiaomi-mimo']);

    return Http.getRaw(BASE + '/tokenPlan/usage', {Accept: 'application/json'}, cookie)
        .then(function(resp) {
            return parseJson(resp, 'usage');
        })
        .then(function(usageData) {
            var plan = parseUsage(usageData);

            // Detail (plan name + reset time) is best-effort: without it the
            // row still renders, just with no plan name and no reset time.
            return Http.getRaw(BASE + '/tokenPlan/detail', {Accept: 'application/json'}, cookie)
                .then(function(resp) {
                    return parseJson(resp, 'detail');
                })
                .catch(function(e) {
                    return null;
                })
                .then(function(detail) {
                    if (detail?.expired === true)
                        throw new Error('Token Plan expired — renew it at platform.xiaomimimo.com/token-plan.');

                    var planName = [detail?.planName, detail?.planCode]
                        .find(function(v) { return typeof v === 'string' && v.trim(); })?.trim() ?? null;

                    return Model.usage({
                        id: META.id,
                        name: META.name,
                        color: META.color,
                        source: META.source,
                        plan: planName,
                        // Single monthly-meter quota, kept in the `current` slot
                        // so it drives the panel bar (the Cursor precedent for
                        // providers without 5h/weekly windows).
                        current: Model.window(plan.used, plan.limit, plan.percent,
                            periodEnd(detail?.currentPeriodEnd ?? detail?.current_period_end),
                            'Token Plan'),
                    });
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
