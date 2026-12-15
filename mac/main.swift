// Trazo para Mac: una ventana nativa (AppKit + WebKit) que lleva dentro el motor del estudio.
//
// La app arranca el motor (engine/server.py) como proceso hijo, espera a que avise de que está
// listo y muestra la interfaz en su propia ventana. Al salir, el motor se apaga con ella.
// Compilar con mac/construir.sh.

import Cocoa
import UniformTypeIdentifiers
import WebKit

let appName = "Trazo"

// MARK: - Registro

enum Log {
    static let url: URL = {
        let dir = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Logs/Trazo", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir.appendingPathComponent("trazo.log")
    }()

    private static let queue = DispatchQueue(label: "trazo.registro")
    private static let handle: FileHandle? = {
        let fm = FileManager.default
        if let size = (try? fm.attributesOfItem(atPath: url.path)[.size]) as? NSNumber, size.intValue > 2_000_000 {
            try? fm.removeItem(at: url)
        }
        if !fm.fileExists(atPath: url.path) { fm.createFile(atPath: url.path, contents: nil) }
        let h = try? FileHandle(forWritingTo: url)
        h?.seekToEndOfFile()
        return h
    }()

    static func write(_ text: String) {
        let stamp = ISO8601DateFormatter().string(from: Date())
        queue.async {
            if let data = "[\(stamp)] \(text)\n".data(using: .utf8) { handle?.write(data) }
        }
    }
}

// MARK: - Motor

/// El motor del estudio: el servidor local en Python que habla con Gemini y renderiza los diseños.
final class Engine {
    var onReady: ((Int, Int) -> Void)?
    var onFailure: ((String) -> Void)?

    private var process: Process?
    private var pending = Data()
    private var errorTail: [String] = []
    private var ready = false
    private var stopping = false
    private let lock = NSLock()

    /// Dónde se guardan los proyectos. Viven fuera de la app, para que actualizarla o moverla no los toque:
    /// en la carpeta que se indicó al generarla (clave TrazoDataDirectory de Info.plist) y, si esa carpeta
    /// ya no existe, en ~/Library/Application Support/Trazo.
    static let dataDirectory: URL = {
        let fm = FileManager.default
        if let custom = ProcessInfo.processInfo.environment["TRAZO_DATA"], !custom.isEmpty {
            return URL(fileURLWithPath: custom, isDirectory: true)
        }
        if let baked = Bundle.main.object(forInfoDictionaryKey: "TrazoDataDirectory") as? String, !baked.isEmpty {
            let url = URL(fileURLWithPath: baked, isDirectory: true)
            var isDir: ObjCBool = false
            let parent = url.deletingLastPathComponent().path
            if fm.fileExists(atPath: parent, isDirectory: &isDir), isDir.boolValue, fm.isWritableFile(atPath: parent) {
                return url
            }
        }
        return fm.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent(appName, isDirectory: true)
    }()

