{
  description = "Puzzle Room — jigsaw puzzle desktop app with LAN multiplayer";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  };

  outputs =
    { self, nixpkgs }:
    let
      inherit (nixpkgs) lib;

      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "aarch64-darwin"
      ];

      forAllSystems = f: lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});

      nixosModule =
        {
          config,
          lib,
          pkgs,
          ...
        }:
        let
          cfg = config.programs.puzzle-room;
        in
        {
          options.programs.puzzle-room = {
            enable = lib.mkEnableOption "Puzzle Room jigsaw puzzle game";

            package = lib.mkOption {
              type = lib.types.package;
              default = self.packages.${pkgs.stdenv.hostPlatform.system}.puzzle-room;
              defaultText = lib.literalExpression "inputs.puzzle-room.packages.\${pkgs.stdenv.hostPlatform.system}.puzzle-room";
              description = "The Puzzle Room package to install.";
            };

            openFirewall = lib.mkOption {
              type = lib.types.bool;
              default = false;
              description = "Whether to open the LAN multiplayer TCP port in the firewall.";
            };

            port = lib.mkOption {
              type = lib.types.port;
              default = 47800;
              description = "TCP port to open in the firewall when openFirewall is enabled.";
            };
          };

          config = lib.mkIf cfg.enable {
            environment.systemPackages = [ cfg.package ];

            networking.firewall.allowedTCPPorts = lib.mkIf cfg.openFirewall [ cfg.port ];
          };
        };
    in
    {
      packages = forAllSystems (
        pkgs:
        let
          puzzle-room = pkgs.callPackage ./package.nix { };
        in
        {
          inherit puzzle-room;
          default = puzzle-room;
        }
      );

      apps = forAllSystems (pkgs: {
        puzzle-room = {
          type = "app";
          program = lib.getExe self.packages.${pkgs.stdenv.hostPlatform.system}.puzzle-room;
          meta.description = "Puzzle Room jigsaw puzzle game";
        };
        default = self.apps.${pkgs.stdenv.hostPlatform.system}.puzzle-room;
      });

      checks = forAllSystems (pkgs: {
        puzzle-room = self.packages.${pkgs.stdenv.hostPlatform.system}.puzzle-room;
      });

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = [
            pkgs.nodejs
            pkgs.electron
            pkgs.cloudflared
          ];

          env = {
            ELECTRON_SKIP_BINARY_DOWNLOAD = "1";
          };

          shellHook = ''
            echo "Puzzle Room dev shell (Node $(node -v), Electron ${pkgs.electron.version})"
            echo "Run: electron .   |   npm test"
          '';
        };
      });

      overlays = {
        puzzle-room = final: _prev: {
          puzzle-room = final.callPackage ./package.nix { };
        };
        default = self.overlays.puzzle-room;
      };

      nixosModules = {
        puzzle-room = nixosModule;
        default = nixosModule;
      };
    };
}
