// Ollama Cloud usage via the official /api/usage JSON endpoint. Auth is an
// API key (Bearer token) from ollama.com/settings/keys. The response gives
// session (5h) and weekly usage as fractions (0.034 = 3.4%).
//
// Verified response shape:
//   { limits: { session: { usage: 0.034, models: [...] },
//               weekly: { usage: 0.13,  models: [...] } } }
import {getJson} from '../http.js';
import {usage, errorUsage, window as makeWindow} from '../model.js';
import {register} from './base.js';

const URL = 'https://ollama.com/api/usage';

function fracToPercent(frac) {
    if (frac == null)
        return null;
    return Math.round(frac * 100);
}

async function fetch(ctx) {
    const key = ctx.secrets.ollama;
    if (!key)
        throw new Error('No Ollama API key: paste your key from ollama.com/settings/keys in Preferences.');

    const data = await getJson(URL, {Authorization: `Bearer ${key}`});
    const limits = data?.limits ?? {};
    const session = limits.session;
    const weekly = limits.weekly;

    return usage({
        id: 'ollama',
        name: 'Ollama Cloud',
        color: '#f0b429',
        source: 'api',
        current: session
            ? makeWindow(null, null, fracToPercent(session.usage), null, 'Session (5h)')
            : null,
        weekly: weekly
            ? makeWindow(null, null, fracToPercent(weekly.usage), null, 'Weekly')
            : null,
    });
}

export function safeFetch(ctx) {
    return fetch(ctx).catch(e => errorUsage({
        id: 'ollama',
        name: 'Ollama Cloud',
        color: '#f0b429',
        source: 'api',
        message: String(e.message ?? e),
    }));
}

register({id: 'ollama', name: 'Ollama Cloud', color: '#f0b429', source: 'api', fetch: safeFetch});