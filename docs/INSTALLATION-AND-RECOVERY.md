# MAGI Installation and Recovery (Windows 11)

This guide covers the current `D:\rohit1\MAGI` development layout. Keep the repository and generated build files on `D:`; do not copy private credentials into the hub or source tree.

## Prerequisites and layout

- Windows 11, Git for Windows, Node.js **22.18 or newer**, and pnpm. The app uses Electron, React, TypeScript, and Node's built-in SQLite support. Current app dependencies are pinned by `app\pnpm-lock.yaml`.
- Rust/Cargo **1.80 or newer** and the `x86_64-pc-windows-gnu` target for the Win32 helper. The repository's Cargo configuration points to its bundled GNU linker under `native-helper\target\toolchains\`.
- AI inference is cloud-based by default; no local model or GPU setup is required.

Repository directories:

- `app\` — Electron desktop app and React UI.
- `native-helper\` — Rust Win32 helper for process Job Objects and telemetry.
- `packages\` — TypeScript adapters, planner, orchestrator, integration, and bridge packages.
- `hub\` — project coordination, runtime database, reports, and agent messages.

## Build, test, and launch

Open PowerShell and run:

```powershell
Set-Location D:\rohit1\MAGI\app
pnpm install --frozen-lockfile    # only when app dependencies are not present
pnpm run typecheck
pnpm run test
pnpm run build
.\node_modules\.bin\electron.cmd .
```

The development UI can be run with `pnpm run dev`. To build the Win32 helper, use:

```powershell
Set-Location D:\rohit1\MAGI\native-helper
cargo build --release --target x86_64-pc-windows-gnu
```

The environment detector looks for `native-helper\target\release\magi-win32-helper.exe` and `native-helper\target\x86_64-pc-windows-gnu\release\magi-win32-helper.exe`.

Each TypeScript package has its own strict config. For example:

```powershell
Set-Location D:\rohit1\MAGI
node .\app\node_modules\typescript\bin\tsc --noEmit -p .\packages\session-bridge\tsconfig.json
node --test .\packages\session-bridge\tests\*.test.ts
```

Replace `session-bridge` with the package being checked.

## Agent setup

- **CASPER / OpenCode:** use `opencode-cli.exe` **2.5.1**. Discovery checks `%LOCALAPPDATA%\Programs\ai.opencode.desktop\resources\opencode-cli.exe`, then the dynamically discovered CLI directories under `%APPDATA%\ai.opencode.desktop\cli\`. Avoid hardcoding an AppData version subfolder. MAGI connects through `opencode serve --hostname 127.0.0.1 --port <port>` and its local HTTP/SSE API. Keep it bound to loopback.
- **MELCHIOR / Codex:** expected CLI is `codex-cli 0.177.1` in the Windows Store `OpenAI.Codex` bundle. MAGI checks `where.exe codex` first, then queries `Get-AppxPackage -Name OpenAI.Codex` and uses its current `InstallLocation`. Do not hardcode the Store's versioned package directory. The primary connection is `codex app-server`; `codex exec --json` is the fallback.
- **BALTHASAR / Antigravity:** install the Antigravity desktop app. Structured Handoff Mode is the supported default and does not require installing the optional Python SDK or configuring an API key.

Keep agent approvals in MAGI's Approval Gate. Do not copy API keys, passwords, or server credentials into reports, messages, or source files.

## Database backup and restore

The active database is `hub\.magi-runtime\magi.db`. Use MAGI's **Backup DB** action; it runs SQLite `VACUUM INTO` for a consistent standalone snapshot, including data committed through WAL, and saves it under `hub\.magi-runtime\backups\magi-backup-<timestamp>.db`.

To restore a snapshot:

1. Exit MAGI and stop any local MAGI services using the database.
2. Copy the complete `hub\.magi-runtime\` directory to a dated recovery folder so the current database and any SQLite sidecar files are preserved.
3. Move the current runtime directory aside, create a fresh `hub\.magi-runtime\`, and copy the chosen backup file there as `magi.db`.
4. Start MAGI and verify the project, prompt history, approvals, and audit log. Keep the recovery copy until the restored database is confirmed.

## Git integration rollback

Integration requires an explicit approval ID. The integration result includes the pre-merge `rollbackSha` and a durable `rollbackRef`. If post-merge verification fails, the integrator leaves the target branch at its pre-merge SHA. After a successful integration, restore that SHA with the result values:

```ts
const result = await integrateApprovedBranch({
  repoRoot,
  sourceBranch,
  targetBranch: "main",
  approvalId,
});

// If a later recovery is required, first ensure the target worktree is clean.
await rollbackIntegration(repoRoot, result.targetBranch, result.rollbackSha);
```

Do not delete `refs/magi/rollback/...` until the integration is no longer needed for recovery. The rollback operation refuses to reset a dirty checked-out target worktree.

## Troubleshooting

- **Node or SQLite errors:** check `node --version` is 22.18 or newer, reinstall the locked app dependencies from `app\` if needed, then rerun typecheck and tests.
- **Electron window fails to open:** run `pnpm run build` in `app\` before `electron.cmd .`; inspect the terminal output for renderer or Electron build errors.
- **OpenCode not detected or connection refused:** verify `opencode-cli.exe --version`, start the CLI server on `127.0.0.1`, check the selected port, and confirm the client uses the server's current local authentication details. Do not publish those details.
- **Codex not detected:** check `where.exe codex`; if absent, confirm the `OpenAI.Codex` Store app is installed and let MAGI discover its current `InstallLocation`.
- **Antigravity SDK check fails:** Handoff Mode remains available; the optional SDK is not required for the default flow.
- **Win32 helper missing:** verify the GNU target is installed with `rustup target list --installed`, build with the command above, and confirm the helper exists in one of the detector paths.
- **Worktree or rollback refuses to proceed:** preserve the worktree, inspect `git status`, save or discard intended local changes, and retry only when the target worktree is clean. Keep the reported rollback SHA/ref for recovery.
- **Database recovery issue:** stop all MAGI processes before replacing runtime data. Restore from a `VACUUM INTO` backup and keep the pre-restore runtime copy.
