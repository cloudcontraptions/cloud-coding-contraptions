# Cloud Coding Contraptions

A desktop app for Windows, macOS and Linux where every tab is a [Claude Code](https://claude.com/claude-code) session running on its own new cloud VM. You open a tab and pick a repo. Claude Code starts on a fresh machine in your Azure, AWS or Google Cloud account, with no sign-in prompts. When you close the tab, the app pushes or discards your changes, keeps the transcript, and deletes the machine.

> **Status: in development.** Sessions run on Azure, from source ([spec 0001](specs/0001-session-tabs-on-azure/spec.md)). There are no installers yet. The design is in [`docs/design.md`](docs/design.md).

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

## Running from source

You need:

- **Node 24** or later. pnpm comes through Corepack, which ships with Node.
- **The Azure CLI**, signed in with `az login`, and a subscription you can create VMs in (see "Setting up Azure").
- **A Claude plan or an Anthropic API key.** With a Claude plan (Pro, Max, Ultra, Team or Enterprise), you sign in with `/login` in each new session's tab, and the app never sees your sign-in. With an API key, one in a workspace with a spend limit is best: anything running in a session can read it.
- **GitHub access:** a fine-grained personal access token with "Contents: read and write" on the repos you'll work on, or the GitHub CLI signed in (`gh auth login`).
- **On Linux, a keyring** (GNOME Keyring or KWallet). The app stores your tokens only when the OS keychain protects them.

```sh
git clone https://github.com/cloudcontraptions/cloud-coding-contraptions.git
cd cloud-coding-contraptions
corepack pnpm install
corepack pnpm dev
```

In the app, open **Settings**: choose a subscription, region and VM size, choose how Claude Code signs in (**My Claude subscription**, or **An Anthropic API key** and the key), and enter your GitHub token. Then choose **New session** (Ctrl+Shift+T, or ⌘T on macOS) and pick a repo. On your Claude subscription, type `/login` in the new tab and follow its steps: select its link and copy it (Ctrl+Shift+C, or ⌘C on macOS), sign in in your browser, and paste the code back (Ctrl+Shift+V, or ⌘V).

**Costs.** A running session on the suggested size (8 vCPUs, 32 GB) costs about $0.38 an hour in East US, at pay-as-you-go prices. A stopped one costs about $0.03 an hour for its disk and IP address. A session stops itself after sitting idle for the idle limit in Settings (2 hours to start with), and closing its tab deletes it.

## Setting up Azure

The app works in your subscription with your own `az login`. The first time you save Settings, it creates a resource group for the region (`ccc-<installation>-<region>`) with a network and an SSH rule for your IP. It also creates a custom role that lets each session's VM stop itself, and nothing else.

**If you're an Owner** of the subscription, that's all: there's nothing to set up. But nobody needs to run the app as Owner.

**With least privilege**, an Owner sets up two custom roles once. Then they give each Developer the app's role, with a condition that lets it hand out only the self-stop role, and only to the VMs' own identities.

1. Create the app's role. Copy [`roles/azure/ccc-app.json`](roles/azure/ccc-app.json), replace `<subscription-id>` with your subscription's ID, then run:

   ```sh
   az role definition create --role-definition "@ccc-app.json"
   ```

2. Create the VM's self-stop role the same way from [`roles/azure/ccc-session-stop.json`](roles/azure/ccc-session-stop.json). Replace `<subscription-id>` too, and `<first 8 characters of the subscription ID>` in its name: the app finds the role by that name. Settings also shows this command to a Developer who can't create the role.

3. Get the self-stop role's ID:

   ```sh
   az role definition list --custom-role-only true --name "Cloud Coding Contraptions session self-stop (<first 8 characters>)" --query "[0].name" --output tsv
   ```

4. Save this condition as `condition.txt`, with the role's ID in place of `<self-stop-role-id>` (three times):

   ```text
   ((!(ActionMatches{'Microsoft.Authorization/roleAssignments/write'})) OR (@Request[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {<self-stop-role-id>} AND @Request[Microsoft.Authorization/roleAssignments:PrincipalType] ForAnyOfAnyValues:StringEqualsIgnoreCase {'ServicePrincipal'})) AND ((!(ActionMatches{'Microsoft.Authorization/roleAssignments/delete'})) OR (@Resource[Microsoft.Authorization/roleAssignments:RoleDefinitionId] ForAnyOfAnyValues:GuidEquals {<self-stop-role-id>} AND @Resource[Microsoft.Authorization/roleAssignments:PrincipalType] ForAnyOfAnyValues:StringEqualsIgnoreCase {'ServicePrincipal'}))
   ```

5. Assign the app's role to the Developer (their sign-in name or object ID), on the subscription, with the condition. In bash:

   ```sh
   az role assignment create --assignee "<developer>" --role "Cloud Coding Contraptions app" --scope "/subscriptions/<subscription-id>" --condition-version 2.0 --condition "$(cat condition.txt)"
   ```

   In PowerShell, end it with `--condition (Get-Content -Raw condition.txt)` instead. In the Azure portal, the same condition is the template "Allow user to only assign selected roles to selected principals": choose the self-stop role and "Service principals".

## Privacy

The app has no server and sends no telemetry. Your code, tokens and prompts go only to your cloud, GitHub and Anthropic.

To point the SSH rule at your computer, the app asks a public service for your IP address: `api.ipify.org`, or `checkip.amazonaws.com` if that fails. It asks when it prepares a region and when it connects to a session, and remembers the answer for a minute. Each service sees your IP address and the time you asked, as any website would.

## Built with

Electron, TypeScript, React, xterm.js, ssh2, and the official Azure, AWS, Google Cloud and Anthropic SDKs for JavaScript.

## Contributing

The project uses spec-driven development: each feature is agreed as a spec before it's built ([`specs/README.md`](specs/README.md)). Before a pull request, run `corepack pnpm test:all`: the type check, lint, format check, unit and integration tests, and the end-to-end tests. None of them touch a real cloud. Issues and discussion are welcome.

## License

[Apache License 2.0](LICENSE). Claude and Claude Code are trademarks of Anthropic. This project isn't affiliated with or endorsed by Anthropic.
