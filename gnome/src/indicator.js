// The panel indicator: a PanelMenu.Button showing a row of small vertical
// usage bars (one per configured provider), and a dropdown menu with the
// 5h / weekly / monthly detail when clicked.
import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

const BAR_WIDTH = 8;    // px width of each vertical bar
const BAR_HEIGHT = 18;  // px height of each bar's track
const WINDOW_KEYS = ['current', 'weekly', 'monthly'];

// A single provider bar: a fixed-size vertical track (St.BoxLayout, vertical)
// containing an expandable spacer on top + a fill at the bottom. The spacer
// absorbs the unused height so the fill grows upward from the bottom.
const Bar = GObject.registerClass(
class WickBar extends St.BoxLayout {
    _init(percent = null, blocked = false) {
        super._init({
            style_class: 'wick-track',
            vertical: true,
            width: BAR_WIDTH,
            height: BAR_HEIGHT,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._blocked = blocked;
        if (blocked)
            this.add_style_class_name('wick-blocked');
        // Spacer pushes the fill to the bottom; it expands to fill remaining space.
        this._spacer = new St.Widget({x_expand: true, y_expand: true});
        this.add_child(this._spacer);
        this._fill = new St.Widget({style_class: 'wick-fill', x_expand: true});
        this.add_child(this._fill);
        this.setPercent(percent);
    }

    setPercent(percent) {
        const p = percent == null ? 0 : Math.max(0, Math.min(100, percent));
        const fillHeight = Math.round(BAR_HEIGHT * p / 100);
        // Fill takes the percent height; spacer takes the rest (pushes fill down).
        this._fill.set_height(fillHeight);
        this._spacer.set_height(BAR_HEIGHT - fillHeight);
        this._fill.opacity = percent == null ? 0 : 255;
        // Color reflects usage level, not provider identity.
        let color;
        if (this._blocked) color = '#888888'; // grey — a period is capped/blocked
        else if (p >= 70) color = '#f5c211'; // yellow — high usage
        else             color = '#26a269'; // green
        this._fill.set_style(`background-color: ${color};`);
    }
});

export const Indicator = GObject.registerClass(
class WickIndicator extends PanelMenu.Button {
    _init() {
        super._init(0.0);
        this._container = new St.BoxLayout({
            style_class: 'wick-panel-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._container);
        this._bars = new Map();  // id -> Bar
        this._onConfigure = null;
        this._configured = false;

        // When nothing is configured, a click should open Preferences instead
        // of toggling the (mostly empty) menu. `captured-event` fires in the
        // capture phase, before PanelMenu's own press handler, so we can stop
        // it before the menu opens.
        this.connect('captured-event', (actor, event) => {
            if (this._onConfigure && !this._configured &&
                event.type() === Clutter.EventType.BUTTON_PRESS) {
                this._onConfigure();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });
    }

    // When the extension is unconfigured, clicking the button jumps straight
    // to Preferences instead of opening the (mostly empty) menu.
    setOnConfigure(cb) {
        this._onConfigure = cb;
    }

    // Render the panel bars. Only providers that actually have data are shown;
    // when none are configured yet, show a subtle gear icon instead.
    render(order, usages) {
        this._container.destroy_all_children();
        this._bars.clear();
        const ids = order.filter(id => {
            const u = usages.get(id);
            // A provider is "configured" when it returned real usage windows.
            return u && !u.error &&
                (u.windows.current || u.windows.weekly || u.windows.monthly);
        });
        this._configured = ids.length > 0;
        if (!this._configured) {
            const hint = new St.Icon({
                icon_name: 'preferences-system-symbolic',
                icon_size: 16,
                style_class: 'wick-empty',
            });
            this._container.add_child(hint);
            this.visible = true;
            return;
        }
        for (const id of ids) {
            const u = usages.get(id);
            // The bar normally shows the 5h window (the tightest day-to-day
            // signal), falling back to weekly/monthly when a provider omits 5h.
            // But if ANY window is capped, show full — you're blocked regardless
            // of how much 5h room remains, and a green bar would mislead.
            // Per-window detail still lives in the dropdown.
            const wins = u.windows;
            const primary = wins.current?.percent
                ?? wins.weekly?.percent
                ?? wins.monthly?.percent
                ?? null;
            const blocked = hasExhaustedWindow(wins);
            const percent = blocked ? 100 : primary;
            const bar = new Bar(percent, blocked);
            this._container.add_child(bar);
            this._bars.set(id, bar);
        }
        this.visible = true;
    }

    // Rebuild the dropdown menu from the latest usages.
    renderMenu(order, usages, {lastUpdated, onRefresh, onPreferences}) {
        this.menu.removeAll();
        let any = false;
        for (const id of order) {
            const u = usages.get(id);
            if (!u)
                continue;
            any = true;
            this._addProviderSection(u);
        }
        if (!any) {
            this.menu.addMenuItem(new MenuItem('No providers enabled.', {dim: true}));
            this.menu.addMenuItem(new MenuItem('Open Wick Preferences to enable & log in.', {dim: true}));
        }
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this.menu.addAction('Preferences…', () => onPreferences?.());
        const refresh = new MenuItem('Refresh now');
        refresh.connect('activate', () => onRefresh?.());
        this.menu.addMenuItem(refresh);
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const time = lastUpdated
            ? `Updated ${new Date(lastUpdated).toLocaleTimeString()}`
            : 'Not updated yet';
        this.menu.addMenuItem(new MenuItem(time, {dim: true}));
    }

    _addProviderSection(u) {
        const title = `${u.name}${u.plan ? ` · ${u.plan}` : ''}  (${u.source})`;
        this.menu.addMenuItem(new MenuItem(title, {heading: true}));
        if (u.summary)
            this.menu.addMenuItem(new MenuItem(u.summary));
        if (u.error) {
            this.menu.addMenuItem(new MenuItem(`⚠ ${u.error}`, {dim: true}));
            return;
        }
        for (const key of ['current', 'weekly', 'monthly']) {
            const w = u.windows[key];
            if (!w)
                continue;
            this.menu.addMenuItem(new MenuItem(formatWindow(key, w)));
        }
    }
});

function hasExhaustedWindow(windows) {
    return WINDOW_KEYS.some(key => {
        const percent = Number(windows[key]?.percent);
        return Number.isFinite(percent) && percent >= 100;
    });
}

function formatWindow(label, w) {
    // Prefer the provider's own label: the buckets are semantic slots (the
    // `current` slot drives the bar), not durations — e.g. Ollama's current
    // slot holds a session window.
    const name = w.label ?? {current: '5h', weekly: 'Weekly', monthly: 'Monthly'}[label];
    const pct = w.percent != null ? `${Math.round(w.percent)}%` : '—';
    return `${name}: ${pct}`;
}

// A simple labeled menu item.
//   heading: bold section title, not focusable/activatable
//   dim:     muted error text, also not activatable
const MenuItem = GObject.registerClass(
class WickMenuItem extends PopupMenu.PopupBaseMenuItem {
    _init(text, {heading = false, dim = false} = {}) {
        const inert = heading || dim;
        super._init({can_focus: !inert});
        const label = new St.Label({text, x_expand: true});
        if (heading)
            label.add_style_class_name('wick-heading');
        if (dim)
            label.add_style_class_name('wick-dim');
        this.add_child(label);
        this._activatable = !inert;
    }
    activate() {
        if (!this._activatable)
            return;
        super.activate();
    }
});
