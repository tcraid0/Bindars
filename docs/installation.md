# Installing Bindars

[Back to the README](../README.md) · [Using Bindars](usage.md)

## macOS

Bindars requires **macOS 15 (Sequoia) or newer**. Open **Apple menu → About
This Mac** to check the version and see which processor you have.

| About This Mac shows | Download Bindars 1.9.2 | Checksum file |
| --- | --- | --- |
| Chip — Apple M-series | [Apple Silicon DMG](https://github.com/tcraid0/Bindars/releases/download/v1.9.2/Bindars_1.9.2_aarch64.dmg) | [SHA256SUMS-macos.txt](https://github.com/tcraid0/Bindars/releases/download/v1.9.2/SHA256SUMS-macos.txt) |
| Processor — Intel | [Intel DMG](https://github.com/tcraid0/Bindars/releases/download/v1.9.2/Bindars_1.9.2_x86_64.dmg) | [SHA256SUMS-macos-intel.txt](https://github.com/tcraid0/Bindars/releases/download/v1.9.2/SHA256SUMS-macos-intel.txt) |

Open the DMG and drag **Bindars** into **Applications**. Open Bindars from
there. Both downloads are signed with Developer ID and notarized by Apple.
macOS may show its normal first-open confirmation for an internet download.
Do not disable Gatekeeper or bypass a security block to install it.

- The signed Intel download passed automated installation, Markdown and
  Fountain file opening, and quit checks on Intel Macs running macOS 15.8.3
  and 26.7.3. We also checked editing, saving, bookmarking and a manual
  update check under Rosetta on Apple Silicon.
- We tested the Apple Silicon release on macOS 26.7.3. The
  [release notes](https://github.com/tcraid0/Bindars/releases/tag/v1.9.2)
  describe the coverage for each build.
- Bindars 1.9.2 keeps the existing document and annotation formats.
- Clean-account, first-use folder-permission, and logout/shutdown tests remain
  pending. The release notes record the tested scope and known limitations.
- At extreme interface zoom with the sidebar open, the reading pane can require
  horizontal scrolling. This existing behavior was reproduced at 300% in both
  1.6.3 and 1.6.4; Recent details stay within the window.

### Verify a Mac download

Save the matching checksum file beside the DMG. Open Terminal in that
folder and run the command for your Mac.

**Intel**

```bash
shasum -a 256 -c SHA256SUMS-macos-intel.txt
```

**Apple Silicon**

```bash
shasum -a 256 --ignore-missing -c SHA256SUMS-macos.txt
```

Check that your DMG filename appears with `OK` in the output.

### Updating on Mac

**Intel.** This is the first Intel download. The 1.9.2 update feed only
contains an Apple Silicon archive. Until a newer release offers an Intel
update, use the [releases page](https://github.com/tcraid0/Bindars/releases/latest)
to check for new Intel downloads. Quit Bindars and replace it in Applications
with the Intel copy from the new DMG.

**Apple Silicon.** If you're on 1.7.x or earlier, download the latest version (1.8.0 was the first
with in-app updates) from the [download page](https://github.com/tcraid0/Bindars/releases/latest). Quit Bindars
and replace it in Applications with the copy from the new DMG. You can still
update this way later. Back up your documents and [Bindars data](recovery-and-privacy.md)
before upgrading.

In 1.8.x, choose **Bindars → Check for Updates…**, then **Install and Restart**.
In 1.9.x, the same menu command downloads an available update in the background.
Choose **Restart to Update** in the toolbar when the download finishes. If
you're running Bindars from the DMG, move it to Applications to update it.

Automatic checks are off by default. From the second launch on, Home asks
once, under its version line, whether to check about once a day and download
new versions automatically. You can turn automatic checks on or
off with **Bindars → Check for Updates Automatically**. Checks and downloads
contact only GitHub. Your documents are never sent.

## Linux support

Bindars currently publishes an x86_64 Debian package. Before publication, the
release workflow inspects the package, installs it, and launches it on Ubuntu
22.04. Debian 12 or newer and current Linux Mint releases are expected to work
but do not receive the same automated test.

## Debian / Ubuntu / Linux Mint

To install or update on Linux, download the `.deb` from the
[download page](https://github.com/tcraid0/Bindars/releases/latest) and run:

```bash
sudo apt install ./Bindars_*_amd64.deb
```

## Other Linux distributions

AppImage and Arch package distribution are paused while the project adds a
repeatable compliance check for bundled native libraries. Other Linux users
may build from source, but those builds are not official release artifacts.

Windows downloads remain pending native testing and code signing.

For a local build, see [Build from source](../README.md#build-from-source).
