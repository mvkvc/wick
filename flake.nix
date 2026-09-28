{
  description = "Wick — coding-agent token usage panel applets (GNOME Shell + KDE Plasma)";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" ];
      forAllSystems = f:
        nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = with pkgs; [
            just

            # gnome/ — GNOME Shell extension dev
            gjs                   # syntax/import checks of the GJS sources
            glib                  # glib-compile-schemas
            gobject-introspection # typelib lookup helpers
            libsoup_3             # runtime typelibs (gi://Soup)
            libsecret             # runtime typelibs (gi://Secret)
            zip

            # plasma/ — Plasma 6 widget dev
            kdePackages.qtdeclarative  # qmldom (parse), qmllint, qmltestrunner
            uv                         # runs the shared provider agent (PEP 723 deps) and its tests
          ];

          # Let gjs resolve gi:// imports of the extension's runtime deps.
          GI_TYPELIB_PATH = pkgs.lib.makeSearchPath "lib/girepository-1.0" [
            pkgs.glib
            pkgs.gobject-introspection
            pkgs.libsoup_3
            pkgs.libsecret
          ];
        };
      });

      formatter = forAllSystems (pkgs: pkgs.nixfmt-rfc-style);
    };
}
