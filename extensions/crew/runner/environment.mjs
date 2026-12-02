import { mkdirSync } from "node:fs";
import { posix } from "node:path";
import { MemoryProvider, RealFSProvider } from "@earendil-works/gondolin";
import { createGuestNetwork } from "../env-runtime/lib/guest-network.mjs";
import { GUEST_WORKSPACE } from "../env-runtime/lib/gondolin-worker-paths.mjs";
import { chooseVmm } from "../env-runtime/lib/guest-vmm.mjs";
import { createTrackedVm } from "../env-runtime/lib/vm-lifecycle.mjs";
import { GUEST_SOURCES } from "./dependency-mount.mjs";

// VM creation is serialized process-wide: a VM's own process is identified among this process's children
// (vm-lifecycle.mjs), which is only unambiguous when creations do not overlap.
let creation = Promise.resolve();

// One agent's execution environment: a Gondolin VM that boots on first use, a host-held private workspace
// that outlives idle VM release, and a deny-by-default network. It knows nothing about Pi; the routing
// extension and any host-side tools reach the VM and the workspace only through this object.
export function createEnvironment({
  localCwd,
  label = "agent",
  seed,
  dependencySources,
  allowedHosts = [],
  secrets = {},
  onDenied,
  onRequest,
  idleMs = 20_000,
  createVm = createTrackedVm,
  vmm = chooseVmm(),
}) {
  const workspace = new MemoryProvider();
  let vm,
    starting,
    seeded,
    idleTimer,
    network,
    closed = false,
    inflight = 0;

  // Seeding is independent of the VM: host-side tools act on the workspace without ever booting it, so
  // anything that touches the workspace first waits for this. It runs once; a failure can be retried.
  const ready = () => {
    seeded ??= Promise.resolve(seed?.(workspace)).catch((error) => {
      seeded = undefined;
      throw error;
    });
    return seeded;
  };

  async function boot() {
    await ready();
    network = createGuestNetwork({ allowedHosts, secrets, onDenied, onRequest });
    const created = await createVm({
      sandbox: { vmm },
      sessionLabel: `crew ${label}`,
      httpHooks: network.httpHooks,
      env: {
        ...network.env,
        XDG_CACHE_HOME: "/tmp/xdg-cache",
        npm_config_cache: "/tmp/npm-cache",
        CACHE_DIR: "/tmp/cache",
      },
      vfs: {
        mounts: {
          [GUEST_WORKSPACE]: workspace,
          ...(dependencySources ? { [GUEST_SOURCES]: dependencySources } : {}),
        },
      },
    });
    return created;
  }

  const api = {
    localCwd,
    workspace,
    ready,
    isRunning: () => Boolean(vm),
    cancelIdle: () => clearTimeout(idleTimer),
    // Never releases mid-run or mid-tool; the workspace and secrets policy outlive the VM.
    armIdle() {
      clearTimeout(idleTimer);
      if (!(idleMs > 0) || !(vm || starting)) return;
      idleTimer = setTimeout(() => inflight === 0 && api.release().catch(() => undefined), idleMs);
      idleTimer.unref();
    },
    async withVm(use) {
      if (closed) throw new Error("Environment is closed");
      inflight += 1;
      clearTimeout(idleTimer);
      try {
        if (!vm) {
          starting ??= (creation = creation.catch(() => undefined).then(boot))
            .then((created) => (vm = created))
            .finally(() => (starting = undefined));
          await starting;
        }
        return await use(vm);
      } finally {
        inflight -= 1;
      }
    },
    async release() {
      clearTimeout(idleTimer);
      const active = vm ?? (await starting?.catch(() => undefined));
      vm = undefined;
      starting = undefined;
      for (const { name } of network?.secretManager?.listSecrets() ?? []) network.secretManager.deleteSecret(name);
      if (active) await active.close();
    },
    async close() {
      closed = true;
      await api.release();
    },
  };
  return api;
}

// Adapts a RealFSProvider to what the host-side suites expect from the VM's MemoryProvider:
// - Paths are normalized: Git operations build paths such as "//." (dir "/" joined with "."), which the memory
//   provider accepts and the real provider rejects with ENOENT.
// - A file cannot be written through a file created read-only: the provider creates the file with the requested
//   mode, then reopens it by path to write the content, which fails for modes like git objects' 0444. It is
//   written with owner write permission first, then given the requested mode.
// Which arguments are workspace paths: the first by default; both for two-path methods; only the link path for
// symlink (its target is stored as given).
const PATH_ARGUMENTS = { symlink: [1], rename: [0, 1], copyFile: [0, 1], link: [0, 1] };
const normalized = (value) => (typeof value === "string" && value.startsWith("/") ? posix.normalize(value) : value);
function hostWorkspace(provider) {
  const writeFile = async (path, data, options) => {
    const mode = options && typeof options === "object" ? options.mode : undefined;
    if (mode === undefined || mode & 0o200) return provider.writeFile(path, data, options);
    await provider.writeFile(path, data, { ...options, mode: mode | 0o200 });
    await provider.chmod(path, mode);
  };
  return new Proxy(provider, {
    get(target, name) {
      const value = name === "writeFile" ? writeFile : Reflect.get(target, name, target);
      if (typeof value !== "function") return value;
      const positions = PATH_ARGUMENTS[name] ?? [0];
      return (...args) =>
        value.apply(
          target,
          args.map((arg, index) => (positions.includes(index) ? normalized(arg) : arg)),
        );
    },
  });
}

// Host isolation: the same environment shape without a VM. The workspace is a real directory on this machine
// (`root`), exposed to the host-side suites through the same provider interface as the VM's private workspace,
// and the member's built-in tools act on it directly. Nothing here is a security boundary.
export function createHostEnvironment({ root, seed }) {
  mkdirSync(root, { recursive: true });
  const workspace = hostWorkspace(new RealFSProvider(root));
  let seeded;
  const ready = () => {
    seeded ??= Promise.resolve(seed?.(workspace)).catch((error) => {
      seeded = undefined;
      throw error;
    });
    return seeded;
  };
  return {
    isolation: "host",
    localCwd: root,
    workspace,
    ready,
    isRunning: () => false,
    cancelIdle: () => {},
    armIdle: () => {},
    withVm: () => Promise.reject(new Error("Host isolation has no VM")),
    // The workspace directory is kept after the member ends, for inspection.
    release: async () => {},
    close: async () => {},
  };
}
