// Tests for js/firmware.js, run in a real browser (tests/run.sh: headless Chromium). They mirror the firmware
// repo's tests/test_firmware_options.py, so the page and tools/firmware_options.py change images the same way.
import { firmwareEnd, readSettings, applySettings, parseArtifactName, choicesFor } from "../js/firmware.js";

const OPTIONS = [
  { id: "domain", when: "build", applies: ["tx", "rx"], default: "ism_2400",
    values: { ism_2400: { defines: ["-DRegulatory_Domain_ISM_2400"] }, eu_ce_2400: { defines: ["-DRegulatory_Domain_EU_CE_2400"] } } },
  { id: "wifi_auto_on", when: "flash", applies: ["tx", "rx"], default: "on",
    values: { on: { settings: { "wifi-on-interval": 60 } }, off: { settings: { "wifi-on-interval": null } } } },
  { id: "rx_lock_first", when: "flash", applies: ["rx"], default: "on",
    values: { on: { settings: { "lock-on-first-connection": true } }, off: { settings: { "lock-on-first-connection": false } } } },
  { id: "rx_baud", when: "flash", applies: ["rx"], default: "420000",
    values: { "420000": { settings: { "rcvr-uart-baud": 420000 } }, "400000": { settings: { "rcvr-uart-baud": 400000 } } } },
];

// A minimal ESP image with ExpressLRS's appended blocks (as fake_image in the Python tests).
function fakeImage(settings, esp8285 = false) {
  const body = new Uint8Array(40);
  const parts = [];
  const u32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  let image;
  if (esp8285) {
    const head = new Uint8Array(0x1000); head.set([0xe9, 2, 0, 0]);
    const app = new Uint8Array([0xe9, 1, 0, 0, 0, 0, 0, 0, ...u32(0x40100000), ...u32(body.length), ...body]);
    image = new Uint8Array([...head, ...app]);
  } else {
    image = new Uint8Array([0xe9, 1, 0, 0, ...new Array(20).fill(0), ...u32(0x3f400020), ...u32(body.length), ...body]);
  }
  let end = (image.length + 16) & ~15;
  if (!esp8285) end += 32;
  const pad = (bytes, size) => { const out = new Uint8Array(size); out.set(bytes.slice(0, size)); return out; };
  const text = (s) => new TextEncoder().encode(s);
  parts.push(pad(image, end), pad(text("Product"), 128), pad(text("Lua"), 16), pad(text(JSON.stringify(settings)), 512),
             pad(text('{"serial_rx":3}'), 2048));
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const eq = (a, b, what = "") => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const throws = (fn, pattern) => {
  try { fn(); } catch (e) { if (!pattern.test(e.message)) throw new Error(`wrong error: ${e.message}`); return; }
  throw new Error(`no error, expected ${pattern}`);
};

test("settings block is found in ESP32 and ESP8285 images", () => {
  for (const esp8285 of [false, true]) {
    eq(readSettings(fakeImage({ "flash-discriminator": 7, "wifi-on-interval": 60 }, esp8285)),
       { "flash-discriminator": 7, "wifi-on-interval": 60 }, esp8285 ? "ESP8285" : "ESP32");
  }
});

test("flash options change only their keys", () => {
  const image = fakeImage({ "flash-discriminator": 7, "wifi-on-interval": 60, "lock-on-first-connection": true, "rcvr-uart-baud": 420000 });
  const patched = applySettings(image, "rx", OPTIONS, { wifi_auto_on: "off", rx_lock_first: "off", rx_baud: "400000" }, 99);
  eq(patched.length, image.length, "length");
  eq(readSettings(patched), { "flash-discriminator": 99, "lock-on-first-connection": false, "rcvr-uart-baud": 400000 });
  const start = firmwareEnd(image) + 144;
  eq(Array.from(patched.slice(0, start)), Array.from(image.slice(0, start)), "before the block");
  eq(Array.from(patched.slice(start + 512)), Array.from(image.slice(start + 512)), "after the block");
});

test("defaults are the ExpressLRS defaults; receiver options never touch a transmitter", () => {
  const image = fakeImage({ "flash-discriminator": 7 });
  eq(readSettings(applySettings(image, "tx", OPTIONS, {}, 5)), { "flash-discriminator": 5, "wifi-on-interval": 60 });
  eq(readSettings(applySettings(image, "rx", OPTIONS, {}, 5)),
     { "flash-discriminator": 5, "wifi-on-interval": 60, "lock-on-first-connection": true, "rcvr-uart-baud": 420000 });
  eq(readSettings(applySettings(image, "tx", OPTIONS, { rx_baud: "400000" }, 5)), { "flash-discriminator": 5, "wifi-on-interval": 60 });
});

test("build options, unknown options and bad values are refused when flashing", () => {
  const image = fakeImage({ "flash-discriminator": 7 });
  throws(() => applySettings(image, "rx", OPTIONS, { domain: "eu_ce_2400" }, 1), /domain is built in/);
  throws(() => applySettings(image, "rx", OPTIONS, { power: "1000" }, 1), /Unknown option: power/);
  throws(() => applySettings(image, "rx", OPTIONS, { rx_baud: "115200" }, 1), /rx_baud: '115200' is not one of/);
});

test("an image without a settings block is refused", () => {
  throws(() => readSettings(new Uint8Array(64)), /not an ESP firmware image/);
});

test("a new flash-discriminator is drawn when none is given", () => {
  const settings = readSettings(applySettings(fakeImage({ "flash-discriminator": 7 }), "tx", OPTIONS, {}));
  if (!(settings["flash-discriminator"] >= 1 && settings["flash-discriminator"] <= 0xffffffff)) throw new Error("bad discriminator");
});

test("artifact names say what was built", () => {
  eq(parseArtifactName("firmware-eu_ce_2400-rp3-a0402c8a0402c8a0402c8a0402c8a0402c8a0402"),
     { domain: "eu_ce_2400", device: "rp3", sha: "a0402c8a0402c8a0402c8a0402c8a0402c8a0402" });
  eq(parseArtifactName("firmware-ism_2400-all-0123456789abcdef0123456789abcdef01234567").device, "all");
  eq(parseArtifactName("firmware-main-8d210b3b435c131940c2963c091dd7131ee72aee"), null);  // the first build's old name
  eq(parseArtifactName("something-else"), null);
});

test("the form shows only the options for each step and device kind", () => {
  eq(choicesFor(OPTIONS, "build", ["tx", "rx"]).map((o) => o.id), ["domain"]);
  eq(choicesFor(OPTIONS, "flash", ["tx"]).map((o) => o.id), ["wifi_auto_on"]);
  eq(choicesFor(OPTIONS, "flash", ["rx"]).map((o) => o.id), ["wifi_auto_on", "rx_lock_first", "rx_baud"]);
});

let failed = 0;
const lines = [];
for (const { name, fn } of tests) {
  try { await fn(); lines.push(`PASS ${name}`); } catch (e) { failed++; lines.push(`FAIL ${name}: ${e.message}`); }
}
lines.push(failed ? `FAILED ${failed} of ${tests.length}` : `OK ${tests.length} tests`);
document.getElementById("result").textContent = lines.join("\n");
