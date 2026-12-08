// Flashing an ESP32 module (Ranger Nano) over USB from the browser (Web Serial, Chrome/Edge on a computer) with
// Espressif's esptool-js. The files and offsets come from the build's manifest (bootloader 0x1000, partitions 0x8000,
// boot_app0 0xe000, image 0x10000, as ExpressLRS's own binary_flash.py writes them).
import { ESPLoader, Transport } from "../vendor/esptool-js-0.7.1/bundle.js";

export const webSerialAvailable = () => "serial" in navigator;

// Opens the port the operator picks, talks to the chip's ROM bootloader and checks it is what the image is for.
// Returns { loader, transport, chip, flashSize }; the caller flashes or disconnects.
export async function connect({ expectChip, expectFlash, log }) {
  const port = await navigator.serial.requestPort();
  const transport = new Transport(port, false);
  const terminal = { clean() {}, writeLine: (s) => log(s), write: (s) => log(s) };
  const loader = new ESPLoader({ transport, baudrate: 460800, romBaudrate: 115200, terminal });
  try {
    const description = await loader.main();
    const chip = loader.chip.CHIP_NAME;
    if (chip !== expectChip) {
      throw new Error(`This is an ${chip} (${description}), not the ${expectChip} this firmware is for. Nothing was written.`);
    }
    const flashSize = await loader.detectFlashSize();
    if (expectFlash && flashSize && flashSize !== expectFlash) {
      throw new Error(`The module has ${flashSize} flash, this firmware is for ${expectFlash}. Nothing was written.`);
    }
    return { loader, transport, chip: description, flashSize };
  } catch (error) {
    await transport.disconnect().catch(() => {});
    throw error;
  }
}

export async function writeAndRestart({ loader, transport }, files, onProgress) {
  try {
    await loader.writeFlash({
      fileArray: files.map((f) => ({ data: f.data, address: f.offset })),
      flashMode: "dio",
      flashFreq: "40m",
      flashSize: "keep",
      eraseAll: false,
      compress: true,
      reportProgress: (index, written, total) => onProgress(index, written, total),
    });
    await loader.after("hard_reset");
  } finally {
    await transport.disconnect().catch(() => {});
  }
}
