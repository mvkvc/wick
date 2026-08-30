// Credential storage via libsecret (GNOME Keyring). Each secret is keyed by an
// account id and stored under this extension's schema. libsecret is a hard
// dependency: store()/clear() return false and lookup() returns null when the
// schema is unavailable or a call throws, so callers can surface the failure
// rather than silently degrading. (The prefs process and the extension process
// are separate, so an in-memory fallback could never deliver a credential to
// the extension — it would only mask the failure with a false "saved" state.)
import Secret from 'gi://Secret';

let _schema = null;
try {
    _schema = new Secret.Schema(
        'org.gnome.shell.extensions.wick',
        Secret.SchemaFlags.NONE,
        {account: Secret.SchemaAttributeType.STRING});
} catch (e) {
    console.warn(`wick: libsecret schema unavailable: ${e}`);
}

export function store(account, value) {
    if (!value)
        return clear(account);
    if (!_schema)
        return false;
    try {
        return Secret.password_store_sync(
            _schema, {account}, Secret.COLLECTION_DEFAULT,
            `Wick: ${account}`, value, null);
    } catch (e) {
        console.warn(`wick: failed to store secret "${account}": ${e}`);
        return false;
    }
}

export function lookup(account) {
    if (!_schema)
        return null;
    try {
        return Secret.password_lookup_sync(_schema, {account}, null);
    } catch (e) {
        console.warn(`wick: failed to lookup secret "${account}": ${e}`);
        return null;
    }
}

export function clear(account) {
    if (!_schema)
        return true;
    try {
        Secret.password_clear_sync(_schema, {account}, null);
        return true;
    } catch (e) {
        console.warn(`wick: failed to clear secret "${account}": ${e}`);
        return false;
    }
}
