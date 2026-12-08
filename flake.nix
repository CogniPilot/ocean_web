{
  description = "Ocean Web development tools";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/0ad6f47ea4fe188f4bc8f0380f93ae8523337c6c";
  inputs.fenix = {
    url = "github:nix-community/fenix/16810aa8f4ad89ca480b1513774e8b6f485fe368";
    inputs.nixpkgs.follows = "nixpkgs";
  };
  inputs.rumoca-library = {
    url = "github:CogniPilot/rumoca/e588568d4a2d2d8ab4322b5fcadf3c3d2b0d3543";
    flake = false;
  };

  outputs =
    {
      fenix,
      nixpkgs,
      rumoca-library,
      ...
    }:
    let
      systems = [
        "x86_64-linux"
        "aarch64-linux"
        "x86_64-darwin"
        "aarch64-darwin"
      ];
      forSystem = action: nixpkgs.lib.genAttrs systems (system: action nixpkgs.legacyPackages.${system});
    in
    {
      packages = forSystem (
        pkgs:
        let
          rustTools = [
            pkgs.cargo
            pkgs.rustc
            pkgs.stdenv.cc
          ];
          rust = fenix.packages.${pkgs.stdenv.hostPlatform.system};
          rustWasm = rust.fromToolchainName {
            name = "1.95.0";
            sha256 = "821ff14e4c4a1cbe1e8915f35aff0a3fbbdf8d293ad48ab8f31e3b0440c581f9";
          };
          ciTools =
            name: paths:
            pkgs.symlinkJoin {
              name = "ocean-web-ci-${name}";
              inherit paths;
            };
          ws =
            pkgs.runCommand "ocean-web-ci-ws-8.18.3"
              {
                archive = pkgs.fetchurl {
                  url = "https://registry.npmjs.org/ws/-/ws-8.18.3.tgz";
                  hash = "sha256-QkvmBMjnkm/Cmh8Ge/LawlavO86mL+MDlQGLuvipvio=";
                };
              }
              ''
                mkdir "$out"
                tar -xzf "$archive" --strip-components=1 -C "$out"
              '';
          ciBrowsers =
            engines:
            pkgs.linkFarm "ocean-web-ci-browsers" ({
              playwright = pkgs.playwright-driver;
              inherit ws;
              browsers = pkgs.playwright-driver.selectBrowsers {
                withChromium = false;
                withChromiumHeadlessShell = builtins.elem "chromium" engines;
                withFirefox = builtins.elem "firefox" engines;
                withWebkit = builtins.elem "webkit" engines;
                withFfmpeg = false;
              };
            } // pkgs.lib.optionalAttrs (pkgs.stdenv.isLinux && engines == [ "firefox" ]) {
              mesa = pkgs.mesa;
              glvnd = pkgs.libglvnd;
            });
        in
        {
          inherit (pkgs) gmsh;
          ci-node = pkgs.nodejs_24;
          ci-node22 = pkgs.nodejs_22;
          ci-browser-chromium = ciBrowsers [ "chromium" ];
          ci-browser-firefox = ciBrowsers [ "firefox" ];
          ci-browser-chromium-firefox = ciBrowsers [
            "chromium"
            "firefox"
          ];
          ci-browser-chromium-webkit = ciBrowsers [
            "chromium"
            "webkit"
          ];
          # Node and a TURN server alone, for the macOS iPhone multiplayer job.
          ci-turn = ciTools "turn" [
            pkgs.nodejs_24
            pkgs.coturn
          ];
          ci-network = ciTools "network" [
            pkgs.nodejs_24
            pkgs.coturn
            pkgs.nss.tools
            pkgs.openssl
            pkgs.tcpdump
          ];
          ci-rust = ciTools "rust" rustTools;
          ci-build = ciTools "build" ([ pkgs.nodejs_24 ] ++ rustTools);
          ci-benchmark = ciTools "benchmark" ([ pkgs.nodejs_22 ] ++ rustTools);
          ci-wreck = ciTools "wreck" [
            pkgs.nodejs_22
            pkgs.stdenv.cc
            (rust.combine [
              rustWasm.cargo
              rustWasm.rustc
              rustWasm.rust-std
              (rust.targets.wasm32-unknown-unknown.fromManifest rustWasm.manifest).rust-std
            ])
          ];
          onrt-vtk = pkgs.stdenv.mkDerivation {
            pname = "ocean-web-onrt-vtk";
            version = "1.0.0";
            src = ./scripts/benchmarks/onrt-propeller/vtk;
            nativeBuildInputs = [ pkgs.cmake ];
            buildInputs = [ pkgs.vtk ];
            cmakeFlags = [ "-DVTK_STANDALONE_ROOT=${pkgs.vtk}" ];
          };
        }
      );
      devShells = forSystem (
        pkgs:
        let
          wasi = pkgs.pkgsCross.wasi32.stdenv.cc;
          lld = pkgs.llvmPackages.lld;
        in
        {
          default = pkgs.mkShell {
            packages = with pkgs; [
              cargo
              rustc
              rustfmt
              nodejs_24
              git
              gnutar
              gzip
              unzip
              zip
              pkg-config
              wasi
              lld
            ];
            WASI_CC = "${wasi}/bin/${wasi.targetPrefix}clang";
            WASM_LD = "${lld}/bin/wasm-ld";
            RUMOCA_LIBRARY = "${rumoca-library}/modelica";
            MODELICAPATH = "${rumoca-library}/modelica";
          };
        }
      );
    };
}
