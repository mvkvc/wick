// OpenCode Go usage scraped from the workspace dashboard. OpenCode does not
// expose a usage API yet; the page's SolidJS hydration data contains the same
// rolling, weekly, and monthly windows shown in the browser.
import {getText} from '../http.js';
import {usage, errorUsage, window as makeWindow} from '../model.js';
import {register} from './base.js';

const HOST = 'https://opencode.ai';

function resetAt(resetInSec) {
    return new Date(Date.now() + resetInSec * 1000).toISOString();
}

function normalizeWorkspaceId(value) {
    const raw = String(value ?? '').trim();
    const fromUrl = /\/workspace\/([^/?#]+)/.exec(raw)?.[1];
    const id = fromUrl ? decodeURIComponent(fromUrl) : raw;
    if (!/^wrk_[A-Za-z0-9]+$/.test(id))
        throw new Error('Invalid OpenCode workspace ID: copy the wrk_... value from the Go dashboard URL.');
    return id;
}

function normalizeCookie(value) {
    let cookie = String(value ?? '').trim();
    if (!cookie)
        throw new Error('No OpenCode auth cookie: paste the auth cookie value in Preferences.');
    if (cookie.toLowerCase().startsWith('cookie:'))
        cookie = cookie.slice('cookie:'.length).trim();
    if (!/(^|;\s*)auth=/.test(cookie))
        cookie = `auth=${cookie}`;
    return cookie;
}

function parseWindow(html, name) {
    const body = new RegExp(`${name}:\\$R\\[\\d+\\]=\\{([^}]*)\\}`).exec(html)?.[1];
    if (!body)
        return null;

    const percent = Number(/usagePercent:([\d.]+)/.exec(body)?.[1]);
    const resetInSec = Number(/resetInSec:(\d+)/.exec(body)?.[1]);
    if (!Number.isFinite(percent) || !Number.isFinite(resetInSec))
        return null;
    return {percent, resetInSec};
}

function parseDashboard(html) {
    const windows = {
        rolling: parseWindow(html, 'rollingUsage'),
        weekly: parseWindow(html, 'weeklyUsage'),
        monthly: parseWindow(html, 'monthlyUsage'),
    };
    const missing = Object.entries(windows)
        .filter(([, value]) => !value)
        .map(([name]) => `${name}Usage`);
    if (missing.length > 0) {
        throw new Error(
            `Could not read ${missing.join(', ')} from the OpenCode dashboard; ` +
            'the auth cookie may have expired or the dashboard format changed.');
    }
    return windows;
}

async function fetch(ctx) {
    const workspaceId = normalizeWorkspaceId(ctx.settings.opencodeWorkspaceId);
    const cookie = normalizeCookie(ctx.secrets['opencode-go']);
    const html = await getText(
        `${HOST}/workspace/${encodeURIComponent(workspaceId)}/go`,
        {Accept: 'text/html'},
        cookie);
    const windows = parseDashboard(html);

    return usage({
        id: 'opencode-go',
        name: 'OpenCode Go',
        color: '#7c3aed',
        source: 'scraped',
        plan: 'Go',
        current: makeWindow(null, 12, windows.rolling.percent,
            resetAt(windows.rolling.resetInSec), '5-hour window', 'usd'),
        weekly: makeWindow(null, 30, windows.weekly.percent,
            resetAt(windows.weekly.resetInSec), 'Weekly', 'usd'),
        monthly: makeWindow(null, 60, windows.monthly.percent,
            resetAt(windows.monthly.resetInSec), 'Monthly', 'usd'),
    });
}

export function safeFetch(ctx) {
    return fetch(ctx).catch(e => errorUsage({
        id: 'opencode-go',
        name: 'OpenCode Go',
        color: '#7c3aed',
        source: 'scraped',
        message: String(e.message ?? e),
    }));
}

register({
    id: 'opencode-go',
    name: 'OpenCode Go',
    color: '#7c3aed',
    source: 'scraped',
    fetch: safeFetch,
});
