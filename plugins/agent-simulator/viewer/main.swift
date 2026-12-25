// Optional local companion for clients without Pi Roam's native side pane.
// This process has no device access or network endpoint. One private pipe
// carries display bytes, the other carries only user actions and frame ACKs.
import AppKit

func emit(_ message: String) {
    FileHandle.standardOutput.write(Data((message + "\n").utf8))
}
func send(_ fields: [String: Any]) {
    guard let value = try? JSONSerialization.data(withJSONObject: fields) else { return }
    emit(String(decoding: value, as: UTF8.self))
}

final class Screen: NSView {
    var image: NSImage? { didSet { needsDisplay = true } }
    var turn = 0
    var driving = false {
        didSet { if !driving { held = false } }
    }
    private var held = false
    private var lastWheel = 0.0
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { driving }

    private var viewport: CGRect {
        guard let size = image?.size, size.width > 0, size.height > 0 else { return .zero }
        let w = turn % 2 == 0 ? size.width : size.height
        let h = turn % 2 == 0 ? size.height : size.width
        let scale = min(bounds.width / w, bounds.height / h)
        return CGRect(x: (bounds.width - w * scale) / 2, y: (bounds.height - h * scale) / 2,
                      width: w * scale, height: h * scale)
    }
    override func draw(_ dirtyRect: NSRect) {
        NSColor(white: 0.065, alpha: 1).setFill()
        bounds.fill()
        guard let image, let ctx = NSGraphicsContext.current?.cgContext else { return }
        let port = viewport
        let w = turn % 2 == 0 ? port.width : port.height
        let h = turn % 2 == 0 ? port.height : port.width
        ctx.saveGState()
        ctx.translateBy(x: port.midX, y: port.midY)
        ctx.rotate(by: -.pi / 2 * CGFloat(turn))
        image.draw(in: CGRect(x: -w/2, y: -h/2, width: w, height: h))
        ctx.restoreGState()
    }
    private func point(_ event: NSEvent, clamp: Bool = false) -> CGPoint? {
        let p = convert(event.locationInWindow, from: nil)
        let r = viewport
        guard driving, !r.isEmpty, clamp || r.contains(p) else { return nil }
        return CGPoint(x: min(1, max(0, (p.x - r.minX) / r.width)),
                       y: min(1, max(0, (r.maxY - p.y) / r.height)))
    }
    func action(_ g: [String: Any]) {
        if driving { send(["kind": "input", "gesture": g]) }
    }
    private func touch(_ event: NSEvent, _ phase: String) {
        guard let p = point(event, clamp: held), phase == "down" || held else { return }
        held = phase != "up"
        action(["kind":"touch", "phase":phase, "x":p.x, "y":p.y])
    }
    override func mouseDown(with event: NSEvent) {
        window?.makeFirstResponder(self)
        touch(event, "down")
    }
    override func mouseDragged(with event: NSEvent) { touch(event, "move") }
    override func mouseUp(with event: NSEvent) { touch(event, "up") }
    override func scrollWheel(with event: NSEvent) {
        guard let p = point(event), !held, event.timestamp - lastWheel > 0.12 else { return }
        let delta = event.scrollingDeltaY * (event.hasPreciseScrollingDeltas ? 0.005 : 0.09)
        guard abs(delta) > 0.008 else { return }
        lastWheel = event.timestamp
        let end = min(0.98, max(0.02, p.y - min(0.5, max(-0.5, delta))))
        action(["kind":"swipe", "x":p.x, "y":p.y, "to":["x":p.x, "y":end], "ms":120])
    }
    override func keyDown(with event: NSEvent) {
        guard driving, event.modifierFlags.intersection([.command, .control]).isEmpty else {
            super.keyDown(with: event)
            return
        }
        let codes: [UInt16:String] = [36:"Enter",48:"Tab",51:"Backspace",53:"Escape",117:"Delete",
                                     123:"ArrowLeft",124:"ArrowRight",125:"ArrowDown",126:"ArrowUp"]
        if let code = codes[event.keyCode] {
            action(["kind":"key","code":code,"shift":event.modifierFlags.contains(.shift)])
        } else if let chars = event.characters, !chars.isEmpty {
            action(["kind":"text","text":chars])
        }
    }
}