    func start() {
        lock.lock()
        ready = false
        stopping = false
        pending = Data()
        errorTail = []
        lock.unlock()

        guard let resources = Bundle.main.resourceURL else {
            return fail("No encuentro los recursos de la app.")
        }
        let engineDir = resources.appendingPathComponent("engine", isDirectory: true)
        let script = engineDir.appendingPathComponent("server.py")
        guard FileManager.default.fileExists(atPath: script.path) else {
            return fail("La app está incompleta: falta el motor. Vuelve a generarla con mac/construir.sh.")
        }
        let python = "/usr/bin/python3"
        guard FileManager.default.isExecutableFile(atPath: python) else {
            return fail("Trazo necesita Python 3, que viene con las herramientas de línea de comandos de Apple.\nAbre Terminal y ejecuta: xcode-select --install")
        }
        try? FileManager.default.createDirectory(at: Engine.dataDirectory, withIntermediateDirectories: true)

        let p = Process()
        p.executableURL = URL(fileURLWithPath: python)
        p.arguments = ["-u", script.path, "--no-open", "--parent-pid", String(ProcessInfo.processInfo.processIdentifier)]
        p.currentDirectoryURL = engineDir

        var env = ProcessInfo.processInfo.environment
        let home = NSHomeDirectory()
        // Una app abierta desde el Finder recibe un PATH mínimo; el CLI de Antigravity suele estar en ~/.local/bin.
        env["PATH"] = ["\(home)/.local/bin", "/opt/homebrew/bin", "/usr/local/bin", env["PATH"] ?? "/usr/bin:/bin:/usr/sbin:/sbin"]
            .joined(separator: ":")
        env["TRAZO_DATA"] = Engine.dataDirectory.path
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"
        env["PYTHONUNBUFFERED"] = "1"
        if env["LANG"] == nil { env["LANG"] = "en_US.UTF-8" }
        p.environment = env

        let out = Pipe(), err = Pipe()
        p.standardOutput = out
        p.standardError = err
        p.standardInput = FileHandle.nullDevice
        out.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            self?.consume(data)
        }
        err.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            self?.noteError(String(decoding: data, as: UTF8.self))
        }
        p.terminationHandler = { [weak self] proc in self?.ended(status: proc.terminationStatus) }

        do {
            try p.run()
            process = p
            Log.write("motor iniciado (pid \(p.processIdentifier))")
        } catch {
            return fail("No pude iniciar el motor: \(error.localizedDescription)")
        }

        // Si no avisa a tiempo, algo va mal (por ejemplo, Python sin instalar del todo).
        DispatchQueue.main.asyncAfter(deadline: .now() + 30) { [weak self] in
            guard let self = self else { return }
            self.lock.lock()
            let waiting = !self.ready && !self.stopping && self.process === p && p.isRunning
            self.lock.unlock()
            if waiting {
                self.stop()
                self.fail("El motor tarda demasiado en arrancar.\n" + self.tail())
            }
        }
    }

    private func consume(_ data: Data) {
        var lines: [String] = []
        lock.lock()
        pending.append(data)
        while let newline = pending.firstIndex(of: 0x0A) {
            lines.append(String(decoding: pending[pending.startIndex..<newline], as: UTF8.self))
            pending.removeSubrange(pending.startIndex...newline)
        }
        lock.unlock()
        for line in lines {
            if line.hasPrefix("TRAZO_READY ") {
                let json = Data(line.dropFirst("TRAZO_READY ".count).utf8)
                guard let obj = try? JSONSerialization.jsonObject(with: json) as? [String: Any],
                      let port = obj["port"] as? Int, let preview = obj["preview"] as? Int else { continue }
                lock.lock()
                ready = true
                lock.unlock()
                Log.write("motor listo en el puerto \(port) (vista previa \(preview))")
                DispatchQueue.main.async { self.onReady?(port, preview) }
            } else if !line.trimmingCharacters(in: .whitespaces).isEmpty {
                Log.write("motor: \(line)")
            }
        }
    }

    private func noteError(_ text: String) {
        let lines = text.split(separator: "\n").map(String.init).filter { !$0.trimmingCharacters(in: .whitespaces).isEmpty }
        lock.lock()
        errorTail.append(contentsOf: lines)
        if errorTail.count > 40 { errorTail.removeFirst(errorTail.count - 40) }
        lock.unlock()
        for line in lines { Log.write("motor (error): \(line)") }
    }

    private func tail() -> String {
        lock.lock()
        defer { lock.unlock() }
        return errorTail.suffix(6).joined(separator: "\n")
    }

    private func ended(status: Int32) {
        Log.write("motor terminado (código \(status))")
        lock.lock()
        let expected = stopping
        let wasReady = ready
        ready = false
        lock.unlock()
        if expected { return }
        let detail = tail()
        DispatchQueue.main.async {
            self.onFailure?((wasReady ? "El motor de Trazo se detuvo de forma inesperada." : "El motor de Trazo no pudo arrancar.")
                + (detail.isEmpty ? "" : "\n" + detail))
        }
    }

    private func fail(_ message: String) {
        Log.write("fallo: \(message)")
        DispatchQueue.main.async { self.onFailure?(message) }
    }

    func stop() {
        lock.lock()
        stopping = true
        let p = process
        lock.unlock()
        guard let proc = p, proc.isRunning else { return }
        proc.terminate() // el motor apaga Chrome y al agente antes de salir
        let deadline = Date().addingTimeInterval(4)
        while proc.isRunning && Date() < deadline { usleep(50_000) }
        if proc.isRunning { kill(proc.processIdentifier, SIGKILL) }
    }
}

