// Z.ai / Zhipu coding-plan usage via the official quota API. Auth is the raw
// token (no Bearer prefix), as used by Z.ai's own Claude Code plugin.
//
// Real response shape (verified):
//   { code: 200, data: { limits: [
//       { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage, nextResetTime },  // 5h window
//       { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage, nextResetTime },  // weekly window
//       { type: 'TIME_LIMIT',  unit: 5, number: 1, usage, currentValue, remaining,
//         percentage, nextResetTime, usageDetails }                                // monthly
//   ], level: 'pro' }, success: true }
import {getJson} from '../http.js';
import {usage, errorUsage, window as makeWindow} from '../model.js';
import {register} from './base.js';

const PATH = '/api/monitor/usage/quota/limit';

function msToIso(ms) {
    if (ms == null)
        return null;
    const n = Number(ms);
    if (!isFinite(n))
        return null;
    return new Date(n).toISOString();
}

async function fetch(ctx) {
    const token = ctx.secrets.zai;
    if (!token)
        throw new Error('No Z.ai token: paste your coding-plan token in Preferences.');

    const host = ctx.settings.zaiHost || 'https://api.z.ai';
    const resp = await getJson(`${host}${PATH}`, {Authorization: token});

    if (resp?.success === false || (resp?.code != null && resp.code !== 200))
        throw new Error(`Z.ai API error: ${resp?.msg ?? 'unknown'} (code ${resp?.code ?? '?'})`);

    // Drill into the limits array regardless of nesting: it may be at
    // resp.limits, resp.data.limits, or resp.data being the array itself.
    let limits = null;
    if (Array.isArray(resp?.data?.limits))
        limits = resp.data.limits;
    else if (Array.isArray(resp?.limits))
        limits = resp.limits;
    else if (Array.isArray(resp?.data))
        limits = resp.data;
    else if (Array.isArray(resp))
        limits = resp;
    else
        throw new Error(`Unexpected Z.ai response shape (keys: ${Object.keys(resp ?? {}).join(',')})`);

    const plan = resp?.data?.level ?? resp?.level ?? null;

    // TOKENS_LIMIT entries: the soonest-resetting one is the 5-hour window, the
    // next is the weekly window. TIME_LIMIT is the monthly window.
    const tokenWindows = limits
        .filter(l => l.type === 'TOKENS_LIMIT')
        .sort((a, b) => (a.nextResetTime ?? 0) - (b.nextResetTime ?? 0));
    const timeWindow = limits.find(l => l.type === 'TIME_LIMIT');

    const fiveHour = tokenWindows[0];
    const weekly = tokenWindows[1];

    return usage({
        id: 'zai',
        name: 'Z.ai',
        color: '#3872e0',
        source: 'api',
        plan,
        current: fiveHour
            ? makeWindow(null, null, fiveHour.percentage ?? null, msToIso(fiveHour.nextResetTime), '5-hour window')
            : null,
        weekly: weekly
            ? makeWindow(null, null, weekly.percentage ?? null, msToIso(weekly.nextResetTime), 'Weekly')
            : null,
        monthly: timeWindow
            ? makeWindow(
                timeWindow.currentValue ?? null,
                timeWindow.usage ?? null,
                timeWindow.percentage ?? null,
                msToIso(timeWindow.nextResetTime),
                'Monthly')
            : null,
    });
}

export function safeFetch(ctx) {
    return fetch(ctx).catch(e => errorUsage({
        id: 'zai',
        name: 'Z.ai',
        color: '#3872e0',
        source: 'api',
        message: String(e.message ?? e),
    }));
}

register({id: 'zai', name: 'Z.ai', color: '#3872e0', source: 'api', fetch: safeFetch});