final class Viewer: NSObject, NSWindowDelegate {
    let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 356, height: 728),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
    let screen = Screen()
    let control = NSButton(title: "Take control", target: nil, action: nil)
    let status = NSTextField(labelWithString: "Connecting…")
    let home = NSButton()
    let back = NSButton()
    var visible = false
    let platform: String

    init(_ platform: String) {
        self.platform = platform
        super.init()
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.minSize = NSSize(width: 320, height: 342)
        window.title = platform == "apk" ? "APK Preview · Not Android" :
                       (platform == "ios" ? "iOS Simulator" : "Android Emulator")
        window.appearance = NSAppearance(named: .darkAqua)
        window.backgroundColor = NSColor(white: 0.11, alpha: 1)
        status.font = .systemFont(ofSize: 12, weight: .medium)
        status.textColor = .secondaryLabelColor
        control.target = self
        control.action = #selector(toggle)
        control.bezelStyle = .rounded
        control.isEnabled = false
        for (b, symbol, label) in [(home,"house","Home"),(back,"chevron.backward","Back")] {
            b.image = NSImage(systemSymbolName: symbol, accessibilityDescription: label)
            b.toolTip = label
            b.bezelStyle = .rounded
            b.setButtonType(.momentaryPushIn)
            b.target = self
            b.action = #selector(button(_:))
            b.isEnabled = false
        }
        let bar = NSStackView(views: [status, NSView(), back, home, control])
        bar.alignment = .centerY
        bar.spacing = 6
        home.isHidden = platform == "apk"
        back.isHidden = platform == "ios"
        guard let content = window.contentView else { return }
        for view in [screen,bar] as [NSView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            content.addSubview(view)
        }
        NSLayoutConstraint.activate([
            screen.topAnchor.constraint(equalTo: content.topAnchor),
            screen.leftAnchor.constraint(equalTo: content.leftAnchor),
            screen.rightAnchor.constraint(equalTo: content.rightAnchor),
            screen.bottomAnchor.constraint(equalTo: bar.topAnchor),
            bar.heightAnchor.constraint(equalToConstant: 48),
            bar.leftAnchor.constraint(equalTo: content.leftAnchor, constant: 14),
            bar.rightAnchor.constraint(equalTo: content.rightAnchor, constant: -12),
            bar.bottomAnchor.constraint(equalTo: content.bottomAnchor),
        ])
        window.center()
    }
    @objc func button(_ sender: NSButton) {
        screen.action(["kind":"button","key":sender === home ? "home" : "back"])
    }
    @objc func toggle() {
        send(["kind":"control","on":!screen.driving])
    }
    func driver(_ label: String) {
        if label == "error" { status.stringValue = "Input unavailable"; return }
        screen.driving = label == "me"
        control.isEnabled = label != "other" && label != "hidden"
        control.title = screen.driving ? "Hand back" : "Take control"
        control.bezelColor = screen.driving ? .systemBlue : nil
        home.isEnabled = screen.driving
        back.isEnabled = screen.driving
        status.textColor = screen.driving ? .systemMint : .secondaryLabelColor
        status.stringValue = screen.driving ? "Your control" :
            (label == "agent" ? "Agent active" : label == "other" ? "In use" : "Watching")
        if screen.driving { window.makeFirstResponder(screen) }
    }
    func windowWillClose(_ notification: Notification) { NSApp.terminate(nil) }
    func windowDidChangeOcclusionState(_ notification: Notification) {
        let showing = window.occlusionState.contains(.visible) && !window.isMiniaturized
        if showing == visible { return }
        visible = showing
        if !visible { screen.image = nil; driver("hidden") }
        emit(visible ? "visible" : "hidden")
    }
    func packet(_ tag: UInt8, _ payload: Data) {
        if tag == 0 {
            if visible { driver(String(decoding: payload, as: UTF8.self)) }
        } else {
            if visible {
                screen.turn = Int(tag) - 1
                screen.image = NSImage(data: payload)
                screen.displayIfNeeded()
            }
            emit("painted")
        }
    }
}

// read(upToCount:) handles short reads, and EOF also tears down the window
// when the stdio server or its host dies without a graceful close.
func exact(_ size: Int) -> Data? {
    var bytes = Data()
    while bytes.count < size {
        guard let part = try? FileHandle.standardInput.read(upToCount: size - bytes.count),
              !part.isEmpty else { return nil }
        bytes.append(part)
    }
    return bytes
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let viewer = Viewer(CommandLine.arguments.dropFirst().first ?? "ios")
viewer.window.orderFront(nil)
emit("ready")
DispatchQueue.global(qos: .userInitiated).async {
    while let header = exact(5), header[0] <= 4 {
        let count = header.dropFirst().reduce(0) { $0 * 256 + Int($1) }
        guard count > 0, count <= 24 * 1024 * 1024, let data = exact(count) else { break }
        DispatchQueue.main.sync { viewer.packet(header[0], data) }
    }
    DispatchQueue.main.async { app.terminate(nil) }
}
app.run()
