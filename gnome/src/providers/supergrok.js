// SuperGrok subscription usage via the same billing surface the grok CLI
// uses. The `format=credits` variant returns the shared weekly usage pool
// percentage — the number grok.com shows in Settings → Usage — as plain JSON,
// so no protobuf/gRPC handling is needed. We reuse the CLI's own OAuth
// credentials from ~/.grok/auth.json — no password handling.
//
// UNOFFICIAL: this endpoint is undocumented and may change.
//
// Real response shape (verified):
//   { config: {
//       currentPeriod: {type: 'USAGE_PERIOD_TYPE_WEEKLY', start, end},
//       creditUsagePercent: 19.0,
//       productUsage: [{product: 'GrokBuild', usagePercent: 19.0}],
//       isUnifiedBillingUser: true, ... } }
import {getJson} from '../http.js';
import * as auth from '../auth-grok.js';
import {usage, errorUsage, window as makeWindow} from '../model.js';
import {register} from './base.js';

const ENDPOINT = 'https://cli-chat-proxy.grok.com/v1/billing?format=credits';

function numberValue(value) {
    if (value && typeof value === 'object')
        value = value.val ?? value.value;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function usagePercent(cfg) {
    const explicit = numberValue(cfg?.creditUsagePercent ?? cfg?.credit_usage_percent);
    if (explicit != null)
        return explicit;

    const onDemandUsed = numberValue(cfg?.onDemandUsed ?? cfg?.on_demand_used);
    const onDemandCap = numberValue(cfg?.onDemandCap ?? cfg?.on_demand_cap);
    if (onDemandUsed != null && onDemandCap > 0)
        return onDemandUsed / onDemandCap * 100;

    const used = numberValue(cfg?.used ?? cfg?.totalUsed ?? cfg?.includedUsed);
    const limit = numberValue(cfg?.monthlyLimit ?? cfg?.monthly_limit);
    if (used != null && limit > 0)
        return used / limit * 100;

    // The credits endpoint omits proto3 zero fields. A current period with no
    // usage value is therefore a valid zero-usage response, not a shape error.
    if (cfg?.currentPeriod || cfg?.current_period ||
        cfg?.billingPeriodEnd || cfg?.billing_period_end)
        return 0;
    return null;
}

async function fetch(ctx) {
    let token = ctx.secrets.supergrok;

    // Prefer the CLI's own (fresh) token; fall back to a user-pasted one,
    // including when a login exists but refreshing its token fails (e.g. an
    // expired/revoked refresh token).
    if (auth.authExists()) {
        try {
            token = (await auth.getFreshAccessToken()).accessToken;
        } catch (error) {
            if (!token) throw error;
        }
    } else if (!token) {
        throw new Error('No Grok login: run `grok login` or paste an access token in Preferences.');
    }

    const resp = await getJson(ENDPOINT, {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'x-xai-token-auth': 'xai-grok-cli',
    });
    const cfg = resp?.config ?? resp;
    const percent = usagePercent(cfg);
    if (percent == null)
        throw new Error(`Unexpected SuperGrok response shape (keys: ${Object.keys(resp ?? {}).join(',')})`);

    return usage({
        id: 'supergrok',
        name: 'SuperGrok',
        color: '#ef4444',
        source: 'unofficial',
        weekly: makeWindow(null, null, percent,
            cfg?.currentPeriod?.end ?? cfg?.current_period?.end ??
                cfg?.billingPeriodEnd ?? cfg?.billing_period_end ?? null, 'Weekly'),
    });
}

export function safeFetch(ctx) {
    return fetch(ctx).catch(e => errorUsage({
        id: 'supergrok',
        name: 'SuperGrok',
        color: '#ef4444',
        source: 'unofficial',
        message: String(e.message ?? e),
    }));
}

register({id: 'supergrok', name: 'SuperGrok', color: '#ef4444', source: 'unofficial', fetch: safeFetch});
