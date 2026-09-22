// Xiaomi MiMo Token Plan usage via the platform console's own account routes.
// The plan's API key only reaches the inference gateways (token-plan-cn/ams/
// sgp.xiaomimimo.com), which expose no quota surface — third parties tested a
// real key against the console and still got 401. Quota lives behind the
// Xiaomi account web session, so auth is the browser Cookie header pasted in
// Preferences (the Cursor pattern). Every gateway region shares this one
// console, so there is no region setting: cn/ams/sgp are inference hosts
// only, not separate accounts or storefronts.
//
// UNOFFICIAL: undocumented console endpoints; they may change without notice.
//
// Real response shapes (verified by multiple independent clients; the
// envelope answers even inside HTTP 200 — a body `code` of 401/403 there also
// means the session is dead):
//   GET /api/v1/tokenPlan/usage ->
//     { code: 0, message: "", data: { usage: { items: [
//         { name: "plan_total_token", used: 4841862467, limit: 11000000000,
//           percent: 0.44 },                     // percent is a 0-1 FRACTION
//         { name: "compensation_total_token", ... } ] } } }
//   GET /api/v1/tokenPlan/detail ->
//     { code: 0, data: { planName, planCode, expired,
//                        currentPeriodEnd: "2026-06-27 23:59:59" } }  // UTC
// `plan_total_token` is the console's "Current plan usage" row; `monthUsage`
// mixes in compensation credits and is deliberately ignored. An empty items
// array is an account with no plan (pay-as-you-go only) — a complete answer,
// reported as an error rather than a fake 0%.
import {getRaw} from '../http.js';
import {usage, errorUsage, window as makeWindow} from '../model.js';
import {register} from './base.js';

const BASE = 'https://platform.xiaomimimo.com/api/v1';
// The console checks these four; everything else in a copied header (analytics,
// preferences) is dropped rather than shipped to the API on every poll.
const COOKIE_NAMES = ['api-platform_serviceToken', 'userId', 'api-platform_ph', 'api-platform_slh'];
const REQUIRED_COOKIES = ['api-platform_serviceToken', 'userId'];

function sessionExpired() {
    return new Error(
        'Xiaomi session expired: log in at platform.xiaomimimo.com and re-paste the Cookie header in Preferences.');
}

// Reduce a pasted Cookie header (or a bare value pile) to the four cookies the
// console recognizes. A repeated name keeps the first — browsers routinely
// hold both a host-only and a domain row for one cookie.
function normalizeCookie(value) {
    let raw = String(value ?? '').trim();
    if (!raw)
        throw new Error(
            'No Xiaomi login: paste the Cookie header from a logged-in platform.xiaomimimo.com request in Preferences.');
    raw = raw.replace(/^cookie:/i, '').trim();
    if (/[\r\n]/.test(raw))
        throw new Error('That cookie value contains a line break — copy the Cookie header again as a single line.');

    const pairs = new Map();
    for (const part of raw.split(';')) {
        const eq = part.indexOf('=');
        if (eq <= 0)
            continue;
        const name = part.slice(0, eq).trim();
        const val = part.slice(eq + 1).trim();
        if (COOKIE_NAMES.includes(name) && val && !pairs.has(name))
            pairs.set(name, val);
    }
    for (const required of REQUIRED_COOKIES) {
        if (!pairs.has(required))
            throw new Error(
                `Missing ${required} — copy the whole Cookie header from a logged-in request ` +
                'on platform.xiaomimimo.com (DevTools → Network → any /api/v1 request).');
    }
    return [...pairs].map(([name, val]) => `${name}=${val}`).join('; ');
}

function number(value) {
    if (typeof value === 'number' && Number.isFinite(value))
        return value;
    if (typeof value === 'string' && value.trim()) {
        const n = Number(value);
        if (Number.isFinite(n))
            return n;
    }
    return null;
}

// `percent` is a 0-1 ratio and can overshoot 1 when the request that exhausts
// the plan pushes used past limit — never scale-sniff it. Prefer used/limit,
// which carries no ambiguity at all.
function usedPercent(item) {
    const used = number(item.used);
    const limit = number(item.limit);
    if (used != null && limit != null && limit > 0)
        return Math.max(0, Math.min(100, used / limit * 100));
    const frac = number(item.percent);
    if (frac != null)
        return Math.max(0, Math.min(100, frac * 100));
    return null;
}

