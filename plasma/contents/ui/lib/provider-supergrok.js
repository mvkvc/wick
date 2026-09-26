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
.pragma library
.import "Http.js" as Http
.import "Auth.js" as Auth
.import "Model.js" as Model

var META = {id: 'supergrok', name: 'SuperGrok', color: '#ef4444', source: 'unofficial'};
var ENDPOINT = 'https://cli-chat-proxy.grok.com/v1/billing?format=credits';

function numberValue(value) {
    if (value && typeof value === 'object')
        value = value.val ?? value.value;
    var number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function usagePercent(cfg) {
    var explicit = numberValue(cfg?.creditUsagePercent ?? cfg?.credit_usage_percent);
    if (explicit != null)
        return explicit;

    var onDemandUsed = numberValue(cfg?.onDemandUsed ?? cfg?.on_demand_used);
    var onDemandCap = numberValue(cfg?.onDemandCap ?? cfg?.on_demand_cap);
    if (onDemandUsed != null && onDemandCap > 0)
        return onDemandUsed / onDemandCap * 100;

    var used = numberValue(cfg?.used ?? cfg?.totalUsed ?? cfg?.includedUsed);
    var limit = numberValue(cfg?.monthlyLimit ?? cfg?.monthly_limit);
    if (used != null && limit > 0)
        return used / limit * 100;

    // The credits endpoint omits proto3 zero fields. A current period with no
    // usage value is therefore a valid zero-usage response, not a shape error.
    if (cfg?.currentPeriod || cfg?.current_period ||
        cfg?.billingPeriodEnd || cfg?.billing_period_end)
        return 0;
    return null;
}

function fetch(ctx) {
    var token = ctx.secrets.supergrok;

    // Prefer the CLI's own (fresh) token; fall back to a user-pasted one,
    // including when a login exists but refreshing its token fails (e.g. an
    // expired/revoked refresh token).
    var authPromise = Auth.grokFreshAccessToken(ctx).catch(function(e) {
        if (token)
            return null;
        throw e;
    });

    return authPromise.then(function(acc) {
        if (acc?.accessToken)
            token = acc.accessToken;
        if (!token)
            throw new Error('No Grok login: run `grok login` or paste an access token in Wick settings.');

        return Http.getJson(ENDPOINT, {
            Authorization: 'Bearer ' + token,
            Accept: 'application/json',
            'x-xai-token-auth': 'xai-grok-cli',
        });
    }).then(function(resp) {
        var cfg = resp?.config ?? resp;
        var percent = usagePercent(cfg);
        if (percent == null)
            throw new Error('Unexpected SuperGrok response shape (keys: ' +
                Object.keys(resp ?? {}).join(',') + ')');

        return Model.usage({
            id: META.id,
            name: META.name,
            color: META.color,
            source: META.source,
            weekly: Model.window(null, null, percent,
                cfg?.currentPeriod?.end ?? cfg?.current_period?.end ??
                    cfg?.billingPeriodEnd ?? cfg?.billing_period_end ?? null, 'Weekly'),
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
