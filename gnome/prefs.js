// Wick Preferences — GTK4 / libadwaita. Two pages: Providers (drag-to-reorder
// + per-provider login) and General (toggles). Provider order is stored as a
// string-array GSetting; secrets go to the GNOME Keyring via libsecret.
import GObject from 'gi://GObject';
import Gtk from 'gi://Gtk';
import Gdk from 'gi://Gdk';
import Adw from 'gi://Adw';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {resolveOrder} from './src/providers/base.js';
import * as secrets from './src/secrets.js';

const PROVIDERS = [
    {id: 'openai-codex', name: 'ChatGPT', secret: 'openai-codex', cliLogin: 'codex',
     hint: 'Paste a ChatGPT access token, OR run `codex login` so Wick can reuse ~/.codex/auth.json.'},
    {id: 'claude', name: 'Claude', secret: 'claude', cliLogin: 'claude',
     hint: 'Run `claude` and log in once so Wick can reuse (and refresh) ~/.claude/.credentials.json, or paste an access token.'},
    {id: 'x', name: 'SpaceXSI', secret: 'x', cliLogin: 'grok',
     hint: 'Run `grok login` so Wick can reuse ~/.grok/auth.json, or paste an access token.'},
    {id: 'zai', name: 'Z.ai', secret: 'zai',
     hint: 'Paste your Z.ai coding-plan token (sent as-is, no "Bearer" prefix).'},
    {id: 'near', name: 'NEAR AI Cloud', secret: 'near',
     hint: 'Use a Cloud Platform access token and the organization UUID.'},
    {id: 'inference', name: 'Inference.net',
     hint: 'Run inf auth login. Wick reads the active team’s balance.'},
    {id: 'inference-pass', name: 'Inference.net Pass', secret: 'inference-pass',
     hint: 'Use an Inference Pass plan key for weekly or monthly allowances.'},
    {id: 'deepseek', name: 'DeepSeek', secret: 'deepseek',
     hint: 'Paste a DeepSeek API key and set the allowance in your account currency.'},
    {id: 'ollama', name: 'Ollama Cloud', secret: 'ollama',
     hint: 'Paste your Ollama API key (from ollama.com/settings/keys).'},
    {id: 'opencode-go', name: 'OpenCode', secret: 'opencode-go',
     hint: 'Paste an OpenCode Go API key.'},
    {id: 'meta-muse', name: 'Muse', secret: 'meta-muse', cliLogin: 'muse',
     hint: 'Run `muse login` once and Wick reuses the key from ~/.config/muse/auth.json — or paste a Meta API key (LLM|…). Requires a Muse Code subscription plan.'},
    {id: 'minimax', name: 'MiniMax', secret: 'minimax',
     hint: 'Paste your MiniMax API key from platform.minimax.io.'},
    {id: 'devin', name: 'Devin', secret: 'devin', cliLogin: 'devin',
     hint: 'Run `devin auth login` once and Wick reuses ~/.local/share/devin/credentials.toml — or paste a Devin session token / `cog_` personal access token.'},
    {id: 'antigravity', name: 'Antigravity (Gemini)',
     hint: 'Sign in with agy. Wick reads the Gemini pool from agy /usage.'},
    {id: 'antigravity-3p', name: 'Antigravity (3P)',
     hint: 'Sign in with agy. Wick reads the third-party Claude and GPT pool from agy /usage.'},
    {id: 'vercel', name: 'Vercel Token Pass', secret: 'vercel',
     hint: 'Paste a team Vercel AI Gateway API key — Wick queries /v1/credits for Token Pass 5-hour and monthly usage.'},
    {id: 'synthetic', name: 'Synthetic', secret: 'synthetic',
     hint: 'Paste your Synthetic API key (syn_...) from synthetic.new — Wick queries its official /v2/quotas endpoint.'},
];

