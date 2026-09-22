// Meta Muse (Muse Code subscription) usage. Meta exposes no usage REST
// endpoint — the CLI receives usage in-band, as an SSE event frame on its own
// streaming model requests. Wick sends a minimal request (16 tokens, the API
// minimum) and reads the same frame. The key comes from the Muse Code CLI's
// ~/.config/muse/auth.json (run `muse login` once); a pasted Meta API key
// works too.
//
// UNOFFICIAL: this frame is undocumented and may change. Accounts without a
// Muse Code subscription receive no frame at all — surfaced as an error
// rather than faked numbers.
//
// Real frame (verified live):
//   event: response.subscription_usage
//   data: {"subscription":{
//       "tier":"27681527378179523",
//       "weekly":{"resets_at":1789344000,"used_percent":1},
//       "window":{"resets_at":1788997190,"used_percent":0,
//                  "window_duration_mins":300}}}
// (`resets_at` is a unix timestamp in seconds.)
import {postText} from '../http.js';
import * as auth from '../auth-muse.js';
import {usage, errorUsage, window as makeWindow} from '../model.js';
import {register} from './base.js';

const MODEL = 'muse-spark-1.3';
const MIN_OUTPUT_TOKENS = 16;  // the API rejects max_output_tokens < 16

function isoFromUnix(secs) {
    const n = Number(secs);
    return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null;
}

// Walk the SSE lines; the usage snapshot is the data payload of the
// `response.subscription_usage` event.
function parseSubscriptionFrame(text) {
    let eventName = null;
    for (const line of text.split('\n')) {
        if (line.startsWith('event:'))
            eventName = line.slice('event:'.length).trim();
        else if (line.startsWith('data:') && eventName === 'response.subscription_usage') {
            const data = line.slice('data:'.length).trim();
            if (data === '[DONE]')
                continue;
            try {
                return JSON.parse(data)?.subscription ?? null;
            } catch {
                return null;
            }
        }
    }
    return null;
}

async function fetch(ctx) {
    // Prefer the CLI's own key; fall back to a user-pasted one.
    const account = auth.getAccount();
    const key = account?.apiKey ?? ctx.secrets['meta-muse'] ?? null;
    if (!key)
        throw new Error('No Muse login: run `muse login` or paste a Meta API key (LLM|…) in Preferences.');

    const base = account?.baseUrl ?? 'https://api.meta.ai/v1';
    const resp = await postText(`${base}/responses`, JSON.stringify({
        model: MODEL,
        input: 'hi',
        max_output_tokens: MIN_OUTPUT_TOKENS,
        stream: true,
    }), {
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
    });

    if (resp.status === 401)
        throw new Error('Meta rejected the key — run `muse login` again or re-paste the API key.');
    if (resp.status === 429) {
        // Out of quota: the error envelope may carry the reset time; if the
        // frame still arrived (it precedes the error), use it.
        const sub = parseSubscriptionFrame(resp.text);
        const resetsAt = isoFromUnix(sub?.window?.resets_at);
        return usage({
            id: 'meta-muse',
            name: 'Meta Muse',
            color: '#0866FF',
            source: 'unofficial',
            current: makeWindow(null, null, 100, resetsAt, '5-hour window'),
            weekly: sub?.weekly
                ? makeWindow(null, null, sub.weekly.used_percent, isoFromUnix(sub.weekly.resets_at), 'Weekly')
                : null,
        });
    }
    if (resp.status < 200 || resp.status >= 300) {
        let message = `HTTP ${resp.status}`;
        try {
            message = JSON.parse(resp.text)?.error?.message ?? message;
        } catch {}
        throw new Error(`Meta API error: ${message}`);
    }

    const sub = parseSubscriptionFrame(resp.text);
    if (!sub?.window)
        throw new Error('No subscription usage in the response — is a Muse Code plan active on this account?');

    const hours = Math.round((Number(sub.window.window_duration_mins) || 300) / 60);
    return usage({
        id: 'meta-muse',
        name: 'Meta Muse',
        color: '#0866FF',
        source: 'unofficial',
        current: makeWindow(null, null, sub.window.used_percent,
            isoFromUnix(sub.window.resets_at), `${hours}-hour window`),
        weekly: sub.weekly
            ? makeWindow(null, null, sub.weekly.used_percent, isoFromUnix(sub.weekly.resets_at), 'Weekly')
            : null,
    });
}

export function safeFetch(ctx) {
    return fetch(ctx).catch(e => errorUsage({
        id: 'meta-muse',
        name: 'Meta Muse',
        color: '#0866FF',
        source: 'unofficial',
        message: String(e.message ?? e),
    }));
}

register({id: 'meta-muse', name: 'Meta Muse', color: '#0866FF', source: 'unofficial', fetch: safeFetch});
