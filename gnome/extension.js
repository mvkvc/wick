// Wick — lifecycle: builds the indicator, runs periodic refreshes, and wires
// settings changes (provider order / enabled set) to re-renders.
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {Indicator} from './src/indicator.js';
import {resolveOrder, byId, normalizeId} from './src/providers/base.js';
import {request} from './src/http.js';
import * as secrets from './src/secrets.js';

function readCliOutput(args) {
    return new Promise((resolve, reject) => {
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
        });
        launcher.set_cwd(GLib.get_home_dir());
        const process = launcher.spawnv(['timeout', '20s', ...args]);
        process.communicate_utf8_async(null, null, (child, result) => {
            try {
                const [, stdout] = child.communicate_utf8_finish(result);
                resolve(stdout || '');
            } catch (e) {
                reject(e);
            }
        });
    });
}

// The plan name (Google AI Pro / Ultra / Free) is only present in the CLI's
// verbose loadCodeAssist log, not in /usage's JSON. Probe it rarely: a plan
// change does not need a separate probe on every refresh.
const AGY_PLAN_TTL_MS = 60 * 60 * 1000;
const AGY_PLAN_RETRY_MS = 30 * 60 * 1000;
let _agyPlan = null;
let _agyPlanAt = 0;
let _agyPlanPending = null;
let _agyPlanSeq = 0;

function antigravityPlanFromLog(log) {
    const text = String(log ?? '');
    const paid = /"paidTier"\s*:\s*\{[\s\S]*?"name"\s*:\s*"([^"]+)"/.exec(text);
    if (paid)
        return paid[1];
    const tier = /"currentTier"\s*:\s*\{[\s\S]*?"id"\s*:\s*"([^"]+)"/.exec(text);
    const name = /"currentTier"\s*:\s*\{[\s\S]*?"name"\s*:\s*"([^"]+)"/.exec(text);
    if (tier && tier[1] === 'free-tier')
        return 'Free';
    return name ? name[1] : null;
}

function readAntigravityPlan() {
    const age = Date.now() - _agyPlanAt;
    if (_agyPlanAt && age < (_agyPlan ? AGY_PLAN_TTL_MS : AGY_PLAN_RETRY_MS))
        return Promise.resolve(_agyPlan);
    if (_agyPlanPending)
        return _agyPlanPending;

    const logPath = `${GLib.get_tmp_dir()}/wick-agy-plan-${Date.now()}-${++_agyPlanSeq}.log`;
    _agyPlanPending = new Promise(resolve => {
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
        });
        launcher.set_cwd(GLib.get_home_dir());
        const process = launcher.spawnv(['timeout', '20s', 'agy', '-v=2', '-p', '/credits',
            '--output-format', 'json', '--log-file', logPath, '--print-timeout', '15s']);
        process.communicate_utf8_async(null, null, (child, result) => {
            let plan = null;
            try {
                child.communicate_utf8_finish(result);
                plan = antigravityPlanFromLog(readFileSync(logPath));
            } catch (e) {
                plan = null;
            }
            try {
                Gio.File.new_for_path(logPath).delete(null);
            } catch (e) {}
            resolve(plan);
        });
    }).then(plan => {
        _agyPlan = plan;
        _agyPlanAt = Date.now();
        _agyPlanPending = null;
        return plan;
    });
    return _agyPlanPending;
}

// Sync read for the shared core's ctx.readFile (CLI auth files: tiny, and
// the old provider modules read them synchronously too). Missing file → ''.
function readFileSync(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? new TextDecoder().decode(bytes) : '';
    } catch {
        return '';
    }
}

// Atomic write for the shared core's ctx.persist (Grok's rotated refresh token,
// Claude's rotated OAuth credentials). The files hold live tokens, so keep them
// owner-only instead of inheriting the process umask. Fire-and-forget: a write
// failure is logged, the fetch still succeeds.
function persistFile(path, contents) {
    try {
        GLib.file_set_contents(path, contents);
        GLib.chmod(path, 0o600);
    } catch (e) {
        console.warn(`wick: failed to persist ${path}: ${e}`);
    }
    return Promise.resolve();
}

