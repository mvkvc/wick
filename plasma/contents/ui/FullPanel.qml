// Full (popup) representation: the 5h / weekly / monthly breakdown per
// provider, with the provider's own window labels, reset times, error
// surfacing, a Refresh-now action and a shortcut into the settings dialog.
import QtQuick
import QtQuick.Window
import QtQuick.Layouts
import org.kde.plasma.components as PlasmaComponents3
import org.kde.plasma.extras as PlasmaExtras
import org.kde.kirigami as Kirigami

PlasmaExtras.Representation {
    id: root

    property var usages: []
    property string updatedText: ""

    signal refreshRequested()
    signal configureRequested()

    // Plasma 6 popup sizing: attached Layout properties on the root, not
    // preferredWidth/preferredHeight (removed from Representation).
    Layout.preferredWidth: Kirigami.Units.gridUnit * 30
    Layout.preferredHeight: Math.min(
        contentCol.implicitHeight + footer.implicitHeight + Kirigami.Units.gridUnit * 4,
        Screen.desktopAvailableHeight - Kirigami.Units.gridUnit * 6)

    // Semantic slot names → fallback labels (the `current` slot drives the
    // panel bar; providers without a 5h window put their own quota there, so
    // the provider's own label always wins when it has one).
    function windowRows(u) {
        const defaults = {current: "5h", weekly: "Weekly", monthly: "Monthly"};
        const rows = [];
        for (const key of ['current', 'weekly', 'monthly']) {
            const w = u.windows[key];
            if (!w)
                continue;
            const name = w.label ?? defaults[key];
            const pct = w.percent != null ? Math.round(w.percent) + "%" : "—";
            let text = name + ": " + pct;
            if (w.resetsAt) {
                const d = new Date(w.resetsAt);
                if (!isNaN(d.getTime()))
                    text += "  ·  resets " + d.toLocaleString();
            }
            rows.push({text: text});
        }
        return rows;
    }

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Kirigami.Units.gridUnit
        spacing: Kirigami.Units.smallSpacing

        PlasmaComponents3.ScrollView {
            id: scroller
            Layout.fillWidth: true
            Layout.fillHeight: true

            ColumnLayout {
                id: contentCol
                width: scroller.availableWidth
                spacing: Kirigami.Units.largeSpacing

                PlasmaComponents3.Label {
                    Layout.fillWidth: true
                    visible: root.usages.length === 0
                    text: "Open settings to add a provider."
                    wrapMode: Text.WordWrap
                    color: Kirigami.Theme.disabledTextColor
                }

                Repeater {
                    model: root.usages

                    delegate: ColumnLayout {
                        id: section
                        required property var modelData
                        readonly property var usage: modelData

                        Layout.fillWidth: true
                        spacing: 2

                        PlasmaComponents3.Label {
                            Layout.fillWidth: true
                            // entryLabel (optional, set per row in settings)
                            // comes first so duplicate provider rows — two
                            // subscriptions of the same type — stay apart.
                            text: section.usage.name
                                + (section.usage.entryLabel
                                    ? " (" + section.usage.entryLabel + ")" : "")
                                + (section.usage.plan ? " · " + section.usage.plan : "")
                            textFormat: Text.PlainText
                            font.bold: true
                            elide: Text.ElideRight
                        }
                        PlasmaComponents3.Label {
                            Layout.fillWidth: true
                            visible: !!section.usage.error || !!section.usage.summary
                            text: section.usage.error ? "⚠ " + section.usage.error : (section.usage.summary ?? "")
                            textFormat: Text.PlainText
                            color: Kirigami.Theme.disabledTextColor
                            wrapMode: Text.WordWrap
                        }
                        Repeater {
                            model: section.usage.error ? [] : root.windowRows(section.usage)
                            delegate: PlasmaComponents3.Label {
                                required property var modelData
                                Layout.fillWidth: true
                                text: modelData.text
                                wrapMode: Text.WordWrap
                            }
                        }
                    }
                }
            }
        }

        RowLayout {
            id: footer
            Layout.fillWidth: true

            PlasmaComponents3.Label {
                Layout.fillWidth: true
                text: root.updatedText
                color: Kirigami.Theme.disabledTextColor
                elide: Text.ElideRight
            }
            PlasmaComponents3.Button {
                icon.name: "configure"
                text: "Settings"
                onClicked: root.configureRequested()
            }
            PlasmaComponents3.Button {
                icon.name: "view-refresh"
                text: "Refresh"
                onClicked: root.refreshRequested()
            }
        }
    }
}
