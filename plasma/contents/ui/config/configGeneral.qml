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
        id: p.id, name: p.name, source: p.source,
        optional: p.id === 'openai-codex' || p.id === 'supergrok' || p.id === 'meta-muse',
        // Balance-only rows: an optional target turns the balance into a
        // draining bar (balance at target = empty, 0 = full grey).
        hasTarget: p.id === 'deepseek',
    }))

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
        // Always start new rows on the first provider (OpenAI Codex); the
        // dropdown is right there to change it.
        page.replaceEntries(page.entries.concat([
            {type: Providers.KNOWN_IDS[0], token: "", label: "", target: ""}]));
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
                           label: String(o.label ?? ""),
                           target: String(o.target ?? "")});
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
            text: "Providers — start empty: add the ones you use, log in, and " +
                  "order with the arrows. The same provider can be added more " +
                  "than once (e.g. two Z.ai plans); give each a label to tell " +
                  "them apart. Codex / SuperGrok / Muse prefer the CLI's own " +
                  "login file; the field is a fallback."
            wrapMode: Text.WordWrap
            Layout.fillWidth: true
            color: Kirigami.Theme.disabledTextColor
        }

        QQC2.Label {
            visible: page.entries.length === 0
            text: "No providers configured yet — add one below."
            Layout.fillWidth: true
            color: Kirigami.Theme.disabledTextColor
        }

        Repeater {
            model: page.entries

            delegate: RowLayout {
                id: row
                required property int index
                required property var modelData  // {type, token, label}

                readonly property var meta: page.metaById(row.modelData.type)

                Layout.fillWidth: true
                spacing: Kirigami.Units.smallSpacing

                QQC2.ComboBox {
                    id: typeBox
                    textRole: "name"
                    model: page.providerMeta
                    // Index computed from the model array directly — NOT
                    // ComboBox.indexOfValue(): that binding has no tracked
                    // dependency on `model`, evaluates once before the model
                    // is ready, and stuck every row on the first entry
                    // (Codex). page.providerMeta is referenced explicitly, so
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
                    text: row.modelData.label
                    onTextEdited: page.setEntryField(row.index, "label", text)
                }
                QQC2.TextField {
                    Layout.fillWidth: true
                    echoMode: TextInput.Password
                    placeholderText: row.meta.optional
                        ? "optional — uses the CLI login"
                        : {
                            'cursor': "log in at cursor.com in your browser",
                            'zai': "coding-plan token",
                            'ollama': "API key from ollama.com/settings/keys",
                            'opencode-go': "opencode-go API key (sk-…)",
                            'xiaomi-mimo': "log in at platform.xiaomimimo.com in your browser",
                            'minimax': "API key from platform.minimax.io",
                            'deepseek': "API key from platform.deepseek.com",
                        }[row.modelData.type] ?? ""
                    text: row.modelData.token
                    onTextEdited: page.setEntryField(row.index, "token", text)
                }
                QQC2.TextField {
                    Layout.preferredWidth: Kirigami.Units.gridUnit * 4
                    visible: row.meta.hasTarget
                    placeholderText: "Target (optional)"
                    text: row.modelData.target
                    onTextEdited: page.setEntryField(row.index, "target", text)
                }
                QQC2.ToolButton {
                    icon.name: "go-up"
                    enabled: row.index > 0
                    onClicked: page.move(row.index, row.index - 1)
                    QQC2.ToolTip.text: "Move up"
                    QQC2.ToolTip.visible: hovered
                }
                QQC2.ToolButton {
                    icon.name: "go-down"
                    enabled: row.index < page.entries.length - 1
                    onClicked: page.move(row.index, row.index + 1)
                    QQC2.ToolTip.text: "Move down"
                    QQC2.ToolTip.visible: hovered
                }
                QQC2.ToolButton {
                    icon.name: "list-remove"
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
