# Letta Voice

Talk to your existing Letta agents from a Mac. Speak hands-free or hold Space, hear replies in a voice you choose for each agent, and interrupt a reply by speaking. The transcript stays beside the conversation.

**[Download Letta Voice 1.7.1 for Mac](https://github.com/philosamantha3/LettaVoice/raw/refs/heads/main/downloads/LettaVoice-1.7.1-macOS-arm64.zip)** · [SHA-256](downloads/LettaVoice-1.7.1-macOS-arm64.zip.sha256) · [Quick start](Start%20Here.txt)

Community project for **Apple silicon and macOS 15 or later**. Allow **8 GB of free space**. This small download includes the app and its setup program. First launch downloads the speech runtime and about 5.5 GB of models.

## Install on a host Mac

1. Sign in to **Letta Cloud** using [Letta Code](https://docs.letta.com/platform/cli) on the host Mac. Use an account with an existing agent and at least one online Letta computer. To connect a machine you control, run `letta server` on that computer and keep it running. [How Letta computers work](https://docs.letta.com/platform/computers/byom)
2. Unzip the download, drag **Letta Voice.app** to Applications, and open it. Keep any existing personal build in a separate folder. Quit other copies before opening the app.
3. Choose **Install**. Setup uses [Homebrew](https://brew.sh/) to install [Node.js 22](https://formulae.brew.sh/formula/node@22) and [Python 3.11](https://formulae.brew.sh/formula/python@3.11) if missing. It also installs pinned Node and Python dependencies and fetches [four model snapshots](app/models.py) from Hugging Face. Downloads may take several minutes.
4. Choose an agent, conversation, and online computer. Open **Voice settings** and preview a voice. Allow microphone access when you start speaking.

**Mac security.** The app has an ad hoc signature and has not been notarized by Apple. A downloaded copy may be blocked by macOS. See [Apple’s guide to opening downloaded apps](https://support.apple.com/en-us/102445) or [build from source](#build-from-source). Keep macOS protections enabled.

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

- Each installation uses the host’s Letta Code sign-in. The service reads `LETTA_API_KEY` from its environment or the host’s `~/.letta/settings.json`. No account credentials, saved conversations, microphone recordings, or preselected computers ship with the app.
- The host processes speech locally. A remote microphone streams audio to the host over the private connection. The app sends submitted text to Letta Cloud, where it becomes part of the conversation. Conversation history is loaded from the signed-in account. Apple speech synthesis may briefly use a temporary audio file.
- Hosts store agent choices, voice preferences, conversation IDs, sharing settings and runtime files in `~/Library/Application Support/Letta Voice/Community/`. Model weights use the Hugging Face cache. Device preferences use the web view or browser’s local storage. Keep these files and setup logs private.
- Letta tools use **Standard** permissions by default. Agents can request Bash on the selected computer. Review the selected machine and any tool requests carefully.
- An experienced host owner who wants to allow commands and file changes without routine approvals can put `{"permissionMode":"unrestricted"}` in `host.json` in the Community folder and restart. This applies to all agents and allowed clients using that host, with the permissions of the connected user. Remove the setting and restart to restore Standard. The voice client cannot change this setting.

## Troubleshooting

- **No agents or computers** — Verify your Letta Code cloud sign-in and run `letta computers list --online-only`. Refresh the computer list in the app.
- **Setup stopped** — Check disk space and the connection, then reopen the app. Hold Option while launching to run setup again. Check `Setup.log` in the Community folder for details.
- **No microphone** — Check Microphone under System Settings → Privacy & Security. For a remote browser, also check the site permission.
- **No sound** — Enable **Speak replies** and try a voice preview. If you use a Mac voice, check that it is installed on the host.
- **Port busy** — Quit the other instance from the menu bar. The host uses loopback ports 18541 and 18542.

## Build from source

Install Apple Command Line Tools. Use a fresh checkout and run the following in the project directory.

```sh
./build.sh
open "build/Letta Voice.app"
```

The first launch offers setup. To run it yourself, use `./install-runtime.sh`. The installation uses the locked dependencies in `package-lock.json` and `requirements.lock`. A successful build does not require an active Letta login.

### Checks

After runtime setup, the unit tests use synthetic messages and mock agent sessions.

```sh
export PATH="/opt/homebrew/opt/node@22/bin:$PATH"
npm test
"$HOME/Library/Application Support/Letta Voice/Community/runtime/bin/python" -B tests/test_listening.py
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
