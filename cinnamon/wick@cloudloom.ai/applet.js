// Wick for Cinnamon 6+ — panel bars plus a click popup, over the shared
// provider core. Settings are the native xlet dialog (settings-schema.json):
// the provider list starts empty. Soup 3 is already pinned by Cinnamon;
// http.js is this frontend's copy of that session.
const Applet = imports.ui.applet;
const Extension = imports.ui.extension;
const PopupMenu = imports.ui.popupMenu;
const Settings = imports.ui.settings;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const St = imports.gi.St;

const BAR_WIDTH = 8;
const BAR_HEIGHT = 18;
const WINDOW_KEYS = ['current', 'weekly', 'monthly'];
const WINDOW_FALLBACK = {current: '5h', weekly: 'Weekly', monthly: 'Monthly'};
const WINDOW_SHORT = {current: '5h', weekly: 'Wk', monthly: 'Mo'};

function readAntigravityQuota() {
    return new Promise((resolve, reject) => {
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE,
        });
        launcher.set_cwd(GLib.get_home_dir());
        const process = launcher.spawnv(['timeout', '20s', 'agy', '-p', '/usage',
            '--output-format', 'json', '--log-file', '/dev/null', '--print-timeout', '15s']);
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

// /usage has no plan label; the CLI's verbose loadCodeAssist log does. The
// plan rarely changes, so probe it hourly and retry failures after 5 minutes.
const AGY_PLAN_TTL_MS = 60 * 60 * 1000;
const AGY_PLAN_RETRY_MS = 30 * 60 * 1000;
let agyPlan = null;
let agyPlanAt = 0;
let agyPlanPending = null;
let agyPlanSeq = 0;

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
    const age = Date.now() - agyPlanAt;
    if (agyPlanAt && age < (agyPlan ? AGY_PLAN_TTL_MS : AGY_PLAN_RETRY_MS))
        return Promise.resolve(agyPlan);
    if (agyPlanPending)
        return agyPlanPending;

    const logPath = `${GLib.get_tmp_dir()}/wick-agy-plan-${Date.now()}-${++agyPlanSeq}.log`;
    agyPlanPending = new Promise(resolve => {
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
        agyPlan = plan;
        agyPlanAt = Date.now();
        agyPlanPending = null;
        return plan;
    });
    return agyPlanPending;
}

function decodeBytes(bytes) {
    if (!bytes)
        return '';
    if (typeof TextDecoder !== 'undefined')
        return new TextDecoder().decode(bytes);
    return imports.byteArray.toString(bytes);
}

function readFileSync(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        return ok ? decodeBytes(bytes) : '';
    } catch (e) {
        return '';
    }
}

// Replace rotated CLI credentials atomically with owner-only permissions.
function persistFile(path, contents) {
    try {
        GLib.file_set_contents_full(path, contents, GLib.FileSetContentsFlags.CONSISTENT, 0o600);
    } catch (e) {
        global.log('wick: failed to persist ' + path + ': ' + e);
    }
    return Promise.resolve();
}

function hasExhaustedWindow(windows) {
    return WINDOW_KEYS.some(key => {
        const percent = Number(windows[key] && windows[key].percent);
        return Number.isFinite(percent) && percent >= 100;
    });
}

function makeBar(percent, blocked) {
    const track = new St.BoxLayout({style_class: 'wick-track', vertical: true});
    track.set_width(BAR_WIDTH);
    track.set_height(BAR_HEIGHT);
    if (blocked)
        track.add_style_class_name('wick-blocked');
    const p = percent == null ? 0 : Math.max(0, Math.min(100, percent));
    const fillHeight = Math.round(BAR_HEIGHT * p / 100);
    const spacer = new St.Widget();
    spacer.set_width(BAR_WIDTH);
    spacer.set_height(Math.max(0, BAR_HEIGHT - fillHeight));
    const fill = new St.Widget({style_class: 'wick-fill'});
    fill.set_width(BAR_WIDTH);
    fill.set_height(fillHeight);
    fill.opacity = percent == null ? 0 : 255;
    const color = blocked ? '#888888' : (p >= 70 ? '#f5c211' : '#26a269');
    fill.set_style('background-color: ' + color + ';');
    track.add_child(spacer);
    track.add_child(fill);
    return track;
}

