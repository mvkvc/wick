{
  description = "Wick — coding-agent quota and API credit panel applets (GNOME Shell, KDE Plasma, Cinnamon)";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { self, nixpkgs }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
      ];
      forAllSystems = f: nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});

      plasmaMeta = builtins.fromJSON (builtins.readFile ./plasma/metadata.json);
      gnomeMeta = builtins.fromJSON (builtins.readFile ./gnome/metadata.json);
      cinnamonDir = ./cinnamon + "/wick@cloudloom.ai";
      cinnamonMeta = builtins.fromJSON (builtins.readFile (cinnamonDir + "/metadata.json"));

      mkPlasma =
        pkgs:
        let
          fs = pkgs.lib.fileset;
        in
        pkgs.stdenvNoCC.mkDerivation {
          pname = "wick-plasma";
          version = plasmaMeta.KPlugin.Version;

          src = fs.toSource {
            root = ./.;
            fileset = fs.difference (fs.unions [
              ./plasma/metadata.json
              ./plasma/contents
              ./shared/providers-core.js
            ]) (fs.maybeMissing ./plasma/contents/ui/lib/providers-core.js);
          };

          dontBuild = true;

          installPhase = ''
            runHook preInstall
            dest="$out/share/plasma/plasmoids/${plasmaMeta.KPlugin.Id}"
            mkdir -p "$dest"
            cp -r plasma/metadata.json plasma/contents "$dest/"
            cp shared/providers-core.js "$dest/contents/ui/lib/providers-core.js"
            runHook postInstall
          '';

          passthru = {
            plasmoidId = plasmaMeta.KPlugin.Id;
          };

          meta = {
            description = "Wick KDE Plasma 6 widget for tracking coding-agent quotas and API credit balances";
            homepage = plasmaMeta.KPlugin.Website;
            platforms = pkgs.lib.platforms.linux;
          };
        };

      mkGnome =
        pkgs:
        let
          fs = pkgs.lib.fileset;
        in
        pkgs.stdenvNoCC.mkDerivation {
          pname = "wick-gnome";
          version = gnomeMeta."version-name";

          src = fs.toSource {
            root = ./.;
            fileset =
              fs.difference
                (fs.unions [
                  ./gnome/extension.js
                  ./gnome/prefs.js
                  ./gnome/metadata.json
                  ./gnome/stylesheet.css
                  ./gnome/src
                  ./gnome/schemas
                  ./shared/providers-core.js
                ])
                (
                  fs.unions [
                    (fs.maybeMissing ./gnome/src/providers-core.js)
                    (fs.maybeMissing ./gnome/schemas/gschemas.compiled)
                  ]
                );
          };

          nativeBuildInputs = [ pkgs.glib ];

          buildPhase = ''
            runHook preBuild
            cp shared/providers-core.js gnome/src/providers-core.js
            printf '\nexport default wickProvidersCore;\n' >> gnome/src/providers-core.js
            glib-compile-schemas gnome/schemas
            runHook postBuild
          '';

          installPhase = ''
            runHook preInstall
            dest="$out/share/gnome-shell/extensions/${gnomeMeta.uuid}"
            mkdir -p "$dest"
            cp -r gnome/extension.js gnome/prefs.js gnome/metadata.json gnome/stylesheet.css gnome/src gnome/schemas "$dest/"
            runHook postInstall
          '';

          passthru = {
            extensionUuid = gnomeMeta.uuid;
          };

          meta = {
            description = "Wick GNOME Shell extension for tracking coding-agent quotas and API credit balances";
            homepage = gnomeMeta.url;
            platforms = pkgs.lib.platforms.linux;
          };
        };

      mkCinnamon =
        pkgs:
        let
          fs = pkgs.lib.fileset;
        in
        pkgs.stdenvNoCC.mkDerivation {
          pname = "wick-cinnamon";
          version = cinnamonMeta.version;

          src = fs.toSource {
            root = ./.;
            fileset = fs.difference (fs.unions [
              cinnamonDir
              ./shared/providers-core.js
            ]) (fs.maybeMissing (cinnamonDir + "/providersCore.js"));
          };

          dontBuild = true;

          installPhase = ''
            runHook preInstall
            dest="$out/share/cinnamon/applets/${cinnamonMeta.uuid}"
            mkdir -p "$dest"
            cp cinnamon/${cinnamonMeta.uuid}/metadata.json \
               cinnamon/${cinnamonMeta.uuid}/settings-schema.json \
               cinnamon/${cinnamonMeta.uuid}/applet.js \
               cinnamon/${cinnamonMeta.uuid}/http.js \
               cinnamon/${cinnamonMeta.uuid}/stylesheet.css "$dest/"
            cp shared/providers-core.js "$dest/providersCore.js"
            runHook postInstall
          '';

          passthru = {
            appletUuid = cinnamonMeta.uuid;
          };

          meta = {
            description = "Wick Cinnamon applet for tracking coding-agent quotas and API credit balances";
            homepage = "https://github.com/mvkvc/wick";
            platforms = pkgs.lib.platforms.linux;
          };
        };
    in
    {
      packages = forAllSystems (pkgs: {
        plasma = mkPlasma pkgs;
        gnome = mkGnome pkgs;
        cinnamon = mkCinnamon pkgs;
      });

      overlays.default = final: _prev: {
        wick-plasma = mkPlasma final;
        wick-gnome = mkGnome final;
        wick-cinnamon = mkCinnamon final;
      };

      nixosModules = {
        plasma =
          {
            config,
            lib,
            pkgs,
            ...
          }:
          let
            cfg = config.programs.wick.plasma;
          in
          {
            options.programs.wick.plasma = {
              enable = lib.mkEnableOption "Wick KDE Plasma 6 widget";
              package = lib.mkOption {
                type = lib.types.package;
                default = mkPlasma pkgs;
                description = "The Wick Plasma 6 widget package to install.";
              };
            };

            config = lib.mkIf cfg.enable {
              environment.systemPackages = [
                cfg.package
                pkgs.kdePackages.plasma5support
              ];
            };
          };
      };

      checks = forAllSystems (pkgs: {
        plasma =
          pkgs.runCommand "wick-plasma-check"
            {
              nativeBuildInputs = [ pkgs.kdePackages.qtdeclarative ];
              NIXPKGS_QT6_QML_IMPORT_PATH = "${pkgs.kdePackages.qtdeclarative}/lib/qt-6/qml";
              QT_PLUGIN_PATH = "${pkgs.kdePackages.qtbase}/lib/qt-6/plugins";
            }
            ''
              cp -r ${mkPlasma pkgs}/share/plasma/plasmoids/${plasmaMeta.KPlugin.Id} ./plasma
              chmod -R u+w ./plasma
              cp -r ${./plasma/tests} ./plasma/tests
              cd plasma
              for f in contents/ui/main.qml contents/ui/CompactBars.qml \
                       contents/ui/FullPanel.qml contents/config/config.qml \
                       contents/ui/config/configGeneral.qml; do
                qmldom "$f" > /dev/null
              done
              qmltestrunner -platform offscreen -input tests/smoke.qml
              touch "$out"
            '';

        gnome = mkGnome pkgs;

        cinnamon =
          pkgs.runCommand "wick-cinnamon-check"
            {
              nativeBuildInputs = [ pkgs.gjs ];
              GI_TYPELIB_PATH = pkgs.lib.makeSearchPath "lib/girepository-1.0" [
                pkgs.glib
                pkgs.gobject-introspection
              ];
            }
            ''
              mkdir -p work/${cinnamonMeta.uuid}
              cp -r ${mkCinnamon pkgs}/share/cinnamon/applets/${cinnamonMeta.uuid}/* work/${cinnamonMeta.uuid}/
              cp ${./cinnamon/check-syntax.js} work/check-syntax.js
              cd work
              gjs check-syntax.js
              touch "$out"
            '';
      });

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = with pkgs; [
            just

            # gnome/ — GNOME Shell extension dev
            gjs # syntax/import checks of the GJS sources
            glib # glib-compile-schemas
            gobject-introspection # typelib lookup helpers
            libsoup_3 # runtime typelibs (gi://Soup)
            libsecret # runtime typelibs (gi://Secret)
            zip

            # plasma/ — Plasma 6 widget dev
            kdePackages.qtdeclarative # qmldom (parse), qmllint, qmltestrunner
          ];

          # Let gjs resolve gi:// imports of the extension's runtime deps.
          GI_TYPELIB_PATH = pkgs.lib.makeSearchPath "lib/girepository-1.0" [
            pkgs.glib
            pkgs.gobject-introspection
            pkgs.libsoup_3
            pkgs.libsecret
          ];

          # Keep qmltestrunner isolated from the host session's Qt version.
          NIXPKGS_QT6_QML_IMPORT_PATH = "${pkgs.kdePackages.qtdeclarative}/lib/qt-6/qml";
          QT_PLUGIN_PATH = "${pkgs.kdePackages.qtbase}/lib/qt-6/plugins";
        };
      });

      formatter = forAllSystems (pkgs: pkgs.nixfmt);
    };
}
