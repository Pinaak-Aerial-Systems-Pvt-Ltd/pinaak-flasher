// The whole page against a fake GitHub (no network): sign in, a ready build is found, another domain needs a
// build, Build starts the workflow with the ticked inputs, and the RP3 download carries the flash settings.
import { zipSync } from "../vendor/fflate-0.8.4/browser.js";
import { readSettings, sha256Hex } from "../js/firmware.js";
import { start } from "../js/app.js";

const result = (text) => { document.getElementById("result").textContent = text; };
const HEAD = "a".repeat(40);
const OPTIONS = {
  devices: {
    "ranger-nano-mavtx": { kind: "tx", label: "Ranger Nano MAVLink TX (ground)", chip: "ESP32", flash: "usb", flash_size: "8MB", build_input: "ranger" },
    rp3: { kind: "rx", label: "RadioMaster RP3 receiver (drone)", chip: "ESP8285", flash: "wifi", build_input: "rp3" },
  },
  options: [
    { id: "domain", when: "build", label: "Regulatory domain", applies: ["tx", "rx"], default: "ism_2400",
      values: { ism_2400: { label: "ISM", defines: [] }, eu_ce_2400: { label: "EU CE", defines: [] } } },
    { id: "wifi_auto_on", when: "flash", label: "Wi-Fi auto", applies: ["tx", "rx"], default: "on",
      values: { on: { label: "On", settings: { "wifi-on-interval": 60 } }, off: { label: "Off", settings: { "wifi-on-interval": null } } } },
    { id: "rx_baud", when: "flash", label: "RX baud", applies: ["rx"], default: "420000",
      values: { "420000": { label: "420000", settings: { "rcvr-uart-baud": 420000 } }, "400000": { label: "400000", settings: { "rcvr-uart-baud": 400000 } } } },
  ],
};

// A small ESP8285-style image with ExpressLRS's settings block (as in firmware.test.js).
function rp3Image() {
  const body = new Uint8Array(40);
  const u32 = (v) => [v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff];
  const head = new Uint8Array(0x1000); head.set([0xe9, 2, 0, 0]);
  const app = new Uint8Array([0xe9, 1, 0, 0, 0, 0, 0, 0, ...u32(0x40100000), ...u32(body.length), ...body]);
  const image = new Uint8Array([...head, ...app]);
  const end = (image.length + 16) & ~15;
  const out = new Uint8Array(end + 128 + 16 + 512 + 2048);
  out.set(image);
  out.set(new TextEncoder().encode('{"flash-discriminator":1,"wifi-on-interval":60,"domain":0}'), end + 144);
  return out;
}

const calls = [];
let artifacts = [{ id: 1, name: `firmware-ism_2400-all-${HEAD}`, expired: false, created_at: "2026-12-08T10:00:00Z", size_in_bytes: 1000,
                   archive_download_url: "https://api.github.com/repos/o/r/actions/artifacts/1/zip" }];
let zip;

