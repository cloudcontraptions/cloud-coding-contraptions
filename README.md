# Cloud Coding Contraptions

A desktop app for Windows, macOS and Linux where every tab is a [Claude Code](https://claude.com/claude-code) session running on its own new cloud VM. You open a tab and pick a repo. Claude Code starts on a fresh machine in your Azure, AWS or Google Cloud account, with no sign-in prompts. When you close the tab, the app pushes or discards your changes, keeps the transcript, and deletes the machine.

> **Status: design phase.** There is no code yet. The design is in [`docs/design.md`](docs/design.md), and the first spec, [session tabs on Azure](specs/0001-session-tabs-on-azure/spec.md), is a draft.

## Why

Running several coding agents on one computer puts every build, test suite and container on the same memory. When it runs out, the computer freezes and every session is lost. Giving each session its own machine means:

- **Isolation.** One session can't slow down, crash or reach another session or your computer.
- **Sessions survive crashes.** Quitting or crashing the app never stops a machine. Its tabs reopen when the app starts.
- **No leftover costs.** A closed session's machine is deleted, and an idle one stops itself.
- **Your choice of cloud.** Pick Azure, AWS or Google Cloud for each tab, or let Claude choose by price, quota and where the work's resources are (planned).

## How it works

- **No server.** The app runs on your computer and uses your cloud CLI sign-ins (`az login`, `aws sso login`, `gcloud auth application-default login`). It never stores cloud credentials, and the project never sees your code, tokens or data.
- **SSH only from you.** Each session VM accepts SSH only from your current IP, with a key and host key made for that session.
- **Tokens in memory only.** Your Claude and GitHub tokens are encrypted with your OS keychain on your computer. On the VM they're held in memory only, never on disk.
- **Claude Code in tmux.** It runs inside tmux on the VM, so disconnecting never stops it.

## Built with

Electron, TypeScript, React, xterm.js, ssh2, and the official Azure, AWS, Google Cloud and Anthropic SDKs for JavaScript.

## Contributing

The project uses spec-driven development: each feature is agreed as a spec before it's built ([`specs/README.md`](specs/README.md)). Issues and discussion are welcome while the design settles.

## License

[Apache License 2.0](LICENSE). Claude and Claude Code are trademarks of Anthropic. This project isn't affiliated with or endorsed by Anthropic.
