{
  description = "Ocean Web development tools";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/0ad6f47ea4fe188f4bc8f0380f93ae8523337c6c";

  outputs = { nixpkgs, ... }: {
    devShells = nixpkgs.lib.genAttrs [
      "x86_64-linux"
      "aarch64-linux"
      "x86_64-darwin"
      "aarch64-darwin"
    ] (system:
      let
        pkgs = nixpkgs.legacyPackages.${system};
        wasi = pkgs.pkgsCross.wasi32.stdenv.cc;
        lld = pkgs.llvmPackages.lld;
      in {
        default = pkgs.mkShell {
          packages = with pkgs; [
            cargo rustc rustfmt nodejs_24 git gnutar gzip unzip zip pkg-config
            wasi lld
          ];
          WASI_CC = "${wasi}/bin/${wasi.targetPrefix}clang";
          WASM_LD = "${lld}/bin/wasm-ld";
        };
      });
  };
}
