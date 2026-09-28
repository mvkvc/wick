// Wick settings dialog: refresh interval, Z.ai host, and one row per provider
// with an enable checkbox, credential field (masked) and up/down ordering.
// The cfg_* properties are auto-bound to the config keys in config/main.xml.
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
    property string cfg_zaiHost: "https://api.z.ai"
    property var cfg_providerOrder: []
    property var cfg_enabledProviders: []
    property string cfg_tokenOpenaiCodex: ""
    property string cfg_tokenSupergrok: ""
    property string cfg_tokenCursor: ""
    property string cfg_tokenZai: ""
    property string cfg_tokenOllama: ""
    property string cfg_tokenOpencodeGo: ""
    property string cfg_tokenMetaMuse: ""
    property string cfg_tokenXiaomiMimo: ""

    // provider id -> cfg_ property suffix for its credential
    readonly property var tokenKeys: ({
        'openai-codex': 'OpenaiCodex',
        'supergrok': 'Supergrok',
        'cursor': 'Cursor',
        'zai': 'Zai',
        'ollama': 'Ollama',
        'opencode-go': 'OpencodeGo',
        'meta-muse': 'MetaMuse',
        'xiaomi-mimo': 'XiaomiMimo',
    })

    readonly property var providerMeta: Providers.all().map(p => ({
        id: p.id, name: p.name, source: p.source,
        optional: p.id === 'openai-codex' || p.id === 'supergrok' || p.id === 'meta-muse',
    }))

    function metaById(id) {
        return providerMeta.find(m => m.id === id) ?? {id: id, name: id, source: ''};
    }

    function tokenFor(id) {
        return page["cfg_token" + tokenKeys[id]] ?? "";
    }

    function setToken(id, value) {
        page["cfg_token" + tokenKeys[id]] = value;
    }

    // Local working copies — written back to cfg_* on every change so the
    // dialog's OK/Apply persists them.
    property var orderList: []
    property var enabledList: []

    function setEnabled(id, on) {
        const list = page.enabledList.slice();
        const i = list.indexOf(id);
        if (on && i < 0)
            list.push(id);
        if (!on && i >= 0)
            list.splice(i, 1);
        page.enabledList = list;
        page.cfg_enabledProviders = list;
    }

    function move(from, to) {
        const list = page.orderList.slice();
        if (to < 0 || to >= list.length)
            return;
        const id = list.splice(from, 1)[0];
        list.splice(to, 0, id);
        page.orderList = list;
        page.cfg_providerOrder = list;
    }

    // Seed the working lists from config. Deferred once: the config loader
    // pushes the real values into the cfg_ properties right after creation.
    function initFromConfig() {
        const order = (page.cfg_providerOrder && page.cfg_providerOrder.length)
            ? page.cfg_providerOrder.slice() : Providers.KNOWN_IDS.slice();
        Providers.KNOWN_IDS.forEach(id => {
            if (!order.includes(id))
                order.push(id);
        });
        page.orderList = order;
        page.enabledList = (page.cfg_enabledProviders && page.cfg_enabledProviders.length)
            ? page.cfg_enabledProviders.slice() : Providers.KNOWN_IDS.slice();
        intervalBox.currentIndex = intervalBox.indexOfValue(page.cfg_refreshInterval);
        zaiHostBox.currentIndex = zaiHostBox.indexOfValue(page.cfg_zaiHost);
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

        Kirigami.FormLayout {
            Layout.fillWidth: true

            QQC2.ComboBox {
                id: zaiHostBox
                Kirigami.FormData.label: "Z.ai host:"
                textRole: "label"
                valueRole: "value"
                model: [
                    {label: "International (api.z.ai)", value: "https://api.z.ai"},
                    {label: "Mainland (open.bigmodel.cn)", value: "https://open.bigmodel.cn"},
                ]
                onActivated: page.cfg_zaiHost = currentValue
            }
        }

        Kirigami.Separator {
            Layout.fillWidth: true
        }

        QQC2.Label {
            text: "Providers — enable, log in, and order with the arrows. " +
                  "Codex / SuperGrok / Muse prefer the CLI's own login file; the field is a fallback."
            wrapMode: Text.WordWrap
            Layout.fillWidth: true
            color: Kirigami.Theme.disabledTextColor
        }

        Repeater {
            model: page.orderList

            delegate: RowLayout {
                id: row
                required property int index
                required property var modelData  // provider id

                readonly property var meta: page.metaById(row.modelData)

                Layout.fillWidth: true
                spacing: Kirigami.Units.smallSpacing

                QQC2.CheckBox {
                    checked: page.enabledList.includes(row.modelData)
                    onToggled: page.setEnabled(row.modelData, checked)
                }
                QQC2.Label {
                    text: row.meta.name
                    Layout.preferredWidth: Kirigami.Units.gridUnit * 8
                    elide: Text.ElideRight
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
                        }[row.modelData] ?? ""
                    text: page.tokenFor(row.modelData)
                    onTextEdited: page.setToken(row.modelData, text)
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
                    enabled: row.index < page.orderList.length - 1
                    onClicked: page.move(row.index, row.index + 1)
                    QQC2.ToolTip.text: "Move down"
                    QQC2.ToolTip.visible: hovered
                }
            }
        }
    }
}
