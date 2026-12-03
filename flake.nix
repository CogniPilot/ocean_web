{
  description = "Ocean Web development tools";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/0ad6f47ea4fe188f4bc8f0380f93ae8523337c6c";
  inputs.rumoca-library = {
    url = "github:CogniPilot/rumoca/cc58f5896adef5c5c9b404b4d522d288bb4fef47";
    flake = false;
  };

  outputs =
    { nixpkgs, rumoca-library, ... }:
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
      packages = forSystem (pkgs: {
        inherit (pkgs) gmsh;
        onrt-vtk = pkgs.stdenv.mkDerivation {
          pname = "ocean-web-onrt-vtk";
          version = "1.0.0";
          src = ./scripts/benchmarks/onrt-propeller/vtk;
          nativeBuildInputs = [ pkgs.cmake ];
          buildInputs = [ pkgs.vtk ];
          cmakeFlags = [ "-DVTK_STANDALONE_ROOT=${pkgs.vtk}" ];
        };
      });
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
