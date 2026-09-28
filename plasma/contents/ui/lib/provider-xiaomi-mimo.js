// Xiaomi MiMo Token Plan usage. All quota logic lives in the shared python
// agent (browser-providers.py — session discovery, the undocumented console
// endpoints, retry-on-rotation); this module only carries the provider's
// identity and runs the agent. A pasted secret wins over the browser
// session; without one, log in at platform.xiaomimimo.com in your browser.
//
// UNOFFICIAL: the console endpoints are undocumented and may change.
.pragma library
.import "Model.js" as Model
.import "ProviderAgent.js" as Agent

var META = {id: 'xiaomi-mimo', name: 'Xiaomi MiMo', color: '#ff6900', source: 'unofficial'};

function onError(e) {
    return Model.errorUsage({id: META.id, name: META.name, color: META.color,
        source: META.source, message: String(e?.message ?? e)});
}

function safeFetch(ctx) {
    var pasted = String(ctx.secrets['xiaomi-mimo'] ?? '').trim();
    return Agent.agentFetch(ctx, 'mimo', META, pasted || null).catch(onError);
}

var provider = {id: META.id, name: META.name, color: META.color, source: META.source, fetch: safeFetch};
