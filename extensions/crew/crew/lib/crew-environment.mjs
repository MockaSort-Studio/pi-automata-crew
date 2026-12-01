import { preflightWorkerSandbox } from "../../env-runtime/lib/sandbox-preflight.mjs";

const validMicrovms = new Set(["auto", "gondolin"]);
// "sandbox" (default): every member's tools run in its own Gondolin VM. "host": no VM; tools run directly on
// this machine in a per-member workspace directory, with the host's toolchain. Host mode is not a security
// boundary: choose it only for trusted work.
const validIsolations = new Set(["sandbox", "host"]);

export function crewEnvironment(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Unsupported Crew microVM environment.");
  const microvm = value.microvm ?? "auto";
  const isolation = value.isolation ?? "sandbox";
  const repository = value.repository;
  if (!validMicrovms.has(microvm)) throw new Error(`Unsupported Crew microVM environment: ${microvm}`);
  if (!validIsolations.has(isolation)) throw new Error(`Unsupported Crew isolation: ${isolation}`);
  if (
    repository &&
    (typeof repository !== "object" ||
      !/^[^/\s]+\/[^/\s]+$/.test(repository.repo ?? "") ||
      !/^[0-9a-f]{40}$/i.test(repository.revision ?? "") ||
      typeof repository.base !== "string" ||
      !repository.base)
  )
    throw new Error("Unsupported Crew repository environment.");
  return { microvm, ...(isolation === "host" ? { isolation } : {}), ...(repository ? { repository } : {}) };
}

export async function resolveCrewEnvironment(value, { preflight = preflightWorkerSandbox } = {}) {
  const environment = crewEnvironment(value);
  try {
    await preflight({ sandbox: { kind: "gondolin" } });
    return { microvm: "gondolin", sandbox: { kind: "gondolin" } };
  } catch (error) {
    throw new Error(`Gondolin sandbox is required for Crew workers: ${String(error.message ?? error)}`);
  }
}
