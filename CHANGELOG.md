# Changelog

All notable changes to this project are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows
[Semantic Versioning](https://semver.org/) once it is released.

## [Unreleased]

## [0.1.0-beta.3] - 2026-12-02

### Fixed

- Host isolation: GitHub Git operations (status, checkout, stage, commit, push) and salvage failed with
  `ENOENT: lstat '.'`. The Git layer builds paths such as `//.`, which the VM's in-memory workspace accepts and a
  real directory rejected; host workspace paths are now normalized.

## [0.1.0-beta.2] - 2026-12-02

### Fixed

- Host isolation: seeding a member's workspace failed with `EACCES` on read-only files such as git objects
  (`0444`). Files are now written with owner write permission first, then given their seeded mode.

## [0.1.0-beta.1] - 2026-12-01

### Added

- Host isolation: `start_crew` takes `environment.isolation`, `"sandbox"` (default, one Gondolin VM per member) or
  `"host"`. In host isolation members run without a VM: each works in a fresh workspace directory seeded from the
  pinned revision, with the host's toolchain, and the VM preflight is skipped. It is not a security boundary; the
  member's shell does not inherit `HALL_GITHUB_TOKEN` or other secret-named variables, and GitHub operations still
  run on the host through the suite.

## [0.1.0-beta.0] - 2026-11-13

First beta. What the Crew does:

### Added

- `start_crew` launches role-based agents. Each is a Pi session whose built-in tools run in its own
  [Gondolin](https://github.com/earendil-works/gondolin) VM; there is no fallback to the host.
- GitHub tools (typed Git operations and pull requests) come from the
  [Armory](https://github.com/MockaSort-Studio/hall-armory) and run on the host: the credential never enters a VM.
  A member can call exactly the operations its role and roster entry declare; Crew keeps no per-operation
  tables and inspects no tool input.
- The runner decides outcomes (`completed`, `needs_input`, `failed`, `cancelled`), not the model. A member that
  opened a pull request completes only when CI is green on the commit it pushed; red CI resumes the same session
  with the failing checks, and changes to the files that define the checks are reported to Main.
- Dependencies between members (`dependsOn`), questions (`request_input`), follow-ups that reopen a completed
  member, cancel (kills the running commands), and best-effort salvage of unsaved work to the member's branch.
- Main's lifecycle decisions: `crew_hold` acknowledges a waiting member without a turn (blocker, owner, resume
  condition, optional PR/head/artifact), and `crew_handoff` ends one as partial or superseded work with its unmet
  criteria and saved evidence, releasing its VM but never its dependents. `crew_status` shows one current state,
  the latest report with its time, and the latest CI snapshot of an exact head; `none` and `unavailable` checks
  are never green, and `completed` is not review or acceptance.
- Specialist routing from `SPECIALIST_ROUTES` (`crew_route`): which persona works on which path.
- A TUI: a footer line per active crew and a dashboard (`/crew-dashboard`) with live turns, tools, errors,
  tokens, context usage and compactions.
- `/crew-doctor` checks that a machine can run a Crew (it boots a VM).
- Skills for dispatching and review: `engineering-execution`, `engineering-review`, `post-iteration-review`,
  `security-boundary-review`.
- Members granted bash get verified, read-only dependency sources and Prettier at `/opt/crew/dependency-sources`
  (SRI-checked public npm artifacts) so they can format in the guest.
- `requiredCapabilities` on a member asserts authorization (suite and operations) before launch.
- An optional `{ kind: "autonomy", allowedFileClasses, forbiddenFiles }` input gives a member scope guidance, and
  the Crew contract tells every member what always needs Main's answer. Unknown keys, a kind that only matches
  `autonomy` case-insensitively, and backticks or control characters in patterns are rejected.

### Known limits

See [what to expect from the beta](docs/crew/beta-expectations.md).

- A crew does not survive its host process; pushed branches do.
- One host per Pi. Supported hosts follow Gondolin: macOS arm64 and Linux x64 (QEMU elsewhere).
- Reviewing and landing pull requests belong to reviewers, Main and humans.
