import QtQuick
import QtTest
import "../contents/ui/lib/Providers.js" as Providers
import "../contents/ui/lib/Model.js" as Model
import "../contents/ui/lib/provider-opencode-go.js" as OpenCode
import "../contents/ui/lib/ProviderAgent.js" as Agent

TestCase {
    name: "Wick"
    // No auth files (readFile -> ""), no secrets, and the agent answering a
    // clean provider-level error: every provider must surface an errorUsage
    // and no provider may crash.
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
        const order = Providers.resolveOrder(["cursor", "bogus-id"]);
        verify(order.includes("cursor"));
        verify(!order.includes("bogus-id"));
        compare(order.length, 8);
        compare(Providers.resolveOrder([]).join(","), Providers.KNOWN_IDS.join(","));
    }

    function test_model() {
        const w = Model.window(1, 2, 50, "2026-01-01T00:00:00Z", "5h");
        compare(w.percent, 50);
        verify(w.used === 1 && w.limit === 2 && w.unit === "tokens");
        const u = Model.usage({id: "x", name: "X", color: "#fff", source: "api", weekly: w});
        console.log("model usage object:", JSON.stringify(u));
        verify(u.windows.current === null, "current should default to null, got " + u.windows.current);
        verify(u.windows.monthly === null && u.error === null);
        verify(u.windows.weekly.percent === 50);
        const e = Model.errorUsage({id: "x", name: "X", color: "#fff", source: "api", message: "boom"});
        compare(e.error, "boom");
        verify(e.windows.current === null);
    }

    function test_parsers() {
        // OpenCode: old dashboard cookie is rejected with guidance
        verify((function() {
            try { OpenCode.normalizeKey("Fe26.2**junk"); return false; }
            catch (e) { return String(e).includes("sk-"); }
        })());
    }

    // ---------- provider-agent output protocol (MiMo/Cursor) ----------

    function test_agentLines() {
        const meta = {id: 'xiaomi-mimo', name: 'Xiaomi MiMo', color: '#ff6900', source: 'unofficial'};
        // JSON usage answer hydrates through Model.
        const ok = Agent.fromAgentLine(
            '{"id":"xiaomi-mimo","plan":"Pro","current":{"used":25,"limit":100,"percent":25,"resetsAt":"2026-06-27T23:59:59+00:00","label":"Token Plan"}}',
            meta);
        verify(ok.error === null && ok.windows.current !== null);
        compare(ok.windows.current.percent, 25);
        compare(ok.windows.current.label, "Token Plan");
        compare(ok.plan, "Pro");
        // Provider-level error answer → errorUsage, no windows.
        const err = Agent.fromAgentLine('{"error":"Session expired — log in again."}', meta);
        verify(err.error !== null && err.windows.current === null);
        // Transport failure line (from the main.qml wrapper) → errorUsage.
        const transport = Agent.fromAgentLine(
            'error: provider agent exited with code 127: python3: command not found', meta);
        verify(String(transport.error).includes('command not found'));
        // Silence (python3 missing) carries the fix in the message.
        const silent = Agent.fromAgentLine('', meta);
        verify(String(silent.error).includes('python3'));
    }

    // ---------- async error-path per provider ----------

    property var fetchResults: null
    property var fetchError: null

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
