// Bridge between the extension and the shared python provider agent
// (browser-providers.py): the agent finds the browser session, makes the
// usage requests and prints one JSON line; this module spawns it and resolves
// the raw output. Parsing lives in the shared provider core (fromAgentLine) —
// the line protocol is the contract: the agent's answer is the LAST non-empty
// line, transport failures are folded into `error: …` lines by the wrapper
// below (exit code + stderr). The imported cookie/usage lives in memory only.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

// Run the agent for one provider ('mimo', 'cursor') and resolve to its raw
// output (never rejects). The agent is a uv single-file script (PEP 723):
// run via `uv run` when uv is on PATH so its cryptography/lz4 dependencies
// are provisioned automatically, plain python3 otherwise.
export function runBrowserImport(ctx, provider, pasted) {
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
            resolve(`error: provider agent failed to start (needs uv or python3 with cryptography on PATH): ${e.message}`);
            return;
        }
        proc.communicate_utf8_async(null, null, (p, res) => {
            try {
                const [ok, stdout, stderr] = p.communicate_utf8_finish(res);
                const status = p.get_exit_status();
                if (status !== 0) {
                    const detail = String(stderr ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);
                    resolve(`error: provider agent exited with code ${status}: ${detail}`);
                    return;
                }
                resolve(stdout);
            } catch (e) {
                resolve(`error: ${e?.message ?? e}`);
            }
        });
    });
}
