import { strict as assert } from "node:assert";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { crewEnvironment } from "../../extensions/crew/crew/lib/crew-environment.mjs";
import { buildLaunchSpec } from "../../extensions/crew/crew/lib/host-launch.mjs";
import { createHostEnvironment } from "../../extensions/crew/runner/environment.mjs";
import { validateCrewLaunch } from "../../extensions/crew/runner/launch-validation.mjs";
import { hostShellEnv } from "../../extensions/crew/runner/routing-extension.mjs";

test("isolation defaults to sandbox and accepts host", () => {
  assert.deepEqual(crewEnvironment({ microvm: "auto" }), { microvm: "auto" });
  assert.deepEqual(crewEnvironment({ isolation: "sandbox" }), { microvm: "auto" });
  assert.deepEqual(crewEnvironment({ isolation: "host" }), { microvm: "auto", isolation: "host" });
  assert.throws(() => crewEnvironment({ isolation: "none" }), /Unsupported Crew isolation/);
});

test("the launch spec carries host isolation to the crew host", () => {
  const config = { runId: "r", environment: { microvm: "auto", isolation: "host" }, agents: [] };
  assert.equal(buildLaunchSpec({ config, directory: "/d", env: {} }).spec.isolation, "host");
  const sandboxed = { runId: "r", environment: { microvm: "auto" }, agents: [] };
  assert.equal(buildLaunchSpec({ config: sandboxed, directory: "/d", env: {} }).spec.isolation, undefined);
});

test("host isolation skips the VM preflight", async () => {
  const members = [{ handle: "developer-panoramix-00", tools: ["read", "bash"], suiteGrants: [] }];
  const common = { runId: "r", crewDir: "/d", members, scrub: String, send: () => {}, createMemberAgent: () => {} };
  let preflights = 0;
  const preflight = async () => {
    preflights += 1;
    throw new Error("no VM here");
  };
  const { crew, dispatcher } = await validateCrewLaunch({ ...common, isolation: "host", preflight });
  assert.equal(preflights, 0);
  assert.equal(crew.isolation, "host");
  await dispatcher.dispose();
  await assert.rejects(validateCrewLaunch({ ...common, preflight }), /need a Gondolin VM/);
});

test("a host environment seeds a real directory once and has no VM", async () => {
  const root = join(mkdtempSync(join(tmpdir(), "crew-host-")), "workspace");
  try {
    let seeds = 0;
    const environment = createHostEnvironment({
      root,
      seed: async (workspace) => {
        seeds += 1;
        await workspace.mkdir("/lib", { recursive: true });
        await workspace.writeFile("/lib/a.ex", "defmodule A do end\n");
      },
    });
    await environment.ready();
    await environment.ready();
    assert.equal(seeds, 1);
    assert.equal(environment.localCwd, root);
    assert.equal(readFileSync(join(root, "lib", "a.ex"), "utf8"), "defmodule A do end\n");
    assert.equal(String(await environment.workspace.readFile("/lib/a.ex")), "defmodule A do end\n");
    assert.equal(environment.isRunning(), false);
    await assert.rejects(
      environment.withVm(() => {}),
      /no VM/,
    );
    await environment.close();
    assert.equal(readFileSync(join(root, "lib", "a.ex"), "utf8"), "defmodule A do end\n");
  } finally {
    rmSync(join(root, ".."), { recursive: true, force: true });
  }
});

test("a host member's shell does not inherit secrets", () => {
  const env = hostShellEnv({
    PATH: "/usr/bin",
    HOME: "/home/u",
    HALL_GITHUB_TOKEN: "t",
    GITHUB_TOKEN: "t",
    GH_TOKEN: "t",
    ANTHROPIC_API_KEY: "k",
    PI_CREW_COMM_TOKEN: "c",
    PI_SDK_ACTOR_ID: "a",
    AWS_SECRET_ACCESS_KEY: "s",
  });
  assert.deepEqual(env, { PATH: "/usr/bin", HOME: "/home/u" });
});

