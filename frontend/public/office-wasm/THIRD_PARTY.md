# Office runtime attribution

The files in `runtime/` are downloaded dependencies, not Cottage source code.

- LibreOffice / ZetaOffice WASM: distributed by allotropia, based on LibreOffice. LibreOffice is primarily licensed under MPL 2.0; bundled components have their own licenses. See https://www.libreoffice.org/about-us/licenses/ and https://zetaoffice.net/ . Corresponding source links published by the distributor: https://git.libreoffice.org/core/+/refs/heads/distro/allotropia/zeta-24-2 , https://github.com/allotropia/emscripten/commits/fixed-3.1.65 , https://github.com/allotropia/qt5/tree/5.15.2%2Bwasm , https://github.com/allotropia/qtbase/tree/5.15.2%2Bwasm . Retain distributor license notices when redistributing or mirroring a runtime release.
- ZetaJS 1.2.0: allotropia software GmbH, MIT license. Full license is downloaded as `runtime/ZetaJS-LICENSE.txt`; source: https://github.com/allotropia/zetajs/tree/57360bcb0e7726ffa0e66567c8041261b959f8dd .
- Noto Sans SC: Google Noto CJK, SIL Open Font License 1.1. Source and license: https://github.com/notofonts/noto-cjk . This adapter reuses the existing font in Cottage's `public/fonts` directory.

The checked-in asset lock records SHA-256 hashes of the downloaded binaries. Updates are explicit; the browser uses the self-hosted files and never downloads a newer runtime automatically.