// Read the HTTP status and the {code, message, data} envelope together: an
// expired session arrives as 401/403, a redirect to the login flow, or as
// code 401/403 inside an HTTP 200.
function parseJson(resp, what) {
    if (resp.status === 401 || resp.status === 403 || (resp.status >= 300 && resp.status < 400))
        throw sessionExpired();
    if (resp.status === 429)
        throw new Error('Xiaomi console rate-limited the request — let Wick retry on the next refresh.');
    if (resp.status < 200 || resp.status >= 300)
        throw new Error(`MiMo ${what} request failed: HTTP ${resp.status}`);

    let body;
    try {
        body = JSON.parse(resp.text);
    } catch {
        throw new Error(`MiMo ${what} response was not JSON`);
    }
    const code = body?.code == null ? 0 : Number(body.code);
    if (code === 401 || code === 403)
        throw sessionExpired();
    if (code !== 0)
        throw new Error(`MiMo API error: ${body?.message || `code ${body.code}`}`);
    return body.data ?? {};
}

function parseUsage(data) {
    const items = data?.usage?.items;
    if (!Array.isArray(items))
        throw new Error(`Unexpected MiMo usage response (data keys: ${Object.keys(data ?? {}).join(',')})`);
    if (items.length === 0)
        throw new Error('No Token Plan on this account — subscribe at platform.xiaomimimo.com/token-plan.');
    const plan = items.find(i => i?.name === 'plan_total_token');
    if (!plan)
        throw new Error('MiMo usage response has no plan_total_token — unexpected console response shape.');
    const percent = usedPercent(plan);
    if (percent == null)
        throw new Error('MiMo plan usage carried no usable numbers.');
    return {used: number(plan.used), limit: number(plan.limit), percent};
}

// "2026-06-27 23:59:59" is UTC without a zone marker; ISO strings pass
// through with their own zone.
function periodEnd(value) {
    if (typeof value !== 'string' || !value.trim())
        return null;
    let s = value.trim();
    if (!/[zZ]$|[+-]\d\d:?\d\d$/.test(s))
        s = s.includes('T') ? `${s}Z` : `${s.replace(' ', 'T')}Z`;
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : new Date(t).toISOString();
}

async function fetch(ctx) {
    const cookie = normalizeCookie(ctx.secrets['xiaomi-mimo']);

    const usageData = parseJson(
        await getRaw(`${BASE}/tokenPlan/usage`, {Accept: 'application/json'}, cookie), 'usage');
    const plan = parseUsage(usageData);

    // Detail (plan name + reset time) is best-effort: without it the row still
    // renders, just with no plan name and no reset time.
    let detail = null;
    try {
        detail = parseJson(
            await getRaw(`${BASE}/tokenPlan/detail`, {Accept: 'application/json'}, cookie), 'detail');
    } catch {
        detail = null;
    }
    if (detail?.expired === true)
        throw new Error('Token Plan expired — renew it at platform.xiaomimimo.com/token-plan.');

    const planName = [detail?.planName, detail?.planCode]
        .find(v => typeof v === 'string' && v.trim())?.trim() ?? null;

    return usage({
        id: 'xiaomi-mimo',
        name: 'Xiaomi MiMo',
        color: '#ff6900',
        source: 'unofficial',
        plan: planName,
        // Single monthly-meter quota, kept in the `current` slot so it drives
        // the panel bar (the Cursor precedent for providers without 5h/weekly
        // windows).
        current: makeWindow(plan.used, plan.limit, plan.percent,
            periodEnd(detail?.currentPeriodEnd ?? detail?.current_period_end), 'Token Plan'),
    });
}

export function safeFetch(ctx) {
    return fetch(ctx).catch(e => errorUsage({
        id: 'xiaomi-mimo',
        name: 'Xiaomi MiMo',
        color: '#ff6900',
        source: 'unofficial',
        message: String(e.message ?? e),
    }));
}

register({id: 'xiaomi-mimo', name: 'Xiaomi MiMo', color: '#ff6900', source: 'unofficial', fetch: safeFetch});
