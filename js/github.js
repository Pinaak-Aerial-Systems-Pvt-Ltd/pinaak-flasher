// The private firmware repository through the GitHub REST API, with the operator's own fine-grained token
// (Actions: read and write, Contents: read on that repository only). The token never leaves this browser except in
// requests to api.github.com.
import { unzipSync } from "../vendor/fflate-0.8.4/browser.js";
import { parseArtifactName } from "./firmware.js";

const API = "https://api.github.com";
const WORKFLOW = "build.yml";

export class GitHub {
  constructor(token, repo) {
    this.token = token;
    this.repo = repo;
  }

  async request(path, { method = "GET", body, accept = "application/vnd.github+json" } = {}) {
    const response = await fetch(path.startsWith("http") ? path : `${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: accept,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      let message = response.statusText;
      try { message = (await response.json()).message || message; } catch (e) { /* not JSON */ }
      if (response.status === 401) message = "the token is not valid (expired or mistyped)";
      if (response.status === 403 || response.status === 404) message += " — check that the token may use this repository";
      throw new Error(`GitHub ${response.status}: ${message}`);
    }
    return response;
  }

  async json(path, options) {
    const response = await this.request(path, options);
    return response.status === 204 ? null : response.json();
  }

  // Who the token belongs to, and that it can see the firmware repository.
  async check() {
    const repo = await this.json(`/repos/${this.repo}`);
    let login = "";
    try { login = (await this.json("/user")).login; } catch (e) { /* fine-grained tokens may not read the profile */ }
    return { login, repo: repo.full_name, branch: repo.default_branch };
  }

  // elrs-target/options.json from the firmware repository: the one list of options.
  async options(branch) {
    return this.json(`/repos/${this.repo}/contents/elrs-target/options.json?ref=${encodeURIComponent(branch)}`,
                     { accept: "application/vnd.github.raw+json" });
  }

  async headSha(branch) {
    return (await this.json(`/repos/${this.repo}/commits/${encodeURIComponent(branch)}`)).sha;
  }

  // Unexpired firmware builds, newest first, with what each contains.
  async builds() {
    const list = await this.json(`/repos/${this.repo}/actions/artifacts?per_page=100`);
    return list.artifacts
      .filter((a) => !a.expired)
      .map((a) => ({ ...a, info: parseArtifactName(a.name) }))
      .filter((a) => a.info)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  }

  // Starts the "Build firmware" workflow; returns the run it started.
  async startBuild(branch, device, domain) {
    const since = Date.now();
    await this.json(`/repos/${this.repo}/actions/workflows/${WORKFLOW}/dispatches`, {
      method: "POST",
      body: { ref: branch, inputs: { device, domain } },
    });
    // The dispatch answers without a run id: find the new run (a few seconds later).
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise((r) => setTimeout(r, 3000));
      const runs = await this.json(`/repos/${this.repo}/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&branch=${encodeURIComponent(branch)}&per_page=5`);
      const run = runs.workflow_runs.find((r) => new Date(r.created_at).getTime() >= since - 10000);
      if (run) return run;
    }
    throw new Error("The build was asked for, but GitHub did not show it within a minute: look in the repository's Actions tab.");
  }

  async run(id) {
    const [run, jobs] = await Promise.all([
      this.json(`/repos/${this.repo}/actions/runs/${id}`),
      this.json(`/repos/${this.repo}/actions/runs/${id}/jobs`),
    ]);
    const steps = (jobs.jobs[0]?.steps || []).map((s) => ({ name: s.name, status: s.status, conclusion: s.conclusion }));
    return { status: run.status, conclusion: run.conclusion, url: run.html_url, steps };
  }

  async runBuilds(id) {
    const list = await this.json(`/repos/${this.repo}/actions/runs/${id}/artifacts`);
    return list.artifacts.map((a) => ({ ...a, info: parseArtifactName(a.name) })).filter((a) => a.info);
  }

  // The artifact's files: {name: Uint8Array}. GitHub answers with a redirect to its file storage, which allows
  // downloads from web pages.
  async download(artifact) {
    const response = await this.request(artifact.archive_download_url);
    return unzipSync(new Uint8Array(await response.arrayBuffer()));
  }
}
