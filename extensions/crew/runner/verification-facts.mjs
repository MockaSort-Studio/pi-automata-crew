export function verificationFacts(sources, bashGranted) {
  if (!bashGranted)
    return "Verification prerequisites: bash is not granted. Project dependency-backed tests require hosted CI; do not report them as passed.";
  const root = "/opt/crew/dependency-sources";
  const available = sources?.available ?? [];
  return [
    "Verification prerequisites: bash runs in the guest; individual tools and project dependencies are not guaranteed.",
    `Verified public dependency source snapshots: ${available.length ? available.join(", ") : "none"}; manifest at ${root}/manifest.json.`,
    ...(sources?.failures ?? []),
    available.includes("prettier")
      ? `Guest formatter: node ${root}/prettier/bin/prettier.cjs --write <workspace paths>.`
      : "Guest formatter unavailable; do not substitute a host formatter.",
    "The guest has no git binary: use the pull request files and diff operations to see changes. Its BusyBox grep lacks --include (use find with grep, or grep -r on a path).",
    ...(available.some((name) => name === "ws" || name === "typebox")
      ? ["The ws and typebox mounts are source only: they cannot be imported or run without a workaround."]
      : []),
    "Source snapshots are not installed project dependencies. Run syntax or focused tests only when their prerequisites are actually present; project dependency-backed tests require hosted CI when absent. Label guest, host, CI, and unperformed evidence separately.",
  ].join("\n");
}

export function hostVerificationFacts(root, bashGranted) {
  return [
    `Isolation: host. There is no VM: your tools act on this machine in your workspace ${root}, which holds the repository checkout. Work only inside it.`,
    bashGranted
      ? "bash runs on the host with the toolchain installed there; if the repository provides a dev shell (for example a Nix flake), run project commands through it (nix develop -c <command>). Label host and unperformed evidence separately; do not report checks you did not run."
      : "bash is not granted: you cannot run project checks; do not report them as passed.",
    "Commit and push only with the granted GitHub operations, to your authorized branch; do not use the git CLI to push.",
  ].join("\n");
}
