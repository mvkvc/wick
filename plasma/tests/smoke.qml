import QtQuick
import QtTest
import "../contents/ui/lib/Providers.js" as Providers
import "../contents/ui/lib/providers-core.js" as Core

TestCase {
    name: "Wick"
    // No auth files (readFile -> "") and no secrets: every provider must
    // surface an errorUsage and no provider may crash. The Providers shim
    // injects the transport (request) itself; the error paths below never
    // reach a network call.
    readonly property var ctx: ({
        home: "/nonexistent-wick-home",
        secrets: {},
        settings: {},
        readFile: function(path) { return Promise.resolve(""); },
        persist: function() {}
    })

    // ---------- synchronous helpers ----------

    function test_resolveOrder() {
        const order = Providers.resolveOrder(["minimax", "bogus-id", "xiaomi-mimo", "deepseek"]);
        verify(order.includes("minimax"));
        verify(!order.includes("bogus-id"));
        // Removed providers are dropped: MiMo's cookie flow, DeepSeek's balance row.
        verify(!order.includes("xiaomi-mimo"));
        verify(!order.includes("deepseek"));
        compare(order.length, 8);
        compare(Providers.resolveOrder([]).join(","), Providers.KNOWN_IDS.join(","));
        verify(Providers.KNOWN_IDS.includes("minimax"));
        verify(Providers.KNOWN_IDS.includes("devin"));
        verify(!Providers.KNOWN_IDS.includes("xiaomi-mimo"));
        verify(!Providers.KNOWN_IDS.includes("deepseek"));
        // Legacy id: stored 'supergrok' rows resolve as the X subscription.
        compare(Providers.resolveOrder(["supergrok"]).length, 8);
        verify(Providers.resolveOrder(["supergrok"]).includes("x"));
        compare(Providers.byId("supergrok").id, "x");
    }

    function test_model() {
        const M = Core.wickProvidersCore().model;
        const w = M.window(1, 2, 50, "2026-01-01T00:00:00Z", "5h");
        compare(w.percent, 50);
        verify(w.used === 1 && w.limit === 2 && w.unit === "tokens");
        const u = M.usage({id: "x", name: "X", color: "#fff", source: "api", weekly: w});
        verify(u.windows.current === null, "current should default to null, got " + u.windows.current);
        verify(u.windows.monthly === null && u.error === null);
        verify(u.windows.weekly.percent === 50);
        const e = M.errorUsage({id: "x", name: "X", color: "#fff", source: "api", message: "boom"});
        compare(e.error, "boom");
        verify(e.windows.current === null);
    }

    function test_parsers() {
        const T = Core.wickProvidersCore().testables;
        // Meta Muse: Meta floors used_percent at 99, so a 99 reads as full.
        compare(T.musePercent(99), 100);
        compare(T.musePercent(100), 100);
        compare(T.musePercent(98), 98);
        // OpenCode: old dashboard cookie is rejected with guidance
        verify((function() {
            try { T.normalizeOpencodeKey("Fe26.2**junk"); return false; }
            catch (e) { return String(e).includes("sk-"); }
        })());

        // MiniMax: real token_plan/remains payload (per-model rows; percents
        // are REMAINING quota; weekly status 0 = no weekly limit). The window
        // shows the most-used model: general 98 remaining -> 2% used, weekly
        // 67 -> 33% used (video is untouched and must not be picked).
        const sample = {
            base_resp: {status_code: 0, status_msg: "success"},
            model_remains: [
                {model_name: "general", current_interval_remaining_percent: 98,
                 end_time: 1781852400000, current_weekly_status: 1,
                 current_weekly_remaining_percent: 67, weekly_end_time: 1782057600000},
                {model_name: "video", current_interval_remaining_percent: 100,
                 end_time: 1781884800000, current_weekly_status: 1,
                 current_weekly_remaining_percent: 100, weekly_end_time: 1782057600000},
            ],
        };
        const wins = T.parseTokenPlanRemains(sample);
        compare(wins.current.percent, 2);
        compare(wins.current.resetsAt, "2026-06-19T07:00:00.000Z");
        compare(wins.weekly.percent, 33);

        // Inactive weekly (status 0) must be dropped, not shown as 100% used.
        const noWeekly = T.parseTokenPlanRemains({base_resp: {status_code: 0}, model_remains: [
            {model_name: "general", current_interval_remaining_percent: 80,
             current_weekly_status: 0, current_weekly_remaining_percent: 0}]});
        compare(noWeekly.current.percent, 20);
        verify(noWeekly.weekly === null);

        // Auth errors surface verbatim, not as shape errors.
        verify((function() {
            try { T.parseTokenPlanRemains({base_resp: {status_code: 1004}}); return false; }
            catch (e) { return String(e).includes("1004"); }
        })());

        // Devin: the CLI credentials file is flat TOML; quoted values parse
        // and unrelated lines are ignored.
        const creds = T.parseDevinCredentials(
            '# Devin CLI\nwindsurf_api_key = "devin-session-token"\n' +
            'devin_api_url = "https://api.devin.ai"\n' +
            'malformed line\n');
        compare(creds.windsurf_api_key, "devin-session-token");
        compare(creds.devin_api_url, "https://api.devin.ai");

        // Devin quota usage: percentages are USED, and a quota plan without
        // a daily window (hide_daily_quota) drops the daily row instead of
        // rendering it as 0% used.
        const devin = T.parseDevinQuotaUsage({
            is_quota_plan: true, has_quota_allocation: true,
            daily_percentage: 12, weekly_percentage: 2,
            daily_reset_at: "2026-11-21T00:00:00-08:00",
            weekly_reset_at: "2026-11-22T00:00:00-08:00",
            hide_daily_quota: false,
        });
        compare(devin.current.percent, 12);
        compare(devin.current.resetsAt, "2026-11-21T00:00:00-08:00");
        compare(devin.weekly.percent, 2);
        verify(T.parseDevinQuotaUsage({
            daily_percentage: 0, weekly_percentage: 2,
            weekly_reset_at: "2026-11-22T00:00:00-08:00",
            hide_daily_quota: true,
        }).current === null);
    }

    // ---------- async error-path per provider ----------

    property var fetchResults: null
    property var fetchError: null

    function test_grokRefreshToken() {
        let result = null;
        const requests = [];
        let persisted = null;
        const auth = {'https://auth.x.ai::test': {
            key: 'expired-access', refresh_token: 'refresh+token',
            oidc_client_id: 'test-client', expires_at: '2000-01-01T00:00:00Z'
        }};
        Core.wickProvidersCore().byId('x').fetch({
            home: '/test', secrets: {},
            readFile: function() { return Promise.resolve(JSON.stringify(auth)); },
            persist: function(path, contents) { persisted = JSON.parse(contents); },
            request: function(opts) {
                requests.push(opts);
                return Promise.resolve({status: 200, text: JSON.stringify(
                    opts.method === 'POST'
                        ? {access_token: 'fresh-access', refresh_token: 'rotated-refresh', expires_in: 3600}
                        : {config: {creditUsagePercent: 19}})});
            }
        }).then(r => { result = r; });
        tryVerify(() => result !== null, 10000);
        compare(result.error, null);
        compare(result.windows.weekly.percent, 19);
        compare(requests.length, 2);
        compare(requests[0].url, 'https://auth.x.ai/oauth2/token');
        verify(requests[0].body.includes('refresh_token=refresh%2Btoken'));
        compare(requests[1].headers.Authorization, 'Bearer fresh-access');
        compare(persisted['https://auth.x.ai::test'].refresh_token, 'rotated-refresh');
    }

    function test_devinQuota() {
        let result = null;
        const requests = [];
        Core.wickProvidersCore().byId('devin').fetch({
            home: '/test', secrets: {}, settings: {},
            readFile: function(path) {
                if (path.endsWith('credentials.toml'))
                    return Promise.resolve('windsurf_api_key = "devin-session-test"\n');
                if (path.endsWith('config.json'))
                    return Promise.resolve(JSON.stringify({devin: {org_id: 'org-config'}}));
                return Promise.resolve('');
            },
            persist: function() {},
            request: function(opts) {
                requests.push(opts);
                let body = {};
                if (opts.url.endsWith('/v3/self')) {
                    // The billing org wins over the CLI's selected org.
                    body = {org_id: 'org-config', primary_billing_org_id: 'org-billing'};
                } else if (opts.url.endsWith('/billing/quota/usage')) {
                    body = {
                        is_quota_plan: true, has_quota_allocation: true,
                        daily_percentage: 5, weekly_percentage: 23,
                        daily_reset_at: '2026-11-21T00:00:00-08:00',
                        weekly_reset_at: '2026-11-22T00:00:00-08:00',
                        hide_daily_quota: false,
                    };
                } else if (opts.url.endsWith('/billing/status')) {
                    body = {plan_slug: 'max'};
                }
                return Promise.resolve({status: 200, text: JSON.stringify(body)});
            },
        }).then(r => { result = r; });
        tryVerify(() => result !== null, 10000);
        compare(result.error, null);
        compare(result.plan, "Max");
        compare(result.windows.current.percent, 5);
        compare(result.windows.weekly.percent, 23);
        compare(requests.length, 3);
        compare(requests[0].url, "https://api.devin.ai/v3/self");
        compare(requests[1].url, "https://api.devin.ai/org-billing/billing/quota/usage");
        compare(requests[1].headers.Authorization, "Bearer devin-session-test");
    }

    function test_allProvidersErrorPath() {
        fetchResults = null;
        fetchError = null;
        Promise.all(Providers.all().map(p => p.fetch(ctx))).then(rs => {
            fetchResults = rs;
        }).catch(e => {
            fetchError = String(e);
        });
        tryVerify(() => fetchResults !== null || fetchError !== null, 10000);
        verify(fetchError === null, "Promise.all rejected: " + fetchError);
        compare(fetchResults.length, 8);
        for (let i = 0; i < fetchResults.length; i++) {
            const u = fetchResults[i];
            verify(u && u.id, "result " + i + " is not a Usage object");
            verify(u.error !== null && u.error !== "",
                   u.id + " should surface an error without credentials");
            verify(u.windows.current === null && u.windows.weekly === null,
                   u.id + " errorUsage must carry no windows");
            console.log("  " + u.id + " → " + u.error);
        }
    }
}
