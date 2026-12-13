# Wick — three frontends over one shared set of provider endpoints:
#   just gnome <recipe>      install/enable/prefs/... for the GNOME Shell extension
#   just plasma <recipe>     install/restart/lint/test/... for the Plasma 6 widget
#   just cinnamon <recipe>   install/reload/check/... for the Cinnamon applet
#
# Run `just --list` (or plain `just`) in any directory to see its recipes.

default:
    @just --list

mod gnome 'gnome'
mod plasma 'plasma'
mod cinnamon 'cinnamon'

# Check every frontend: QML parse + provider smoke tests, GNOME package
# build, Cinnamon source parse.
check: plasma::lint plasma::test gnome::zip cinnamon::check

# Remove generated build and check artifacts from every frontend.
clean: plasma::clean gnome::clean cinnamon::clean
