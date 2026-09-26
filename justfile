# Wick — two frontends over one shared set of provider endpoints:
#   just gnome <recipe>    install/enable/prefs/... for the GNOME Shell extension
#   just plasma <recipe>   install/restart/lint/test/... for the Plasma 6 widget
#
# Run `just --list` (or plain `just`) in any directory to see its recipes.

default:
    @just --list

mod gnome 'gnome'
mod plasma 'plasma'

# Check both frontends: QML parse + provider smoke tests, GNOME package build.
check: plasma::lint plasma::test gnome::zip
