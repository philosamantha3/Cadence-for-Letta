import AppKit

/// First launch sets up an isolated, user-owned runtime outside the signed bundle.
@MainActor
final class Setup {
    static let nodes = ["/opt/homebrew/opt/node@22/bin/node", "/opt/homebrew/bin/node", "/usr/local/bin/node"]
    static let path = "/opt/homebrew/opt/node@22/bin:/opt/homebrew/opt/python@3.11/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    let resources: URL
    let files = FileManager.default
    // Reuse a prior installation in place. Virtual environments embed absolute paths.
    let directory: URL = {
        let files = FileManager.default
        let root = files.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support", isDirectory: true)
        let current = root.appendingPathComponent("Cadence for Letta/Community", isDirectory: true)
        let legacy = root.appendingPathComponent("Letta Voice/Community", isDirectory: true)
        return !files.fileExists(atPath: current.path) && files.fileExists(atPath: legacy.path) ? legacy : current
    }()
    let process = Process()
    private var timer: Timer?
    private var logHandle: FileHandle?
    private var progress: NSWindow?
    private let step = NSTextField(labelWithString: "Preparing installation…")
    private var log: URL { directory.appendingPathComponent("Setup.log") }
    private var ready: Bool {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        let marker = try? String(contentsOf: directory.appendingPathComponent("runtime-version"), encoding: .utf8)
        let installed = marker?.trimmingCharacters(in: .whitespacesAndNewlines)
        // 1.7.1 through 1.7.5 use identical models and runtime dependencies.
        let compatible = version == "1.7.5" && ["1.7.1", "1.7.2", "1.7.3", "1.7.4"].contains(installed ?? "")
        return version != nil && (installed == version || compatible)
            && Self.nodes.contains(where: { files.isExecutableFile(atPath: $0) })
            && files.isExecutableFile(atPath: directory.appendingPathComponent("runtime/bin/python").path)
            && ["@letta-ai/letta-agent-sdk", "@letta-ai/letta-client", "ws"].allSatisfy {
                files.fileExists(atPath: directory.appendingPathComponent("node_modules/" + $0 + "/package.json").path)
            }
    }
    init(resources: URL) { self.resources = resources }

    func prepare(_ complete: @escaping (Bool) -> Void) {
        if ready && !NSEvent.modifierFlags.contains(.option) { complete(true); return }
        NSApp.activate(ignoringOtherApps: true)
        let alert = NSAlert()
        alert.messageText = "Set up Cadence for Letta"
        alert.informativeText = """
        Your Mac will download the Letta SDK, speech software and about 5.5 GB of models. Allow at least 8 GB of free space. Setup uses Homebrew to install Node.js 22 and Python 3.11 if needed.

        Speech runs on this Mac. Connect with a Personal key or an existing Letta Code login. Sharing starts off.
        """
        alert.addButton(withTitle: "Install")
        alert.addButton(withTitle: "Quit")
        guard alert.runModal() == .alertFirstButtonReturn else { complete(false); return }
        do {
            try files.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
            try Data().write(to: log, options: .atomic)
            try files.setAttributes([.posixPermissions: 0o600], ofItemAtPath: log.path)
            logHandle = try FileHandle(forWritingTo: log)
            process.executableURL = URL(fileURLWithPath: "/bin/bash")
            process.arguments = [resources.appendingPathComponent("install-runtime.sh").path]
            process.currentDirectoryURL = resources
            var env = ProcessInfo.processInfo.environment
            for key in ["LETTA_API_KEY", "NODE_OPTIONS", "BASH_ENV", "HF_TOKEN", "GITHUB_TOKEN", "GH_TOKEN"] {
                env.removeValue(forKey: key)
            }
            env["PATH"] = Self.path
            env["HOME"] = files.homeDirectoryForCurrentUser.path
            env["LANG"] = "en_US.UTF-8"
            process.environment = env
            process.standardInput = FileHandle.nullDevice
            process.standardError = logHandle
            process.standardOutput = logHandle
            process.terminationHandler = { proc in
                DispatchQueue.main.async { [weak self] in
                    guard let self else { return }
                    self.timer?.invalidate()
                    self.progress?.orderOut(nil)
                    try? self.logHandle?.close()
                    if proc.terminationStatus == 0 && self.ready { complete(true); return }
                    self.explainFailure(needsBrew: proc.terminationStatus == 2)
                    complete(false)
                }
            }
            try process.run()
            showProgress()
        } catch {
            try? logHandle?.close()
            explainFailure(needsBrew: false)
            complete(false)
        }
    }

    private func showProgress() {
        let panel = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 470, height: 143),
                             styleMask: [.titled, .miniaturizable], backing: .buffered, defer: false)
        panel.title = "Setting up Cadence for Letta"
        let bar = NSProgressIndicator(frame: NSRect(x: 24, y: 64, width: 422, height: 16))
        bar.isIndeterminate = true
        bar.startAnimation(nil)
        step.font = .boldSystemFont(ofSize: 15)
        step.frame = NSRect(x: 22, y: 94, width: 426, height: 21)
        let note = NSTextField(labelWithString: "Keep this window open. Downloads can take several minutes.")
        note.textColor = .secondaryLabelColor
        note.frame = NSRect(x: 22, y: 25, width: 426, height: 21)
        for view in [step, bar, note] { panel.contentView?.addSubview(view) }
        panel.center()
        panel.makeKeyAndOrderFront(nil)
        progress = panel
        timer = Timer.scheduledTimer(withTimeInterval: 0.6, repeats: true) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, let data = try? Data(contentsOf: self.log) else { return }
                if let line = String(decoding: data, as: UTF8.self).split(whereSeparator: { $0.isNewline })
                    .last(where: { $0.hasPrefix("STEP ") }) {
                    self.step.stringValue = String(line.dropFirst(5)) + "…"
                }
            }
        }
    }

    private func explainFailure(needsBrew: Bool) {
        let alert = NSAlert()
        alert.messageText = needsBrew ? "Homebrew is needed for setup" : "Setup could not finish"
        alert.informativeText = needsBrew
            ? "Install Homebrew from brew.sh, then reopen Cadence for Letta. Setup can also use an existing Node.js 22.19+ and Python 3.11 installation."
            : "Check the internet connection and free space, then reopen the app to retry. The setup log is private to this Mac."
        alert.addButton(withTitle: needsBrew ? "Open Homebrew" : "Show Setup Log")
        alert.addButton(withTitle: "Quit")
        if alert.runModal() == .alertFirstButtonReturn {
            if needsBrew { NSWorkspace.shared.open(URL(string: "https://brew.sh/")!) }
            else { NSWorkspace.shared.activateFileViewerSelecting([log]) }
        }
    }

    func stop() {
        timer?.invalidate()
        if process.isRunning { process.terminate() }
    }
}
