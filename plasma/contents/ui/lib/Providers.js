// Provider registry — thin Plasma shim over the shared provider core
// (shared/providers-core.js, copied next to this file at install/test time;
// it is the single source of truth for every provider's endpoints, parsing
// and credential handling). This shim only supplies the transport: the core
// calls ctx.request, which here is Qt's XMLHttpRequest (no CORS applies —
// this is not a browser context).
.pragma library
.import "Http.js" as Http
.import "providers-core.js" as Core

var core = Core.wickProvidersCore();

// Attach the transport so the settings dialog and main.qml can keep passing
// their plain ctx {home, secrets, readFile, persist}.
function attachRequest(ctx) {
    return Object.assign({}, ctx, {request: Http.request});
}

// The settings dialog and smoke tests use all()/byId() for both the meta
// (id/name/source) and the fetches — wrap so every fetch carries the
// transport without each call site knowing about it.
function wrap(p) {
    return {id: p.id, name: p.name, color: p.color, source: p.source,
            fetch: function(ctx) { return p.fetch(attachRequest(ctx)); }};
}

function all() {
    return core.all().map(wrap);
}

function byId(id) {
    var p = core.byId(id);
    return p ? wrap(p) : null;
}

// Declaration order = default order for new installs and for the settings list.
var KNOWN_IDS = core.KNOWN_IDS;
var CREDIT_DEFAULTS = core.creditDefaults;

function tooltipLine(usage) {
    return core.tooltipLine(usage);
}

function resolveOrder(settingValue) {
    return core.resolveOrder(settingValue);
}

// Map a stored provider id through renames of removed/renamed providers
// ('supergrok' → 'x'); anything current passes through unchanged.
function normalizeId(id) {
    return core.normalizeId(id);
}
