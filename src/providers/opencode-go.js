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
//
// Until Sep 2026 Wick scraped the SolidJS hydration payload of the workspace
// dashboard with the browser `auth` cookie; the site redesign moved login to
// auth.opencode.ai (invalidating pasted cookies) and changed the hydration
// serialization, so this endpoint replaced the scrape.
import {getJson} from '../http.js';
import {usage, errorUsage, window as makeWindow} from '../model.js';
import {register} from './base.js';

const URL_ = 'https://opencode.ai/zen/go/v1/usage';

function normalizeKey(value) {
    let key = String(value ?? '').trim();
    if (!key)
        throw new Error('No OpenCode API key: paste your opencode-go key (sk-...) in Preferences.');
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
    return makeWindow(null, cap, w.percent ?? null, w.resetsAt ?? null, label, 'usd');
}

async function fetch(ctx) {
    const key = normalizeKey(ctx.secrets['opencode-go']);
    const resp = await getJson(URL_, {Authorization: `Bearer ${key}`});

    const windows = resp?.usage;
    if (!windows?.rolling || !windows?.weekly || !windows?.monthly)
        throw new Error(
            `Unexpected OpenCode usage response (keys: ${Object.keys(resp ?? {}).join(',')})`);

    return usage({
        id: 'opencode-go',
        name: 'OpenCode Go',
        color: '#7c3aed',
        source: 'api',
        plan: 'Go',
        current: toWindow(windows.rolling, 12, '5-hour window'),
        weekly: toWindow(windows.weekly, 30, 'Weekly'),
        monthly: toWindow(windows.monthly, 60, 'Monthly'),
    });
}

export function safeFetch(ctx) {
    return fetch(ctx).catch(e => errorUsage({
        id: 'opencode-go',
        name: 'OpenCode Go',
        color: '#7c3aed',
        source: 'api',
        message: String(e.message ?? e),
    }));
}

register({
    id: 'opencode-go',
    name: 'OpenCode Go',
    color: '#7c3aed',
    source: 'api',
    fetch: safeFetch,
});
