// Bridge between the extension and the shared python provider agent
// (browser-providers.py): the agent finds the session, makes the usage
// requests and prints one JSON line; this module spawns it, turns that line
// into the normalized Usage shape, and never rejects. A pasted secret wins
// over the browser session — the caller passes it through and the agent
// handles the precedence. The imported cookie/usage lives in memory only.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {usage, errorUsage, window as makeWindow} from './model.js';

// One agent output line → Usage. Transport failures arrive as "error: …"
// lines (with exit code and stderr folded in), provider answers as JSON:
// a usage object or {"error": "…"}. The agent's answer is the LAST
// non-empty line — uv may print provisioning noise before it on first run.
function lastLine(text) {
    const lines = String(text ?? '').split('\n').map(l => l.trim()).filter(l => l);
    return lines.length ? lines[lines.length - 1] : '';
}

function fromAgentLine(text, meta) {
    const line = lastLine(text);
    if (!line)
        return errorUsage({...meta,
            message: 'The provider agent produced no answer — install uv (or python3 with ' +
                'the cryptography and lz4 packages) and make sure it is on PATH.'});
    if (line.startsWith('error: '))
        return errorUsage({...meta, message: line.slice('error: '.length)});

    let raw;
    try {
        raw = JSON.parse(line);
    } catch {
        return errorUsage({...meta,
            message: `Provider agent sent an unreadable answer: ${line.slice(0, 120)}`});
    }
    if (raw.error)
        return errorUsage({...meta, message: String(raw.error)});

    const win = w => w ? makeWindow(
        w.used ?? null, w.limit ?? null, w.percent ?? null,
        w.resetsAt ?? null, w.label ?? null) : null;
    return usage({
        ...meta,
        plan: raw.plan ?? null,
        current: win(raw.current), weekly: win(raw.weekly), monthly: win(raw.monthly),
    });
}

// Run the agent for one provider ('mimo', 'cursor') and resolve to a Usage.
// The agent is a uv single-file script (PEP 723): run via `uv run` when uv
// is on PATH so its cryptography/lz4 dependencies are provisioned
// automatically, plain python3 otherwise.
export function agentFetch(ctx, provider, meta, pasted) {
    return new Promise((resolve) => {
        const base = GLib.find_program_in_path('uv')
            ? ['uv', 'run', '-q', '--no-project', ctx.providerAgentScript]
            : ['python3', ctx.providerAgentScript];
        const args = [...base, '--provider', provider];
        if (pasted)
            args.push('--cookie', pasted);
        let proc;
        try {
            // Spawn failures (no uv/python3 on the Shell's PATH) throw here —
            // surface them with the cause instead of silence.
            proc = Gio.Subprocess.new(
                args, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
        } catch (e) {
            resolve(errorUsage({...meta,
                message: `provider agent failed to start (needs uv or python3 with cryptography on PATH): ${e.message}`}));
            return;
        }
        proc.communicate_utf8_async(null, null, (p, res) => {
            try {
                const [ok, stdout, stderr] = p.communicate_utf8_finish(res);
                const status = p.get_exit_status();
                if (status !== 0) {
                    const detail = String(stderr ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
                    resolve(errorUsage({...meta,
                        message: `provider agent exited with code ${status}: ${detail}`}));
                    return;
                }
                resolve(fromAgentLine(stdout, meta));
            } catch (e) {
                resolve(errorUsage({...meta, message: String(e?.message ?? e)}));
            }
        });
    });
}