test("a host-isolated member works in its seeded workspace on this machine, without secrets", async (t) => {
  const { mkdirSync, writeFileSync, existsSync } = await import("node:fs");
  const { ModelRuntime } = await import("@earendil-works/pi-coding-agent");
  const { writeSeedArchive } = await import("../../extensions/crew/env-runtime/lib/repository-seed-archive.mjs");
  const { createMemberAgent } = await import("../../extensions/crew/runner/member-agent.mjs");
  const { mockModel, providerFor } = await import("./mock-model.mjs");
  const call = (name, args = {}) => ({ toolCall: { name, arguments: JSON.stringify(args) } });
  const server = mockModel((n) =>
    n === 1
      ? call("bash", { command: 'cat seeded.txt; echo "token=[$HALL_GITHUB_TOKEN]"; echo made > made.txt' })
      : { text: "done" },
  );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dir = mkdtempSync(join(tmpdir(), "crew-host-member-"));
  const previous = process.env.HALL_GITHUB_TOKEN;
  process.env.HALL_GITHUB_TOKEN = "must-not-leak";
  let agent;
  t.after(async () => {
    await agent?.dispose();
    server.close();
    rmSync(dir, { recursive: true, force: true });
    if (previous === undefined) delete process.env.HALL_GITHUB_TOKEN;
    else process.env.HALL_GITHUB_TOKEN = previous;
  });
  const modelRuntime = await ModelRuntime.create({
    authPath: join(dir, "auth.json"),
    modelsPath: join(dir, "models.json"),
  });
  modelRuntime.registerProvider("mock", providerFor(server));
  const tree = join(dir, "tree");
  mkdirSync(tree);
  writeFileSync(join(tree, "seeded.txt"), "from the seed\n");
  // Git objects are read-only: the seed must still write them into a real directory.
  mkdirSync(join(tree, ".git", "objects", "01"), { recursive: true });
  writeFileSync(join(tree, ".git", "objects", "01", "5d13"), "object\n", { mode: 0o444 });
  let prepared = false;
  agent = await createMemberAgent({
    prepareSources: async () => ((prepared = true), { available: [], failures: [] }),
    member: {
      handle: "developer-panoramix-00",
      instructions: "You are Panoramix.",
      tools: ["read", "bash"],
      suiteGrants: [],
      model: "mock/mock-model",
    },
    crew: {
      runId: "run1",
      dir,
      isolation: "host",
      seedArchive: writeSeedArchive(tree, "a".repeat(40)),
      modelRuntime,
      settings: { retry: { enabled: false } },
      idleMs: 0,
    },
  });
  const result = await agent.run.prompt("look");
  assert.equal(result.status, "completed");
  assert.equal(prepared, false, "no guest dependency mount in host isolation");
  const root = agent.environment.localCwd;
  assert.ok(root.startsWith(join(dir, "agents", "developer-panoramix-00", "workspace-")));
  assert.ok(existsSync(join(root, "made.txt")), "bash ran in the workspace on the host");
  const object = join(root, ".git", "objects", "01", "5d13");
  assert.equal(readFileSync(object, "utf8"), "object\n");
  assert.equal(statSync(object).mode & 0o777, 0o444, "the seeded mode is kept");
  const seen = server.requests
    .flatMap((body) =>
      JSON.parse(body)
        .messages.filter((m) => m.role === "tool")
        .map((m) => String(m.content)),
    )
    .join("\n");
  assert.match(seen, /from the seed/);
  assert.match(seen, /token=\[\]/);
  assert.match(server.requests[0], /Isolation: host/);
});

test("git operations work on a host workspace as they do on the VM's", async (t) => {
  const { execFileSync } = await import("node:child_process");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  const git = (await import("isomorphic-git")).default;
  const { writeSeedArchive } = await import("../../extensions/crew/env-runtime/lib/repository-seed-archive.mjs");
  const { populateRepositoryWorkspace } = await import(
    "../../extensions/crew/env-runtime/lib/repository-workspace.mjs"
  );
  const { workspaceFs } = await import("../../extensions/crew/runner/workspace-fs.mjs");
  const dir = mkdtempSync(join(tmpdir(), "crew-host-git-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tree = join(dir, "tree");
  mkdirSync(tree);
  const run = (...args) => execFileSync("git", args, { cwd: tree, stdio: "pipe" }).toString().trim();
  run("init", "-q", "-b", "main");
  writeFileSync(join(tree, "README.md"), "hello\n");
  run("add", "README.md");
  run("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  const revision = run("rev-parse", "HEAD");
  const environment = createHostEnvironment({
    root: join(dir, "workspace"),
    seed: (workspace) => populateRepositoryWorkspace(workspace, writeSeedArchive(tree, revision)),
  });
  await environment.ready();
  // The suite's view: dir "/" over the provider, which yields paths such as "//." and "//README.md".
  const fs = workspaceFs(environment.workspace);
  assert.deepEqual(await git.statusMatrix({ fs, dir: "/" }), [["README.md", 1, 1, 1]]);
  await environment.workspace.writeFile("/notes.txt", "/etc/not-a-path\n");
  assert.equal(readFileSync(join(dir, "workspace", "notes.txt"), "utf8"), "/etc/not-a-path\n", "content untouched");
  await git.add({ fs, dir: "/", filepath: "notes.txt" });
  const oid = await git.commit({ fs, dir: "/", message: "notes", author: { name: "m", email: "m@m" } });
  assert.equal((await git.log({ fs, dir: "/", depth: 1 }))[0].oid, oid);
  assert.deepEqual(await git.statusMatrix({ fs, dir: "/" }), [
    ["README.md", 1, 1, 1],
    ["notes.txt", 1, 1, 1],
  ]);
});