// MARK: - App

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private var window: NSWindow!
    private var webView: WKWebView!
    private var splash: NSView!
    private var statusLabel: NSTextField!
    private var spinner: NSProgressIndicator!
    private var retryButton: NSButton!
    private var logButton: NSButton!
    private let engine = Engine()
    private var appOrigin = ""
    private var titleObservation: NSKeyValueObservation?
    private var destinations: [ObjectIdentifier: URL] = [:]
    private var quitConfirmed = false

    // Opciones de autocomprobación: --snapshot <ruta> [--snapshot-delay <s>] [--hash <#/ruta>] [--quit-after-snapshot]
    private var snapshotPath: String?
    private var snapshotDelay: Double = 3
    private var quitAfterSnapshot = false
    private var startHash = ""

    func applicationDidFinishLaunching(_ notification: Notification) {
        parseArguments()
        buildMenu()
        buildWindow()
        engine.onReady = { [weak self] port, _ in self?.load(port: port) }
        engine.onFailure = { [weak self] message in self?.showFailure(message) }
        showStatus("Abriendo el estudio…")
        engine.start()
        NSApp.activate(ignoringOtherApps: true)
    }

    private func parseArguments() {
        let args = CommandLine.arguments
        var i = 1
        while i < args.count {
            let a = args[i]
            let next: String? = i + 1 < args.count ? args[i + 1] : nil
            switch a {
            case "--snapshot": snapshotPath = next; i += 1
            case "--snapshot-delay": snapshotDelay = Double(next ?? "") ?? 3; i += 1
            case "--hash": startHash = next ?? ""; i += 1
            case "--quit-after-snapshot": quitAfterSnapshot = true
            default: break
            }
            i += 1
        }
    }

    // MARK: Ventana

    private func buildWindow() {
        let frame = NSRect(x: 0, y: 0, width: 1440, height: 920)
        window = NSWindow(contentRect: frame, styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = appName
        window.minSize = NSSize(width: 980, height: 640)
        window.isReleasedWhenClosed = false
        window.tabbingMode = .disallowed
        window.delegate = self
        window.center()
        window.setFrameAutosaveName("TrazoVentanaPrincipal")

        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()
        config.applicationNameForUserAgent = "TrazoApp/" + (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0")
        webView = WKWebView(frame: frame, configuration: config)
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        webView.underPageBackgroundColor = .windowBackgroundColor
        webView.autoresizingMask = [.width, .height]
        webView.isHidden = true
        if #available(macOS 13.3, *) { webView.isInspectable = true }
        titleObservation = webView.observe(\.title, options: [.new]) { [weak self] view, _ in
            guard let self = self else { return }
            let title = view.title ?? ""
            self.window.title = title.isEmpty ? appName : title
        }

        let content = NSView(frame: frame)
        content.autoresizingMask = [.width, .height]
        content.addSubview(webView)
        splash = buildSplash(frame: frame)
        content.addSubview(splash)
        window.contentView = content
        window.makeKeyAndOrderFront(nil)
    }

    private func buildSplash(frame: NSRect) -> NSView {
        let view = NSView(frame: frame)
        view.autoresizingMask = [.width, .height]
        view.wantsLayer = true
        view.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor

        let icon = NSImageView(image: NSApp.applicationIconImage)
        icon.imageScaling = .scaleProportionallyUpOrDown
        icon.widthAnchor.constraint(equalToConstant: 96).isActive = true
        icon.heightAnchor.constraint(equalToConstant: 96).isActive = true

        let title = NSTextField(labelWithString: appName)
        title.font = .systemFont(ofSize: 24, weight: .semibold)

        statusLabel = NSTextField(wrappingLabelWithString: "")
        statusLabel.alignment = .center
        statusLabel.textColor = .secondaryLabelColor
        statusLabel.font = .systemFont(ofSize: 13)
        statusLabel.isSelectable = true
        statusLabel.widthAnchor.constraint(lessThanOrEqualToConstant: 520).isActive = true

        spinner = NSProgressIndicator()
        spinner.style = .spinning
        spinner.controlSize = .small

        retryButton = NSButton(title: "Reintentar", target: self, action: #selector(retry(_:)))
        retryButton.bezelStyle = .rounded
        retryButton.keyEquivalent = "\r"
        retryButton.isHidden = true
        logButton = NSButton(title: "Ver el registro", target: self, action: #selector(showLog(_:)))
        logButton.bezelStyle = .rounded
        logButton.isHidden = true
        let buttons = NSStackView(views: [logButton, retryButton])
        buttons.orientation = .horizontal
        buttons.spacing = 10

        let stack = NSStackView(views: [icon, title, spinner, statusLabel, buttons])
        stack.orientation = .vertical
        stack.alignment = .centerX
        stack.spacing = 12
        stack.setCustomSpacing(4, after: icon)
        stack.setCustomSpacing(18, after: title)
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            stack.centerYAnchor.constraint(equalTo: view.centerYAnchor, constant: -20),
        ])
        return view
    }

    private func showStatus(_ text: String) {
        splash.isHidden = false
        webView.isHidden = true
        statusLabel.stringValue = text
        statusLabel.textColor = .secondaryLabelColor
        spinner.isHidden = false
        spinner.startAnimation(nil)
        retryButton.isHidden = true
        logButton.isHidden = true
    }

    private func showFailure(_ message: String) {
        splash.isHidden = false
        webView.isHidden = true
        statusLabel.stringValue = message
        statusLabel.textColor = .labelColor
        spinner.stopAnimation(nil)
        spinner.isHidden = true
        retryButton.isHidden = false
        logButton.isHidden = false
        window.makeFirstResponder(retryButton)
    }

    private func load(port: Int) {
        appOrigin = "http://127.0.0.1:\(port)"
        guard let url = URL(string: appOrigin + "/" + startHash) else { return }
        webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30))
    }

    @objc private func retry(_ sender: Any?) {
        showStatus("Abriendo el estudio…")
        engine.stop()
        engine.start()
    }

    @objc private func showLog(_ sender: Any?) {
        NSWorkspace.shared.open(Log.url)
    }

    // MARK: Menús

    private func buildMenu() {
        let main = NSMenu()

        func item(_ title: String, _ action: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = [.command], target: AnyObject? = nil) -> NSMenuItem {
            let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
            i.keyEquivalentModifierMask = mods
            i.target = target
            return i
        }
        @discardableResult
        func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
            let holder = NSMenuItem()
            let m = NSMenu(title: title)
            items.forEach { m.addItem($0) }
            holder.submenu = m
            main.addItem(holder)
            return m
        }

        menu(appName, [
            item("Acerca de \(appName)", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
            .separator(),
            item("Ocultar \(appName)", #selector(NSApplication.hide(_:)), "h"),
            item("Ocultar otros", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]),
            item("Mostrar todo", #selector(NSApplication.unhideAllApplications(_:))),
            .separator(),
            item("Salir de \(appName)", #selector(NSApplication.terminate(_:)), "q"),
        ])
        menu("Archivo", [
            item("Nuevo diseño", #selector(goHome(_:)), "n", target: self),
            .separator(),
            item("Mostrar los proyectos en el Finder", #selector(showProjects(_:)), target: self),
            .separator(),
            item("Cerrar ventana", #selector(NSWindow.performClose(_:)), "w"),
        ])
        menu("Edición", [
            item("Deshacer", Selector(("undo:")), "z"),
            item("Rehacer", Selector(("redo:")), "z", [.command, .shift]),
            .separator(),
            item("Cortar", #selector(NSText.cut(_:)), "x"),
            item("Copiar", #selector(NSText.copy(_:)), "c"),
            item("Pegar", #selector(NSText.paste(_:)), "v"),
            item("Seleccionar todo", #selector(NSText.selectAll(_:)), "a"),
        ])
        menu("Visualización", [
            item("Recargar", #selector(reloadPage(_:)), "r", target: self),
            .separator(),
            item("Tamaño real", #selector(zoomReset(_:)), "0", target: self),
            item("Ampliar", #selector(zoomIn(_:)), "+", target: self),
            item("Reducir", #selector(zoomOut(_:)), "-", target: self),
            .separator(),
            item("Pantalla completa", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
        ])
        let windowMenu = menu("Ventana", [
            item("Minimizar", #selector(NSWindow.performMiniaturize(_:)), "m"),
            item("Zoom", #selector(NSWindow.performZoom(_:))),
            .separator(),
            item(appName, #selector(showMainWindow(_:)), "1", target: self),
        ])
        NSApp.windowsMenu = windowMenu
        menu("Ayuda", [
            item("Ver el registro de \(appName)", #selector(showLog(_:)), target: self),
        ])
        NSApp.mainMenu = main
    }

    @objc private func goHome(_ sender: Any?) {
        showMainWindow(nil)
        webView.evaluateJavaScript("location.hash = '#/'", completionHandler: nil)
    }

    @objc private func showProjects(_ sender: Any?) {
        let dir = Engine.dataDirectory.appendingPathComponent("projects", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        NSWorkspace.shared.open(dir)
    }

    @objc private func reloadPage(_ sender: Any?) {
        if appOrigin.isEmpty { retry(nil) } else { webView.reload() }
    }

    @objc private func zoomReset(_ sender: Any?) { webView.pageZoom = 1 }
    @objc private func zoomIn(_ sender: Any?) { webView.pageZoom = min(2, webView.pageZoom + 0.1) }
    @objc private func zoomOut(_ sender: Any?) { webView.pageZoom = max(0.6, webView.pageZoom - 0.1) }

    @objc private func showMainWindow(_ sender: Any?) {
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    // MARK: Ciclo de vida

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
        if !flag { showMainWindow(nil) }
        return true
    }

    func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }

    /// Antes de salir, avisa si el agente está trabajando: al cerrar la app se detiene.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if quitConfirmed || appOrigin.isEmpty || quitAfterSnapshot { return .terminateNow }
        guard let url = URL(string: appOrigin + "/api/projects") else { return .terminateNow }
        let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 1.5)
        URLSession.shared.dataTask(with: request) { data, _, _ in
            var busy = false
            if let data = data,
               let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               let list = obj["projects"] as? [[String: Any]] {
                busy = list.contains { ($0["running"] as? Bool) == true }
            }
            DispatchQueue.main.async {
                guard busy else { return NSApp.reply(toApplicationShouldTerminate: true) }
                let alert = NSAlert()
                alert.messageText = "El agente está trabajando en un diseño"
                alert.informativeText = "Si sales ahora se detiene. Lo que ya haya escrito se conserva."
                alert.addButton(withTitle: "Seguir trabajando")
                alert.addButton(withTitle: "Salir")
                let quit = alert.runModal() == .alertSecondButtonReturn
                if quit { self.quitConfirmed = true }
                NSApp.reply(toApplicationShouldTerminate: quit)
            }
        }.resume()
        return .terminateLater
    }

    func applicationWillTerminate(_ notification: Notification) {
        engine.stop()
    }

    // MARK: Navegación

    private func origin(of url: URL) -> String {
        guard let scheme = url.scheme, let host = url.host else { return "" }
        return url.port.map { "\(scheme)://\(host):\($0)" } ?? "\(scheme)://\(host)"
    }

    private func openExternally(_ url: URL) {
        let scheme = (url.scheme ?? "").lowercased()
        if ["http", "https", "mailto"].contains(scheme) { NSWorkspace.shared.open(url) }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if navigationAction.shouldPerformDownload { return decisionHandler(.download) }
        guard let url = navigationAction.request.url else { return decisionHandler(.cancel) }
        let scheme = (url.scheme ?? "").lowercased()
        if ["about", "blob", "data"].contains(scheme) { return decisionHandler(.allow) }
        guard let frame = navigationAction.targetFrame else {
            // Enlace que pide ventana nueva: se abre en el navegador del sistema.
            openExternally(url)
            return decisionHandler(.cancel)
        }
        if frame.isMainFrame {
            // La ventana solo muestra el estudio; cualquier otra dirección sale al navegador.
            if origin(of: url) == appOrigin { return decisionHandler(.allow) }
            openExternally(url)
            return decisionHandler(.cancel)
        }
        // Marcos interiores (la vista previa del diseño y lo que este incruste).
        decisionHandler(["http", "https"].contains(scheme) ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                 decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        if let http = navigationResponse.response as? HTTPURLResponse,
           let disposition = http.value(forHTTPHeaderField: "Content-Disposition"),
           disposition.lowercased().hasPrefix("attachment") {
            return decisionHandler(.download)
        }
        decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        splash.isHidden = true
        webView.isHidden = false
        window.makeFirstResponder(webView)
        if let path = snapshotPath {
            snapshotPath = nil
            DispatchQueue.main.asyncAfter(deadline: .now() + snapshotDelay) { self.snapshot(to: path) }
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let code = (error as NSError).code
        if code == NSURLErrorCancelled || code == 102 { return } // 102: la carga pasó a ser una descarga
        showFailure("No pude cargar el estudio.\n\(error.localizedDescription)")
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Log.write("el proceso web terminó; recargando")
        webView.reload()
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url { openExternally(url) }
        return nil
    }

    // MARK: Archivos y diálogos

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping ([URL]?) -> Void) {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.canChooseDirectories = false
        panel.canChooseFiles = true
        panel.allowedContentTypes = [.image]
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "Aceptar")
        alert.beginSheetModal(for: window) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo,
                 completionHandler: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "Aceptar")
        alert.addButton(withTitle: "Cancelar")
        alert.beginSheetModal(for: window) { response in completionHandler(response == .alertFirstButtonReturn) }
    }

    // MARK: Descargas (exportar HTML, ZIP, PNG, PDF)

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
        download.delegate = self
    }

    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
        download.delegate = self
    }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
                  completionHandler: @escaping (URL?) -> Void) {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = suggestedFilename
        panel.canCreateDirectories = true
        panel.directoryURL = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
        panel.beginSheetModal(for: window) { response in
            guard response == .OK, let url = panel.url else { return completionHandler(nil) }
            try? FileManager.default.removeItem(at: url) // el panel ya pidió confirmación para reemplazar
            self.destinations[ObjectIdentifier(download)] = url
            completionHandler(url)
        }
    }

    func downloadDidFinish(_ download: WKDownload) {
        if let url = destinations.removeValue(forKey: ObjectIdentifier(download)) {
            NSWorkspace.shared.activateFileViewerSelecting([url])
        }
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        destinations.removeValue(forKey: ObjectIdentifier(download))
        let alert = NSAlert()
        alert.messageText = "No se pudo guardar el archivo"
        alert.informativeText = error.localizedDescription
        alert.beginSheetModal(for: window, completionHandler: nil)
    }

    // MARK: Autocomprobación

    private func snapshot(to path: String) {
        webView.takeSnapshot(with: nil) { image, error in
            if let image = image, let tiff = image.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff),
               let png = rep.representation(using: .png, properties: [:]) {
                try? png.write(to: URL(fileURLWithPath: path))
                Log.write("captura de la ventana guardada en \(path)")
            } else {
                Log.write("no pude capturar la ventana: \(error?.localizedDescription ?? "sin detalle")")
            }
            if self.quitAfterSnapshot { NSApp.terminate(nil) }
        }
    }
}

// MARK: - Arranque

let delegate = AppDelegate()
let application = NSApplication.shared
application.delegate = delegate
application.setActivationPolicy(.regular)
application.run()
