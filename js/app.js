// PINAAK Flasher: tick what to build and how to set it up, build on GitHub, flash. All data shown comes from the
// private firmware repository (options.json, builds, manifests) through the operator's own token.
import { GitHub } from "./github.js";
import { applySettings, choicesFor, readSettings, sha256Hex } from "./firmware.js";
import { connect, webSerialAvailable, writeAndRestart } from "./flash.js";

const DEFAULT_REPO = "Pinaak-Aerial-Systems-Pvt-Ltd/pinaak-elrs-firmware";
const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  for (const child of children) if (child != null) node.append(child);
  return node;
};

const state = {
  gh: null,
  branch: "main",
  data: null,            // options.json
  selected: new Set(),   // device keys
  build: {},             // build option id -> value
  flash: {},             // flash option id -> value
  ready: new Map(),      // device key -> artifact
  unzipped: new Map(),   // artifact id -> {name: bytes}
  busy: false,
};

function setStatus(id, text, kind = "") {
  const node = $(id);
  node.textContent = text;
  node.className = `status ${kind}`.trim();
}

function log(line) {
  const box = $("log");
  box.hidden = false;
  box.textContent += line.endsWith("\n") ? line : `${line}\n`;
  box.scrollTop = box.scrollHeight;
}

// ---- 1. Sign in ----------------------------------------------------------------------------------------------

function storedToken() {
  return sessionStorage.getItem("pinaak.token") || localStorage.getItem("pinaak.token") || "";
}

async function signIn() {
  const token = $("token").value.trim();
  const repo = $("repo").value.trim() || DEFAULT_REPO;
  if (!token) { setStatus("signinStatus", "Paste the token first.", "bad"); return; }
  if (!/^(github_pat_|ghp_|gho_|ghu_)/.test(token)) {
    setStatus("signinStatus", "That does not look like a GitHub token (github_pat_… or ghp_…). Never use your password here.", "bad");
    return;
  }
  setStatus("signinStatus", "Checking…");
  try {
    const gh = new GitHub(token, repo);
    const info = await gh.check();
    state.gh = gh;
    state.branch = info.branch;
    state.data = await gh.options(info.branch);
    state.selected = new Set(Object.keys(state.data.devices));
    (($("remember").checked) ? localStorage : sessionStorage).setItem("pinaak.token", token);
    if (!$("remember").checked) localStorage.removeItem("pinaak.token");
    localStorage.setItem("pinaak.repo", repo);
    $("who").textContent = info.login ? `Signed in as ${info.login}` : "Signed in";
    $("footerRepo").textContent = info.repo;
    $("forget").hidden = false;
    setStatus("signinStatus", `Connected to ${info.repo} (${info.branch}).`, "ok");
    renderChoices();
    await refreshBuild();
  } catch (error) {
    setStatus("signinStatus", error.message, "bad");
  }
}

function forget() {
  sessionStorage.removeItem("pinaak.token");
  localStorage.removeItem("pinaak.token");
  location.reload();
}

// ---- 2./3. Choices ---------------------------------------------------------------------------------------------

function kindsSelected() {
  return [...state.selected].map((key) => state.data.devices[key].kind);
}

function pills(option, current, onChoose) {
  return el("div", { className: "pills" }, ...Object.entries(option.values).map(([value, info]) => {
    const button = el("button", { className: `pill${value === current ? " on" : ""}`, textContent: info.label || value });
    button.addEventListener("click", () => onChoose(value));
    return button;
  }));
}

function renderChoices() {
  const devices = $("devices");
  devices.replaceChildren();
  for (const [key, device] of Object.entries(state.data.devices)) {
    const box = el("input", { type: "checkbox", checked: state.selected.has(key) });
    const tile = el("label", { className: `tile${state.selected.has(key) ? " on" : ""}` }, box,
      el("span", {}, device.label, el("small", { textContent: `${device.chip} · flashed by ${device.flash === "usb" ? "USB" : "its Wi-Fi page"}` })));
    box.addEventListener("change", () => {
      if (box.checked) state.selected.add(key); else state.selected.delete(key);
      renderChoices();
      refreshBuild();
    });
    devices.append(tile);
  }
  const kinds = kindsSelected();
  const buildBox = $("buildOptions");
  buildBox.replaceChildren(...choicesFor(state.data.options, "build", kinds).map((option) => {
    const value = state.build[option.id] ?? option.default;
    return el("div", { className: "option" }, el("span", { textContent: option.label }),
      pills(option, value, (v) => { state.build[option.id] = v; renderChoices(); refreshBuild(); }));
  }));
  const flashBox = $("flashOptions");
  flashBox.replaceChildren(...choicesFor(state.data.options, "flash", kinds).map((option) => {
    const value = state.flash[option.id] ?? option.default;
    return el("div", { className: "option" }, el("span", { textContent: option.label }),
      pills(option, value, (v) => { state.flash[option.id] = v; renderChoices(); }));
  }));
  $("buildCard").hidden = false;
  $("settingsCard").hidden = state.selected.size === 0;
}

