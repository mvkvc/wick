// OpenCode Go usage via the zen gateway's usage endpoint (undocumented,
// first-party). Auth is the opencode-go API key — the same `sk-...` key the
// opencode CLI stores in ~/.local/share/opencode/auth.json and the console
// shows on the workspace Keys page.
//
// Real response shape (verified 2026-09-20):
//   { usage: {
//       rolling: { status: 'ok',           percent: 0,   resetsAt: '2026-09-20T17:43:16.861Z' },
//       weekly:  { status: 'ok',           percent: 0,   resetsAt: '2026-09-21T00:00:00.000Z' },
//       monthly: { status: 'rate-limited', percent: 100, resetsAt: '2026-09-23T20:16:15.000Z' } } }
.pragma library
.import "Http.js" as Http
.import "Model.js" as Model

var META = {id: 'opencode-go', name: 'OpenCode Go', color: '#7c3aed', source: 'api'};
var URL = 'https://opencode.ai/zen/go/v1/usage';

function normalizeKey(value) {
    var key = String(value ?? '').trim();
    if (!key)
        throw new Error('No OpenCode API key: paste your opencode-go key (sk-...) in Wick settings.');
    if (key.toLowerCase().startsWith('bearer '))
        key = key.slice('bearer '.length).trim();
    if (key.startsWith('Fe26.2**') || /^auth=/i.test(key))
        throw new Error(
            'That looks like the old dashboard cookie, which stopped working when OpenCode ' +
            'moved login to auth.opencode.ai. Paste the opencode-go API key (sk-...) instead — ' +
            'run `opencode auth login`, or copy it from the console workspace Keys page.');
    return key;
}

function toWindow(w, cap, label) {
    if (!w)
        return null;
    return Model.window(null, cap, w.percent ?? null, w.resetsAt ?? null, label, 'usd');
}

function fetch(ctx) {
    var key = normalizeKey(ctx.secrets['opencode-go']);
    return Http.getJson(URL, {Authorization: 'Bearer ' + key}).then(function(resp) {
        var windows = resp?.usage;
        if (!windows?.rolling || !windows?.weekly || !windows?.monthly)
            throw new Error('Unexpected OpenCode usage response (keys: ' +
                Object.keys(resp ?? {}).join(',') + ')');

        return Model.usage({
            id: META.id,
            name: META.name,
            color: META.color,
            source: META.source,
            plan: 'Go',
            current: toWindow(windows.rolling, 12, '5-hour window'),
            weekly: toWindow(windows.weekly, 30, 'Weekly'),
            monthly: toWindow(windows.monthly, 60, 'Monthly'),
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
