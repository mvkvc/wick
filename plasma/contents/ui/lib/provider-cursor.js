// Cursor subscription usage. All quota logic lives in the shared python
// agent (browser-providers.py — session discovery, the undocumented
// dashboard endpoint, retry-on-rotation); this module only carries the
// provider's identity and runs the agent. A pasted value wins over the
// browser session; without one, log in at cursor.com in your browser.
//
// UNOFFICIAL: this endpoint is undocumented and may change.
.pragma library
.import "Model.js" as Model
.import "ProviderAgent.js" as Agent

var META = {id: 'cursor', name: 'Cursor', color: '#00cfd6', source: 'unofficial'};

function onError(e) {
    return Model.errorUsage({id: META.id, name: META.name, color: META.color,
        source: META.source, message: String(e?.message ?? e)});
}

function safeFetch(ctx) {
    var pasted = String(ctx.secrets.cursor ?? '').trim();
    return Agent.agentFetch(ctx, 'cursor', META, pasted || null).catch(onError);
}

var provider = {id: META.id, name: META.name, color: META.color, source: META.source, fetch: safeFetch};