export default class WickExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._order = resolveOrder(this._settings.get_strv('provider-order'));
        this._enabled = new Set(this._settings.get_strv('enabled-providers').map(normalizeId));
        this._usages = new Map();   // id -> Usage
        this._lastUpdated = null;
        this._refreshing = false;
        this._refreshPending = false;
        this._signalIds = [];

        this._indicator = new Indicator();
        // Unconfigured click -> open Preferences so users can set up logins.
        this._indicator.setOnConfigure(() => this.openPreferences());
        Main.panel.addToStatusArea(this.uuid, this._indicator);
        this._render();

        this._signalIds.push(
            // Order change: re-render immediately from cached data (no network,
            // no delay) so dragging in prefs updates the panel instantly.
            this._settings.connect('changed::provider-order', () => {
                this._order = resolveOrder(this._settings.get_strv('provider-order'));
                this._render();
            }),
            // Enable/disable change: re-render immediately, then fetch fresh
            // data in the background so a newly-enabled provider gets its bar.
            this._settings.connect('changed::enabled-providers', () => {
                this._enabled = new Set(this._settings.get_strv('enabled-providers').map(normalizeId));
                this._render();
                this._refresh();
            }),
            this._settings.connect('changed::refresh-interval-seconds', () => this._armTimeout()),
            ...['ollama-target', 'deepseek-target', 'near-target', 'near-org', 'inference-target'].map(key =>
                this._settings.connect('changed::' + key, () => this._refresh())),
            // Credential saved/cleared in prefs: refresh immediately.
            this._settings.connect('changed::credentials-version', () => this._refresh()),
        );

        this._armTimeout();
        this._refresh();
    }

    disable() {
        this._clearTimeout();
        if (this._settings) {
            for (const id of this._signalIds)
                this._settings.disconnect(id);
            this._signalIds = [];
        }
        this._settings = null;
        this._indicator?.destroy();
        this._indicator = null;
        this._usages = null;
    }

    _armTimeout() {
        this._clearTimeout();
        const secs = this._settings.get_int('refresh-interval-seconds');
        this._timeoutId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, secs, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _clearTimeout() {
        if (this._timeoutId) {
            GLib.Source.remove(this._timeoutId);
            this._timeoutId = null;
        }
    }

    // Build the provider fetch context for the shared provider core:
    // credentials, settings and every frontend capability it needs (HTTP
    // transport and file IO).
    _ctx() {
        return {
            home: GLib.get_home_dir(),
            secrets: {
                'openai-codex': secrets.lookup('openai-codex'),
                claude: secrets.lookup('claude'),
                zai: secrets.lookup('zai'),
                ollama: secrets.lookup('ollama'),
                near: secrets.lookup('near'),
                'inference-pass': secrets.lookup('inference-pass'),
                deepseek: secrets.lookup('deepseek'),
                'opencode-go': secrets.lookup('opencode-go'),
                x: secrets.lookup('x') ?? secrets.lookup('supergrok'),
                'meta-muse': secrets.lookup('meta-muse'),
                minimax: secrets.lookup('minimax'),
                devin: secrets.lookup('devin'),
                vercel: secrets.lookup('vercel'),
                synthetic: secrets.lookup('synthetic'),
            },
            settings: {
                ollamaTarget: this._settings.get_double('ollama-target'),
                nearTarget: this._settings.get_double('near-target'),
                nearOrg: this._settings.get_string('near-org'),
                inferenceTarget: this._settings.get_double('inference-target'),
                deepseekTarget: this._settings.get_double('deepseek-target'),
                zaiHost: this._settings.get_string('zai-host'),
            },
            request,
            readFile: path => Promise.resolve(readFileSync(path)),
            readInferenceBalance: () => readCliOutput(['inf', '--json', 'team', 'credit-balance']),
            readAntigravityQuota: () => readCliOutput(['agy', '-p', '/usage',
                '--output-format', 'json', '--log-file', '/dev/null', '--print-timeout', '15s']),
            readAntigravityPlan,
            cache: {},
            persist: persistFile,
        };
    }

    _activeOrder() {
        return this._order.filter(id => this._enabled.has(id));
    }

    _refresh() {
        const indicator = this._indicator;
        if (!indicator)
            return;
        if (this._refreshing) {
            this._refreshPending = true;
            return;
        }
        this._refreshing = true;
        const ctx = this._ctx();
        const ids = this._activeOrder();
        // No providers enabled: show empty state, no network work.
        if (ids.length === 0) {
            this._refreshing = false;
            this._render();
            return;
        }

        Promise.all(ids.map(id => {
            const p = byId(id);
            if (!p)
                return null;
            return p.fetch(ctx);
        })).then(results => {
            // Extension may have been disabled while requests were in flight.
            if (indicator !== this._indicator || this._refreshPending)
                return;
            this._usages = new Map();
            ids.forEach((id, i) => {
                if (results[i])
                    this._usages.set(id, results[i]);
            });
            this._lastUpdated = Date.now();
        }).catch(e => {
            console.error(`wick: refresh failed: ${e}`);
        }).finally(() => {
            if (indicator !== this._indicator)
                return;
            this._refreshing = false;
            if (this._refreshPending) {
                this._refreshPending = false;
                this._refresh();
            } else {
                this._render();
            }
        });
    }

    _render() {
        if (!this._indicator || !this._usages)
            return;
        const order = this._activeOrder();
        this._indicator.render(order, this._usages);
        this._indicator.renderMenu(order, this._usages, {
            lastUpdated: this._lastUpdated,
            onRefresh: () => this._refresh(),
            onPreferences: () => this.openPreferences(),
        });
    }
}
