# <img src="docs/wordmark.png" width="560" alt="Cadence for Letta">

Cadence for Letta lets you talk to your existing Letta agents from a Mac. Speak hands-free or hold Space, hear replies in a voice you choose for each agent, and interrupt a reply by speaking. The transcript stays beside the conversation.

**[Download Cadence for Letta 1.7.4 for Mac](https://github.com/philosamantha3/Cadence-for-Letta/raw/refs/heads/main/downloads/Cadence-for-Letta-1.7.4-macOS-arm64.zip)** · [SHA-256](downloads/Cadence-for-Letta-1.7.4-macOS-arm64.zip.sha256) · [Release notes](https://github.com/philosamantha3/Cadence-for-Letta/releases/tag/v1.7.4) · [Quick start](Start%20Here.txt)

Community project for **Apple silicon and macOS 15 or later**. Allow **8 GB of free space**. This small download includes the app and its setup program. First launch downloads the speech runtime and about 5.5 GB of models.

**Upgrading from 1.7.1, 1.7.2 or 1.7.3?** Quit the earlier app and open Cadence for Letta 1.7.4. It reuses your installed speech models, saved connection and preferences. You can leave other Letta clients signed in.

## Install on a host Mac

1. Use a Letta Cloud project with an existing agent and an online Letta computer. If the computer already appears online in Letta, leave it running. [How Letta computers work](https://docs.letta.com/platform/computers/byom)
2. Unzip the download, drag **Cadence for Letta.app** to Applications, and open it. Keep any existing personal build in a separate folder. Quit other copies before opening the app.
3. Choose **Install**. Setup uses [Homebrew](https://brew.sh/) to install [Node.js 22](https://formulae.brew.sh/formula/node@22) and [Python 3.11](https://formulae.brew.sh/formula/python@3.11) if missing. It also installs pinned Node and Python dependencies and fetches [four model snapshots](app/models.py) from Hugging Face. Downloads may take several minutes.
4. If your agents don’t appear, use **Cadence for Letta → Connect to Letta…** (⌘,) and follow the steps below. An existing [Letta Code](https://docs.letta.com/platform/cli) sign-in can also work.
5. Choose an agent, conversation, and online computer. Open **Voice settings** and preview a voice. Allow microphone access when you start speaking.

**Mac security.** The app has an ad hoc signature and has not been notarized by Apple. A downloaded copy may be blocked by macOS. See [Apple’s guide to opening downloaded apps](https://support.apple.com/en-us/102445) or [build from source](#build-from-source). Keep macOS protections enabled.

## Connect without changing your other Letta apps

1. Open [Letta → Preferences → API keys](https://chat.letta.com/preferences/api-keys) in your browser. Choose the project that contains your agents. Create a key for Cadence for Letta and choose **Personal** (user scoped) if prompted. A Personal key inherits your project permissions. Some Service keys can list agents but cannot access computers. [Letta key permissions](https://docs.letta.com/platform/api-keys)
2. Choose **Connect to Letta…** on the Mac running Cadence for Letta. Paste the key into the secure Mac dialog. Keep keys out of chats, screenshots and bug reports.
3. Choose **Connect**. The app checks access to agents and computers without sending a message. You can save the key in this Mac’s Keychain or uncheck that option for this session only. A session-only key leaves any previously saved key unchanged.

The key dialog is available only in the Mac app. End voice, clear or save unsent text, and turn off sharing before changing accounts. **Cadence for Letta → Forget Saved Letta Key…** removes this app’s saved key and quits. Revoke a key separately in Letta. No sign-out, reinstall, or settings changes are needed in other Letta clients.

## Talk

| Control | What happens |
| --- | --- |
| **Start voice** | Sends each utterance automatically after a pause. Say “stop listening” to finish. |
| **Hold to talk** or hold **Space** | Sends when you release. |
| **Microphone in the text box** | Creates an editable draft. Press Send when ready. |
| **Barge-in** | Speak over a reply to interrupt playback and ask a follow-up. Stopping playback leaves any running agent work in progress. |
| **Transcript** | Displays messages from the selected Letta conversation. |
| **Option + Shift + V** | Brings the running app to the front. |

**Classic** is the default. It uses local Qwen3-ASR for live captions and final recognition. **Balanced** uses Whisper large-v3 Turbo for clear speech, Qwen3-ASR for noisy speech and captions, and supports spelling hints. Whisper base.en is the backup recognizer. Speech recognition is tuned for English.

Choose Qwen3 voices or a voice installed on the host Mac. Download any additional Apple Premium or Enhanced voices on that Mac, then reopen Voice settings.

## Use a second Mac

You can install a separate copy on each supported Mac. For a shared setup, keep one host running and use a browser on your other Macs. Only the host needs the speech models.

1. Connect both Macs to the same Tailscale account and make sure [Tailscale Serve](https://tailscale.com/docs/reference/tailscale-cli/serve) and HTTPS are available.
2. On the host, click **This Mac only**. Select the Macs you trust and click **Enable sharing**.
3. Open the displayed private HTTPS link on a selected Mac. Use **Turn off sharing** on the host to disconnect or change the selection.

Sharing is off by default. When enabled, it uses Tailscale Serve on port 8443, checks the account and selected device addresses, and remembers the selection across launches. Anyone using an allowed Mac can read the host account’s conversations, send prompts and approve tools. Keep the link private.

## Privacy and permissions

- Cadence uses its saved Letta key first. Without one, the service reads `LETTA_API_KEY` from its environment or the host’s `~/.letta/settings.json`. The Mac dialog passes keys over a private pipe to the local service. Keys stay out of the browser, preferences and transcript. No credentials, conversations, microphone recordings or preselected computers ship with the app.
- The host processes speech locally. A remote microphone streams audio to the host over the private connection. The app sends submitted text to Letta Cloud, where it becomes part of the conversation. Conversation history is loaded from the signed-in account. Apple speech synthesis may briefly use a temporary audio file.
- Hosts store agent choices, voice preferences, conversation IDs, sharing settings and runtime files in `~/Library/Application Support/Cadence for Letta/Community/` on new installations. Upgrades keep the original Community folder in place. Model weights use the Hugging Face cache. Device preferences use the web view or browser’s local storage. Keep these files and setup logs private.
- Letta tools use **Standard** permissions by default. Agents can request Bash on the selected computer. Review the selected machine and any tool requests carefully.
- An experienced host owner who wants to allow commands and file changes without routine approvals can put `{"permissionMode":"unrestricted"}` in `host.json` in the Community folder and restart. This applies to all agents and allowed clients using that host, with the permissions of the connected user. Remove the setting and restart to restore Standard. The voice client cannot change this setting.

## Troubleshooting

- **Sign-in rejected (401)** — Choose **Connect to Letta…** and use a valid Personal key from the correct project.
- **Access denied (403)** — Check which resource the message names. Confirm your project membership and permissions for agents or computers. The default Editor Service key lacks computer access.
- **No online computer** — Open the computer menu and refresh. If you need to register a computer, follow [Letta’s computer setup guide](https://docs.letta.com/platform/computers/byom).
- **Setup stopped** — Check disk space and the connection, then reopen the app. Hold Option while launching to run setup again. Check `Setup.log` in the Community folder for details.
- **No microphone** — Check Microphone under System Settings → Privacy & Security. For a remote browser, also check the site permission.
- **No sound** — Enable **Speak replies** and try a voice preview. If you use a Mac voice, check that it is installed on the host.
- **Port busy** — Quit the other instance from the menu bar. The host uses loopback ports 18541 and 18542.

## Build from source

Install Apple Command Line Tools. Use a fresh checkout and run the following in the project directory.

```sh
./build.sh
open "build/Cadence for Letta.app"
```

The first launch offers setup. To run it yourself, use `./install-runtime.sh`. The installation uses the locked dependencies in `package-lock.json` and `requirements.lock`. A successful build does not require an active Letta login.

### Checks

After runtime setup, the unit tests use synthetic messages and mock agent sessions.

```sh
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
npm test
SUPPORT=$(node --input-type=module -e "import {support} from './app/dependencies.mjs'; console.log(support)")
"$SUPPORT/runtime/bin/python" -B tests/test_listening.py
```

Optional audio checks use generated audio, an isolated local server and a virtual playback sink. Install Homebrew FFmpeg and the English Mac voices Daniel and Samantha for these tests. Start the server in one terminal.

```sh
VOICE_LOCAL_ONLY=1 VOICE_PORT=18579 node app/server.mjs
```

Run these in another terminal with Node.js on the path. Stop the test server with Control-C afterward.

```sh
export VOICE_URL=http://127.0.0.1:18579
node tests/recognition.mjs
node tests/speech.mjs
node tests/barge.mjs
VOICE_PROFILE=balanced node tests/barge.mjs
node tests/mac-voices.mjs
```

For a new version, update the package and bundle versions, build into a fresh folder, and run `python3 package-release.py`. The packaging script verifies the signature, checks an explicit file list and refuses to overwrite an existing archive.
