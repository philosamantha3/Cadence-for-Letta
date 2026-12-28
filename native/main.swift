import AppKit
import WebKit
import Carbon.HIToolbox

@MainActor
final class VoiceApp: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    let base = URL(string:"http://127.0.0.1:18541/")!
    let server = Process()
    var window: NSWindow!
    var web: WKWebView!
    var item: NSStatusItem!
    var shortcut: EventHotKeyRef?
    var shuttingDown = false
    let accountPipe = Pipe()
    var serviceLines = Data()
    var checking: NSAlert?
    var keyToSave: String?
    var showingConnection = false
    var readyTimer: Timer?
    var booted = false
    var setup: Setup?

    func applicationDidFinishLaunching(_ note: Notification) {
        guard let resources = Bundle.main.resourceURL else {fail("Reinstall Cadence for Letta and try again.");return}
        let setup = Setup(resources: resources)
        self.setup = setup
        setup.prepare { [weak self] ok in
            guard let self, !self.shuttingDown else { return }
            self.setup = nil
            if ok { self.openVoice() } else { NSApp.terminate(nil) }
        }
    }
    func openVoice() {
        setupMenus()
        let config=WKWebViewConfiguration()
        config.userContentController.add(self, name:"cadenceAccount")
        config.mediaTypesRequiringUserActionForPlayback=[]
        config.preferences.javaScriptCanOpenWindowsAutomatically=false
        web=WKWebView(frame:.zero,configuration:config)
        web.navigationDelegate=self
        web.uiDelegate=self
        web.allowsBackForwardNavigationGestures=false
        let screen=NSScreen.main?.visibleFrame.size ?? NSSize(width:1200,height:820)
        let rect=NSRect(x:0,y:0,width:min(1190,screen.width-60),height:min(830,screen.height-36))
        window=NSWindow(contentRect:rect,styleMask:[.titled,.closable,.miniaturizable,.resizable],backing:.buffered,defer:false)
        window.title="Cadence for Letta"
        window.isReleasedWhenClosed=false
        window.minSize=NSSize(width:650,height:590)
        window.contentView=web
        window.delegate=self
        window.center()
        window.setFrameAutosaveName("VoiceWindow")
        present()
        let candidates=Setup.nodes
        guard let node=candidates.first(where:{FileManager.default.isExecutableFile(atPath:$0)}),
              let resource=Bundle.main.resourceURL else {
            fail("Install Node.js 22.19 or newer, then reopen Cadence for Letta.");return
        }
        server.executableURL=URL(fileURLWithPath:node)
        server.arguments=[resource.appendingPathComponent("app/server.mjs").path]
        server.currentDirectoryURL=resource
        var env=ProcessInfo.processInfo.environment
        env["PATH"]=Setup.path
        env["VOICE_PARENT"]=String(ProcessInfo.processInfo.processIdentifier)
        for k in ["NODE_OPTIONS","NODE_PATH","VOICE_STATE","VOICE_PORT","VOICE_LOCAL_ONLY","VOICE_PYTHON","VOICE_RENDERER"] {env.removeValue(forKey:k)}
        let saved: String
        do { saved = try VoiceKey.load() }
        catch { fail("Could not read your saved Letta key. Unlock your login Keychain and reopen Cadence for Letta."); return }
        env["VOICE_NATIVE_ACCOUNT"]="1"
        if !saved.isEmpty { env.removeValue(forKey:"LETTA_API_KEY") }
        server.environment=env
        server.standardInput=accountPipe
        let pipe=Pipe()
        server.standardOutput=pipe
        server.standardError=FileHandle.nullDevice
        server.terminationHandler={ proc in
            DispatchQueue.main.async { [weak self] in
                guard let self=self,!self.shuttingDown else{return}
                self.fail(proc.terminationStatus==17 ? "Port 18541 is busy. Quit any earlier version of the app before reopening." : "The voice service stopped. Hold Option while opening Cadence for Letta to retry setup.")
            }
        }
        pipe.fileHandleForReading.readabilityHandler={ h in
            let data=h.availableData
            if data.isEmpty {h.readabilityHandler=nil;return}
            DispatchQueue.main.async { [weak self] in self?.receiveOutput(data) }
        }
        do { try server.run(); try sendToService("initial", value:saved) } catch { fail("Could not start the local voice service. Check the Node.js installation.");return }
        readyTimer=Timer.scheduledTimer(withTimeInterval:18,repeats:false){[weak self] _ in
            DispatchQueue.main.async{guard let self=self,!self.booted else{return};self.fail("The local voice service did not start. Quit and reopen the app.")}
        }
    }
    func fail(_ reason:String){
        guard !shuttingDown else{return}
        shuttingDown=true
        let alert=NSAlert()
        alert.messageText="Cadence for Letta could not start"
        alert.informativeText=reason
        alert.runModal()
        NSApp.terminate(nil)
    }
    func setupMenus(){
        let menu=NSMenu()
        let appMenu=NSMenu()
        let appItem=NSMenuItem();appItem.submenu=appMenu;menu.addItem(appItem)
        appMenu.addItem(withTitle:"Show Cadence for Letta",action:#selector(present),keyEquivalent:"1")
        appMenu.addItem(withTitle:"Connect to Letta…",action:#selector(showConnection),keyEquivalent:",")
        appMenu.addItem(withTitle:"Forget Saved Letta Key…",action:#selector(forgetConnection),keyEquivalent:"")
        appMenu.addItem(withTitle:"Open in Browser",action:#selector(browser),keyEquivalent:"b")
        appMenu.addItem(withTitle:"Refresh",action:#selector(reload),keyEquivalent:"r")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle:"Hide Cadence for Letta",action:#selector(NSApplication.hide(_:)),keyEquivalent:"h")
        appMenu.addItem(withTitle:"Quit Cadence for Letta",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"q")
        let edit=NSMenu(title:"Edit")
        let e=NSMenuItem();e.submenu=edit;menu.addItem(e)
        for (title,name,key) in [("Undo","undo:","z"),("Cut","cut:","x"),("Copy","copy:","c"),("Paste","paste:","v"),("Select All","selectAll:","a")]{
            edit.addItem(withTitle:title,action:Selector(name),keyEquivalent:key)
        }
        let win=NSMenu(title:"Window")
        let w=NSMenuItem();w.submenu=win;menu.addItem(w)
        win.addItem(withTitle:"Close",action:#selector(NSWindow.performClose(_:)),keyEquivalent:"w")
        win.addItem(withTitle:"Minimize",action:#selector(NSWindow.performMiniaturize(_:)),keyEquivalent:"m")
        NSApp.mainMenu=menu
        item=NSStatusBar.system.statusItem(withLength:NSStatusItem.variableLength)
        item.button?.image=NSImage(systemSymbolName:"waveform",accessibilityDescription:"Cadence for Letta")
        let status=NSMenu()
        status.addItem(withTitle:"Show Cadence for Letta",action:#selector(present),keyEquivalent:"")
        status.addItem(withTitle:"Connect to Letta…",action:#selector(showConnection),keyEquivalent:"")
        status.addItem(withTitle:"Open in Browser",action:#selector(browser),keyEquivalent:"")
        status.addItem(.separator())
        status.addItem(withTitle:"Quit Cadence for Letta",action:#selector(NSApplication.terminate(_:)),keyEquivalent:"")
        item.menu=status
        var type=EventTypeSpec(eventClass:OSType(kEventClassKeyboard),eventKind:UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetApplicationEventTarget(), { _,_,_ in
            DispatchQueue.main.async {(NSApp.delegate as? VoiceApp)?.present()}
            return noErr
        },1,&type,nil,nil)
        let code=EventHotKeyID(signature:0x4c565643,id:1)
        if RegisterEventHotKey(UInt32(kVK_ANSI_V),UInt32(optionKey|shiftKey),code,GetApplicationEventTarget(),0,&shortcut)==noErr {
            status.items[0].title="Show Cadence for Letta    ⌥⇧V"
        }
    }
    @objc func present(){
        guard let window=window else{return}
        if window.isMiniaturized {window.deminiaturize(nil)}
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps:true)
    }
    @objc func browser(){if booted{NSWorkspace.shared.open(base)}}
    @objc func reload(){if booted{web.reload()}}
    func applicationShouldHandleReopen(_ sender:NSApplication,hasVisibleWindows flag:Bool)->Bool{present();return true}
    func windowWillClose(_ notification: Notification) {
        web.evaluateJavaScript("window.dispatchEvent(new Event('hostclose'))",completionHandler:nil)
        web.setMicrophoneCaptureState(.none)
    }
    func applicationWillTerminate(_ notification:Notification){
        shuttingDown=true
        setup?.stop()
        if let shortcut=shortcut {UnregisterEventHotKey(shortcut)}
        if server.isRunning{server.terminate();server.waitUntilExit()}
    }
    func webView(_ webView:WKWebView,decidePolicyFor action:WKNavigationAction,decisionHandler:@escaping (WKNavigationActionPolicy)->Void){
        decisionHandler(action.request.url==base ? .allow:.cancel)
    }
    func webView(_ webView:WKWebView,requestMediaCapturePermissionFor origin:WKSecurityOrigin,initiatedByFrame frame:WKFrameInfo,type:WKMediaCaptureType,decisionHandler:@escaping(WKPermissionDecision)->Void){
        let own=origin.host=="127.0.0.1" && origin.port==18541 && origin.protocol=="http" && frame.isMainFrame
        decisionHandler(own && type == .microphone ? .grant:.deny)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView){webView.reload()}
}
let app=NSApplication.shared
let delegate=MainActor.assumeIsolated { VoiceApp() }
app.setActivationPolicy(.regular)
app.delegate=delegate
app.run()
