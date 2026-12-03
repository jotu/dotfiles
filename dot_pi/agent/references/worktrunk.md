# Worktrunk delivery and cleanup

Use these procedures with the global Pi approval rules. This reference grants no permission to push, merge, or remove a worktree.

## Prepare a PR

1. Identify and refresh the PR target. Rebase the unpublished task branch onto the target's remote-tracking ref with `wt step rebase` before the first remote push.
2. Preserve focused commits. Do not run `wt merge` to prepare a PR; the user chooses the eventual PR merge method.
3. After review and with approval, use `git push` so Git runs its configured pre-push hooks. `wt step push` only fast-forwards the local target.

## Integrate directly into `main`

1. Only for explicit direct integration into unprotected `main`, refresh `main` from the primary checkout, then return to the task worktree.
2. Run `wt merge`. The configured workflow rebases and squashes into one commit, then fast-forwards. Worktrunk removes the task worktree by default; use `--no-remove` if the user wants to keep it.
3. Check `git log -1` for a Conventional Commit message. `wt merge` does not push; push only on explicit request.

## Clean up worktrees

- After a PR merges or closes, fetch and run `wt step prune --dry-run` from the primary checkout. Show the candidates and wait for approval before pruning.
- For a single abandoned worktree, inspect its changes before `wt remove`. Follow the global rules on uncommitted changes, unmerged commits, and forced removal.
