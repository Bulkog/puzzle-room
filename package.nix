{
  lib,
  stdenv,
  nodejs,
  importNpmLock,
  electron,
  cloudflared,
  makeWrapper,
  makeDesktopItem,
  copyDesktopItems,
  commandLineArgs ? "",
}:

let
  packageJson = lib.importJSON ./package.json;
  packageLockJson = lib.importJSON ./package-lock.json;

  # Install only runtime dependencies; Electron itself comes from nixpkgs.
  prodPackageJson = builtins.removeAttrs packageJson [ "devDependencies" ];
  prodPackageLockJson = packageLockJson // {
    packages = lib.mapAttrs (
      path: pkg: if path == "" then builtins.removeAttrs pkg [ "devDependencies" ] else pkg
    ) (
      lib.filterAttrs (
        _: pkg: !(pkg.dev or false) && !(pkg.devOptional or false)
      ) packageLockJson.packages
    );
  };

  nodeModules = importNpmLock.buildNodeModules {
    package = prodPackageJson;
    packageLock = prodPackageLockJson;
    inherit nodejs;
  };

  wrapperArgs = [
    "--add-flags"
    ''"$appDir"''
    "--prefix"
    "PATH"
    ":"
    "${lib.makeBinPath [ cloudflared ]}"
  ]
  ++ lib.optionals stdenv.hostPlatform.isLinux [
    "--add-flags"
    ''"\''${WAYLAND_DISPLAY:+--ozone-platform-hint=auto --enable-features=WaylandWindowDecorations --enable-wayland-ime=true}"''
  ]
  ++ lib.optionals (commandLineArgs != "") [
    "--add-flags"
    (lib.escapeShellArg commandLineArgs)
  ];
in
stdenv.mkDerivation {
  pname = packageJson.name;
  version = packageJson.version;

  src = lib.fileset.toSource {
    root = ./.;
    fileset = lib.fileset.unions [
      ./src
      ./build/icon.png
      ./test
      ./package.json
    ];
  };

  nativeBuildInputs = [
    makeWrapper
  ]
  ++ lib.optionals stdenv.hostPlatform.isLinux [
    copyDesktopItems
  ];

  nativeCheckInputs = [
    nodejs
  ];

  doCheck = true;

  checkPhase = ''
    runHook preCheck
    node test/logic.test.js
    node test/booru.test.js
    runHook postCheck
  '';

  dontBuild = true;

  installPhase = ''
    runHook preInstall

    local appDir="$out/share/puzzle-room"
    mkdir -p "$appDir/build"
    cp -r src package.json "$appDir/"
    cp build/icon.png "$appDir/build/icon.png"
    cp -r "${nodeModules}/node_modules" "$appDir/node_modules"

    ${lib.optionalString stdenv.hostPlatform.isLinux ''
      install -Dm644 build/icon.png "$out/share/icons/hicolor/512x512/apps/puzzle-room.png"
    ''}

    makeWrapper "${lib.getExe electron}" "$out/bin/puzzle-room" ${lib.concatStringsSep " " wrapperArgs}

    runHook postInstall
  '';

  desktopItems = lib.optionals stdenv.hostPlatform.isLinux [
    (makeDesktopItem {
      name = "puzzle-room";
      desktopName = packageJson.productName or "Puzzle Room";
      genericName = "Jigsaw Puzzle Game";
      comment = packageJson.description;
      exec = "puzzle-room %U";
      icon = "puzzle-room";
      startupWMClass = "puzzle-room";
      categories = [
        "Game"
        "LogicGame"
      ];
    })
  ];

  meta = {
    description = packageJson.description;
    homepage = "https://github.com/Bulkog/puzzle-room";
    license = lib.licenses.mit;
    mainProgram = "puzzle-room";
    platforms = electron.meta.platforms;
  };
}
