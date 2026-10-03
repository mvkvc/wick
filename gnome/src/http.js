// HTTP transport for the shared provider core, built on libsoup 3. Never
// blocks the Shell main thread — all requests are async via
// send_and_read_async and returned as Promises. The core calls ctx.request
// with {method, url, headers, cookie, body, contentType} and expects
// {status, text}.
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

const _session = new Soup.Session({timeout: 20});

export function request({method = 'GET', url, headers = {}, cookie = null, body = null, contentType = 'application/json'}) {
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
