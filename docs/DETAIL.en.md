# Note-first workflow

![A decision note progressing through review, implementation, and verification](preview.svg)

## What it does

This Host bundle registers an original, concise `write-notes-like-deepseek` Skill and the `note_workflow_preflight` tool. For a non-trivial task, the preflight searches active notes in the current workspace, requires an updated owning note when a relevant match exists, or a validated `proposed/` note when none does. When a decision is being replaced, `confirm` must list the exact matched notes in `supersedes`; they have to be archived in the same batch (body preserved, `Replaced by:` recorded) and the new note must point back with `Replaces:`. Preflight and verification state are bound to that workspace, and every note path is re-verified with canonical containment inside `.agents/notes/`. The bundled verifier checks tree/status/sections, relative links, the archive seal manifest, and reciprocal replacement links. The write gate covers recognized workspace/file mutations, explicit write commands, ambiguous/compound shell commands, and DSH-dispatched commits, not task-orchestration tools such as `todo_write`. Simple allowlisted read-only commands such as `pwd`, `rg`, `grep`, `git status`, and `git diff` pass without preflight; redirects, command chaining, interpreters, and uncertain commands stay gated. Only an exact `npm run verify-notes` command executed by a recognized terminal tool with `exitCode === 0` counts; recognized DSH-dispatched commit calls also require the note to be valid under `implemented/`.

## Use

1. Install and enable **Note-first workflow** in the DSH Plugin Manager.
2. Before the first write for each file-changing request, the Agent calls `note_workflow_preflight` once. For purely mechanical work, use `mechanical` (no decision note is needed, but the call is still required to open the write gate).
3. For non-trivial work, inspect active notes with topic keywords; update an owning note or create a `proposed/` note, then use `confirm` before code edits.
4. Promote implemented proposals and archive fully superseded notes in the same change. Run `npm run verify-notes` before committing.
5. If the workspace does not define that script, copy `scripts/verify-notes.mjs` into the project's `scripts/` directory and add `"verify-notes": "node ./scripts/verify-notes.mjs"` under `scripts` in `package.json`.
6. To read the notes in Obsidian, point the plugin at a vault and run `note_sync_obsidian`; note writes also sync automatically.

## Obsidian sync

`note_sync_obsidian` mirrors `.agents/notes/` into `<vault>/<project folder>/[<subdir>/]<status>/<category>/<date-topic>.md`. The workspace stays the source of truth and the vault is a one-way copy. The vault path resolves in this order: tool argument `vaultPath`, then `OBSIDIAN_VAULT_PATH`, then plugin config `vaultPath`, then the workspace file `.agents/obsidian.json` (`{"vaultPath": "...", "projectFolder": "...", "subdir": "...", "autoSync": true}`), and only then auto-detection of Obsidian's own registry (`~/Library/Application Support/obsidian/obsidian.json` on macOS, `~/.config/obsidian/obsidian.json` on Linux, `%APPDATA%/obsidian/obsidian.json` on Windows). Tool arguments: `vaultPath?`, `projectFolder?` (defaults to the workspace folder name), `notePaths?`, `dryRun?`, `prune?`. Identical content is left untouched and the call reports `written`/`unchanged`/`pruned`/`skipped`. Set plugin config `autoSync: false` to disable syncing after note writes.

## Important limits

The workspace must provide the `verify-notes` npm script; this bundle includes a verifier that can be copied/configured for the project, but it does not silently alter a workspace's package manifest. The plugin can only gate tool calls routed through the DSH dispatcher and can only recognize supported tool names/argument shapes. It cannot intercept external or GUI Git commits or prove the model's semantic classification or alternative reasoning is correct. A project-level Skill with the same name may take precedence over the bundled Skill. Sync overwrites manual vault copies of the same file and only deletes stale files when `prune: true` is passed. The `fs` service has no mkdir, so missing folders are created with `mkdir -p` through `subprocess`; if that service is unavailable, or the vault is outside the writable roots under a `workspace-write` policy, the sync reports an actionable error instead.
