// HTTP transport for the Cinnamon applet. Copy of the Soup 3 session in
// gnome/src/http.js, written for Cinnamon's importer (no ES modules). The
// desktop pins Soup 3.0 before applets load, so this file does not set
// imports.gi.versions.Soup. The provider core calls request() with
// {method, url, headers, body, contentType} and expects {status, text}.
const GLib = imports.gi.GLib;
const Soup = imports.gi.Soup;

var _session = new Soup.Session({timeout: 20});

function _bytes(text) {
    if (typeof TextEncoder !== 'undefined')
        return new GLib.Bytes(new TextEncoder().encode(text));
    return new GLib.Bytes(imports.byteArray.fromString(text));
}

function _text(bytes) {
    if (!bytes)
        return '';
    const data = bytes.get_data();
    if (typeof TextDecoder !== 'undefined')
        return new TextDecoder().decode(data);
    return imports.byteArray.toString(data);
}

var request = function(opts) {
    const method = opts.method || 'GET';
    const url = opts.url;
    const headers = opts.headers || {};
    const body = opts.body || null;
    const contentType = opts.contentType || 'application/json';
    return new Promise((resolve, reject) => {
        let message;
        try {
            message = new Soup.Message({
                method: method,
                uri: GLib.Uri.parse(url, GLib.UriFlags.NONE),
            });
        } catch (e) {
            reject(e);
            return;
        }
        const names = Object.keys(headers);
        for (let i = 0; i < names.length; i++)
            message.request_headers.append(names[i], headers[names[i]]);
        if (body)
            message.set_request_body_from_bytes(contentType, _bytes(body));
        _session.send_and_read_async(message, GLib.PRIORITY_DEFAULT, null, (session, res) => {
            const status = message.get_status();
            try {
                const b = session.send_and_read_finish(res);
                resolve({status: status, text: _text(b)});
            } catch (e) {
                reject(e);
            }
        });
    });
};
