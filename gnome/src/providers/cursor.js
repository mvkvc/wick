// Cursor subscription usage. All quota logic lives in the shared python
// agent (browser-providers.py — session discovery, the undocumented
// dashboard endpoint, retry-on-rotation); this module only carries the
// provider's identity and runs the agent. A pasted value wins over the
// browser session; without one, log in at cursor.com in your browser.
//
// UNOFFICIAL: this endpoint is undocumented and may change.
import {errorUsage} from '../model.js';
import {register} from './base.js';
import {agentFetch} from '../provider-agent.js';

const META = {id: 'cursor', name: 'Cursor', color: '#00cfd6', source: 'unofficial'};

async function fetch(ctx) {
    const pasted = String(ctx.secrets.cursor ?? '').trim();
    return agentFetch(ctx, 'cursor', META, pasted || null);
}

export function safeFetch(ctx) {
    return fetch(ctx).catch(e => errorUsage({...META, message: String(e.message ?? e)}));
}

register({...META, fetch: safeFetch});
