// Provider registry — thin GJS shim over the shared provider core
// (shared/providers-core.js, generated into src/providers-core.js by the
// justfile `core` recipe: the same file plus one `export default` line; it
// is the single source of truth for every provider's endpoints, parsing and
// credential handling). Pure JS — safe to import from the prefs process.
//
// The extension attaches the transport per fetch: the core calls ctx.request,
// which extension.js supplies from src/http.js (libsoup 3).
import wickProvidersCore from '../providers-core.js';

const core = wickProvidersCore();

export const KNOWN_IDS = core.KNOWN_IDS;

export function allIds() {
    return core.all().map(p => p.id);
}

export function byId(id) {
    return core.byId(id);
}

export function meta(id) {
    const p = core.byId(id);
    if (!p)
        return null;
    return {id: p.id, name: p.name, color: p.color, source: p.source};
}

// Resolve the effective provider order: settings value, otherwise the
// declaration order. Unknown ids (e.g. after a provider is removed in a
// future version) are dropped; missing known ids are appended.
export function resolveOrder(settingValue) {
    return core.resolveOrder(settingValue);
}

// Map a stored provider id through the renames of removed/renamed providers
// ('supergrok' → 'x'); anything current passes through unchanged.
export function normalizeId(id) {
    return core.normalizeId(id);
}
