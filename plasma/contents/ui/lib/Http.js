// HTTP helpers built on QML's XMLHttpRequest (the QML engine has no other
// network API). Everything is async and Promise-based, so the plasmoid UI
// thread never blocks. No CORS applies — this is not a browser context.
.pragma library

var TIMEOUT_MS = 20000;

// {method, url, headers, cookie, body, contentType} -> Promise<{status, text}>
function request(opts) {
    return new Promise(function(resolve, reject) {
        var xhr = new XMLHttpRequest();
        try {
            xhr.open(opts.method || 'GET', opts.url, true);
        } catch (e) {
            reject(e);
            return;
        }
        xhr.timeout = TIMEOUT_MS;

        var headers = {};
        var k;
        for (k in opts.headers)
            headers[k] = opts.headers[k];
        if (opts.body != null && !('Content-Type' in headers))
            headers['Content-Type'] = opts.contentType || 'application/json';
        for (k in headers)
            xhr.setRequestHeader(k, headers[k]);
        if (opts.cookie)
            xhr.setRequestHeader('Cookie', opts.cookie);

        xhr.onload = function() {
            resolve({status: xhr.status, text: xhr.responseText});
        };
        xhr.onerror = function() {
            reject(new Error('Network error for ' + opts.url));
        };
        xhr.ontimeout = function() {
            reject(new Error('Request timed out: ' + opts.url));
        };
        xhr.onabort = function() {
            reject(new Error('Request aborted: ' + opts.url));
        };
        if (opts.body != null)
            xhr.send(opts.body);
        else
            xhr.send(null);
    });
}

function getText(url, headers, cookie) {
    return request({method: 'GET', url: url, headers: headers || {}, cookie: cookie || null})
        .then(function(r) {
            if (r.status !== 200)
                throw new Error('HTTP ' + r.status + ' for ' + url);
            return r.text;
        });
}

function getJson(url, headers, cookie) {
    return getText(url, headers, cookie).then(JSON.parse);
}

// Raw GET returning {status, text} — for endpoints where the status itself
// carries meaning (auth failures, redirects into a login flow).
function getRaw(url, headers, cookie) {
    return request({method: 'GET', url: url, headers: headers || {}, cookie: cookie || null});
}

function postJson(url, body, headers) {
    return request({method: 'POST', url: url, headers: headers || {}, body: body})
        .then(function(r) {
            // OAuth token endpoints may return 200; accept 2xx for safety.
            if (r.status < 200 || r.status >= 300)
                throw new Error('HTTP ' + r.status + ' for ' + url);
            return JSON.parse(r.text);
        });
}

// Raw POST returning {status, text} — for responses that are not a single
// JSON document (e.g. SSE streams). Callers interpret the status.
function postText(url, body, headers) {
    return request({method: 'POST', url: url, headers: headers || {}, body: body});
}

// Form-encoded POST — used by OAuth token endpoints (e.g. auth.x.ai) that
// reject JSON bodies with HTTP 415.
function postForm(url, params, headers) {
    var encode = function(value) {
        return encodeURIComponent(String(value)).replace(/%20/g, '+');
    };
    var pairs = [];
    for (var key in params)
        pairs.push(encode(key) + '=' + encode(params[key]));
    return request({method: 'POST', url: url, headers: headers || {},
        body: pairs.join('&'), contentType: 'application/x-www-form-urlencoded'})
        .then(function(r) {
            if (r.status < 200 || r.status >= 300)
                throw new Error('HTTP ' + r.status + ' for ' + url);
            return JSON.parse(r.text);
        });
}