export default class WickPrefs extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        const providersPage = new Adw.PreferencesPage({title: 'Providers', icon_name: 'applications-system-symbolic'});
        providersPage.add(this._buildReorderGroup(settings));
        providersPage.add(this._buildLoginGroup(settings));

        const generalPage = new Adw.PreferencesPage({title: 'General', icon_name: 'preferences-system-symbolic'});
        generalPage.add(this._buildGeneralGroup(settings));

        window.add(providersPage);
        window.add(generalPage);
    }

    // --- Provider reorder (Adw.ActionRow + DragSource/DropTarget) ----------
    // Rows are added directly to the PreferencesGroup; each row carries its
    // own drag source (on the handle) and drop target. On drop we reorder the
    // setting and rebuild the group's rows.
    _buildReorderGroup(settings) {
        const group = new Adw.PreferencesGroup({title: 'Order', description: 'Drag the handle to reorder (top = top of bar).'});
        const rows = [];  // keep track for cleanup between renders

        const render = () => {
            rows.splice(0).forEach(r => group.remove(r));
            const order = resolveOrder(settings.get_strv('provider-order'));
            for (const id of order) {
                const meta = PROVIDERS.find(p => p.id === id);
                if (!meta)
                    continue;
                const row = this._makeReorderRow(id, meta.name, settings, render);
                rows.push(row);
                group.add(row);
            }
        };
        render();
        return group;
    }

    _makeReorderRow(id, name, settings, render) {
        const row = new Adw.ActionRow({title: name, subtitle: id});
        const handle = new Gtk.Image({icon_name: 'list-drag-handle-symbolic'});
        row.add_prefix(handle);

        const enabledSwitch = new Gtk.Switch({active: settings.get_strv('enabled-providers').includes(id)});
        enabledSwitch.connect('notify::active', () => this._setEnabled(settings, id, enabledSwitch.active));
        row.add_suffix(enabledSwitch);

        // Drag: carry the provider id as a string payload.
        const drag = new Gtk.DragSource({actions: Gdk.DragAction.MOVE});
        drag.connect('prepare', () => Gdk.ContentProvider.new_for_value(id));
        handle.add_controller(drag);

        // Drop: move the dragged id to this row's position. DropTarget accepts
        // a ContentFormats built from a GType via new_for_gtype (passing the
        // GType through ContentFormats.new() or type_from_name() throws).
        const drop = new Gtk.DropTarget({
            actions: Gdk.DragAction.MOVE,
            formats: Gdk.ContentFormats.new_for_gtype(GObject.TYPE_STRING),
        });
        drop.connect('drop', (_t, value) => {
            this._move(settings, String(value), id);
            render();
            return true;
        });
        row.add_controller(drop);
        return row;
    }

    _move(settings, draggedId, targetId) {
        const order = resolveOrder(settings.get_strv('provider-order'));
        const from = order.indexOf(draggedId);
        const to = order.indexOf(targetId);
        if (from < 0 || to < 0 || from === to)
            return;
        order.splice(from, 1);
        order.splice(to, 0, draggedId);
        settings.set_strv('provider-order', order);
    }

    _setEnabled(settings, id, on) {
        const set = new Set(settings.get_strv('enabled-providers'));
        on ? set.add(id) : set.delete(id);
        settings.set_strv('enabled-providers', [...set]);
    }

    // --- Per-provider login -------------------------------------------------
    _buildLoginGroup(settings) {
        const group = new Adw.PreferencesGroup({title: 'Login', description: 'Credentials are stored in the GNOME Keyring.'});
        for (const p of PROVIDERS)
            group.add(this._makeLoginRow(settings, p));
        return group;
    }

    _makeLoginRow(settings, p) {
        if (!p.secret && p.id !== 'inference')
            return new Adw.ActionRow({title: p.name, subtitle: p.hint});

        const row = new Adw.ExpanderRow({title: p.name});
        row.add_suffix(new Gtk.Image({icon_name: 'go-next-symbolic'}));

        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6, margin_top: 6, margin_bottom: 6, margin_start: 12, margin_end: 12});
        row.add_row(box);

        if (['ollama', 'deepseek', 'near', 'inference'].includes(p.id)) {
            const key = p.id + '-target';
            const target = Adw.SpinRow.new_with_range(0.01, 100000000, 0.01);
            target.digits = 2;
            target.title = p.id === 'deepseek' ? 'Allowance (account currency)' : 'Allowance (USD)';
            target.value = settings.get_double(key);
            target.connect('notify::value', () => settings.set_double(key, target.value));
            row.add_row(target);
        }
        if (p.id === 'near') {
            const org = new Adw.EntryRow({title: 'Organization UUID', text: settings.get_string('near-org')});
            org.connect('changed', () => settings.set_string('near-org', org.text.trim()));
            row.add_row(org);
        }
        if (p.id === 'inference') {
            box.append(new Gtk.Label({label: p.hint, wrap: true, xalign: 0}));
            return row;
        }

        const entry = new Gtk.PasswordEntry({
            placeholder_text: p.id === 'near' ? 'Cloud Platform access token' : p.cliLogin ? `optional - uses ${p.cliLogin} login` : 'Paste token or API key…',
            show_peek_icon: true,
        });
        const existing = secrets.lookup(p.secret);
        if (existing)
            entry.secondary_icon_name = 'emblem-ok-symbolic';
        box.append(entry);

        const hint = new Gtk.Label({label: p.hint, wrap: true, xalign: 0});
        hint.add_css_class('caption');
        hint.add_css_class('dim-label');
        box.append(hint);

        // Extra field: Z.ai host chooser.
        if (p.id === 'zai') {
            const model = Gtk.StringList.new(['https://api.z.ai', 'https://open.bigmodel.cn']);
            const ddl = new Gtk.DropDown({model});
            const cur = settings.get_string('zai-host');
            ddl.selected = cur === 'https://open.bigmodel.cn' ? 1 : 0;
            ddl.connect('notify::selected', () => settings.set_string('zai-host', ddl.selected === 1 ? 'https://open.bigmodel.cn' : 'https://api.z.ai'));
            box.append(ddl);
        }

        const saveBtn = new Gtk.Button({label: 'Save'});
        saveBtn.add_css_class('suggested-action');
        saveBtn.connect('clicked', () => {
            const token = entry.text.trim();
            let changed = false;
            if (token) {
                const ok = secrets.store(p.secret, token);
                entry.secondary_icon_name = ok ? 'emblem-ok-symbolic' : 'dialog-warning-symbolic';
                entry.tooltip_text = ok ? null : 'GNOME Keyring (libsecret) unavailable — credential was not saved.';
                changed = ok;
            } else {
                // Empty field would otherwise clear a stored credential via
                // store()'s falsy->clear path — use Clear to remove one.
                entry.tooltip_text = 'Enter a token first, or use Clear to remove an existing one.';
            }
            // Only signal the extension if something actually changed.
            if (changed)
                settings.set_int('credentials-version', settings.get_int('credentials-version') + 1);
        });
        const clearBtn = new Gtk.Button({label: 'Clear'});
        clearBtn.connect('clicked', () => {
            const ok = secrets.clear(p.secret);
            entry.text = '';
            entry.secondary_icon_name = ok ? null : 'dialog-warning-symbolic';
            entry.tooltip_text = ok ? null : 'Could not clear credential from GNOME Keyring.';
            if (ok)
                settings.set_int('credentials-version', settings.get_int('credentials-version') + 1);
        });
        const btnBox = new Gtk.Box({spacing: 6, halign: Gtk.Align.END});
        btnBox.append(clearBtn);
        btnBox.append(saveBtn);
        box.append(btnBox);
        return row;
    }

    // --- General settings ---------------------------------------------------
    _buildGeneralGroup(settings) {
        const group = new Adw.PreferencesGroup({title: 'Refresh'});

        const intervalRow = new Adw.ComboRow({title: 'Refresh interval',
            model: Gtk.StringList.new(['1 minute', '5 minutes', '10 minutes', '15 minutes', '20 minutes', '30 minutes', '1 hour'])});
        const map = {'60': 0, '300': 1, '600': 2, '900': 3, '1200': 4, '1800': 5, '3600': 6};
        const back = [60, 300, 600, 900, 1200, 1800, 3600];
        intervalRow.selected = map[String(settings.get_int('refresh-interval-seconds'))] ?? 3;
        intervalRow.connect('notify::selected', () => settings.set_int('refresh-interval-seconds', back[intervalRow.selected]));
        group.add(intervalRow);

        return group;
    }
}
