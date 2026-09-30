// Z.ai / Zhipu coding-plan usage via the official quota API. Auth is the raw
// token (no Bearer prefix), as used by Z.ai's own Claude Code plugin.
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
.pragma library
.import "Http.js" as Http
.import "Model.js" as Model

var META = {id: 'zai', name: 'Z.ai (International)', color: '#3872e0', source: 'api',
            host: 'https://api.z.ai'};
var PATH = '/api/monitor/usage/quota/limit';

function msToIso(ms) {
    if (ms == null)
        return null;
    var n = Number(ms);
    if (!isFinite(n))
        return null;
    return new Date(n).toISOString();
}

function fetch(ctx) {
    var token = ctx.secrets.zai;
    if (!token)
        return Promise.reject(new Error('No Z.ai token: paste your coding-plan token in Wick settings.'));

    var host = META.host;
    return Http.getJson(host + PATH, {Authorization: token}).then(function(resp) {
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

        return Model.usage({
            id: META.id,
            name: META.name,
            color: META.color,
            source: META.source,
            plan: plan,
            current: fiveHour
                ? Model.window(null, null, fiveHour.percentage ?? null,
                    msToIso(fiveHour.nextResetTime), '5-hour window')
                : null,
            weekly: weekly
                ? Model.window(null, null, weekly.percentage ?? null,
                    msToIso(weekly.nextResetTime), 'Weekly')
                : null,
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
