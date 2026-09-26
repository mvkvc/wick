import QtQuick
import QtTest
import "../contents/ui/lib/Providers.js" as Providers
import "../contents/ui/lib/Model.js" as Model
import "../contents/ui/lib/provider-cursor.js" as Cursor
import "../contents/ui/lib/provider-xiaomi-mimo.js" as MiMo
import "../contents/ui/lib/provider-opencode-go.js" as OpenCode

TestCase {
    name: "Wick"
    // No auth files (readFile -> "") and no secrets: every provider must
    // reject BEFORE any network call and surface an errorUsage.
    readonly property var ctx: ({
        home: "/nonexistent-wick-home",
        secrets: {},
        settings: {},
        readFile: function(path) { return Promise.resolve(""); },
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
        // Cursor: bare token value gets wrapped into a cookie
        compare(Cursor.normalizeCookie("abc123"), "WorkosCursorSessionToken=abc123");
        compare(Cursor.normalizeCookie("Cookie: WorkosCursorSessionToken=abc123"),
                "WorkosCursorSessionToken=abc123");
        verify((function() { try { Cursor.normalizeCookie(""); return false; } catch (e) { return true; } })());

        // MiMo: cookie whitelist + UTC period-end normalization
        const cookie = MiMo.normalizeCookie(
            "foo=1; api-platform_serviceToken=svc; userId=42; api-platform_slh=slh; api-platform_serviceToken=dup");
        compare(cookie, "api-platform_serviceToken=svc; userId=42; api-platform_slh=slh");
        compare(MiMo.periodEnd("2026-06-27 23:59:59"), "2026-06-27T23:59:59.000Z");
        compare(MiMo.periodEnd("2026-06-27T23:59:59Z"), "2026-06-27T23:59:59.000Z");
        verify(MiMo.periodEnd(null) === null);
        verify(MiMo.usedPercent({used: 5, limit: 10}) === 50);
        verify(MiMo.usedPercent({percent: 0.44}) === 44);

        // OpenCode: old dashboard cookie is rejected with guidance
        verify((function() {
            try { OpenCode.normalizeKey("Fe26.2**junk"); return false; }
            catch (e) { return String(e).includes("sk-"); }
        })());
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
