# Isolated Pi sessions

Use this pattern for untrusted repositories, unattended runs, or any session you would not trust with your own account. The Pi safety gate offers a guardrail, not a security boundary; it cannot stop a process that bypasses it.

## Threat model

An isolated session treats the repository, its MCP servers, and model output as potentially hostile. It protects:

- Your home directory, Git and `gh` credentials, SSH keys, Keychain items, and Pi's stored provider logins.
- Other repositories and worktrees.

It does not protect the data you put in the workspace or the cloud provider credential you hand to the session.

## Required properties

1. **A separate environment.** Run Pi in a container or remote development environment, not in your login session.
2. **A workspace copy.** Mount only a Worktrunk task worktree or a fresh clone. Do not mount your home directory, SSH or `gh` configuration, Pi's configuration directory, or the Docker socket.
3. **A dedicated model credential.** Provide a least-privilege provider key, scoped for this purpose and revocable, as an environment variable. Pi reads provider keys from the environment when no stored login exists. Never copy your own stored logins. Cloud inference needs network access, so `--network none` cannot work; restrict egress to the provider with a proxy or firewall if you need an allowlist.
4. **No ambient Git credentials.** Provide a repository-scoped, short-lived token only when the task needs pushes. Prefer a read-only clone and push from the host after review.
5. **A clean Pi configuration.** Start with an empty `PI_CODING_AGENT_DIR`, no third-party packages, MCP servers only when reviewed, `semanticSearch` off, and project trust set to `ask` or deny.
6. **Disposal.** Delete the environment and revoke the credential when the task ends. Review the diff on the host before merging.

## Open decisions

These need your choice before this becomes a managed task:

- Subscription logins (Copilot, Codex) do not transfer to a container safely. Use separately billed API keys, or run those models only in your host session.
- The runtime: local container, remote machine, or a managed cloud development environment.
- Whether egress restrictions justify their maintenance cost for your threat model.

Nothing in this repository starts an isolated session yet.
