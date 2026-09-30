// Provider registry for the Plasma widget. The modules below carry the same
// endpoints and parsing as the GNOME Shell providers; each exports a single
// `provider` object: { id, name, color, source, fetch(ctx) -> Promise<Usage> }.
//
// `ctx` = { home, secrets: {id: token}, readFile(path), runBrowserImport(provider, pasted),
// persist(path, contents) }.
.pragma library
.import "provider-codex.js" as Codex
.import "provider-supergrok.js" as Supergrok
.import "provider-cursor.js" as Cursor
.import "provider-zai.js" as Zai
.import "provider-ollama.js" as Ollama
.import "provider-opencode-go.js" as OpencodeGo
.import "provider-meta-muse.js" as Muse
.import "provider-xiaomi-mimo.js" as MiMo

var ALL = [Codex.provider, Supergrok.provider, Cursor.provider, Zai.provider,
           Ollama.provider, OpencodeGo.provider, Muse.provider, MiMo.provider];

// Declaration order = default order for new installs and for the settings list.
var KNOWN_IDS = ALL.map(function(p) { return p.id; });

function all() {
    return ALL;
}

function byId(id) {
    return ALL.find(function(p) { return p.id === id; }) ?? null;
}

// Resolve the effective provider order: settings value, otherwise the
// declaration order. Unknown ids (e.g. after a provider is removed in a
// future version) are dropped; missing known ids are appended.
function resolveOrder(settingValue) {
    var known = new Set(KNOWN_IDS);
    var order = (settingValue ?? []).filter(function(id) { return known.has(id); });
    KNOWN_IDS.forEach(function(id) {
        if (!order.includes(id))
            order.push(id);
    });
    return order;
}
