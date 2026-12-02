import AppKit
import CoreGraphics
import CoreMedia

final class Input {
    private struct Event {
        let time: Double
        let fields: [String: Any]
    }

    private let file: FileHandle
    private let epoch: Double
    private let window: CGWindowID?
    private let states: AsyncStream<CaptureState>.Continuation
    private var origin: CGPoint
    private var frame: CGRect
    private let frames: FileHandle?
    private var pending: [Event] = []
    private var flushed = -Double.infinity
    private var failure: Error?
    private var timer: DispatchSourceTimer?
    private var tap: CFMachPort?
    private var tapSource: CFRunLoopSource?
    private var nextRefresh = 0.0
    private var cursor: String?
    private let standardCursors = [
        ("arrow", NSCursor.arrow), ("pointer", NSCursor.pointingHand), ("ibeam", NSCursor.iBeam),
    ].map { ($0.0, $0.1.hotSpot, $0.1.image.tiffRepresentation) }

    // windowFile: window captures log the window frame to window.jsonl whenever it changes.
    init(file: URL, windowFile: URL?, source: Source, epoch: CMTime, states: AsyncStream<CaptureState>.Continuation) throws {
        guard FileManager.default.createFile(atPath: file.path, contents: nil) else {
            throw CaptureError("Cannot create events.jsonl.")
        }
        self.file = try FileHandle(forWritingTo: file)
        self.epoch = epoch.seconds
        self.states = states
        origin = source.bounds.origin
        frame = source.bounds
        window = source.window?.windowID
        if let windowFile, window != nil {
            guard FileManager.default.createFile(atPath: windowFile.path, contents: nil) else {
                throw CaptureError("Cannot create window.jsonl.")
            }
            frames = try FileHandle(forWritingTo: windowFile)
            try logFrame(time: 0)
        } else {
            frames = nil
        }
    }

    private func logFrame(time: Double) throws {
        try frames?.write(contentsOf: jsonData([
            "t": max(0, time), "x": frame.minX, "y": frame.minY, "w": frame.width, "h": frame.height,
        ]))
    }

    func start() {
        if CGPreflightListenEventAccess() {
            let types: [CGEventType] = [
                .leftMouseDown, .leftMouseUp, .leftMouseDragged,
                .rightMouseDown, .rightMouseUp, .rightMouseDragged,
                .otherMouseDown, .otherMouseUp, .otherMouseDragged, .scrollWheel, .keyDown,
            ]
            let mask = types.reduce(CGEventMask(0)) { $0 | (1 << $1.rawValue) }
            tap = CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
                                    eventsOfInterest: mask, callback: { _, type, event, context in
                if let context {
                    Unmanaged<Input>.fromOpaque(context).takeUnretainedValue().receive(type, event)
                }
                return Unmanaged.passUnretained(event)
            }, userInfo: Unmanaged.passUnretained(self).toOpaque())
        }

