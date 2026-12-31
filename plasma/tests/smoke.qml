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
        verify(!order.includes("xiaomi-mimo"));
        verify(order.includes("deepseek"));
        compare(order.length, 17);
        compare(Providers.resolveOrder([]).join(","), Providers.KNOWN_IDS.join(","));
        verify(Providers.KNOWN_IDS.includes("minimax"));
        verify(Providers.KNOWN_IDS.includes("devin"));
        verify(Providers.KNOWN_IDS.includes("antigravity"));
        verify(Providers.KNOWN_IDS.includes("antigravity-3p"));
        verify(Providers.KNOWN_IDS.includes("vercel"));
        verify(Providers.KNOWN_IDS.includes("synthetic"));
        verify(Providers.KNOWN_IDS.includes("claude"));
        verify(!Providers.KNOWN_IDS.includes("xiaomi-mimo"));
        verify(Providers.KNOWN_IDS.includes("deepseek"));
        // Legacy id: stored 'supergrok' rows resolve as SpaceXSI.
        compare(Providers.resolveOrder(["supergrok"]).length, 17);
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

    function test_tooltipLine() {
        const model = Core.wickProvidersCore().model;
        const daily = model.usage({id: 'devin', name: 'Devin', plan: 'Pro',
            current: model.window(null, null, 12, null, 'Daily quota')});
        daily.entryLabel = 'Work';
        compare(Providers.tooltipLine(daily), 'Devin (Work) · Pro — Day 12%');
        const error = model.errorUsage({name: 'Ollama', message: 'Unavailable — more details'});
        compare(Providers.tooltipLine(error), 'Ollama — ⚠ Unavailable');
        error.error = 'x'.repeat(80) + ' — details';
        compare(Providers.tooltipLine(error), 'Ollama — ⚠ ' + 'x'.repeat(57) + '…');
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
            catch (e) { return String(e).includes("OpenCode Go API key"); }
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

        // The two Antigravity pools are separate allowances. remaining_fraction
        // is remaining quota, and each parser must ignore the other pool.
        const agyGroups = [
            {displayName: "Gemini 4 Argon", buckets: [
                {id: "gemini-argon-wtu-weekly", window: "weekly", remaining_fraction: 0.3},
            ]},
            {displayName: "Gemini Models", buckets: [
                {id: "gemini-5h", window: "5h", remaining_fraction: 0.878,
                 reset_time: "2026-11-22T12:00:00Z"},
                {id: "gemini-weekly", window: "weekly", remaining_fraction: 0.9,
                 reset_time: "2026-11-28T00:00:00Z"},
            ]},
            {displayName: "Claude and GPT models", buckets: [
                {id: "3p-5h", window: "5h", remaining_fraction: 0.25,
                 reset_time: "2026-11-22T15:00:00Z"},
                {id: "3p-weekly", window: "weekly", remaining_fraction: 0.997,
                 reset_time: "2026-11-29T00:00:00Z"},
            ]},
        ];
        const quota = T.parseAntigravitySummary({groups: agyGroups});
        compare(quota.current.percent, 12);
        compare(quota.current.label, "5-hour window");
        compare(quota.current.resetsAt, "2026-11-22T12:00:00.000Z");
        compare(quota.weekly.percent, 10);
        compare(quota.weekly.label, "Weekly");

        const thirdParty = T.parseAntigravityThirdPartySummary({groups: agyGroups});
        compare(thirdParty.current.percent, 75);
        compare(thirdParty.current.resetsAt, "2026-11-22T15:00:00.000Z");
        compare(thirdParty.weekly.percent, 0);
        compare(thirdParty.weekly.label, "Weekly");
        // An untouched pool reports an epoch-zero reset: no date, not 1970.
        verify(T.parseAntigravityThirdPartySummary({groups: [
            {name: "Claude and GPT models", buckets: [
                {id: "3p-5h", remaining_fraction: 1, reset_time: "1970-01-01T00:00:00Z"},
                {id: "3p-weekly", remaining_fraction: 1},
            ]},
        ]}).current.resetsAt === null);

        verify((function() {
            try {
                T.parseAntigravitySummary({groups: [
                    {displayName: "Claude and GPT models", buckets: [
                        {id: "3p-5h", window: "5h", remaining_fraction: 0.25},
                        {id: "3p-weekly", window: "weekly", remaining_fraction: 0.5},
                    ]},
                ]});
                return false;
            } catch (e) {
                return String(e).includes("no Gemini 5-hour or weekly buckets");
            }
        })());

        verify((function() {
            try {
                T.parseAntigravityThirdPartySummary({groups: [
                    {displayName: "Gemini Models", buckets: [
                        {id: "gemini-5h", window: "5h", remaining_fraction: 0.25},
                        {id: "gemini-weekly", window: "weekly", remaining_fraction: 0.5},
                    ]},
                ]});
                return false;
            } catch (e) {
                return String(e).includes("Antigravity (3P) quota response had no 5-hour or weekly buckets");
            }
        })());

        // A weekly-only plan leaves the 5-hour slot empty.
        const weeklyOnly = T.parseAntigravitySummary({groups: [
            {displayName: "Gemini Models", buckets: [
                {id: "gemini-weekly", window: "weekly", remaining_fraction: 1,
                 reset_time: "2026-11-29T00:00:00Z"},
            ]},
        ]});
        verify(weeklyOnly.current === null);
        compare(weeklyOnly.weekly.percent, 0);
        compare(weeklyOnly.weekly.label, "Weekly");

        // Claude: current `limits` array wins over the legacy five_hour /
        // seven_day objects; only plan-wide kinds feed the two slots.
        const claude = T.parseClaudeUsage({
            limits: [
                {kind: "session", percent: 22, resets_at: "2026-11-17T17:20:00.422163+00:00"},
                {kind: "weekly_all", percent: 3, resets_at: "2026-11-23T20:00:00.422186+00:00"},
                {kind: "weekly_scoped", percent: 59, resets_at: "2026-11-23T20:00:00Z",
                 scope: {model: {display_name: "Fable"}}},
            ],
            five_hour: {utilization: 99, resets_at: "2026-01-01T00:00:00Z"},
        });
        compare(claude.current.percent, 22);
        compare(claude.weekly.percent, 3);
        compare(claude.current.resetsAt, "2026-11-17T17:20:00.422163+00:00");

        // Legacy payloads used 0–1 utilization fractions.
        const legacyClaude = T.parseClaudeUsage({
            five_hour: {utilization: 0.42, resets_at: "2026-06-27T17:00:00Z"},
            seven_day: {utilization: 0.91, resets_at: "2026-07-04T17:00:00Z"},
        });
        compare(legacyClaude.current.percent, 42);
        compare(legacyClaude.weekly.percent, 91);

        // Current fallback responses already report whole percentages.
        const pctClaude = T.parseClaudeUsage({
            five_hour: {utilization: 22, resets_at: "2026-11-17T17:20:00Z"},
            seven_day: {utilization: 3, resets_at: "2026-11-23T20:00:00Z"},
        });
        compare(pctClaude.current.percent, 22);
        compare(pctClaude.weekly.percent, 3);

        // Vercel Token Pass: the 5-hour window comes from `token_pass.window`
        // and the monthly allowance from `granted` - `remaining`. Amounts are
        // USD, so they are kept alongside the computed percentages.
        const vercel = T.parseVercelCredits({
            balance: "95.50", total_used: "4.50",
            token_pass: {
                granted: "20", remaining: "15",
                resets_at: "2026-12-01T00:00:00.000Z",
                window: {
                    limit: "4.00", used: "1.25",
                    started_at: "2026-11-15T12:00:00.000Z",
                    resets_at: "2026-11-15T17:00:00.000Z",
                },
            },
        });
        compare(vercel.current.percent, 31.25);
        compare(vercel.current.used, 1.25);
        compare(vercel.current.limit, 4);
        compare(vercel.current.unit, "usd");
        compare(vercel.current.label, "5-hour window");
        compare(vercel.current.resetsAt, "2026-11-15T17:00:00.000Z");
        compare(vercel.monthly.percent, 25);
        compare(vercel.monthly.used, 5);
        compare(vercel.monthly.limit, 20);
        compare(vercel.monthly.unit, "usd");
        compare(vercel.monthly.label, "Monthly");
        compare(vercel.monthly.resetsAt, "2026-12-01T00:00:00.000Z");

        // Token Pass Plus reports no 5-hour window: only the monthly allowance.
        const vercelPlus = T.parseVercelCredits({
            token_pass: {
                granted: "20", remaining: "0",
                resets_at: "2026-12-01T00:00:00Z", window: null,
            },
        });
        verify(vercelPlus.current === null);
        compare(vercelPlus.monthly.percent, 100);

        // Without the live `granted` field, the documented 20%-of-monthly
        // 5-hour cap lets us derive the monthly grant.
        const vercelDoc = T.parseVercelCredits({
            token_pass: {
                remaining: "13", resets_at: "2026-12-01T00:00:00.000Z",
                window: {
                    limit: "4.00", used: "1.25",
                    resets_at: "2026-11-15T17:00:00.000Z",
                },
            },
        });
        compare(vercelDoc.current.percent, 31.25);
        compare(vercelDoc.monthly.percent, 35);
        compare(vercelDoc.monthly.limit, 20);

        // No active pass is surfaced as an error, not as empty usage.
        verify((function() {
            try { T.parseVercelCredits({balance: "95.50", token_pass: null}); return false; }
            catch (e) { return String(e).includes("No active Vercel Token Pass"); }
        })());

        // Synthetic: current plans report planWeeklyLimit.percentRemaining in
        // percentage points (values below 1% must not be scaled as fractions).
        const syntheticPlan = T.parseSyntheticQuota({
            planWeeklyLimit: {
                nextRegenAt: "2026-11-22T12:00:00.000Z",
                percentRemaining: 82.5, nextRegenPercent: 12.5,
            },
            subscription: {limit: 135, requests: 90, renewsAt: "2026-11-22T02:00:00Z"},
            search: {hourly: {limit: 250, requests: 10, renewsAt: "2026-11-22T01:00:00Z"}},
        });
        verify(syntheticPlan.current === null);
        compare(syntheticPlan.weekly.percent, 17.5);
        compare(syntheticPlan.weekly.label, "Weekly");
        compare(syntheticPlan.weekly.resetsAt, "2026-11-22T12:00:00.000Z");
        compare(T.parseSyntheticQuota({
            planWeeklyLimit: {percentRemaining: 0.4},
        }).weekly.percent, 99.6);

        // Previous-generation plans report rolling 5-hour + weekly token limits.
        const syntheticRolling = T.parseSyntheticQuota({
            rollingFiveHourLimit: {
                remaining: 40, max: 135, nextTickAt: "2026-11-22T15:00:00Z",
                tickPercent: 0.1, limited: false,
            },
            weeklyTokenLimit: {
                nextRegenAt: "2026-11-23T00:00:00Z", percentRemaining: 75,
            },
        });
        compare(syntheticRolling.current.percent, 70.37037037037037);
        compare(syntheticRolling.current.resetsAt, "2026-11-22T15:00:00.000Z");
        compare(syntheticRolling.weekly.percent, 25);
        compare(T.parseSyntheticQuota({
            rollingFiveHourLimit: {remaining: 0, max: 135, limited: true},
        }).current.percent, 100);

        // Legacy counter and search-only / usage-based responses.
        const syntheticLegacy = T.parseSyntheticQuota({
            subscription: {limit: 135, requests: 33, renewsAt: "2026-11-22T02:00:00Z"},
            search: {hourly: {limit: 250, requests: 10, renewsAt: "2026-11-22T01:00:00Z"}},
        });
        compare(syntheticLegacy.current.percent, 24.444444444444443);
        compare(syntheticLegacy.weekly, null);
        verify(T.parseSyntheticQuota({
            search: {hourly: {limit: 250, requests: 0, renewsAt: "2026-11-22T01:00:00Z"}},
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
                        : opts.url.endsWith('/settings')
                        ? {subscription_tier_display: 'SuperGrok'}
                        : {config: {creditUsagePercent: 19}})});
            }
        }).then(r => { result = r; });
        tryVerify(() => result !== null, 10000);
        compare(result.error, null);
        compare(result.windows.weekly.percent, 19);
        compare(result.plan, 'SuperGrok');
        compare(requests.length, 3);
        compare(requests[0].url, 'https://auth.x.ai/oauth2/token');
        verify(requests[0].body.includes('refresh_token=refresh%2Btoken'));
        compare(requests[1].headers.Authorization, 'Bearer fresh-access');
        compare(requests[2].headers.Authorization, 'Bearer fresh-access');
        compare(persisted['https://auth.x.ai::test'].refresh_token, 'rotated-refresh');
    }

    function fetchUsageFixture(id, settings, response, expectedUrl) {
        const secrets = {};
        secrets[id] = 'test';
        const requests = [];
        let result = null;
        Core.wickProvidersCore().byId(id).fetch({
            secrets: secrets, settings: settings,
            request: opts => {
                requests.push(opts);
                return Promise.resolve({status: 200, text: JSON.stringify(response)});
            },
        }).then(r => { result = r; });
        tryVerify(() => result !== null, 10000);
        if (expectedUrl) {
            compare(requests.length, 1);
            compare(requests[0].method, 'GET');
            compare(requests[0].url, expectedUrl);
            compare(requests[0].headers.Authorization, 'Bearer test');
        } else {
            compare(requests.length, 0);
        }
        return result;
    }

    function test_opencodeGoUsage() {
        const result = fetchUsageFixture('opencode-go', {}, {usage: {
            rolling: {status: 'ok', percent: 30, resetsAt: '2026-12-01T15:00:00Z'},
            weekly: {status: 'rate-limited', percent: 100, resetsAt: '2026-12-07T00:00:00Z'},
            monthly: {status: 'ok', percent: 50, resetsAt: '2027-01-01T00:00:00Z'},
        }}, 'https://opencode.ai/inference/go/v1/usage');
        compare(result.error, null);
        compare(result.windows.current.percent, 30);
        compare(result.windows.weekly.percent, 100);
        compare(result.windows.weekly.resetsAt, '2026-12-07T00:00:00Z');
        compare(result.windows.monthly.percent, 50);
    }

    function test_nearBalance() {
        const org = '00000000-1111-2222-3333-444444444444';
        const settings = {nearOrg: org, nearTarget: 50};
        const url = 'https://cloud-platform.near.ai/v1/organizations/' + org + '/usage/balance';
        const result = fetchUsageFixture('near', settings, {remaining: 12500000000}, url);
        compare(result.summary, '$12.50 left of $50.00');
        compare(result.windows.current.percent, 75);
        verify(!!fetchUsageFixture('near', settings, {remaining: null}, url).error);
        verify(!!fetchUsageFixture('near', {nearTarget: 20}, {}).error);
        compare(fetchUsageFixture('near', {nearOrg: org}, {remaining: 1e10}, url).windows.current.percent, 50);
    }

    function test_inference() {
        const passUrl = 'https://api.inference.net/v1/usage';
        const pass = fetchUsageFixture('inference-pass', {}, {
            plan: {plan: 'pro'}, allowances: [
                {window: 'week', used_percent: 42.5, resets_at: '2026-12-01T00:00:00Z'},
                {window: 'month', used_percent: 0},
            ],
        }, passUrl);
        compare(pass.windows.weekly.percent, 42.5);
        compare(pass.windows.weekly.resetsAt, '2026-12-01T00:00:00Z');
        compare(pass.windows.monthly.percent, 0);
        verify(!!fetchUsageFixture('inference-pass', {}, {allowances: []}, passUrl).error);
    }

    function test_inferenceBalance() {
        function fetchBalance(output, target) {
            let result = null;
            Core.wickProvidersCore().byId('inference').fetch({
                settings: {inferenceTarget: target},
                readInferenceBalance: () => Promise.resolve(output),
            }).then(r => { result = r; });
            tryVerify(() => result !== null, 10000);
            return result;
        }
        const wallet = fetchBalance('{"balanceUsd":"12.50"}', 50);
        compare(wallet.source, 'cli');
        compare(wallet.windows.current.percent, 75);
        compare(wallet.summary, '$12.50 left of $50.00');
        compare(fetchBalance('{"balanceNanocredits":"5000000000"}').windows.current.percent, 75);
        compare(fetchBalance('{"data":{"balanceUsd":0}}').windows.current.percent, 100);
        verify(!!fetchBalance('{"totalCostUsd":"5"}').error);
        verify(!!fetchBalance('').error);
    }

    function test_deepseekBalance() {
        function fetchBalance(value, target, currency) {
            return fetchUsageFixture('deepseek', {deepseekTarget: target}, {
                balance_infos: [{currency: currency ?? 'USD', total_balance: value}],
            }, target < 0 ? null : 'https://api.deepseek.com/user/balance');
        }
        const result = fetchBalance('40.00', 100);
        compare(result.error, null);
        compare(result.windows.current.percent, 60);
        compare(result.windows.current.resetsAt, null);
        compare(result.summary, '$40.00 left of $100.00');
        compare(fetchBalance('0', 20).windows.current.percent, 100);
        compare(fetchBalance('25', 20, 'CNY').summary, '¥25.00 balance · ¥20.00 allowance');
        compare(fetchBalance('-1', 20).summary, '-$1.00 balance · $20.00 allowance');
        compare(fetchBalance('25', 20).windows.current.percent, 0);
        compare(fetchBalance('10').windows.current.percent, 50);
        compare(fetchBalance('10', 0).windows.current.percent, 50);
        verify(!!fetchBalance('10', -1).error);
        verify(!!fetchBalance('', 20).error);
        verify(!!fetchBalance('10', 20, 'EUR').error);
    }

    function test_creditDefaults() {
        compare(Providers.CREDIT_DEFAULTS.ollama, 60);
        for (const id of ['deepseek', 'near', 'inference'])
            compare(Providers.CREDIT_DEFAULTS[id], 20);
        compare(Object.keys(Providers.CREDIT_DEFAULTS).length, 4);
    }

    function test_ollamaBalance() {
        function fetchBalance(data, target) {
            return fetchUsageFixture('ollama', {ollamaTarget: target}, data,
                'https://ollama.com/api/balance');
        }
        const data = {
            included: {balance_usd: 35, allowance_usd: 100},
            purchased: {balance_usd: 10},
        };
        const result = fetchBalance(data);
        compare(result.error, null);
        compare(result.summary, '$45.00 left of $60.00');
        compare(Providers.tooltipLine(result), 'Ollama Cloud — $45.00 left of $60.00 · Used 25%');
        compare(result.windows.current.percent, 25);
        compare(result.windows.current.resetsAt, null);
        compare(result.windows.monthly, null);
        compare(fetchBalance(data, 300).windows.current.percent, 85);
        compare(fetchBalance(data, '40').windows.current.percent, 0);
        compare(fetchBalance({included: {balance_usd: 0}, purchased: {balance_usd: 0}})
            .windows.current.percent, 100);
        verify(!!fetchBalance({included: {balance_usd: 12}}).error);
        verify(!!fetchBalance({totals: {usage_usd: 5}}).error);
        const quota = fetchBalance({included: {
            session: {remaining_percent: 75, resets_at: '2026-12-30T17:00:00Z'},
            weekly: {remaining_percent: 0},
        }, purchased: {balance_usd: 5}});
        compare(quota.windows.current.percent, 25);
        compare(quota.windows.current.resetsAt, '2026-12-30T17:00:00Z');
        compare(quota.windows.weekly.percent, 100);
        compare(quota.summary, '$5.00 purchased');
        compare(Providers.tooltipLine(quota), 'Ollama Cloud — $5.00 purchased · 5h 25% · Wk 100%');
    }

    function test_syntheticQuota() {
        let result = null;
        const requests = [];
        Core.wickProvidersCore().byId('synthetic').fetch({
            home: '/test', secrets: {synthetic: 'syn_test_key'}, settings: {},
            request: function(opts) {
                requests.push(opts);
                return Promise.resolve({status: 200, text: JSON.stringify({
                    planWeeklyLimit: {
                        nextRegenAt: '2026-11-22T12:00:00.000Z',
                        percentRemaining: 82.5, nextRegenPercent: 12.5,
                    },
                    search: {hourly: {limit: 250, requests: 10}},
                })});
            },
        }).then(r => { result = r; });
        tryVerify(() => result !== null, 10000);
        compare(result.error, null);
        compare(result.name, 'Synthetic');
        compare(result.source, 'api');
        compare(result.windows.current, null);
        compare(result.windows.weekly.percent, 17.5);
        compare(result.windows.weekly.resetsAt, '2026-11-22T12:00:00.000Z');
        compare(requests.length, 1);
        compare(requests[0].url, 'https://api.synthetic.new/v2/quotas');
        compare(requests[0].headers.Authorization, 'Bearer syn_test_key');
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

    function test_vercelTokenPass() {
        let result = null;
        const requests = [];
        Core.wickProvidersCore().byId('vercel').fetch({
            home: '/test', secrets: {vercel: 'Bearer vck_test_key'}, settings: {},
            request: function(opts) {
                requests.push(opts);
                return Promise.resolve({status: 200, text: JSON.stringify({
                    balance: '95.50', total_used: '4.50',
                    token_pass: {
                        granted: '20', remaining: '15',
                        resets_at: '2026-12-01T00:00:00.000Z',
                        window: {
                            limit: '4.00', used: '1.25',
                            started_at: '2026-11-15T12:00:00.000Z',
                            resets_at: '2026-11-15T17:00:00.000Z',
                        },
                    },
                })});
            },
        }).then(r => { result = r; });
        tryVerify(() => result !== null, 10000);
        compare(result.error, null);
        compare(result.name, 'Vercel Token Pass');
        compare(result.source, 'api');
        compare(result.windows.current.percent, 31.25);
        compare(result.windows.current.resetsAt, '2026-11-15T17:00:00.000Z');
        compare(result.windows.monthly.percent, 25);
        compare(result.windows.monthly.resetsAt, '2026-12-01T00:00:00.000Z');
        compare(requests.length, 1);
        compare(requests[0].url, 'https://ai-gateway.vercel.sh/v1/credits');
        compare(requests[0].headers.Authorization, 'Bearer vck_test_key');
    }

    function test_antigravityCliQuota() {
        let result = null;
        let directCalls = 0;
        Core.wickProvidersCore().byId('antigravity').fetch({
            home: '/test', secrets: {},
            readAntigravityQuota: () => Promise.resolve(JSON.stringify({command: {data: {
                groups: [{name: 'Gemini Models', buckets: [
                    {id: 'gemini-5h', remaining_fraction: 0.75, reset_time: '2026-11-22T12:00:00Z'},
                    {id: 'gemini-weekly', remaining_fraction: 0.9},
                ]}],
            }}})),
            readAntigravityPlan: () => Promise.resolve('Google AI Pro'),
            readFile: () => { directCalls++; return Promise.resolve(''); },
            request: () => { directCalls++; return Promise.reject(new Error('Unexpected request')); },
        }).then(r => { result = r; });
        tryVerify(() => result !== null, 10000);
        compare(result.error, null);
        compare(result.name, 'Antigravity (Gemini)');
        compare(result.plan, 'Google AI Pro');
        compare(result.windows.current.percent, 25);
        compare(result.windows.current.resetsAt, '2026-11-22T12:00:00.000Z');
        compare(result.windows.weekly.percent, 10);
        compare(directCalls, 0);
    }

    function test_antigravityThirdPartyCliQuota() {
        let result = null;
        let reads = 0;
        const cache = {};
        const ctx = {
            home: '/test', secrets: {}, cache: cache,
            readAntigravityQuota: () => {
                reads++;
                return Promise.resolve(JSON.stringify({command: {data: {
                    groups: [
                        {name: 'Gemini Models', buckets: [
                            {id: 'gemini-5h', remaining_fraction: 0.5},
                            {id: 'gemini-weekly', remaining_fraction: 0.5},
                        ]},
                        {name: 'Claude and GPT models', buckets: [
                            {id: '3p-5h', remaining_fraction: 0.25,
                             reset_time: '2026-11-22T15:00:00Z'},
                            {id: '3p-weekly', remaining_fraction: 1,
                             reset_time: '1970-01-01T00:00:00Z'},
                        ]},
                    ],
                }}}));
            },
            readAntigravityPlan: () => Promise.resolve('Google AI Pro'),
            readFile: () => Promise.resolve(''),
        };
        Core.wickProvidersCore().byId('antigravity-3p').fetch(ctx)
            .then(r => { result = r; });
        tryVerify(() => result !== null, 10000);
        compare(result.error, null);
        compare(result.name, 'Antigravity (3P)');
        compare(result.plan, 'Google AI Pro');
        compare(result.windows.current.percent, 75);
        compare(result.windows.current.resetsAt, '2026-11-22T15:00:00.000Z');
        compare(result.windows.weekly.percent, 0);
        verify(result.windows.weekly.resetsAt === null);
        compare(reads, 1);
    }

    function test_antigravitySharesCliRead() {
        let gemini = null;
        let thirdParty = null;
        let reads = 0;
        let plans = 0;
        const cache = {};
        const readAntigravityPlan = () => {
            plans++;
            return Promise.resolve('Google AI Pro');
        };
        const readAntigravityQuota = () => {
            reads++;
            return Promise.resolve(JSON.stringify({command: {data: {
                groups: [
                    {name: 'Gemini Models', buckets: [
                        {id: 'gemini-5h', remaining_fraction: 0.5},
                    ]},
                    {name: 'Claude and GPT models', buckets: [
                        {id: '3p-weekly', remaining_fraction: 0.5},
                    ]},
                ],
            }}}));
        };
        const core = Core.wickProvidersCore();
        Promise.all([
            core.byId('antigravity').fetch(
                {home: '/test', secrets: {}, cache: cache,
                 readAntigravityQuota: readAntigravityQuota,
                 readAntigravityPlan: readAntigravityPlan}),
            core.byId('antigravity-3p').fetch(
                {home: '/test', secrets: {}, cache: cache,
                 readAntigravityQuota: readAntigravityQuota,
                 readAntigravityPlan: readAntigravityPlan}),
        ]).then(results => {
            gemini = results[0];
            thirdParty = results[1];
        });
        tryVerify(() => gemini !== null && thirdParty !== null, 10000);
        compare(gemini.error, null);
        compare(thirdParty.error, null);
        compare(gemini.plan, 'Google AI Pro');
        compare(thirdParty.plan, 'Google AI Pro');
        compare(reads, 1);
        compare(plans, 1);
    }

    function test_antigravityPlanFailureDoesNotFailQuota() {
        let result = null;
        Core.wickProvidersCore().byId('antigravity').fetch({
            home: '/test', secrets: {},
            readAntigravityQuota: () => Promise.resolve(JSON.stringify({command: {data: {
                groups: [{name: 'Gemini Models', buckets: [
                    {id: 'gemini-5h', remaining_fraction: 0.75},
                ]}],
            }}})),
            readAntigravityPlan: () => Promise.reject(new Error('plan probe failed')),
        }).then(r => { result = r; });
        tryVerify(() => result !== null, 10000);
        compare(result.error, null);
        verify(result.plan === null);
        compare(result.windows.current.percent, 25);
    }

    function test_antigravityCliErrors() {
        let authResult = null;
        Core.wickProvidersCore().byId('antigravity').fetch({
            home: '/test', secrets: {},
            readAntigravityQuota: () => Promise.resolve(JSON.stringify({
                status: 'ERROR',
                error: 'authentication failed or timed out',
                finished_reason: 'error',
            })),
        }).then(r => { authResult = r; });
        tryVerify(() => authResult !== null, 10000);
        compare(authResult.error, 'Antigravity authentication required — run `agy` to sign in.');

        let cliErrResult = null;
        Core.wickProvidersCore().byId('antigravity').fetch({
            home: '/test', secrets: {},
            readAntigravityQuota: () => Promise.resolve(JSON.stringify({
                status: 'ERROR',
                error: 'connection refused',
            })),
        }).then(r => { cliErrResult = r; });
        tryVerify(() => cliErrResult !== null, 10000);
        compare(cliErrResult.error, 'Antigravity error: connection refused');

        let shapeResult = null;
        Core.wickProvidersCore().byId('antigravity').fetch({
            home: '/test', secrets: {},
            readAntigravityQuota: () => Promise.resolve(JSON.stringify({status: 'OK'})),
        }).then(r => { shapeResult = r; });
        tryVerify(() => shapeResult !== null, 10000);
        compare(shapeResult.error, 'Unexpected Antigravity report shape (keys: status)');
    }

    function test_claudeRefreshToken() {
        let result = null;
        const requests = [];
        let persisted = null;
        const creds = {claudeAiOauth: {
            accessToken: "expired-access", refreshToken: "refresh+token",
            expiresAt: 1000, subscriptionType: "pro",
            rateLimitTier: "default_claude_ai",
        }};
        Core.wickProvidersCore().byId('claude').fetch({
            home: '/test', secrets: {},
            readFile: function() { return Promise.resolve(JSON.stringify(creds)); },
            persist: function(path, contents) { persisted = JSON.parse(contents); },
            request: function(opts) {
                requests.push(opts);
                if (opts.url.indexOf('/v1/oauth/token') >= 0)
                    return Promise.resolve({status: 200, text: JSON.stringify(
                        {access_token: 'fresh-access', refresh_token: 'rotated-refresh',
                         expires_in: 3600})});
                return Promise.resolve({status: 200, text: JSON.stringify({
                    limits: [
                        {kind: 'session', percent: 22, resets_at: '2026-11-17T17:20:00Z'},
                        {kind: 'weekly_all', percent: 3, resets_at: '2026-11-23T20:00:00Z'},
                    ],
                })});
            },
        }).then(r => { result = r; });
        tryVerify(() => result !== null, 10000);
        compare(result.error, null);
        compare(result.plan, "Pro");
        compare(result.windows.current.percent, 22);
        compare(result.windows.weekly.percent, 3);
        compare(requests.length, 2);
        compare(requests[0].url, 'https://platform.claude.com/v1/oauth/token');
        verify(requests[0].body.includes('"refresh_token":"refresh+token"'));
        compare(requests[1].headers.Authorization, 'Bearer fresh-access');
        compare(requests[1].headers['anthropic-beta'], 'oauth-2025-04-20');
        compare(persisted.claudeAiOauth.accessToken, 'fresh-access');
        compare(persisted.claudeAiOauth.refreshToken, 'rotated-refresh');
        verify(persisted.claudeAiOauth.expiresAt > Date.now());
    }

    function test_emptyUsageStaysVisible() {
        let result = null;
        Core.wickProvidersCore().byId('zai').fetch({
            secrets: {zai: 'test'},
            request: () => Promise.resolve({status: 200, text: '{"limits":[]}'}),
        }).then(r => { result = r; });
        tryVerify(() => result !== null, 10000);
        compare(result.id, 'zai');
        compare(result.error, 'No usage data returned');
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
        compare(fetchResults.length, 17);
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
