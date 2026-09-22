// Provider base + registry. Each provider module exports an object shaped:
//   { id, name, color, source, fetch(ctx) -> Usage }
// `ctx` gives the provider read access to settings + secrets + settings values
// it needs (host, workspace id). The registry keeps a stable declaration order
// for first-run defaults and UI fallbacks.

export const SOURCES = {
    API: 'api',
    UNOFFICIAL: 'unofficial',
    SCRAPED: 'scraped',
};

// Declaration order = default order for new installs and for the prefs list.
const REGISTRY = [];

export function register(provider) {
    if (REGISTRY.some(p => p.id === provider.id))
        return;
    REGISTRY.push(provider);
}

export function allIds() {
    return REGISTRY.map(p => p.id);
}

export function byId(id) {
    return REGISTRY.find(p => p.id === id) ?? null;
}

export function meta(id) {
    const p = byId(id);
    if (!p)
        return null;
    return {id: p.id, name: p.name, color: p.color, source: p.source};
}

// Resolve the effective provider order: settings value, otherwise the
// declaration order. Unknown ids (e.g. after a provider is removed in a
// future version) are dropped; missing known ids are appended.
// Canonical provider ids — known to both the extension (for fetch dispatch
// via the registry) and prefs (for the ordering UI) without importing the
// provider modules, which would pull libsoup into the prefs process.
export const KNOWN_IDS = ['openai-codex', 'supergrok', 'cursor', 'zai', 'ollama', 'opencode-go', 'meta-muse', 'xiaomi-mimo'];

export function resolveOrder(settingValue) {
    const known = new Set(KNOWN_IDS);
    const order = (settingValue ?? []).filter(id => known.has(id));
    for (const id of KNOWN_IDS)
        if (!order.includes(id))
            order.push(id);
    return order;
}
