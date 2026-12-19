import AppKit

final class Workbench: NSObject, NSApplicationDelegate {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    let menu = NSMenu()
    var child: Process?
    var input: Pipe?
    var login: URL?
    enum Browser: String, CaseIterable {
        case ego = "com.citrolabs.ego.lite"
        case chrome = "com.google.Chrome"
        var name: String { self == .ego ? "Ego Lite" : "Chrome" }
        var application: URL? { NSWorkspace.shared.urlForApplication(withBundleIdentifier: rawValue) }
    }
    var launchBrowser: Browser? = CommandLine.arguments.contains("--ego") ? .ego : nil
    var preferred: Browser {
        if let initial = launchBrowser { return initial }
        let id = UserDefaults.standard.string(forKey: "workbenchBrowser") ?? ""
        return Browser(rawValue: id) ?? .chrome
    }
    var quitting = false
    let checkOnly = CommandLine.arguments.contains("--check")
    var checkPassed = false
    var root: URL { Bundle.main.resourceURL!.appendingPathComponent("plugin") }

    func applicationDidFinishLaunching(_ notification: Notification) {
        item.button?.title = "文章"
        item.menu = menu
        refresh()
        start()
    }

    func refresh() {
        menu.removeAllItems()
        let title = login != nil ? "打开文章工作台" : child != nil ? "正在启动…" : "启动文章工作台"
        menu.addItem(withTitle: title, action: #selector(show), keyEquivalent: "o").target = self
        for browser in Browser.allCases where browser.application != nil {
            let action = menu.addItem(withTitle: "在 " + browser.name + " 中打开", action: #selector(selectBrowser(_:)), keyEquivalent: "")
            action.target = self
            action.representedObject = browser.rawValue
            action.state = browser == preferred ? .on : .off
        }
        menu.addItem(withTitle: "查看浏览器扩展目录", action: #selector(showExtension), keyEquivalent: "").target = self
        menu.addItem(.separator())
        menu.addItem(withTitle: child == nil ? "退出" : "停止工作台并退出", action: #selector(quit), keyEquivalent: "q").target = self
    }

    @objc func selectBrowser(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String, Browser(rawValue: id) != nil else { return }
        launchBrowser = nil
        UserDefaults.standard.set(id, forKey: "workbenchBrowser")
        refresh()
        show()
    }
    @objc func showExtension() {
        NSWorkspace.shared.open(Bundle.main.resourceURL!.appendingPathComponent("extension"))
    }
    @objc func show() {
        if let url = login {
            let workspace = NSWorkspace.shared
            if let target = preferred.application {
                workspace.open([url], withApplicationAt: target, configuration: NSWorkspace.OpenConfiguration()) { _, error in
                    if error != nil {
                        DispatchQueue.main.async { self.alert("打开浏览器失败，请从菜单栏选择其他浏览器。") }
                    }
                }
            } else if Browser.allCases.contains(where: { $0.application != nil }) {
                alert("没有找到 " + preferred.name + "，请从菜单栏选择已安装的浏览器。")
            } else { workspace.open(url) }
        }
        else if child == nil { start() }
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        show()
        return true
    }
    func alert(_ message: String) {
        if checkOnly {
            FileHandle.standardError.write(Data(message.utf8))
            quit()
            return
        }
        let box = NSAlert()
        box.messageText = "文章工作台"
        box.informativeText = message
        NSApp.activate(ignoringOtherApps: true)
        box.runModal()
    }
    // Exercise the real app and its child process without opening a browser
    // or sharing the login cookie with the user's default session.
    func check(_ url: URL) {
        let session = URLSession(configuration: .ephemeral)
        session.dataTask(with: url) { _, _, error in
            let workbench = URL(string: "/news/", relativeTo: url)!.absoluteURL
            session.dataTask(with: workbench) { data, response, _ in
                let ok = error == nil && (response as? HTTPURLResponse)?.statusCode == 200
                    && String(decoding: data ?? Data(), as: UTF8.self).contains("pairExtension")
                DispatchQueue.main.async {
                    self.checkPassed = ok
                    self.quit()
                }
            }.resume()
        }.resume()
    }
    func applicationWillTerminate(_ notification: Notification) {
        if checkOnly {
            if !checkPassed { exit(1) }
            print("文章工作台登录与退出检查通过")
        }
    }
    @objc func quit() { NSApp.terminate(nil) }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let process = child, process.isRunning else { return .terminateNow }
        quitting = true
        input?.fileHandleForWriting.closeFile()
        return .terminateLater
    }
    func start() {
        let process = Process()
        var env = ProcessInfo.processInfo.environment
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        env["PATH"] = "/opt/homebrew/bin:/usr/local/bin:" + home + "/.local/bin:/usr/bin:/bin:" + (env["PATH"] ?? "")
        process.environment = env
        process.executableURL = URL(fileURLWithPath: "/usr/bin/env")
        process.arguments = ["node", root.appendingPathComponent("scripts/start-workbench.mjs").path, "--desktop"]
        let out = Pipe(), err = Pipe(), stdin = Pipe()
        process.standardOutput = out
        process.standardError = err
        process.standardInput = stdin
        input = stdin
        child = process
        refresh()
        process.terminationHandler = { p in
            let reason = String(decoding: err.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
            // terminateLater starts a nested AppKit event loop. Dispatching
            // back to a busy main queue here can deadlock the quit command.
            RunLoop.main.perform(inModes: [.common, .modalPanel]) {
                self.child = nil
                self.refresh()
                if self.quitting { NSApp.reply(toApplicationShouldTerminate: true); return }
                if p.terminationStatus != 0 {
                    self.login = nil
                    self.refresh()
                    self.alert(p.terminationStatus == 127 ? "请先安装 Node.js 22 或更新版本。" : String(reason.prefix(320)))
                }
            }
        }
        do { try process.run() }
        catch { child = nil; refresh(); alert("无法启动本地服务。"); return }
        DispatchQueue.global().async {
            let line = String(decoding: out.fileHandleForReading.availableData, as: UTF8.self)
            guard let url = URL(string: line.trimmingCharacters(in: .whitespacesAndNewlines)),
                url.scheme == "http", url.host == "127.0.0.1" else { return }
            DispatchQueue.main.async {
                if !self.quitting {
                    self.login = url
                    self.refresh()
                    if self.checkOnly { self.check(url) } else { self.show() }
                }
            }
        }
    }
}
let app = NSApplication.shared
let delegate = Workbench()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
