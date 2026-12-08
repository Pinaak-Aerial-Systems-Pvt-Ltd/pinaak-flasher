# PINAAK Flasher

A web page to build and flash PINAAK radio firmware: tick what you want, build it on GitHub, flash it.

**Page:** https://pinaak-aerial-systems-pvt-ltd.github.io/pinaak-flasher/

The firmware itself lives in the **private** repository `pinaak-elrs-firmware`; this public repository holds only the
page. Nothing secret is in here and nothing is built or stored by this site: everything happens in your browser,
with your own GitHub token, against the private repository.

## Use

1. **Sign in** with a GitHub **fine-grained token** (GitHub → Settings → Developer settings → Fine-grained tokens):
   - Resource owner: `Pinaak-Aerial-Systems-Pvt-Ltd`
   - Repository access: only `pinaak-elrs-firmware`
   - Permissions: **Actions: Read and write**, **Contents: Read** (Metadata: Read is added automatically)

   Never type your GitHub password into the page; it refuses anything that does not look like a token. The token
   is kept for this browser tab only, or on this computer if you tick *Remember*; *Forget token* removes it.
2. **What to flash:** tick the modules and the build options (regulatory domain; encryption later). If GitHub
   already has a build of the latest firmware with these options, it is used; otherwise *Build on GitHub* starts
   one and the page follows it (a few minutes).
3. **Settings written when flashing:** Wi-Fi auto-on, receiver lock, receiver serial speed. These are written into
   the image just before flashing (as ExpressLRS's own flashers do), so they never need a new build.
4. **Flash** (bench only, propellers off):
   - **Ranger Nano (ESP32) by USB-C:** Chrome or Edge on a computer (Web Serial). The page checks every file
     against the build's SHA-256, checks the chip is an ESP32 with 8 MB flash, asks you to confirm, then writes
     bootloader, partition table, boot_app0 and the image and restarts the module.
   - **RP3 receiver (ESP8285) by its Wi-Fi page:** the page downloads the image with your settings; upload it on the
     receiver's own page (`http://10.0.0.1`, after starting its Wi-Fi from the GCS). Browsers do not let an online
     page send files to the receiver's local address, so this step is yours.

The options, modules and flashing details all come from the firmware repository (`elrs-target/options.json` and
each build's manifest), so new options or modules appear here without changing this page.

## Security

- A Content-Security-Policy allows only this site's own scripts and connections to `api.github.com` and GitHub's
  artifact storage. No analytics, no CDN: the two libraries are copies in `vendor/` (checksums in
  `vendor/SHA256SUMS`).
- No firmware, key, bind phrase or token is ever part of this repository or of a build.

## Tests

```bash
tests/run.sh     # headless Chromium/Chrome: image and option logic, and the whole page against a fake GitHub
```

GitHub runs them on every push and publishes the page only when they pass (`.github/workflows/pages.yml`).
`js/firmware.js` writes settings exactly like `tools/firmware_options.py` in the firmware repository (same tests;
checked byte-for-byte on a real RP3 image).

## Third-party code

- `vendor/esptool-js-0.7.1/` — Espressif esptool-js, Apache-2.0 (`LICENSE` beside it)
- `vendor/fflate-0.8.4/` — fflate, MIT (`LICENSE` beside it)

© PINAAK Aerial Systems Pvt. Ltd.
