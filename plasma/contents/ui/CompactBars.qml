// Compact panel representation: one thin vertical bar per configured
// provider — fill height = usage percent, green below 70%, yellow at 70+,
// full grey when any window is capped. Click opens the popup; when nothing
// is configured yet, click opens the settings dialog instead.
import QtQuick
import QtQuick.Layouts
import org.kde.plasma.plasmoid
import org.kde.kirigami as Kirigami

MouseArea {
    id: root

    property var barsModel: []
    readonly property bool isEmpty: !barsModel || barsModel.length === 0

    // +4px total padding: the panel contributes 15px on its own (measured),
    // so this lands the visual gap to the neighbouring applet at 18px.
    implicitWidth: isEmpty
        ? emptyIcon.implicitWidth + Kirigami.Units.smallSpacing * 2
        : row.implicitWidth + 4
    implicitHeight: Math.max(
        Kirigami.Units.gridUnit * 1.3,
        isEmpty ? emptyIcon.implicitHeight : row.implicitHeight) + Kirigami.Units.smallSpacing

    // The panel sizes the applet cell from the compact representation's
    // attached Layout hints, not from implicitWidth — without these the bars
    // row stays wider than the default cell and paints over the neighbour.
    Layout.minimumWidth: root.implicitWidth
    Layout.preferredWidth: root.implicitWidth

    // Open the applet config dialog. Plasmoid.action() is not callable on the
    // runtime Applet object (TypeError every click) — internalAction is the
    // C++ invokable; guard both so a missing action degrades to the popup.
    function openConfigure() {
        let a = null;
        if (typeof Plasmoid.internalAction === "function")
            a = Plasmoid.internalAction("configure");
        if (!a && typeof Plasmoid.action === "function")
            a = Plasmoid.action("configure");
        if (a)
            a.trigger();
        else
            Plasmoid.expanded = true;
    }

    onClicked: {
        if (isEmpty)
            openConfigure();
        else
            Plasmoid.expanded = true;
    }

    Kirigami.Icon {
        id: emptyIcon
        anchors.centerIn: parent
        source: "configure"
        implicitWidth: Kirigami.Units.iconSizes.small
        implicitHeight: Kirigami.Units.iconSizes.small
        visible: root.isEmpty
    }

    Row {
        id: row
        anchors.centerIn: parent
        spacing: Kirigami.Units.smallSpacing
        visible: !root.isEmpty

        Repeater {
            model: root.barsModel

            delegate: Item {
                id: bar
                required property var modelData

                readonly property real pct: {
                    const p = Number(modelData.percent);
                    return Number.isFinite(p) ? Math.max(0, Math.min(100, p)) : 0;
                }
                readonly property bool showFill:
                    modelData.percent !== null && modelData.percent !== undefined
                readonly property color fillColor: modelData.blocked
                    ? "#888888" : (pct >= 70 ? "#f5c211" : "#26a269")

                width: Math.round(Kirigami.Units.gridUnit * 0.45)
                height: Math.round(Kirigami.Units.gridUnit * 1.3)

                // Track stays visible at 0% fill so a configured provider
                // with an empty 5h window reads as "used nothing", not as a
                // missing bar.
                Rectangle {
                    anchors.fill: parent
                    radius: width / 2
                    color: Qt.alpha(Kirigami.Theme.textColor, 0.25)
                    border.width: 1
                    border.color: Qt.alpha(Kirigami.Theme.textColor, 0.35)
                }
                Rectangle {
                    anchors.left: parent.left
                    anchors.right: parent.right
                    anchors.bottom: parent.bottom
                    height: parent.height * bar.pct / 100
                    radius: width / 2
                    color: bar.fillColor
                    visible: bar.showFill
                }
            }
        }
    }
}
