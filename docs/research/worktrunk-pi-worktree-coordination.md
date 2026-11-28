# Worktrunk, Pi, and terminal worktrees

## Recommendation

Give each tool one job: Worktrunk owns Git worktree creation and navigation; Pi runs the coding agent. Keep one clean primary checkout on the repository's default branch, and create task worktrees through Worktrunk.

This keeps Worktrunk's path and base-branch behavior authoritative. Worktrunk's Pi integration reports activity in `wt list`; it neither creates worktrees nor controls Pi's workspace. [Worktrunk switch](https://worktrunk.dev/switch/), [Pi extension documentation](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)

## Where worktrees live and how they get a fresh base

Worktrunk supports a centralized path template and expands a leading `~`. The docs show `~/worktrees/{{ repo }}/{{ branch | sanitize }}`. For repositories with the same local directory name from different remote owners, include the owner as a path component:

```toml
worktree-path = "~/.worktrunk/{{ owner }}/{{ repo }}/{{ branch | sanitize }}"

[merge]
squash = true
rebase = true
```

This keeps checkouts outside repository folders under the hidden `~/.worktrunk` directory. The template exposes `owner` and `repo`; confirm the rendered path for a repository without a remote before standardizing it. The Chezmoi source at `dot_config/worktrunk/config.toml` now sets this path and retains the `s` alias. On macOS, `mise` pins the Worktrunk CLI to v0.83.0; Omarchy continues to manage the Linux package. [Worktrunk configuration](https://worktrunk.dev/config/#worktree-path-template), [merge settings](https://worktrunk.dev/config/#merge)

mise inherits trust for the same config path in linked Git worktrees after the repository's main checkout grants trust. Run `mise trust` there; you do not need to add `~/.worktrunk` to a global trust list. Paranoid mode disables inherited worktree trust, so trust each config explicitly. [mise configuration trust](https://mise.jdx.dev/security.html#configuration-trust)

`wt switch --create <branch>` bases the new branch on the repository's default branch. That selects the local default-branch ref; do not treat it as an automatic fetch. To start from the latest remote `main`, update refs first, for example by fast-forwarding the clean primary checkout with `git pull --ff-only`, or run `git fetch` and create with `--base origin/main`. Later changes to `main` do not automatically update an existing task worktree. [Worktrunk switch](https://worktrunk.dev/switch/#creating-a-branch)

Worktrunk's `wt merge` command squashes and rebases by default. The global config keeps both defaults: local integration rebases task commits onto the refreshed target, then squashes them into one commit before fast-forwarding. `wt merge` integrates locally, not through a PR, and never fetches. For repos where the user chooses direct integration into unprotected `main`, refresh the target, run `wt merge`, review the local result, and push `main` separately when requested. For PR work, refresh the target, run `wt step rebase origin/main` on an unpublished branch, then push and create the PR with its commits intact. Rebase changes commit IDs, so ask before rebasing a branch that someone has already pushed or shared. The user decides whether GitHub later squash-merges the PR. [Worktrunk merge](https://worktrunk.dev/merge/), [Worktrunk rebase step](https://worktrunk.dev/step/#wt-step-rebase)

Use this routine:

```sh
# In the primary checkout, kept clean on the repository's default branch:
git pull --ff-only
wt switch --create feat/my-task
pi
```

The Worktrunk shell integration changes into the new worktree. Keep the primary checkout on `main` as the place to refresh the base; Git allows one worktree per checked-out branch.

## Pi and Worktrunk extension ownership

The repository manages `dot_pi/agent/extensions/worktrunk.ts`, which renders to `~/.pi/agent/extensions/worktrunk.ts`. Worktrunk v0.81.0's Pi installer writes to the same target, so keep the Chezmoi-managed file as the sole owner. The managed file matches the reviewed v0.81.0 Pi extension source; the repo does not run the installer. Review of the [v0.81.0 to v0.82.0 changes](https://github.com/max-sixty/worktrunk/compare/v0.81.0...v0.82.0) found that the Pi extension adds Windows discovery and a `WORKTRUNK_BIN` override. The managed extension does not support that override; upstream preserves the existing macOS and Linux invocation. This review covered integration changes, not the full Worktrunk tool or runtime behavior. GitHub reports the v0.81.0 commit signature as valid, but that does not constitute a complete security audit. [Worktrunk v0.81.0 Pi installer](https://github.com/max-sixty/worktrunk/blob/v0.81.0/src/commands/config/pi.rs)

The managed extension now sets the waiting marker on Pi's `agent_settled` event. Pi documents that retries, compaction retries, and queued work can start another run after `agent_end`; `agent_settled` fires after automatic processing stops. [Repository extension](../../dot_pi/agent/extensions/worktrunk.ts), [Pi lifecycle events](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md#choose-an-event-by-intent), [Worktrunk v0.81.0 Pi extension](https://github.com/max-sixty/worktrunk/blob/v0.81.0/dev/pi-extension.ts)

The old `pi:worktrunk:install` task in `mise` checked for `omp` but invoked Worktrunk's standard Pi installer. That installer writes to the Chezmoi-owned path and could overwrite the managed extension. This change removes the task and its postinstall entry. The setup uses standard Pi and does not install an OMP integration.

## Sources

- [Worktrunk configuration](https://worktrunk.dev/config/#worktree-path-template)
- [Worktrunk `wt switch`](https://worktrunk.dev/switch/#creating-a-branch)
- [Worktrunk merge](https://worktrunk.dev/merge/)
- [Worktrunk v0.81.0 Pi extension source](https://github.com/max-sixty/worktrunk/blob/v0.81.0/dev/pi-extension.ts)
- [Worktrunk v0.81.0 Pi installer](https://github.com/max-sixty/worktrunk/blob/v0.81.0/src/commands/config/pi.rs)
- [Pi extension guide](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/extensions.md)
