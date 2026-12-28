import AppKit
import Security
import WebKit

// The Mac window is the only input surface for the key. Do not read or
// write credentials belonging to Letta Desktop or its other clients.
enum VoiceKey {
    // Keep the Keychain identity stable so upgrades retain their saved connection.
    static var item: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: "com.github.philosamantha3.lettavoice.cloud",
         kSecAttrAccount as String: "Letta Voice"]
    }

    static func load() throws -> String {
        var query = item
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        if status == errSecItemNotFound { return "" }
        guard status == errSecSuccess, let data = found as? Data,
              let value = String(data: data, encoding: .utf8), !value.isEmpty else {
            throw NSError(domain: NSOSStatusErrorDomain, code: Int(status))
        }
        return value
    }

    static func save(_ value: String) -> Bool {
        let attributes: [String: Any] = [kSecValueData as String: Data(value.utf8),
                                       kSecAttrLabel as String: "Cadence for Letta · Letta Cloud"]
        let status = SecItemUpdate(item as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            let added = item.merging(attributes) { _, new in new }
            return SecItemAdd(added as CFDictionary, nil) == errSecSuccess
        }
        return status == errSecSuccess
    }

    static func forget() -> Bool {
        let status = SecItemDelete(item as CFDictionary)
        return status == errSecSuccess || status == errSecItemNotFound
    }
}

extension VoiceApp: WKScriptMessageHandler {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.webView === web, message.name == "cadenceAccount",
              message.frameInfo.isMainFrame, origin.host == "127.0.0.1",
              origin.port == 18541, origin.protocol == "http", message.body as? String == "connect" else { return }
        showConnection()
    }

    func sendToService(_ field: String, value: String) throws {
        var data = try JSONSerialization.data(withJSONObject: [field: value])
        data.append(10)
        try accountPipe.fileHandleForWriting.write(contentsOf: data)
    }

    func receiveOutput(_ data: Data) {
        serviceLines.append(data)
        while let end = serviceLines.firstIndex(of: 10) {
            let line = String(decoding: serviceLines[..<end], as: UTF8.self)
            serviceLines.removeSubrange(...end)
            if line == "Cadence for Letta ready" && !booted {
                booted = true
                readyTimer?.invalidate()
                web.load(URLRequest(url: base, cachePolicy: .reloadIgnoringLocalCacheData))
            } else if line.hasPrefix("Cadence for Letta account "), checking != nil {
                checkedKey(String(line.dropFirst("Cadence for Letta account ".count)))
            }
        }
        if serviceLines.count > 65536 { serviceLines.removeAll() }
    }

    func explain(_ title: String, _ details: String) {
        let alert = NSAlert()
        alert.messageText = title
        alert.informativeText = details
        alert.runModal()
    }

    func whenIdle(_ action: @escaping () -> Void) {
        guard booted, checking == nil, !showingConnection else { return }
        present()
        web.evaluateJavaScript("window.voiceAccountCanChange?.() === true") { [weak self] result, _ in
            guard let self, !self.showingConnection, self.checking == nil else { return }
            guard result as? Bool == true else {
                self.explain("Finish the current activity first", "Wait for the conversation to finish, end voice and save or clear any unsent draft.")
                return
            }
            self.showingConnection = true
            defer { self.showingConnection = false }
            action()
        }
    }

    @objc func showConnection() {
        whenIdle { [weak self] in self?.enterKey() }
    }

    private func enterKey() {
        let alert = NSAlert()
        alert.messageText = "Connect to Letta"
        alert.informativeText = """
        Use a Personal API key from the Letta project with your agents and computers. This connection is separate from your other Letta apps.
        """
        let accessory = NSView(frame: NSRect(x: 0, y: 0, width: 332, height: 98))
        let input = NSSecureTextField(frame: NSRect(x: 0, y: 66, width: 332, height: 28))
        input.placeholderString = "Letta Personal API key"
        input.setAccessibilityLabel("Letta Personal API key")
        let remember = NSButton(checkboxWithTitle: "Save in this Mac’s Keychain", target: nil, action: nil)
        remember.frame = NSRect(x: 0, y: 33, width: 330, height: 24)
        remember.state = .on
        let keys = NSButton(title: "Open Letta API Keys ↗", target: self, action: #selector(openVoiceKeys))
        keys.bezelStyle = .rounded
        keys.controlSize = .small
        keys.sizeToFit()
        keys.setFrameOrigin(NSPoint(x: 0, y: 1))
        for view in [input, remember, keys] { accessory.addSubview(view) }
        alert.accessoryView = accessory
        alert.addButton(withTitle: "Connect")
        alert.addButton(withTitle: "Cancel")
        alert.window.initialFirstResponder = input
        guard alert.runModal() == .alertFirstButtonReturn else { input.stringValue = ""; return }
        let key = input.stringValue.trimmingCharacters(in: .whitespacesAndNewlines)
        input.stringValue = ""
        guard !key.isEmpty, key.utf8.count <= 4096, key.utf8.allSatisfy({ $0 >= 33 && $0 <= 126 }) else {
            explain("Check the key", "Enter the key itself, without a label, quotation marks or spaces.")
            return
        }
        let wait = NSAlert()
        wait.messageText = "Checking Letta access…"
        wait.informativeText = "Checking your agents and computers. No chat message will be sent."
        wait.addButton(withTitle: "Checking…").isEnabled = false
        checking = wait
        if remember.state == .on { keyToSave = key }
        wait.beginSheetModal(for: window, completionHandler: nil)
        do { try sendToService("connect", value: key) }
        catch { checkedKey("network") }
    }

    @objc func openVoiceKeys() {
        NSWorkspace.shared.open(URL(string: "https://chat.letta.com/preferences/api-keys")!)
    }

    private func checkedKey(_ status: String) {
        guard let sheet = checking else { return }
        window.endSheet(sheet.window)
        checking = nil
        let key = keyToSave
        keyToSave = nil
        if status == "ok" {
            if let key, !VoiceKey.save(key) {
                explain("Connected for this session", "Keychain could not save the new key. Check Keychain access before connecting again.")
            }
            web.reload()
            return
        }
        let messages = [
            "rejected": "Letta rejected the key (401). Check that you pasted the full key and that it has not expired.",
            "invalid": "Enter a Letta Personal API key.",
            "empty": "No agents are visible in this project. Choose a key from the project with your agents.",
            "agentsDenied": "Letta denied access to agents (403). Check your project and Personal key permissions.",
            "computersDenied": "Letta denied access to computers (403). Use a Personal key for an account with computer access.",
            "busy": "Letta is busy. Wait a moment, then try again.",
            "sharing": "Turn off Tailscale sharing in Cadence for Letta before changing the connection.",
            "active": "End the current call or wait for the reply to finish before connecting."
        ]
        explain("Could not connect", messages[status] ?? "Check your internet connection and try again. Your previous settings have been kept.")
    }

    @objc func forgetConnection() {
        whenIdle { [weak self] in
            guard let self else { return }
            let alert = NSAlert()
            alert.messageText = "Forget the saved Letta key and quit?"
            alert.informativeText = "This removes only the Letta key saved by Cadence from this Mac. The key stays valid in Letta. On next launch, Cadence can use an existing Letta Code login."
            alert.addButton(withTitle: "Forget and Quit")
            alert.addButton(withTitle: "Cancel")
            if alert.runModal() == .alertFirstButtonReturn {
                if VoiceKey.forget() { NSApp.terminate(nil) }
                else { self.explain("Keychain access failed", "The saved key could not be removed.") }
            }
        }
    }
}
