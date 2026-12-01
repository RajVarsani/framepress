import AVFoundation
import CoreGraphics
import Foundation
import ScreenCaptureKit

private let usage = """
Usage: framepress-capture displays
       framepress-capture record --out <dir> [--display <id> | --window <title or bundle id>] [--fps 60] [--duration <s>]
"""

private struct Options {
    let out: URL
    let display: UInt32?
    let window: String?
    let fps: Int32
    let duration: Double?

    init(_ args: ArraySlice<String>) throws {
        var values: [String: String] = [:]
        var args = args.makeIterator()
        while let flag = args.next() {
            guard ["--out", "--display", "--window", "--fps", "--duration"].contains(flag),
                  values[flag] == nil, let value = args.next(), !value.isEmpty, !value.hasPrefix("--") else {
                throw CaptureError(usage)
            }
            values[flag] = value
        }
        guard let path = values["--out"], values["--window"] == nil || values["--display"] == nil else {
            throw CaptureError(usage)
        }
        out = URL(fileURLWithPath: path, isDirectory: true)
        display = values["--display"].flatMap(UInt32.init)
        guard values["--display"] == nil || display != nil else { throw CaptureError("--display expects a numeric display ID.") }
        window = values["--window"]
        guard let rate = Int32(values["--fps"] ?? "60"), (1...120).contains(rate) else {
            throw CaptureError("--fps must be an integer from 1 through 120.")
        }
        fps = rate
        duration = values["--duration"].flatMap(Double.init)
        if values["--duration"] != nil {
            guard let duration, duration.isFinite, duration > 0, duration < Double(Int64.max) / 600_000 else {
                throw CaptureError("--duration must be a positive number of seconds.")
            }
        }
    }
}

@main enum Command {
    @MainActor static func main() async {
        do {
            let args = CommandLine.arguments.dropFirst()
            switch Array(args) {
            case ["displays"]:
                try listDisplays()
            case ["--help"], ["-h"], ["record", "--help"]:
                print(usage)
            default:
                guard args.first == "record" else { throw CaptureError(usage) }
                try await record(Options(args.dropFirst()))
            }
        } catch {
            diagnostic(error.localizedDescription)
            exit(1)
        }
    }

    private static func listDisplays() throws {
        var count: UInt32 = 0
        guard CGGetActiveDisplayList(0, nil, &count) == .success else { throw CaptureError("Cannot enumerate displays.") }
        var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
        guard CGGetActiveDisplayList(count, &ids, &count) == .success else { throw CaptureError("Cannot enumerate displays.") }
        let displays: [[String: Any]] = ids.prefix(Int(count)).map { id in
            let bounds = CGDisplayBounds(id)
            let mode = CGDisplayCopyDisplayMode(id)
            return [
                "id": id, "main": CGDisplayIsMain(id) != 0,
                "width_px": mode?.pixelWidth ?? CGDisplayPixelsWide(id),
                "height_px": mode?.pixelHeight ?? CGDisplayPixelsHigh(id),
                "display_points": ["w": bounds.width, "h": bounds.height],
                "origin_points": ["x": bounds.minX, "y": bounds.minY],
            ]
        }
        try FileHandle.standardOutput.write(contentsOf: jsonData(displays))
    }

