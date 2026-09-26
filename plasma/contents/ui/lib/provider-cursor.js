// Cursor subscription usage via the internal endpoint the cursor.com
// dashboard uses. Cursor exposes no public usage API, so auth is the browser
// session cookie (WorkosCursorSessionToken) pasted in Wick settings.
//
// UNOFFICIAL: this endpoint is undocumented and may change.
//
// GET /api/usage-summary (verified live):
//   { billingCycleEnd, membershipType,
//     individualUsage: { plan: { totalPercentUsed } } }
// Cursor has no 5h / weekly window; the billing-cycle percent drives the bar.
.pragma library
.import "Http.js" as Http
.import "Model.js" as Model

var META = {id: 'cursor', name: 'Cursor', color: '#00cfd6', source: 'unofficial'};
var ENDPOINT = 'https://cursor.com/api/usage-summary';
var COOKIE_NAME = 'WorkosCursorSessionToken';

function normalizeCookie(value) {
    var cookie = String(value ?? '').trim();
    if (!cookie)
        throw new Error('No Cursor login: paste the WorkosCursorSessionToken cookie value in Wick settings.');
    if (cookie.toLowerCase().startsWith('cookie:'))
        cookie = cookie.slice('cookie:'.length).trim();
    if (!cookie.includes(COOKIE_NAME) && !cookie.includes(';'))
        cookie = COOKIE_NAME + '=' + cookie;
    return cookie;
}

function numberValue(value) {
    if (value == null || value === '')
        return null;
    var number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function isoDate(value) {
    if (typeof value !== 'string' || value === '')
        return null;
    var time = Date.parse(value);
    if (Number.isNaN(time))
        return null;
    return new Date(time).toISOString();
}

function unexpected(data) {
    var preview;
    try {
        preview = JSON.stringify(data) ?? String(data);
    } catch (e) {
        preview = String(data);
    }
    return new Error('Unexpected Cursor response shape: ' + preview.slice(0, 200));
}

function parseSummary(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data))
        throw unexpected(data);
    var percent = numberValue(data.individualUsage?.plan?.totalPercentUsed);
    if (percent == null || percent < 0)
        throw unexpected(data);
    return {
        percent: percent,
        resetsAt: isoDate(data.billingCycleEnd),
        membership: typeof data.membershipType === 'string' ? data.membershipType : null,
    };
}

function fetch(ctx) {
    var cookie = normalizeCookie(ctx.secrets.cursor);
    return Http.getJson(ENDPOINT, {Accept: 'application/json'}, cookie).then(function(data) {
        var parsed = parseSummary(data);
        return Model.usage({
            id: META.id,
            name: META.name,
            color: META.color,
            source: META.source,
            plan: parsed.membership,
            current: Model.window(null, null, parsed.percent, parsed.resetsAt,
                'Included usage (billing cycle)'),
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
