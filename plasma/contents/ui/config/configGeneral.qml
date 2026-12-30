// Wick settings dialog: refresh interval and the provider entries. The list
// starts empty — "Add provider" appends a row, each row picks its provider
// type from a dropdown, and the same type may be added more than once (two
// subscriptions, each with its own credential).
// Each row is stored as one JSON string in the providerEntries StringList:
//   {"type": "<provider id>", "token": "...", "label": "..."}
//
// All cfg_* access is id-qualified (page.cfg_*) on purpose: inside function
// bodies and Qt.callLater closures the bare identifiers are not reliably
// resolvable in the KCM context — an unqualified read here used to throw
// "cfg_providerOrder is not defined", which killed the whole page and left
// the dialog with nothing but About/Shortcuts.
import QtQuick
import QtQuick.Controls as QQC2
import QtQuick.Layouts
import org.kde.kcmutils as KCM
import org.kde.kirigami as Kirigami

import "../lib/Providers.js" as Providers

KCM.SimpleKCM {
    id: page

    property int cfg_refreshInterval: 300
    property var cfg_providerEntries: []

    readonly property var providerMeta: Providers.all().map(p => ({
        id: p.id, name: p.name,
        cliLogin: {
            'openai-codex': 'codex',
            'claude': 'claude',
            'x': 'grok',
            'meta-muse': 'muse',
            'devin': 'devin',
        }[p.id],
    })).sort((a, b) => a.name.localeCompare(b.name))

    function metaById(id) {
        return providerMeta.find(m => m.id === id) ?? null;
    }

    // Local working copy — [{type, token, label}]. Written back to
    // cfg_providerEntries on every change so the dialog's OK/Apply persists.
    property var entries: []

    function persist() {
        page.cfg_providerEntries = page.entries.map(e => JSON.stringify(e));
    }

    // Token/label edits mutate the row object in place and persist WITHOUT
    // reassigning page.entries — reassigning would rebuild every delegate
    // and steal focus from the field being typed in (no change signal on a
    // plain object property means no binding re-evaluates either).
    function setEntryField(index, field, value) {
        page.entries[index][field] = value;
        page.persist();
    }

    // Structural changes (add/remove/reorder/type change) go through here:
    // replace + persist so the Repeater rebuilds its delegates.
    function replaceEntries(list) {
        page.entries = list;
        page.persist();
    }

    function addEntry() {
        // Always start new rows on the first provider (ChatGPT); the
        // dropdown is right there to change it.
        page.replaceEntries(page.entries.concat([
            {type: Providers.KNOWN_IDS[0], token: "", label: ""}]));
    }

    function removeEntry(index) {
        const list = page.entries.slice();
        list.splice(index, 1);
        page.replaceEntries(list);
    }

    function move(from, to) {
        if (to < 0 || to >= page.entries.length)
            return;
        const list = page.entries.slice();
        const e = list.splice(from, 1)[0];
        list.splice(to, 0, e);
        page.replaceEntries(list);
    }

    // Seed the working list from config. Deferred once: the config loader
    // pushes the real values into the cfg_ properties right after creation.
    function initFromConfig() {
        const list = [];
        for (const s of (page.cfg_providerEntries ?? [])) {
            let o = null;
            try { o = JSON.parse(s); } catch (e) {}
            if (o && typeof o.type === "string" && page.metaById(o.type))
                list.push({type: o.type, token: String(o.token ?? ""),
                           label: String(o.label ?? "")});
        }
        page.entries = list;
        intervalBox.currentIndex = intervalBox.indexOfValue(page.cfg_refreshInterval);
    }

    Component.onCompleted: Qt.callLater(page.initFromConfig)

    ColumnLayout {
        spacing: Kirigami.Units.largeSpacing

        Kirigami.FormLayout {
            Layout.fillWidth: true

            QQC2.ComboBox {
                id: intervalBox
                Kirigami.FormData.label: "Refresh every:"
                textRole: "label"
                valueRole: "value"
                model: [
                    {label: "1 minute", value: 60},
                    {label: "5 minutes", value: 300},
                    {label: "10 minutes", value: 600},
                    {label: "15 minutes", value: 900},
                    {label: "20 minutes", value: 1200},
                    {label: "30 minutes", value: 1800},
                    {label: "1 hour", value: 3600},
                ]
                onActivated: page.cfg_refreshInterval = currentValue
            }
        }

        Kirigami.Separator {
            Layout.fillWidth: true
        }

        QQC2.Label {
            Layout.fillWidth: true
            text: "Providers"
            font.bold: true
        }

        QQC2.Label {
            Layout.fillWidth: true
            text: page.entries.length === 0
                ? "Add a provider to show its usage in Wick."
                : "Use the arrows to reorder providers. Add labels to tell multiple accounts apart."
            wrapMode: Text.WordWrap
            color: Kirigami.Theme.disabledTextColor
        }

        Repeater {
            model: page.entries

            delegate: RowLayout {
                id: row
                required property int index
                required property var modelData  // {type, token, label}

                readonly property var meta: page.metaById(row.modelData.type)
                readonly property bool antigravityCli:
                    row.modelData.type === 'antigravity' ||
                    row.modelData.type === 'antigravity-3p'

                Layout.fillWidth: true
                spacing: Kirigami.Units.smallSpacing

                QQC2.ComboBox {
                    id: typeBox
                    textRole: "name"
                    Accessible.name: "Provider"
                    model: page.providerMeta
                    // Index computed from the model array directly — NOT
                    // ComboBox.indexOfValue(): that binding has no tracked
                    // dependency on `model`, evaluates once before the model
                    // is ready, and stuck every row on the first entry
                    // in the dropdown. page.providerMeta is referenced explicitly, so
                    // the binding re-evaluates properly.
                    currentIndex: {
                        const idx = page.providerMeta.findIndex(
                            m => m.id === row.modelData.type);
                        return idx < 0 ? 0 : idx;
                    }
                    Layout.preferredWidth: Kirigami.Units.gridUnit * 8.5
                    onActivated: {
                        // Structural change: persist, then reassign so the
                        // credential placeholder follows the new type.
                        page.setEntryField(row.index, "type",
                                           page.providerMeta[typeBox.currentIndex].id);
                        page.entries = page.entries.slice();
                    }
                }
                QQC2.TextField {
                    Layout.preferredWidth: Kirigami.Units.gridUnit * 6
                    placeholderText: "Label (optional)"
                    Accessible.name: "Provider label"
                    text: row.modelData.label
                    onTextEdited: page.setEntryField(row.index, "label", text)
                }
                QQC2.TextField {
                    Layout.fillWidth: true
                    visible: !row.antigravityCli
                    echoMode: TextInput.Password
                    Accessible.name: "Provider token or API key"
                    placeholderText: row.meta.cliLogin
                        ? "optional - uses " + row.meta.cliLogin + " login"
                        : {
                            'zai': "coding-plan token",
                            'ollama': "Ollama API key",
                            'opencode-go': "OpenCode API key (sk-…)",
                            'minimax': "MiniMax API key",
                            'vercel': "Vercel AI Gateway API key",
                            'synthetic': "Synthetic API key (syn_…)",
                        }[row.modelData.type] ?? ""
                    text: row.modelData.token
                    onTextEdited: page.setEntryField(row.index, "token", text)
                }
                QQC2.Label {
                    Layout.fillWidth: true
                    visible: row.antigravityCli
                    text: "Sign in with agy"
                }
                QQC2.ToolButton {
                    icon.name: "go-up"
                    Accessible.name: "Move provider up"
                    enabled: row.index > 0
                    onClicked: page.move(row.index, row.index - 1)
                    QQC2.ToolTip.text: "Move up"
                    QQC2.ToolTip.visible: hovered
                }
                QQC2.ToolButton {
                    icon.name: "go-down"
                    Accessible.name: "Move provider down"
                    enabled: row.index < page.entries.length - 1
                    onClicked: page.move(row.index, row.index + 1)
                    QQC2.ToolTip.text: "Move down"
                    QQC2.ToolTip.visible: hovered
                }
                QQC2.ToolButton {
                    icon.name: "list-remove"
                    Accessible.name: "Remove provider"
                    onClicked: page.removeEntry(row.index)
                    QQC2.ToolTip.text: "Remove"
                    QQC2.ToolTip.visible: hovered
                }
            }
        }

        QQC2.Button {
            icon.name: "list-add"
            text: "Add provider"
            onClicked: page.addEntry()
        }
    }
}