    @MainActor private static func record(_ options: Options) async throws {
        guard CGPreflightScreenCaptureAccess() else { throw CaptureError(permissionMessage) }
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let source = try Source(content: content, display: options.display, window: options.window)
        guard source.width > 0, source.height > 0 else { throw CaptureError("Capture source has no visible pixels.") }

        let files = FileManager.default
        try files.createDirectory(at: options.out, withIntermediateDirectories: true)
        let lock = options.out.appendingPathComponent(".framepress-capture.lock")
        let fd = open(lock.path, O_WRONLY | O_CREAT | O_EXCL, S_IRUSR | S_IWUSR)
        guard fd >= 0 else { throw CaptureError("Cannot reserve output directory at \(options.out.path). Use a fresh writable directory.") }
        close(fd)
        defer { try? files.removeItem(at: lock) }

        let movie = options.out.appendingPathComponent("screen.mov")
        let events = options.out.appendingPathComponent("events.jsonl")
        let meta = options.out.appendingPathComponent("meta.json")
        let frames = source.window == nil ? nil : options.out.appendingPathComponent("window.jsonl")
        let paths = [movie, events, meta] + (frames.map { [$0] } ?? [])
        guard paths.allSatisfy({ !files.fileExists(atPath: $0.path) }) else {
            throw CaptureError("Recording output already exists. Choose a fresh directory.")
        }
        var completed = false
        defer {
            if !completed { for path in paths { try? files.removeItem(at: path) } }
        }

        let (streamStates, states) = AsyncStream<CaptureState>.makeStream()
        let signals = [SIGINT, SIGTERM].map { number in
            signal(number, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: number, queue: .main)
            source.setEventHandler { states.yield(.stop(hostTime())) }
            source.resume()
            return source
        }
        defer { for signal in signals { signal.cancel() } }

        let corner = await measureCornerRadius(source)
        let video = try Video(url: movie, source: source, fps: options.fps, duration: options.duration, states: states)
        let config = SCStreamConfiguration()
        config.width = source.width
        config.height = source.height
        config.captureResolution = .best
        config.pixelFormat = Video.pixelFormat
        config.minimumFrameInterval = CMTime(value: 1, timescale: options.fps)
        config.showsCursor = false
        config.ignoreShadowsSingleWindow = true
        config.queueDepth = 6
        let stream = SCStream(filter: source.filter, configuration: config, delegate: video)
        try stream.addStreamOutput(video, type: .screen, sampleHandlerQueue: video.queue)
        do {
            try await stream.startCapture()
        } catch {
            await video.abort()
            throw error
        }

        let startup = Task {
            try await Task.sleep(for: .seconds(10))
            states.yield(.failed(CaptureError("ScreenCaptureKit delivered no usable frame within 10 seconds.")))
        }
        var autoStop: Task<Void, Error>?
        var input: Input?
        var startedAt: Date?
        var end = hostTime()
        var error: Error?
        defer {
            startup.cancel()
            autoStop?.cancel()
            states.finish()
        }
        recording: for await state in streamStates {
            switch state {
            case .ready(let epoch):
                startup.cancel()
                startedAt = Date().addingTimeInterval(epoch.seconds - hostTime().seconds)
                do {
                    input = try Input(file: events, windowFile: frames, source: source, epoch: epoch, states: states)
                    input?.start()
                } catch let inputError {
                    error = inputError
                    break recording
                }
                if let duration = options.duration {
                    let deadline = epoch + CMTime(seconds: duration, preferredTimescale: 600_000)
                    autoStop = Task {
                        try await Task.sleep(for: .seconds(max(0, (deadline - hostTime()).seconds)))
                        states.yield(.stop(deadline))
                    }
                }
                diagnostic(readyMessage)
            case .stop(let deadline):
                end = deadline
                break recording
            case .failed(let captureError):
                error = captureError
                break recording
            }
        }
        input?.stop()
        try? await stream.stopCapture()
        if let error {
            await video.abort()
            throw error
        }
        let duration = try await video.finish(at: end)
        try input?.finish(duration: duration)
        guard let startedAt else { throw CaptureError("Stopped before the first screen frame.") }
        let dateFormat = ISO8601DateFormatter()
        dateFormat.formatOptions.insert(.withFractionalSeconds)
        var payload: [String: Any] = [
            "version": 1, "fps": options.fps, "width_px": source.width, "height_px": source.height,
            "scale": source.scale, "display_points": ["w": source.bounds.width, "h": source.bounds.height],
            "origin_points": ["x": source.bounds.minX, "y": source.bounds.minY],
            "started_at": dateFormat.string(from: startedAt),
            "cursor_hidden": true, "duration_s": duration,
        ]
        if let window = source.window {
            // display_points and origin_points describe the window at the first frame.
            payload["source"] = "window"
            payload["window"] = [
                "id": window.windowID, "title": window.title ?? "",
                "bundle_id": window.owningApplication?.bundleIdentifier ?? "",
                "app": window.owningApplication?.applicationName ?? "",
            ]
            payload["corner_radius_points"] = corner ?? defaultCornerRadius
            payload["corner_radius_source"] = corner == nil ? "default" : "measured"
        } else {
            payload["source"] = "display"
        }
        try jsonData(payload).write(to: meta, options: .atomic)
        completed = true
    }
}
