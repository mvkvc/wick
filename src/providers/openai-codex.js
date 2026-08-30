// OpenAI Codex subscription usage via the same internal endpoint the official
// Codex CLI uses (chatgpt.com/backend-api/wham/usage). We reuse the CLI's own
// OAuth credentials from ~/.codex/auth.json — no password handling.
//
// UNOFFICIAL: this endpoint is undocumented and may change.
import {getJson} from '../http.js';
import * as auth from '../auth-codex.js';
import {usage, errorUsage, window as makeWindow} from '../model.js';
import {register} from './base.js';

const ENDPOINT = 'https://chatgpt.com/backend-api/wham/usage';

// Build a Window from a raw wham/usage window object, choosing a label from
// the actual window duration (limit_window_seconds) rather than its position,
// since the 5h vs weekly ordering differs per plan.
function toWindow(w) {
    if (!w)
        return null;
    const used = w.used ?? null;
    const limit = w.limit ?? null;
    let percent = w.used_percent ?? w.percent ?? null;
    if (percent == null && used != null && limit)
        percent = Math.round(used / limit * 100);
    const secs = w.limit_window_seconds ?? w.window_seconds ?? null;
    return makeWindow(used, limit, percent, w.reset_at ?? null, labelForSeconds(secs));
}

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

async function fetch(ctx) {
    let token = ctx.secrets['openai-codex'];

    // Prefer the CLI's own (fresh) token; fall back to a user-pasted one.
    if (auth.authExists()) {
        token = (await auth.getFreshAccessToken()).accessToken;
    } else if (!token) {
        throw new Error('No Codex login: run `codex login` or paste an access token in Preferences.');
    }

    const headers = {
        Authorization: `Bearer ${token}`,
        'User-Agent': 'codex-cli/1.0',
    };
    // ChatGPT-Account-Id improves accuracy when we know it.
    const acc = auth.getAccount();
    if (acc?.accountId)
        headers['ChatGPT-Account-Id'] = acc.accountId;

    const data = await getJson(ENDPOINT, headers);
    // Collect every window object we can find in the response, then bucket each
    // by its actual duration (limit_window_seconds) into current(5h)/weekly.
    const rl = data.rate_limit ?? data;
    const rawWindows = [];
    for (const key of ['primary_window', 'primary', 'secondary_window', 'secondary',
                       'rate_limit', 'window', 'windows']) {
        const w = rl[key];
        if (Array.isArray(w))
            rawWindows.push(...w);
        else if (w)
            rawWindows.push(w);
    }
    // Fall back to rl itself if it looks like a single window.
    if (rawWindows.length === 0 && (rl.used_percent != null || rl.used != null))
        rawWindows.push(rl);

    const buckets = {current: null, weekly: null, monthly: null};
    for (const w of rawWindows) {
        const win = toWindow(w);
        if (!win)
            continue;
        const secs = w.limit_window_seconds ?? w.window_seconds ?? null;
        const bucket = bucketForSeconds(secs);
        // Place into the bucket; if duration unknown, prefer current then weekly.
        const target = bucket ?? (buckets.current ? 'weekly' : 'current');
        if (!buckets[target])
            buckets[target] = win;
    }

    return usage({
        id: 'openai-codex',
        name: 'OpenAI Codex',
        color: '#10a37f',
        source: 'unofficial',
        plan: data.plan_type ?? null,
        current: buckets.current,
        weekly: buckets.weekly,
        monthly: buckets.monthly,
    });
}

export function safeFetch(ctx) {
    return fetch(ctx).catch(e => errorUsage({
        id: 'openai-codex',
        name: 'OpenAI Codex',
        color: '#10a37f',
        source: 'unofficial',
        message: String(e.message ?? e),
    }));
}

register({id: 'openai-codex', name: 'OpenAI Codex', color: '#10a37f', source: 'unofficial', fetch: safeFetch});
