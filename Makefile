UUID = wick@cloudloom.ai
SCHEMA_ID = org.gnome.shell.extensions.wick
FILES = extension.js prefs.js metadata.json stylesheet.css src schemas

all: zip

schemas/gschemas.compiled: schemas/*.gschema.xml
	glib-compile-schemas schemas/

zip: schemas/gschemas.compiled
	rm -f $(UUID).zip
	zip -r $(UUID).zip $(FILES)

install: zip
	gnome-extensions install --force $(UUID).zip

enable:
	gnome-extensions enable $(UUID)

disable:
	gnome-extensions disable $(UUID)

prefs:
	gnome-extensions prefs $(UUID)

clean:
	rm -f $(UUID).zip schemas/gschemas.compiled

# Run a throwaway nested GNOME Shell in a window for fast iteration without
# touching your real session. Edit code -> `make install` -> restart the nested
# shell. (Wayland: reload-via-relogin is otherwise required.)
nested:
	dbus-run-session -- gnome-shell --nested --wayland

.PHONY: all zip install enable disable prefs clean nested
