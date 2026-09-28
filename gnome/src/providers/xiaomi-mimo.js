// Xiaomi MiMo Token Plan usage. All quota logic lives in the shared python
// agent (browser-providers.py — session discovery, the undocumented console
// endpoints, retry-on-rotation); this module only carries the provider's
// identity and runs the agent. A pasted secret wins over the browser
// session; without one, log in at platform.xiaomimimo.com in your browser.
//
// UNOFFICIAL: the console endpoints are undocumented and may change.
import {errorUsage} from '../model.js';
import {register} from './base.js';
import {agentFetch} from '../provider-agent.js';

const META = {id: 'xiaomi-mimo', name: 'Xiaomi MiMo', color: '#ff6900', source: 'unofficial'};

async function fetch(ctx) {
    const pasted = String(ctx.secrets['xiaomi-mimo'] ?? '').trim();
    return agentFetch(ctx, 'mimo', META, pasted || null);
}

export function safeFetch(ctx) {
    return fetch(ctx).catch(e => errorUsage({...META, message: String(e.message ?? e)}));
}

register({...META, fetch: safeFetch});