const json = (body, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
window.fetch = async (url, init = {}) => {
  url = String(url);
  calls.push({ url, method: init.method || "GET", body: init.body, auth: init.headers?.Authorization });
  if (!url.startsWith("https://api.github.com/")) return new Response("blocked", { status: 599 });
  const path = url.slice("https://api.github.com".length);
  if (path === "/repos/o/r") return json({ full_name: "o/r", default_branch: "main" });
  if (path === "/user") return json({ login: "tester" });
  if (path.startsWith("/repos/o/r/contents/elrs-target/options.json")) return json(OPTIONS);
  if (path === "/repos/o/r/commits/main") return json({ sha: HEAD });
  if (path.startsWith("/repos/o/r/actions/artifacts?")) return json({ artifacts });
  if (path === "/repos/o/r/actions/artifacts/1/zip") return new Response(zip, { status: 200 });
  if (path === "/repos/o/r/actions/workflows/build.yml/dispatches") {
    // GitHub builds it: the EU CE build appears.
    artifacts = [{ ...artifacts[0], id: 2, name: `firmware-eu_ce_2400-all-${HEAD}` }, ...artifacts];
    return json(null, 204);
  }
  if (path.startsWith("/repos/o/r/actions/workflows/build.yml/runs?")) {
    return json({ workflow_runs: [{ id: 77, created_at: new Date().toISOString() }] });
  }
  if (path === "/repos/o/r/actions/runs/77") return json({ status: "completed", conclusion: "success", html_url: "https://github.com/o/r/actions/runs/77" });
  if (path === "/repos/o/r/actions/runs/77/jobs") return json({ jobs: [{ steps: [{ name: "Build", status: "completed", conclusion: "success" }] }] });
  return new Response(`unexpected ${path}`, { status: 404 });
};

const until = async (what, check, ms = 30000) => {
  const start = performance.now();
  while (!check()) {
    if (performance.now() - start > ms) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};
const text = (id) => document.getElementById(id).textContent;
const click = (label) => {
  const button = [...document.querySelectorAll("button")].find((b) => b.textContent === label && !b.hidden);
  if (!button) throw new Error(`no button "${label}"`);
  button.click();
};

try {
  // The real page body, then the real app.
  const xhr = new XMLHttpRequest();
  xhr.open("GET", "../index.html", false);
  xhr.send();
  const html = xhr.responseText;
  const doc = new DOMParser().parseFromString(html, "text/html");
  document.getElementById("page").replaceChildren(...doc.body.children);
  document.querySelectorAll("#page script").forEach((s) => s.remove());
  const image = rp3Image();
  const manifest = { device: "rp3", image: "rp3-rx-test.bin", version: "4.1.0-pinaak-test",
                     flash: { method: "wifi", files: [{ file: "rp3-rx-test.bin", offset: 0, sha256: await sha256Hex(image), bytes: image.length }] } };
  zip = zipSync({ "rp3-rx-test.bin": image, "rp3-rx-test.json": new TextEncoder().encode(JSON.stringify(manifest)) });

  sessionStorage.clear(); localStorage.clear();
  start();
  document.getElementById("repo").value = "o/r";
  document.getElementById("token").value = "my GitHub password";
  click("Sign in");
  await until("refusal", () => /does not look like a GitHub token/.test(text("signinStatus")));
  if (calls.length) throw new Error("a password must never be sent anywhere");

  document.getElementById("token").value = "github_pat_TEST";
  click("Sign in");
  await until("ready build", () => /^Ready/.test(text("buildStatus")));
  if (!/Signed in as tester/.test(text("who"))) throw new Error(`who: ${text("who")}`);
  if (calls.some((c) => c.auth !== "Bearer github_pat_TEST")) throw new Error("a request went out without the token");
  if (!sessionStorage.getItem("pinaak.token") || localStorage.getItem("pinaak.token")) throw new Error("token kept beyond this session");

  // Another domain: no build yet -> Build on GitHub with the ticked inputs.
  click("EU CE");
  await until("needs a build", () => /No build yet/.test(text("buildStatus")));
  click("Build on GitHub");
  await until("built", () => /^Ready/.test(text("buildStatus")), 60000);
  const dispatch = calls.find((c) => c.url.endsWith("/dispatches"));
  const inputs = JSON.parse(dispatch.body);
  if (JSON.stringify(inputs) !== JSON.stringify({ ref: "main", inputs: { device: "all", domain: "eu_ce_2400" } })) {
    throw new Error(`dispatch ${dispatch.body}`);
  }

  // Flash settings, then the RP3 file for its Wi-Fi page.
  click("Off");
  click("400000");
  let blob;
  URL.createObjectURL = (b) => { blob = b; return "blob:test"; };
  HTMLAnchorElement.prototype.click = function () {};
  click("Download RadioMaster RP3 receiver (drone) firmware with these settings");
  await until("download", () => blob);
  const settings = readSettings(new Uint8Array(await blob.arrayBuffer()));
  delete settings["flash-discriminator"];
  if (JSON.stringify(settings) !== JSON.stringify({ domain: 0, "rcvr-uart-baud": 400000 })) throw new Error(`settings ${JSON.stringify(settings)}`);
  result("OK 1 test (page flow against a fake GitHub)");
} catch (error) {
  const status = (id) => document.getElementById(id)?.textContent ?? "-";
  result(`FAILED page flow: ${error.message} | sign-in: ${status("signinStatus")} | build: ${status("buildStatus")}`);
}