        if let tap {
            tapSource = CFMachPortCreateRunLoopSource(nil, tap, 0)
            CFRunLoopAddSource(CFRunLoopGetMain(), tapSource, .commonModes)
        } else {
            diagnostic("Input Monitoring permission unavailable. Continuing with cursor position only. To log clicks, drags and scrolls, allow framepress-capture (or its terminal) in System Settings > Privacy & Security > Input Monitoring.")
        }

        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now(), repeating: .nanoseconds(1_000_000_000 / 150), leeway: .microseconds(300))
        timer.setEventHandler { [weak self] in
            autoreleasepool { self?.sample() }
        }
        self.timer = timer
        timer.resume()
    }

    private func sample() {
        guard failure == nil else { return }
        let position = NSEvent.mouseLocation
        let now = hostTime().seconds
        // A window can move at any moment; follow it every sample so events stay window-relative.
        if window != nil { refreshGeometry(now) }
        if now >= nextRefresh {
            let system = NSCursor.currentSystem
            let image = system?.image.tiffRepresentation
            cursor = standardCursors.first { $0.1 == system?.hotSpot && image != nil && $0.2 == image }?.0
            nextRefresh = now + 1.0 / 30
        }
        let point = CGPoint(x: position.x, y: CGDisplayBounds(CGMainDisplayID()).height - position.y)
        add(time: now, type: "move", point: point)
        if pending.count >= 150 {
            do {
                try flush(through: now - epoch - 0.25)
            } catch {
                failure = error
                states.yield(.failed(error))
            }
        }
    }

    private func refreshGeometry(_ now: Double) {
        guard let window,
              let info = (CGWindowListCopyWindowInfo(.optionIncludingWindow, window) as? [[String: Any]])?.first,
              let bounds = info[kCGWindowBounds as String] as? [String: Any],
              let current = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return }
        origin = current.origin
        let moved = abs(current.minX - frame.minX) + abs(current.minY - frame.minY)
            + abs(current.width - frame.width) + abs(current.height - frame.height)
        guard moved > 0.01 else { return }
        frame = current
        do {
            try logFrame(time: now - epoch)
        } catch {
            failure = error
            states.yield(.failed(error))
        }
    }

    private func receive(_ type: CGEventType, _ event: CGEvent) {
        let button: String?
        let kind: String
        switch type {
        case .tapDisabledByTimeout, .tapDisabledByUserInput:
            if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
            return
        case .leftMouseDown: (kind, button) = ("down", "left")
        case .rightMouseDown: (kind, button) = ("down", "right")
        case .otherMouseDown: (kind, button) = ("down", nil)
        case .leftMouseUp: (kind, button) = ("up", "left")
        case .rightMouseUp: (kind, button) = ("up", "right")
        case .otherMouseUp: (kind, button) = ("up", nil)
        case .leftMouseDragged: (kind, button) = ("drag", "left")
        case .rightMouseDragged: (kind, button) = ("drag", "right")
        case .otherMouseDragged: (kind, button) = ("drag", nil)
        case .scrollWheel: (kind, button) = ("scroll", nil)
        case .keyDown: (kind, button) = ("key", nil)
        default: return
        }
        let dx: Double
        let dy: Double
        switch type {
        case .scrollWheel:
            dx = event.getDoubleValueField(.scrollWheelEventPointDeltaAxis2)
            dy = event.getDoubleValueField(.scrollWheelEventPointDeltaAxis1)
        case .leftMouseDragged, .rightMouseDragged, .otherMouseDragged:
            dx = event.getDoubleValueField(.mouseEventDeltaX)
            dy = event.getDoubleValueField(.mouseEventDeltaY)
        default:
            (dx, dy) = (0, 0)
        }
        // A key event only marks timing. No key code, modifier or text is recorded.
        add(time: Double(event.timestamp) / 1e9, type: kind, point: event.location, button: button, dx: dx, dy: dy)
    }

    private func add(time: Double, type: String, point: CGPoint, button: String? = nil, dx: Double = 0, dy: Double = 0) {
        let elapsed = time - epoch
        guard failure == nil, elapsed >= 0, elapsed >= flushed else { return }
        pending.append(Event(time: elapsed, fields: [
            "t": elapsed, "type": type, "x": point.x - origin.x, "y": point.y - origin.y,
            "button": button as Any? ?? NSNull(), "dx": dx, "dy": dy, "cursor": cursor as Any? ?? NSNull(),
        ]))
    }

    private func flush(through time: Double) throws {
        var data = Data()
        pending.sort { $0.time < $1.time }
        let end = pending.firstIndex { $0.time > time } ?? pending.endIndex
        for event in pending[..<end] {
            data.append(try jsonData(event.fields))
            flushed = event.time
        }
        try file.write(contentsOf: data)
        pending.removeFirst(end)
    }

    func stop() {
        timer?.cancel()
        if let tap { CFMachPortInvalidate(tap) }
        if let tapSource { CFRunLoopRemoveSource(CFRunLoopGetMain(), tapSource, .commonModes) }
    }

    func finish(duration: Double) throws {
        if let failure { throw failure }
        try flush(through: duration)
        try file.close()
        try frames?.close()
    }
}
