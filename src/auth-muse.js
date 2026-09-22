// Reads the Muse Code CLI's credentials from ~/.config/muse/auth.json so we
// never have to store or prompt for the user's password. Only the `api_key`
// (`LLM|…`) is accepted by api.meta.ai/v1/responses — the OAuth access_token
// (`dca:…`) is rejected there with 401 invalid_api_key (verified live), so the
// key is what the provider sends. No refresh flow: the CLI refreshes the key
// on its own use, and a rejected key surfaces as "run `muse login`".
import GLib from 'gi://GLib';

const AUTH_PATH = `${GLib.get_home_dir()}/.config/muse/auth.json`;

export function authExists() {
    return GLib.file_test(AUTH_PATH, GLib.FileTest.EXISTS);
}

function readAuthFile() {
    const [ok, contents] = GLib.file_get_contents(AUTH_PATH);
    if (!ok)
        return null;
    try {
        return JSON.parse(new TextDecoder().decode(contents));
    } catch {
        return null;
    }
}

// {apiKey, baseUrl} — baseUrl falls back to the CLI's default API base.
export function getAccount() {
    const auth = readAuthFile();
    if (!auth)
        return null;
    // Muse Code stores credentials per provider under a `providers` object.
    const meta = auth.providers?.meta ?? {};
    return {
        apiKey: meta.api_key ?? null,
        accessToken: meta.access_token ?? null,
        baseUrl: meta.api_base_url ?? 'https://api.meta.ai/v1',
    };
}
