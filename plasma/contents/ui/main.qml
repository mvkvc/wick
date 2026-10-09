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

    // ~/.codex, ~/.grok and ~/.config/muse live here.
    readonly property string home: {
        const url = StandardPaths.writableLocation(StandardPaths.HomeLocation).toString();
        return url.startsWith("file://") ? url.substring("file://".length) : url;
    }

    // Shell-out channel (executable data engine) — used for the CLI auth-file
    // reads (XHR file:// is disabled by default in recent Qt), for writing
    // Grok's rotated refresh token back to ~/.grok/auth.json, and for the
    // bundled python reader behind MiMo cookie auto-import. Written content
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

    // Cookie-based providers (MiMo, Cursor) are fully served by the bundled
    // python agent — cookie discovery AND the usage requests (Qt's XHR
    // refuses to send Cookie headers, so the widget could not make these
    // calls itself). resolvedUrl locates the script inside this plasmoid
    // package regardless of install root. The agent is a uv single-file
    // script (PEP 723): run via `uv run` when uv is on PATH so its
    // cryptography/lz4 dependencies are provisioned automatically, plain
    // python3 otherwise. Failures surface verbatim: the wrapper folds the
    // exit code and stderr into the one-line protocol, so a missing uv or a
    // crash is reported, never swallowed as silence (the executable engine
    // only hands back stdout).
    readonly property string cookieAgentScript: {
        const url = Qt.resolvedUrl("lib/browser-providers.py").toString();
        return url.startsWith("file://") ? url.substring("file://".length) : url;
    }

    function runBrowserImport(provider, pasted) {
        let args = " --provider " + shellQuote(provider);
        if (pasted)
            args += " --cookie " + shellQuote(pasted);
        const runner =
            "if command -v uv >/dev/null 2>&1; then " +
            "exec uv run -q --no-project " + shellQuote(root.cookieAgentScript) + args + "; " +
            "else exec python3 " + shellQuote(root.cookieAgentScript) + args + "; fi";
        const inner =
            "out=$(" + runner + " 2>&1); rc=$?; " +
            "if [ $rc -eq 0 ]; then printf '%s\\n' \"$out\"; " +
            "else printf 'error: provider agent exited with code %s: %s\\n' \"$rc\" " +
            "\"$(printf '%s' \"$out\" | tr '\\n' ' ' | head -c 300)\"; fi";
        return runCommand("sh -c " + shellQuote(inner));
    }

    function persistFile(path, contents) {
        runCommand("sh -c 'printf %s " + shellQuote(Qt.btoa(contents)) +
            " | base64 -d > " + shellQuote(path) + ".tmp && mv " + shellQuote(path) + ".tmp " + shellQuote(path) + "'");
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

    function makeCtx() {
        return {
            home: root.home,
            secrets: {},
            readFile: root.readFile,
            runBrowserImport: root.runBrowserImport,
            persist: root.persistFile,
        };
    }

    // The configured entries, in panel order. Each config string is a JSON
    // object {type, token, label, target}; unknown types (e.g. after a
    // provider is dropped in a future version) and malformed rows are skipped.
    function activeEntries() {
        const entries = [];
        for (const s of (Plasmoid.configuration.providerEntries ?? [])) {
            let o = null;
            try { o = JSON.parse(s); } catch (e) {}
            if (o && typeof o.type === "string" && Providers.byId(o.type))
                entries.push({type: o.type, token: String(o.token ?? ""),
                              label: String(o.label ?? ""),
                              target: String(o.target ?? "")});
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
            supergrok: cfg.tokenSupergrok,
            cursor: cfg.tokenCursor,
            zai: cfg.tokenZai,
            ollama: cfg.tokenOllama,
            'opencode-go': cfg.tokenOpencodeGo,
            'meta-muse': cfg.tokenMetaMuse,
            'xiaomi-mimo': cfg.tokenXiaomiMimo,
        };
        const enabled = new Set(cfg.enabledProviders ?? []);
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
            // Per-entry settings: the optional balance target rides along;
            // providers without a target ignore it.
            return p.fetch(Object.assign({}, ctx, {secrets: secrets,
                settings: {target: entry.target}}));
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
                return u.id + " " + pct;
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