// ---- 2. Builds -------------------------------------------------------------------------------------------------

function buildInput(key) {
  return state.data.devices[key].build_input || key;
}

function domain() {
  const option = state.data.options.find((o) => o.id === "domain");
  return state.build.domain ?? option.default;
}

async function refreshBuild() {
  if (!state.gh || state.busy) return;
  state.ready.clear();
  $("buildButton").hidden = true;
  if (state.selected.size === 0) {
    setStatus("buildStatus", "Tick at least one module.");
    renderFlash();
    return;
  }
  setStatus("buildStatus", "Looking for a build…");
  try {
    const [head, builds] = await Promise.all([state.gh.headSha(state.branch), state.gh.builds()]);
    const missing = [];
    for (const key of state.selected) {
      const found = builds.find((b) => b.info.sha === head && b.info.domain === domain() &&
                                      (b.info.device === "all" || b.info.device === buildInput(key)));
      if (found) state.ready.set(key, found); else missing.push(key);
    }
    if (missing.length === 0) {
      const newest = [...state.ready.values()].sort((a, b) => new Date(b.created_at) - new Date(a.created_at))[0];
      setStatus("buildStatus", `Ready: built from the latest firmware (${head.slice(0, 7)}) on ${new Date(newest.created_at).toLocaleString()}.`, "ok");
    } else {
      const names = missing.map((k) => state.data.devices[k].label).join(" and ");
      setStatus("buildStatus", `No build yet of ${names} for these options and the latest firmware (${head.slice(0, 7)}).`);
      const button = $("buildButton");
      button.hidden = false;
      const input = missing.length > 1 ? "all" : buildInput(missing[0]);
      button.onclick = () => build(input);
    }
  } catch (error) {
    setStatus("buildStatus", error.message, "bad");
  }
  renderFlash();
}

async function build(input) {
  state.busy = true;
  $("buildButton").disabled = true;
  const progress = $("progress");
  progress.hidden = false;
  progress.replaceChildren(el("div", { className: "run", textContent: "Asking GitHub to build…" }));
  try {
    const run = await state.gh.startBuild(state.branch, input, domain());
    const started = Date.now();
    for (;;) {
      const status = await state.gh.run(run.id);
      const minutes = Math.floor((Date.now() - started) / 60000);
      progress.replaceChildren(
        el("div", { textContent: `Build on GitHub: ${status.status}${status.conclusion ? ` (${status.conclusion})` : ""} · ${minutes} min` }),
        ...status.steps.map((s) => el("div", {
          className: s.conclusion === "success" ? "done" : s.conclusion && s.conclusion !== "skipped" ? "fail" : s.status === "in_progress" ? "run" : "",
          textContent: `${s.conclusion === "success" ? "✓" : s.status === "in_progress" ? "…" : s.conclusion ? "✗" : "·"} ${s.name}`,
        })),
        el("a", { href: status.url, target: "_blank", rel: "noopener", textContent: "Open on GitHub" }));
      if (status.status === "completed") {
        if (status.conclusion !== "success") throw new Error(`The build ${status.conclusion}. Open it on GitHub for the log.`);
        break;
      }
      await new Promise((r) => setTimeout(r, 10000));
    }
  } catch (error) {
    setStatus("buildStatus", error.message, "bad");
  } finally {
    state.busy = false;
    $("buildButton").disabled = false;
  }
  await refreshBuild();
}

// ---- 4. Flash --------------------------------------------------------------------------------------------------

// The device's files from its build: checked against the manifest's SHA-256, flash settings written into the image.
async function preparedFiles(key) {
  const artifact = state.ready.get(key);
  if (!state.unzipped.has(artifact.id)) {
    log(`Downloading ${artifact.name} (${Math.round(artifact.size_in_bytes / 1024)} KB)…`);
    state.unzipped.set(artifact.id, await state.gh.download(artifact));
  }
  const files = state.unzipped.get(artifact.id);
  const manifest = Object.entries(files)
    .filter(([name]) => name.endsWith(".json"))
    .map(([, bytes]) => JSON.parse(new TextDecoder().decode(bytes)))
    .find((m) => m.device === key);
  if (!manifest || !manifest.flash) throw new Error(`The build has no flashing details for ${key} (built before the Flasher existed?): build again.`);
  const device = state.data.devices[key];
  const out = [];
  for (const entry of manifest.flash.files) {
    const data = files[entry.file];
    if (!data) throw new Error(`${entry.file} is missing from the build.`);
    if (await sha256Hex(data) !== entry.sha256) throw new Error(`${entry.file} does not match its checksum: not flashing it.`);
    if (entry.file === manifest.image) {
      const chosen = {};
      for (const option of choicesFor(state.data.options, "flash", [device.kind])) {
        chosen[option.id] = state.flash[option.id] ?? option.default;
      }
      const patched = applySettings(data, device.kind, state.data.options, chosen);
      log(`Settings for ${manifest.image}: ${JSON.stringify(readSettings(patched))}`);
      out.push({ file: entry.file, offset: entry.offset, data: patched });
    } else {
      out.push({ file: entry.file, offset: entry.offset, data });
    }
  }
  return { manifest, files: out };
}

