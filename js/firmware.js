// Firmware images and options, no browser APIs (tests/firmware.test.js).
//
// ExpressLRS appends blocks after the end of every unified ESP image (UnifiedConfiguration.appendToFirmware):
// product name 128 B, device name 16 B, settings JSON 512 B, hardware layout 2048 B. The flash options of
// options.json (when: "flash") are keys of that settings JSON; they are written here just before flashing, exactly
// as tools/firmware_options.py does in the firmware repository (its tests mirror these).

const SETTINGS_OFFSET = 128 + 16;
const SETTINGS_SIZE = 512;

function u32(bytes, at) {
  return (bytes[at] | (bytes[at + 1] << 8) | (bytes[at + 2] << 16) | (bytes[at + 3] << 24)) >>> 0;
}

// UnifiedConfiguration.findFirmwareEnd: where ExpressLRS's blocks start.
export function firmwareEnd(bytes) {
  const bad = () => new Error("not an ESP firmware image");
  if (bytes.length < 8 || bytes[0] !== 0xe9) throw bad();
  let segments = bytes[1];
  let pos = 24;
  let esp8285 = false;
  if (segments === 2) {  // ESP8266/85: boot header, the app image at 0x1000
    if (bytes.length < 0x1008 || bytes[0x1000] !== 0xe9) throw bad();
    segments = bytes[0x1001];
    pos = 0x1008;
    esp8285 = true;
  }
  for (let i = 0; i < segments; i++) {
    if (pos + 8 > bytes.length) throw bad();
    pos += 8 + u32(bytes, pos + 4);
  }
  pos = (pos + 16) & ~15;
  return esp8285 ? pos : pos + 32;
}

function settingsStart(bytes) {
  const start = firmwareEnd(bytes) + SETTINGS_OFFSET;
  if (start + SETTINGS_SIZE > bytes.length) throw new Error("not an ESP firmware image with ExpressLRS settings");
  return start;
}

export function readSettings(bytes) {
  const start = settingsStart(bytes);
  const block = bytes.subarray(start, start + SETTINGS_SIZE);
  const zero = block.indexOf(0);
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(zero >= 0 ? block.subarray(0, zero) : block));
  } catch (e) {
    throw new Error("not an ESP firmware image with ExpressLRS settings");
  }
}

// The options of one step ("build" or "flash") that apply to any of the given device kinds ("tx", "rx").
export function choicesFor(options, when, kinds) {
  return options.filter((o) => o.when === when && o.applies.some((k) => kinds.includes(k)));
}

// A copy of the image with the flash options written into its settings JSON. chosen = {optionId: value}; options
// not chosen take their default; receiver-only options are skipped for a transmitter ("tx").
export function applySettings(bytes, kind, options, chosen, discriminator) {
  const known = new Map(options.map((o) => [o.id, o]));
  for (const [id, value] of Object.entries(chosen)) {
    const option = known.get(id);
    if (!option) throw new Error(`Unknown option: ${id}`);
    if (option.when !== "flash") throw new Error(`${id} is built in: choose it for the build`);
    if (!(value in option.values)) throw new Error(`${id}: '${value}' is not one of ${Object.keys(option.values).sort().join(", ")}`);
  }
  const settings = readSettings(bytes);
  for (const option of choicesFor(options, "flash", [kind])) {
    const value = chosen[option.id] ?? option.default;
    for (const [name, setting] of Object.entries(option.values[value].settings)) {
      if (setting === null) delete settings[name];
      else settings[name] = setting;
    }
  }
  // A new discriminator makes ExpressLRS take these settings instead of the ones it saved before.
  settings["flash-discriminator"] = discriminator ?? (1 + Math.floor(Math.random() * 0xfffffffe));
  const encoded = new TextEncoder().encode(JSON.stringify(settings));
  if (encoded.length >= SETTINGS_SIZE) throw new Error("settings do not fit the 512-byte block");
  const start = settingsStart(bytes);
  const out = new Uint8Array(bytes);
  out.fill(0, start, start + SETTINGS_SIZE);
  out.set(encoded, start);
  return out;
}

// GitHub artifact names from the firmware workflow: firmware-<domain>-<device>-<40-hex commit>.
export function parseArtifactName(name) {
  const m = /^firmware-([a-z0-9_]+)-([a-z0-9_-]+)-([0-9a-f]{40})$/.exec(name);
  if (!m || !/_/.test(m[1])) return null;
  return { domain: m[1], device: m[2], sha: m[3] };
}

export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
