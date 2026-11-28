// Wick for Plasma 6 — lifecycle: periodic refresh of the configured provider
// entries (the list starts empty and is built in the settings dialog),
// config wiring, and the panel bars + popup detail.
import QtQuick
import QtCore
import org.kde.plasma.plasmoid
import org.kde.plasma.plasma5support as Plasma5Support

import "lib/Providers.js" as Providers

PlasmoidItem {
    id: root

    // Panel-hover tooltip (properties of PlasmoidItem itself — assigning
    // Plasmoid.toolTip* on the attached object does not reach the tooltip).
    toolTipMainText: "Wick"
    toolTipSubText: root.tooltipText

    compactRepresentation: Component {
        CompactBars { barsModel: root.barsModel }
    }
    fullRepresentation: Component {
        FullPanel {
            usages: root.fullModel
            updatedText: root.lastUpdated
                ? "Updated " + root.lastUpdated.toLocaleTimeString()
                : "Not updated yet"
            onRefreshRequested: root.refresh()
            onConfigureRequested: {
                // internalAction is the C++ invokable; Plasmoid.action is not
                // callable at runtime and throws a TypeError.
                const a = (typeof Plasmoid.internalAction === "function")
                    ? Plasmoid.internalAction("configure") : null;
                if (a)
                    a.trigger();
            }
        }
    }

    property var barsModel: []     // [{id, percent, blocked}] — compact bars
    property var fullModel: []     // [Usage] — popup rows, active order
    property var usages: []        // latest fetch results
    property var lastUpdated: null

    // ~/.codex, ~/.grok, ~/.config/muse and ~/.gemini live here.
    readonly property string home: {
        const url = StandardPaths.writableLocation(StandardPaths.HomeLocation).toString();
        return url.startsWith("file://") ? url.substring("file://".length) : url;
    }

    // Shell-out channel (executable data engine) — used for the CLI auth-file
    // reads (XHR file:// is disabled by default in recent Qt) and for writing
    // Grok's rotated refresh token back to ~/.grok/auth.json. Written content
    // travels base64-encoded so JSON can never break the shell quoting.
    //
    // Plasma 6 removed PlasmaCore.DataSource; its supported home is
    // Plasma5Support.DataSource (same API), shipped in the plasma5support
    // package together with the executable engine itself.
    Plasma5Support.DataSource {
        id: execDs
        engine: "executable"
        // Explicit parameters: relying on implicit injection would shadow the
        // DataSource's own `data` property with the same-named signal param.
        onNewData: (sourceName, data) => {
            const pending = root.pendingJobs[sourceName];
            delete root.pendingJobs[sourceName];
            disconnectSource(sourceName);
            if (pending)
                pending.resolve(String(data["stdout"] ?? ""));
        }
    }

    property var pendingJobs: ({})
    property int jobSeq: 0
    property var agyPlan: null
    property double agyPlanAt: 0
    property var agyPlanPending: null
    property int agyPlanSeq: 0

    // Tag each job so two identical commands never collide on one source.
    function runCommand(command) {
        return new Promise((resolve, reject) => {
            const tagged = command + " #wick" + (++jobSeq);
            pendingJobs[tagged] = {resolve: resolve, reject: reject};
            execDs.connectSource(tagged);
        });
    }

    function shellQuote(s) {
        return "'" + s.replace(/'/g, "'\\''") + "'";
    }

    function readFile(path) {
        // 2>/dev/null so a missing file resolves to "" instead of error noise.
        return runCommand("sh -c 'cat " + shellQuote(path) + " 2>/dev/null'");
    }

    function persistFile(path, contents) {
        // Credentials contain live tokens: umask 077 keeps the rewritten file
        // owner-only (the shell default would leave it world-readable).
        runCommand("sh -c 'umask 077; printf %s " + shellQuote(Qt.btoa(contents)) +
            " | base64 -d > " + shellQuote(path) + ".tmp && chmod 600 " + shellQuote(path) + ".tmp && mv " +
            shellQuote(path) + ".tmp " + shellQuote(path) + "'");
    }

    Timer {
        id: refreshTimer
        interval: Plasmoid.configuration.refreshInterval * 1000
        running: true
        repeat: true
        triggeredOnStart: true
        onTriggered: root.refresh()
    }

    Connections {
        target: Plasmoid.configuration
        function onValueChanged(key, value) {
            if (key === "refreshInterval") {
                refreshTimer.restart();
                return;
            }
            if (key === "providerEntries") {
                root.render();
                root.refresh();
            }
        }
    }

    // /usage has no plan label; the CLI's verbose loadCodeAssist log does.
    // Probe it hourly (and retry failures after 5 minutes), not every refresh.
    function antigravityPlanFromLog(log) {
        const text = String(log ?? "");
        const paid = /"paidTier"\s*:\s*\{[\s\S]*?"name"\s*:\s*"([^"]+)"/.exec(text);
        if (paid)
            return paid[1];
        const tier = /"currentTier"\s*:\s*\{[\s\S]*?"id"\s*:\s*"([^"]+)"/.exec(text);
        const name = /"currentTier"\s*:\s*\{[\s\S]*?"name"\s*:\s*"([^"]+)"/.exec(text);
        if (tier && tier[1] === "free-tier")
            return "Free";
        return name ? name[1] : null;
    }

    function readAntigravityPlan() {
        const age = Date.now() - root.agyPlanAt;
        if (root.agyPlanAt && age < (root.agyPlan ? 3600000 : 1800000))
            return Promise.resolve(root.agyPlan);
        if (root.agyPlanPending)
            return root.agyPlanPending;

        const logPath = "/tmp/wick-agy-plan-" + Date.now() + "-" + (++root.agyPlanSeq) + ".log";
        root.agyPlanPending = root.runCommand(
            "sh -c 'cd \"$HOME\" && exec timeout 20s agy -v=2 -p /credits --output-format json --log-file " +
            root.shellQuote(logPath) + " --print-timeout 15s 2>/dev/null'")
            .then(() => root.readFile(logPath))
            .then(logText => {
                const plan = root.antigravityPlanFromLog(logText);
                root.runCommand("rm -f " + root.shellQuote(logPath));
                root.agyPlan = plan;
                root.agyPlanAt = Date.now();
                root.agyPlanPending = null;
                return plan;
            })
            .catch(() => {
                root.agyPlan = null;
                root.agyPlanAt = Date.now();
                root.agyPlanPending = null;
                return null;
            });
        return root.agyPlanPending;
    }

    function makeCtx() {
        return {
            home: root.home,
            secrets: {},
            readFile: root.readFile,
            readAntigravityQuota: () => root.runCommand(
                "sh -c 'cd \"$HOME\" && exec timeout 20s agy -p /usage --output-format json --log-file /dev/null --print-timeout 15s 2>/dev/null'"),
            readAntigravityPlan: root.readAntigravityPlan,
            cache: {},
            persist: root.persistFile,
        };
    }

    // The configured entries, in panel order. Each config string is a JSON
    // object {type, token, label}; unknown types (e.g. after a provider is
    // dropped) and malformed rows are skipped.
    function activeEntries() {
        const entries = [];
        for (const s of (Plasmoid.configuration.providerEntries ?? [])) {
            let o = null;
            try { o = JSON.parse(s); } catch (e) {}
            if (o && typeof o.type === "string" && Providers.byId(o.type))
                entries.push({type: o.type, token: String(o.token ?? ""),
                              label: String(o.label ?? "")});
        }
        return entries;
    }

    // One-time upgrade from the preset model (providerOrder/enabledProviders
    // + per-provider token keys): every previously enabled provider becomes
    // an entry carrying its old credential.
    function migrateLegacyConfig() {
        const cfg = Plasmoid.configuration;
        if ((cfg.providerEntries ?? []).length)
            return;
        const legacyTokens = {
            'openai-codex': cfg.tokenOpenaiCodex,
            claude: '',  // the pre-entries model never had a Claude credential key
            x: cfg.tokenSupergrok,
            zai: cfg.tokenZai,
            ollama: cfg.tokenOllama,
            'opencode-go': cfg.tokenOpencodeGo,
            'meta-muse': cfg.tokenMetaMuse,
        };
        const enabled = new Set((cfg.enabledProviders ?? []).map(Providers.normalizeId));
        const entries = Providers.resolveOrder(cfg.providerOrder ?? [])
            .filter(id => enabled.has(id))
            .map(id => JSON.stringify({type: id, token: legacyTokens[id] ?? "", label: ""}));
        cfg.providerEntries = entries;
    }

    function refresh() {
        const entries = root.activeEntries();
        // Nothing configured: show empty state, no network work.
        if (entries.length === 0) {
            root.usages = [];
            render();
            return;
        }
        const ctx = makeCtx();
        Promise.all(entries.map(entry => {
            const p = Providers.byId(entry.type);
            if (!p)
                return Promise.resolve(null);
            // Per-entry credential: the same provider type may appear in
            // several rows (two subscriptions), each with its own token.
            const secrets = Object.assign({}, ctx.secrets);
            if (entry.token)
                secrets[entry.type] = entry.token;
            return p.fetch(Object.assign({}, ctx, {secrets: secrets}));
        })).then(results => {
            root.usages = results;
            root.lastUpdated = new Date();
            // One concise line per refresh — the journal is the only debug
            // surface a plasmoid has (journalctl --user -u plasma-plasmashell).
            console.info("wick:", results.map(u => {
                if (!u)
                    return "?";
                if (u.error)
                    return u.id + " ERROR: " + String(u.error).slice(0, 90);
                const pct = [u.windows.current, u.windows.weekly, u.windows.monthly]
                    .map(w => w && w.percent != null ? Math.round(w.percent) + "%" : "—")
                    .join("/");
                return u.id + (u.plan ? " [" + u.plan + "]" : "") + " " + pct;
            }).join(" | "));
            render();
        }).catch(e => console.warn("wick: refresh failed:", e));
    }

    // usage objects are aligned with activeEntries() by index; the id check
    // keeps a stale result from the previous config from being shown for the
    // wrong row while a refresh is in flight.
    function alignUsages(entries) {
        return entries.map((entry, i) => {
            const u = root.usages[i];
            if (!u || u.id !== entry.type)
                return null;
            u.entryLabel = entry.label;
            return u;
        }).filter(u => u !== null);
    }

    function render() {
        const entries = root.activeEntries();
        const aligned = alignUsages(entries);

        // Bars: only entries that actually returned usage windows. The bar
        // shows the 5h window (falling back to weekly/monthly), but if ANY
        // window is capped, show full grey — you're blocked regardless.
        root.barsModel = aligned.filter(u => !u.error &&
            (u.windows.current || u.windows.weekly || u.windows.monthly)
        ).map(u => {
            const w = u.windows;
            const blocked = hasExhaustedWindow(w);
            const percent = blocked ? 100
                : (w.current?.percent ?? w.weekly?.percent ?? w.monthly?.percent ?? null);
            return {id: u.id, percent: percent, blocked: blocked};
        });

        root.fullModel = aligned;
    }

    function hasExhaustedWindow(windows) {
        return ['current', 'weekly', 'monthly'].some(key => {
            const percent = Number(windows[key]?.percent);
            return Number.isFinite(percent) && percent >= 100;
        });
    }

    // Panel-hover tooltip: one compact line per entry (slot-based window
    // shorts; the popup has the full labels) plus a short error note, so the
    // whole list stays inside the tooltip's height cap — long error text used
    // to push the trailing providers out of view. The entry label (set in
    // settings) comes first after the name, so duplicate provider rows
    // (two subscriptions) stay tellable apart.
    readonly property string tooltipText: {
        const shorts = {current: "5h", weekly: "Wk", monthly: "Mo"};
        const lines = [];
        for (const u of root.fullModel) {
            const head = u.name
                + (u.entryLabel ? " (" + u.entryLabel + ")" : "")
                + (u.plan ? " · " + u.plan : "");
            if (u.error) {
                let msg = String(u.error);
                const dash = msg.indexOf(" — ");
                if (dash > 0)
                    msg = msg.slice(0, dash);
                else if (msg.length > 60)
                    msg = msg.slice(0, 57) + "…";
                lines.push(head + " — ⚠ " + msg);
                continue;
            }
            const parts = [];
            for (const key of ['current', 'weekly', 'monthly']) {
                const w = u.windows[key];
                if (!w)
                    continue;
                parts.push(shorts[key] + " " + (w.percent != null ? Math.round(w.percent) + "%" : "—"));
            }
            if (parts.length)
                lines.push(head + " — " + parts.join(" · "));
        }
        if (lines.length === 0)
            return "Not configured — click to open Wick settings and add a provider.";
        if (root.lastUpdated)
            lines.push("Updated " + root.lastUpdated.toLocaleTimeString());
        return lines.join("\n");
    }

    Component.onCompleted: {
        migrateLegacyConfig();
        render();
    }
}
