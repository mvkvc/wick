// HTTP helpers built on libsoup 3. Never blocks the Shell main thread — all
// requests are async via send_and_read_async and returned as Promises.
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

const _session = new Soup.Session({timeout: 20});

function request({method = 'GET', url, headers = {}, cookie = null, body = null, contentType = 'application/json'}) {
    return new Promise((resolve, reject) => {
        let message;
        try {
            message = new Soup.Message({
                method,
                uri: GLib.Uri.parse(url, GLib.UriFlags.NONE),
            });
        } catch (e) {
            reject(e);
            return;
        }
        for (const [k, v] of Object.entries(headers))
            message.request_headers.append(k, v);
        if (cookie)
            message.request_headers.append('Cookie', cookie);
        if (body) {
            const bytes = new GLib.Bytes(new TextEncoder().encode(body));
            message.set_request_body_from_bytes(contentType, bytes);
        }
        _session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, null, (session, res) => {
            const status = message.get_status();
            try {
                const b = session.send_and_read_finish(res);
                const text = new TextDecoder().decode(b.get_data());
                resolve({status, text});
            } catch (e) {
                reject(e);
            }
        });
    });
}

export function getText(url, headers = {}, cookie = null) {
    return request({method: 'GET', url, headers, cookie}).then(r => {
        if (r.status !== 200)
            throw new Error(`HTTP ${r.status} for ${url}`);
        return r.text;
    });
}

export function getJson(url, headers = {}, cookie = null) {
    return getText(url, headers, cookie).then(JSON.parse);
}

// Raw-text GET returning {status, text} — for endpoints where the status
// itself carries meaning (auth failures, redirects into a login flow).
// Callers interpret the status.
export function getRaw(url, headers = {}, cookie = null) {
    return request({method: 'GET', url, headers, cookie});
}

export function postJson(url, body, headers = {}) {
    return request({method: 'POST', url, headers, body}).then(r => {
        // OAuth token endpoints may return 200; accept 2xx for safety.
        if (r.status < 200 || r.status >= 300)
            throw new Error(`HTTP ${r.status} for ${url}`);
        return JSON.parse(r.text);
    });
}

// Raw-text POST returning {status, text} — for endpoints whose response is
// not a single JSON document (e.g. SSE streams). Callers interpret the status.
export function postText(url, body, headers = {}) {
    return request({method: 'POST', url, headers, body});
}

// Form-encoded POST — used by OAuth token endpoints (e.g. auth.x.ai) that
// reject JSON bodies with HTTP 415.
export function postForm(url, params, headers = {}) {
    // URLSearchParams is a browser API and is not available in GJS.
    const encode = value => encodeURIComponent(String(value)).replace(/%20/g, '+');
    const body = Object.entries(params)
        .map(([key, value]) => `${encode(key)}=${encode(value)}`)
        .join('&');
    return request({method: 'POST', url, headers, body,
        contentType: 'application/x-www-form-urlencoded'}).then(r => {
        if (r.status < 200 || r.status >= 300)
            throw new Error(`HTTP ${r.status} for ${url}`);
        return JSON.parse(r.text);
    });
}
