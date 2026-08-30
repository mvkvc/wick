// Cursor subscription usage via the internal endpoint the cursor.com
// dashboard uses. Cursor exposes no public usage API, so auth is the browser
// session cookie (WorkosCursorSessionToken) pasted in Preferences.
//
// UNOFFICIAL: this endpoint is undocumented and may change.
//
// GET /api/usage-summary (verified live):
//   { billingCycleEnd, membershipType,
//     individualUsage: { plan: { totalPercentUsed } } }
// Cursor has no 5h / weekly window; the billing-cycle percent drives the bar.
import {getJson} from '../http.js';
import {usage, errorUsage, window as makeWindow} from '../model.js';
import {register} from './base.js';

const ENDPOINT = 'https://cursor.com/api/usage-summary';
const COOKIE_NAME = 'WorkosCursorSessionToken';

function normalizeCookie(value) {
    let cookie = String(value ?? '').trim();
    if (!cookie)
        throw new Error('No Cursor login: paste the WorkosCursorSessionToken cookie value in Preferences.');
    if (cookie.toLowerCase().startsWith('cookie:'))
        cookie = cookie.slice('cookie:'.length).trim();
    if (!cookie.includes(COOKIE_NAME) && !cookie.includes(';'))
        cookie = `${COOKIE_NAME}=${cookie}`;
    return cookie;
}

function numberValue(value) {
    if (value == null || value === '')
        return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function isoDate(value) {
    if (typeof value !== 'string' || value === '')
        return null;
    const time = Date.parse(value);
    if (Number.isNaN(time))
        return null;
    return new Date(time).toISOString();
}

function unexpected(data) {
    let preview;
    try {
        preview = JSON.stringify(data) ?? String(data);
    } catch (e) {
        preview = String(data);
    }
    return new Error(`Unexpected Cursor response shape: ${preview.slice(0, 200)}`);
}

function parseSummary(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data))
        throw unexpected(data);
    const percent = numberValue(data.individualUsage?.plan?.totalPercentUsed);
    if (percent == null || percent < 0)
        throw unexpected(data);
    return {
        percent,
        resetsAt: isoDate(data.billingCycleEnd),
        membership: typeof data.membershipType === 'string' ? data.membershipType : null,
    };
}

async function fetch(ctx) {
    const cookie = normalizeCookie(ctx.secrets.cursor);
    const data = await getJson(ENDPOINT, {Accept: 'application/json'}, cookie);
    const parsed = parseSummary(data);
    return usage({
        id: 'cursor',
        name: 'Cursor',
        color: '#00cfd6',
        source: 'unofficial',
        plan: parsed.membership,
        current: makeWindow(null, null, parsed.percent, parsed.resetsAt,
            'Included usage (billing cycle)'),
    });
}

export function safeFetch(ctx) {
    return fetch(ctx).catch(e => errorUsage({
        id: 'cursor',
        name: 'Cursor',
        color: '#00cfd6',
        source: 'unofficial',
        message: String(e.message ?? e),
    }));
}

register({id: 'cursor', name: 'Cursor', color: '#00cfd6', source: 'unofficial', fetch: safeFetch});
