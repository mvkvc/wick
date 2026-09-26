// Config page index for the applet config dialog. In Plasma 6 this file is a
// ConfigModel, not the page itself: each ConfigCategory points at a page QML
// in this directory (the KCModule with the cfg_* properties). A non-ConfigModel
// root here is silently discarded, leaving the dialog with only the global
// About/Shortcuts pages.
import org.kde.plasma.configuration

ConfigModel {
    ConfigCategory {
        name: "General"
        icon: "preferences-system"
        // Sources resolve against the applet's contents/ui/ directory (the
        // stock convention: pages live in contents/ui/config/).
        source: "config/configGeneral.qml"
    }
}