async function flashUsb(key, bar, status) {
  const device = state.data.devices[key];
  try {
    const { manifest, files } = await preparedFiles(key);
    const ok = confirm(`Flash ${device.label} with ${manifest.version} (${domain()})?\n\n` +
      "Bench only, propellers off. Connect the module by USB now; the browser asks which port next.");
    if (!ok) return;
    const session = await connect({ expectChip: device.chip, expectFlash: device.flash_size, log });
    log(`Connected: ${session.chip}, flash ${session.flashSize || "size unknown"}.`);
    const total = files.reduce((n, f) => n + f.data.length, 0);
    const before = files.map((f, i) => files.slice(0, i).reduce((n, g) => n + g.data.length, 0));
    bar.hidden = false;
    await writeAndRestart(session, files, (index, written, size) => {
      bar.value = (before[index] + (written / size) * files[index].data.length) / total;
    });
    bar.value = 1;
    status.textContent = `Done: ${device.label} restarted with ${manifest.version}. Check it in the GCS (Settings > Radio & link).`;
    status.className = "status ok";
  } catch (error) {
    status.textContent = error.name === "NotFoundError" ? "No port chosen." : error.message;
    status.className = "status bad";
  }
}

async function downloadForWifi(key, status) {
  try {
    const { manifest, files } = await preparedFiles(key);
    const image = files.find((f) => f.file === manifest.image);
    const url = URL.createObjectURL(new Blob([image.data], { type: "application/octet-stream" }));
    el("a", { href: url, download: manifest.image }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    status.textContent = `Downloaded ${manifest.image} with your settings. Upload it on the receiver's own page (steps above).`;
    status.className = "status ok";
  } catch (error) {
    status.textContent = error.message;
    status.className = "status bad";
  }
}

function renderFlash() {
  const box = $("flashTargets");
  box.replaceChildren();
  const ready = [...state.selected].filter((key) => state.ready.has(key));
  $("flashCard").hidden = ready.length === 0;
  for (const key of ready) {
    const device = state.data.devices[key];
    const status = el("p", { className: "status" });
    const card = el("div", { className: "target" }, el("h3", { textContent: device.label }));
    if (device.flash === "usb") {
      const bar = el("progress", { max: 1, value: 0, hidden: true });
      const button = el("button", { className: "primary", textContent: `Flash ${device.label} over USB` });
      if (!webSerialAvailable()) {
        button.disabled = true;
        status.textContent = "Flashing over USB needs Chrome or Edge on a computer (Web Serial).";
      }
      button.addEventListener("click", async () => { button.disabled = true; await flashUsb(key, bar, status); button.disabled = false; });
      card.append(el("ol", {},
        el("li", { textContent: "Unplug the module from the GCS and plug it into this computer by USB-C." }),
        el("li", { textContent: "Press the button and pick its port; the page checks the chip before writing anything." })),
        button, bar, status);
    } else {
      const button = el("button", { className: "primary", textContent: `Download ${device.label} firmware with these settings` });
      button.addEventListener("click", () => downloadForWifi(key, status));
      card.append(el("ol", {},
        el("li", { textContent: "Download the firmware (button below)." }),
        el("li", { textContent: "Start the receiver's Wi-Fi: GCS Settings > Radio & link > receiver Wi-Fi (or leave it without a link for 60 s if Wi-Fi auto-on is set)." }),
        el("li", { textContent: "Join the receiver's Wi-Fi network, open http://10.0.0.1 and upload the file under Update." })),
        button, status);
    }
    box.append(card);
  }
}

// ---- start (js/main.js on the page; the tests call it after putting the page in place) -------------------------

export function start() {
  $("repo").value = localStorage.getItem("pinaak.repo") || DEFAULT_REPO;
  $("token").value = storedToken();
  $("remember").checked = Boolean(localStorage.getItem("pinaak.token"));
  $("signinButton").addEventListener("click", signIn);
  $("forget").addEventListener("click", forget);
  $("token").addEventListener("keydown", (e) => { if (e.key === "Enter") signIn(); });
  if ($("token").value) signIn();
}
