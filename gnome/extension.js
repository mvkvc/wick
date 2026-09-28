// Wick — lifecycle: builds the indicator, runs periodic refreshes, and wires
// settings changes (provider order / enabled set) to re-renders.
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {Indicator} from './src/indicator.js';
import {resolveOrder, byId} from './src/providers/base.js';
// Importing the provider modules registers them in the registry.
import './src/providers/openai-codex.js';
import './src/providers/supergrok.js';
import './src/providers/cursor.js';
import './src/providers/zai.js';
import './src/providers/ollama.js';
import './src/providers/opencode-go.js';
import './src/providers/meta-muse.js';
import './src/providers/xiaomi-mimo.js';
import * as secrets from './src/secrets.js';

export default class WickExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._order = resolveOrder(this._settings.get_strv('provider-order'));
        this._enabled = new Set(this._settings.get_strv('enabled-providers'));
        this._usages = new Map();   // id -> Usage
        this._lastUpdated = null;
        this._refreshing = false;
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
                this._enabled = new Set(this._settings.get_strv('enabled-providers'));
                this._render();
                this._refresh();
            }),
            this._settings.connect('changed::refresh-interval-seconds', () => this._armTimeout()),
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

    // Build the provider fetch context: secrets + relevant settings values.
    _ctx() {
        return {
            secrets: {
                'openai-codex': secrets.lookup('openai-codex'),
                zai: secrets.lookup('zai'),
                ollama: secrets.lookup('ollama'),
                'opencode-go': secrets.lookup('opencode-go'),
                supergrok: secrets.lookup('supergrok'),
                cursor: secrets.lookup('cursor'),
                'meta-muse': secrets.lookup('meta-muse'),
                'xiaomi-mimo': secrets.lookup('xiaomi-mimo'),
            },
            settings: {
                zaiHost: this._settings.get_string('zai-host'),
            },
            // Shared provider agent (cookie providers), spawned by src/provider-agent.js.
            providerAgentScript: this.dir.get_child('src').get_child('browser-providers.py').get_path(),
        };
    }

    _activeOrder() {
        return this._order.filter(id => this._enabled.has(id));
    }

    _refresh() {
        if (this._refreshing || !this._indicator)
            return;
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
            return p ? p.fetch(ctx) : null;
        })).then(results => {
            // Extension may have been disabled while requests were in flight.
            if (!this._indicator)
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
            this._refreshing = false;
            this._render();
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
