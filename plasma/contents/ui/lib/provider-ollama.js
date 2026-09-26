// Ollama Cloud usage via the official /api/usage JSON endpoint. Auth is an
// API key (Bearer token) from ollama.com/settings/keys. The response gives
// session (5h) and weekly usage as fractions (0.034 = 3.4%).
//
// Verified response shape:
//   { limits: { session: { usage: 0.034, models: [...] },
//               weekly: { usage: 0.13,  models: [...] } } }
.pragma library
.import "Http.js" as Http
.import "Model.js" as Model

var META = {id: 'ollama', name: 'Ollama Cloud', color: '#f0b429', source: 'api'};
var URL = 'https://ollama.com/api/usage';

function fracToPercent(frac) {
    if (frac == null)
        return null;
    return Math.round(frac * 100);
}

function fetch(ctx) {
    var key = ctx.secrets.ollama;
    if (!key)
        return Promise.reject(new Error(
            'No Ollama API key: paste your key from ollama.com/settings/keys in Wick settings.'));

    return Http.getJson(URL, {Authorization: 'Bearer ' + key}).then(function(data) {
        var limits = data?.limits ?? {};
        var session = limits.session;
        var weekly = limits.weekly;

        return Model.usage({
            id: META.id,
            name: META.name,
            color: META.color,
            source: META.source,
            current: session
                ? Model.window(null, null, fracToPercent(session.usage), null, 'Session (5h)')
                : null,
            weekly: weekly
                ? Model.window(null, null, fracToPercent(weekly.usage), null, 'Weekly')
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
