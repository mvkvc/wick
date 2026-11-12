// Parse the Cinnamon applet sources with gjs. Does not import them: a
// Cinnamon process is what resolves `imports`. Run from cinnamon/ after
// `just core` has written providersCore.js.
const GLib = imports.gi.GLib;
const System = imports.system;

const files = [
    'wick@cloudloom.ai/applet.js',
    'wick@cloudloom.ai/http.js',
    'wick@cloudloom.ai/providersCore.js',
];

let failed = false;
for (let i = 0; i < files.length; i++) {
    const rel = files[i];
    let ok = false;
    let bytes = null;
    try {
        [ok, bytes] = GLib.file_get_contents(rel);
    } catch (e) {
        printerr('PARSE-FAIL ' + rel + ': ' + e);
        failed = true;
        continue;
    }
    if (!ok) {
        printerr('PARSE-FAIL ' + rel + ': unreadable');
        failed = true;
        continue;
    }
    const src = new TextDecoder().decode(bytes);
    try {
        new Function(src);
        print('PARSE-OK ' + rel);
    } catch (e) {
        printerr('PARSE-FAIL ' + rel + ': ' + e);
        failed = true;
    }
}

System.exit(failed ? 1 : 0);
