// Bridge between the widgets and the shared python provider agent
// (browser-providers.py): the agent finds the session, makes the usage
// requests (Qt's XHR cannot send Cookie headers) and prints one JSON line;
// this module turns that line into the normalized Usage shape. A pasted
// secret wins over the browser session — the caller passes it through and
// the agent handles the precedence.
.pragma library
.import "Model.js" as Model

// One agent output line → Usage. Transport failures arrive as
// "error: …" lines (the main.qml wrapper folds in the exit code and stderr),
// provider answers as JSON: a usage object or {"error": "…"}. The agent's
// answer is the LAST non-empty line — uv may print provisioning noise before
// it on first run.
function lastLine(text) {
    const lines = String(text ?? '').split('\n').map(l => l.trim()).filter(l => l);
    return lines.length ? lines[lines.length - 1] : '';
}

function fromAgentLine(text, meta) {
    const line = lastLine(text);
    if (!line)
        return Model.errorUsage({id: meta.id, name: meta.name, color: meta.color,
            source: meta.source,
            message: 'The provider agent produced no answer — install uv (or python3 with ' +
                'the cryptography and lz4 packages) and make sure it is on PATH.'});
    if (line.startsWith('error: '))
        return Model.errorUsage({id: meta.id, name: meta.name, color: meta.color,
            source: meta.source, message: line.slice('error: '.length)});

    let raw;
    try {
        raw = JSON.parse(line);
    } catch (e) {
        return Model.errorUsage({id: meta.id, name: meta.name, color: meta.color,
            source: meta.source,
            message: 'Provider agent sent an unreadable answer: ' + line.slice(0, 120)});
    }
    if (raw.error)
        return Model.errorUsage({id: meta.id, name: meta.name, color: meta.color,
            source: meta.source, message: String(raw.error)});

    const win = w => w ? Model.window(
        w.used ?? null, w.limit ?? null, w.percent ?? null,
        w.resetsAt ?? null, w.label ?? null) : null;
    return Model.usage({
        id: meta.id, name: meta.name, color: meta.color, source: meta.source,
        plan: raw.plan ?? null,
        current: win(raw.current), weekly: win(raw.weekly), monthly: win(raw.monthly),
    });
}

// Convenience for the provider modules: run the agent for one provider and
// resolve to a Usage (never rejects).
function agentFetch(ctx, provider, meta, pasted) {
    if (!ctx.runBrowserImport)
        return Promise.resolve(Model.errorUsage({id: meta.id, name: meta.name,
            color: meta.color, source: meta.source,
            message: 'This context cannot run the provider agent.'}));
    return ctx.runBrowserImport(provider, pasted || null)
        .then(line => fromAgentLine(line, meta),
              e => Model.errorUsage({id: meta.id, name: meta.name, color: meta.color,
                  source: meta.source, message: String(e?.message ?? e)}));
}
