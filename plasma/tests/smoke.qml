import QtQuick
import QtTest
import "../contents/ui/lib/Providers.js" as Providers
import "../contents/ui/lib/providers-core.js" as Core

TestCase {
    name: "Wick"
    // No auth files (readFile -> ""), no secrets, and the agent answering a
    // clean provider-level error: every provider must surface an errorUsage
    // and no provider may crash. The Providers shim injects the transport
    // (request) itself; the error paths below never reach a network call.
    readonly property var ctx: ({
        home: "/nonexistent-wick-home",
        secrets: {},
        settings: {},
        readFile: function(path) { return Promise.resolve(""); },
        runBrowserImport: function(provider, pasted) {
            return Promise.resolve(
                "error: No browser session for example.com — log in at example.com in your browser.");
        },
        persist: function() {}
    })

    // ---------- synchronous helpers ----------

    function test_resolveOrder() {
        const order = Providers.resolveOrder(["xiaomi-mimo", "bogus-id"]);
        verify(order.includes("xiaomi-mimo"));
        verify(!order.includes("bogus-id"));
        compare(order.length, 9);
        compare(Providers.resolveOrder([]).join(","), Providers.KNOWN_IDS.join(","));
        verify(Providers.KNOWN_IDS.includes("minimax"));
        verify(Providers.KNOWN_IDS.includes("deepseek"));
        // Legacy id: stored 'supergrok' rows resolve as the X subscription.
        compare(Providers.resolveOrder(["supergrok"]).length, 9);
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

        // DeepSeek: documented /user/balance shape — the amounts are decimal
        // STRINGS; the first balance_infos entry wins.
        const ds = T.parseUserBalance({
            is_available: true,
            balance_infos: [{currency: "CNY", total_balance: "110.00",
                             granted_balance: "10.00", topped_up_balance: "100.00"}],
        });
        compare(ds.balance, 110);
        compare(ds.currency, "CNY");
        const dsUsd = T.parseUserBalance({
            balance_infos: [{currency: "USD", total_balance: "7.50"}]});
        compare(dsUsd.balance, 7.5);
        verify((function() {
            try { T.parseUserBalance({is_available: true}); return false; }
            catch (e) { return String(e).includes("shape"); }
        })());
        verify((function() {
            try { T.parseUserBalance({balance_infos: [{currency: "CNY"}]}); return false; }
            catch (e) { return String(e).includes("number"); }
        })());

        // Balance target: the bar shows the drained share of the target
        // (balance at target = 0%, 0 left = 100%, overfunded clamps to 0).
        const meta = {id: "x", name: "X", color: "#fff", source: "api"};
        const bu = T.balanceUsage(meta, 35, "CNY", 50);
        compare(bu.windows.monthly.percent, 30);
        compare(bu.windows.monthly.label, "Balance ¥35.00 · target ¥50.00");
        compare(T.balanceUsage(meta, 0, "CNY", 50).windows.monthly.percent, 100);
        compare(T.balanceUsage(meta, 60, "CNY", 50).windows.monthly.percent, 0);
        // Sub-percent balance stays under the blocked threshold.
        verify(T.balanceUsage(meta, 0.15, "USD", 500).windows.monthly.percent < 100);
        const noTarget = T.balanceUsage(meta, 35, "CNY", null);
        verify(noTarget.windows.monthly.percent === null);
        compare(noTarget.windows.monthly.label, "Balance ¥35.00");
    }

    // ---------- provider-agent output protocol (MiMo) ----------

    function test_agentLines() {
        const core = Core.wickProvidersCore();
        const meta = {id: 'xiaomi-mimo', name: 'Xiaomi MiMo', color: '#ff6900', source: 'unofficial'};
        // JSON usage answer hydrates through Model.
        const ok = core.fromAgentLine(
            '{"id":"xiaomi-mimo","plan":"Pro","current":{"used":25,"limit":100,"percent":25,"resetsAt":"2026-06-27T23:59:59+00:00","label":"Token Plan"}}',
            meta);
        verify(ok.error === null && ok.windows.current !== null);
        compare(ok.windows.current.percent, 25);
        compare(ok.windows.current.label, "Token Plan");
        compare(ok.plan, "Pro");
        // Provider-level error answer → errorUsage, no windows.
        const err = core.fromAgentLine('{"error":"Session expired — log in again."}', meta);
        verify(err.error !== null && err.windows.current === null);
        // Transport failure line (from the main.qml wrapper) → errorUsage.
        const transport = core.fromAgentLine(
            'error: provider agent exited with code 127: python3: command not found', meta);
        verify(String(transport.error).includes('command not found'));
        // Silence (python3 missing) carries the fix in the message.
        const silent = core.fromAgentLine('', meta);
        verify(String(silent.error).includes('python3'));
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
        compare(fetchResults.length, 9);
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