var WickApplet = class WickApplet extends Applet.Applet {
    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);
        this.setAllowedLayout(Applet.AllowedLayout.BOTH);

        this._metadata = metadata;
        this._gen = 0;
        this._usages = [];
        this._lastUpdated = null;
        this._hasBars = false;
        this._timerId = 0;
        this.refreshInterval = 300;
        this.zaiHost = 'https://api.z.ai';
        this.providerEntries = [];

        const Me = Extension.getCurrentExtension();
        const factory = Me.imports.providersCore.wickProvidersCore;
        if (typeof factory !== 'function')
            throw new Error('providersCore.js is missing wickProvidersCore — run `just cinnamon core`');
        this._core = factory();
        this._request = Me.imports.http.request;

        this._panelBox = new St.BoxLayout({style_class: 'wick-panel-box'});
        this.actor.add_child(this._panelBox);

        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menu.box.add_style_class_name('wick-menu');
        this._menuManager.addMenu(this.menu);

        this.settings = new Settings.AppletSettings(this, metadata.uuid, instanceId);
        this.settings.bind('refresh-interval-seconds', 'refreshInterval', () => this._armTimer());
        this.settings.bind('zai-host', 'zaiHost', () => this._refresh());
        this.settings.bind('provider-entries', 'providerEntries', () => this._refresh());

        this._armTimer();
        this._refresh();
    }

    on_applet_clicked() {
        if (!this._hasBars)
            this.configureApplet();
        else
            this.menu.toggle();
    }

    on_applet_removed_from_panel() {
        this._clearTimer();
        this._gen++;
        if (this.settings)
            this.settings.finalize();
    }

    _armTimer() {
        this._clearTimer();
        const secs = Number(this.refreshInterval) || 300;
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, secs, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _clearTimer() {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
    }

    _activeEntries() {
        const raw = this.providerEntries || [];
        const entries = [];
        for (let i = 0; i < raw.length; i++) {
            const row = raw[i];
            if (!row || typeof row.type !== 'string' || !this._core.byId(row.type))
                continue;
            entries.push({
                type: row.type,
                token: String(row.token == null ? '' : row.token),
                label: String(row.label == null ? '' : row.label),
            });
        }
        return entries;
    }

    _refresh() {
        const entries = this._activeEntries();
        const gen = ++this._gen;
        if (entries.length === 0) {
            this._usages = [];
            this._render(entries);
            return;
        }
        const home = GLib.get_home_dir();
        const ctx = {
            home: home,
            settings: {zaiHost: this.zaiHost},
            request: this._request,
            readFile: path => Promise.resolve(readFileSync(path)),
            readAntigravityQuota,
            readAntigravityPlan,
            cache: {},
            persist: persistFile,
        };
        Promise.all(entries.map(entry => {
            const provider = this._core.byId(entry.type);
            if (!provider)
                return Promise.resolve(null);
            const secrets = {};
            if (entry.token)
                secrets[entry.type] = entry.token;
            return provider.fetch(Object.assign({}, ctx, {secrets: secrets}));
        })).then(results => {
            if (gen !== this._gen)
                return;
            this._usages = results;
            this._lastUpdated = new Date();
            global.log('wick: ' + results.map(u => {
                if (!u)
                    return '?';
                if (u.error)
                    return u.id + ' ERROR: ' + String(u.error).slice(0, 90);
                const pct = WINDOW_KEYS.map(key => {
                    const w = u.windows[key];
                    return w && w.percent != null ? Math.round(w.percent) + '%' : '—';
                }).join('/');
                return u.id + ' ' + pct;
            }).join(' | '));
            this._render(entries);
        }).catch(e => global.logError('wick: refresh failed: ' + e));
    }

    _aligned(entries) {
        const aligned = [];
        for (let i = 0; i < entries.length; i++) {
            const usage = this._usages[i];
            if (!usage || usage.id !== entries[i].type)
                continue;
            usage.entryLabel = entries[i].label;
            aligned.push(usage);
        }
        return aligned;
    }

    _render(entries) {
        const aligned = this._aligned(entries);
        this._renderBars(aligned);
        this._renderMenu(aligned);
        this.set_applet_tooltip(this._tooltip(aligned));
    }

    _renderBars(aligned) {
        this._panelBox.get_children().forEach(child => child.destroy());
        const shown = aligned.filter(u => !u.error &&
            (u.windows.current || u.windows.weekly || u.windows.monthly));
        this._hasBars = shown.length > 0;
        if (!this._hasBars) {
            this._panelBox.add_child(new St.Icon({
                icon_name: 'preferences-system-symbolic',
                icon_type: St.IconType.SYMBOLIC,
                icon_size: 16,
                style_class: 'wick-empty',
            }));
            return;
        }
        for (let i = 0; i < shown.length; i++) {
            const wins = shown[i].windows;
            const blocked = hasExhaustedWindow(wins);
            const primary = (wins.current && wins.current.percent != null) ? wins.current.percent
                : (wins.weekly && wins.weekly.percent != null) ? wins.weekly.percent
                : (wins.monthly && wins.monthly.percent != null) ? wins.monthly.percent
                : null;
            this._panelBox.add_child(makeBar(blocked ? 100 : primary, blocked));
        }
    }

    _renderMenu(aligned) {
        this.menu.removeAll();
        if (aligned.length === 0) {
            this._addItem('No providers configured.', {dim: true});
            this._addItem('Open Wick settings to add one.', {dim: true});
        }
        for (let i = 0; i < aligned.length; i++)
            this._addProviderSection(aligned[i]);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const configure = new PopupMenu.PopupMenuItem('Configure…');
        configure.connect('activate', () => this.configureApplet());
        this.menu.addMenuItem(configure);
        const refresh = new PopupMenu.PopupMenuItem('Refresh now');
        refresh.connect('activate', () => this._refresh());
        this.menu.addMenuItem(refresh);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const time = this._lastUpdated
            ? 'Updated ' + this._lastUpdated.toLocaleTimeString()
            : 'Not updated yet';
        this._addItem(time, {dim: true});
    }

    _addProviderSection(usage) {
        let title = usage.name;
        if (usage.entryLabel)
            title += ' (' + usage.entryLabel + ')';
        if (usage.plan)
            title += ' · ' + usage.plan;
        title += '  (' + usage.source + ')';
        this._addItem(title, {heading: true});
        if (usage.error) {
            this._addItem('⚠ ' + usage.error, {dim: true, wrap: true});
            return;
        }
        for (let i = 0; i < WINDOW_KEYS.length; i++) {
            const key = WINDOW_KEYS[i];
            const w = usage.windows[key];
            if (!w)
                continue;
            const name = w.label || WINDOW_FALLBACK[key];
            const pct = w.percent != null ? Math.round(w.percent) + '%' : '—';
            let text = name + ': ' + pct;
            if (w.resetsAt) {
                const d = new Date(w.resetsAt);
                if (!isNaN(d.getTime()))
                    text += '  ·  resets ' + d.toLocaleString();
            }
            this._addItem(text);
        }
    }

    _addItem(text, opts) {
        const heading = opts && opts.heading;
        const dim = opts && opts.dim;
        const item = new PopupMenu.PopupMenuItem(text, {reactive: !(heading || dim)});
        if (heading)
            item.label.add_style_class_name('wick-heading');
        if (dim)
            item.label.add_style_class_name('wick-dim');
        if (opts && opts.wrap && item.label.clutter_text)
            item.label.clutter_text.set_line_wrap(true);
        this.menu.addMenuItem(item);
        return item;
    }

    _tooltip(aligned) {
        if (aligned.length === 0)
            return 'Not configured — click to open Wick settings and add a provider.';
        const lines = [];
        for (let i = 0; i < aligned.length; i++) {
            const u = aligned[i];
            let head = u.name;
            if (u.entryLabel)
                head += ' (' + u.entryLabel + ')';
            if (u.plan)
                head += ' · ' + u.plan;
            if (u.error) {
                let msg = String(u.error);
                const dash = msg.indexOf(' — ');
                if (dash > 0)
                    msg = msg.slice(0, dash);
                else if (msg.length > 60)
                    msg = msg.slice(0, 57) + '…';
                lines.push(head + ' — ⚠ ' + msg);
                continue;
            }
            const parts = [];
            for (let k = 0; k < WINDOW_KEYS.length; k++) {
                const key = WINDOW_KEYS[k];
                const w = u.windows[key];
                if (!w)
                    continue;
                parts.push(WINDOW_SHORT[key] + ' ' + (w.percent != null ? Math.round(w.percent) + '%' : '—'));
            }
            if (parts.length)
                lines.push(head + ' — ' + parts.join(' · '));
        }
        if (this._lastUpdated)
            lines.push('Updated ' + this._lastUpdated.toLocaleTimeString());
        return lines.join('\n');
    }
};

function main(metadata, orientation, panelHeight, instanceId) {
    return new WickApplet(metadata, orientation, panelHeight, instanceId);
}
