import AppKit
import AVFoundation
import CoreGraphics
import ScreenCaptureKit

let permissionMessage = "Screen Recording permission required. In System Settings > Privacy & Security > Screen & System Audio Recording, allow framepress-capture (or the terminal hosting it), then relaunch."
let readyMessage = "framepress-capture: ready"

struct CaptureError: LocalizedError {
    let errorDescription: String?

    init(_ message: String) {
        errorDescription = message
    }
}

func diagnostic(_ message: String) {
    FileHandle.standardError.write(Data((message + "\n").utf8))
}

func hostTime() -> CMTime {
    CMClockGetTime(CMClockGetHostTimeClock())
}

func jsonData(_ object: Any) throws -> Data {
    var data = try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    data.append(0x0a)
    return data
}

struct Source {
    let filter: SCContentFilter
    let bounds: CGRect
    let window: SCWindow?
    var scale: Double { Double(filter.pointPixelScale) }
    var width: Int { Int((bounds.width * scale).rounded()) }
    var height: Int { Int((bounds.height * scale).rounded()) }

    init(content: SCShareableContent, display: UInt32?, window query: String?) throws {
        if let query {
            // Front to back, so a bundle ID picks that app's frontmost window.
            let order = (CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? [])
                .compactMap { $0[kCGWindowNumber as String] as? CGWindowID }
            let rank = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
            let candidates = content.windows
                .filter { $0.isOnScreen && $0.windowLayer == 0 && $0.frame.width >= 40 && $0.frame.height >= 40 }
                .sorted { (rank[$0.windowID] ?? .max) < (rank[$1.windowID] ?? .max) }
            let match = candidates.first { $0.title?.caseInsensitiveCompare(query) == .orderedSame }
                ?? candidates.first { $0.owningApplication?.bundleIdentifier.caseInsensitiveCompare(query) == .orderedSame }
                ?? candidates.first { $0.title?.localizedCaseInsensitiveContains(query) == true }
            guard let match else { throw CaptureError("No visible window matches \(query).") }
            // Only this window: no desktop, no other windows, no menu bar.
            filter = SCContentFilter(desktopIndependentWindow: match)
            bounds = match.frame
            window = match
        } else {
            let id = display ?? CGMainDisplayID()
            guard let match = content.displays.first(where: { $0.displayID == id }) else {
                throw CaptureError("Display \(id) is unavailable.")
            }
            filter = SCContentFilter(display: match, excludingWindows: [])
            bounds = CGDisplayBounds(id)
            window = nil
        }
    }
}

// macOS gives no API for a window's corner radius. Window captures keep the corners
// transparent, so measure the clear run along the top-left diagonal of one BGRA frame:
// a circular corner of radius r leaves r(1 - 1/sqrt 2) clear along the diagonal.
let defaultCornerRadius = 10.0
func measureCornerRadius(_ source: Source) async -> Double? {
    guard source.window != nil else { return nil }
    let config = SCStreamConfiguration()
    config.width = source.width
    config.height = source.height
    config.showsCursor = false
    config.ignoreShadowsSingleWindow = true
    config.pixelFormat = kCVPixelFormatType_32BGRA
    guard let image = try? await SCScreenshotManager.captureImage(contentFilter: source.filter, configuration: config),
          let data = image.dataProvider?.data, let bytes = CFDataGetBytePtr(data),
          image.bitsPerPixel == 32 else { return nil }
    let row = image.bytesPerRow
    // Alpha is the last byte in BGRA and the first in ARGB.
    let alphaOffset = image.alphaInfo == .premultipliedFirst || image.alphaInfo == .first ? (image.bitmapInfo.contains(.byteOrder32Little) ? 3 : 0) : 3
    func alpha(_ x: Int, _ y: Int) -> Double { Double(bytes[y * row + x * 4 + alphaOffset]) / 255 }
    guard alpha(0, 0) < 0.1 else { return nil }
    let limit = min(image.width, image.height) / 3
    var clear = 0.0
    for i in 0..<limit {
        let a = alpha(i, i)
        if a > 0.98 { break }
        clear += 1 - a
    }
    // clear is the inset d along each axis where the arc crosses the diagonal.
    let r = clear / (1 - 1 / 2.0.squareRoot()) / source.scale
    return r > 1 && r < 60 ? (r * 10).rounded() / 10 : nil
}

enum CaptureState {
    case ready(CMTime)
    case stop(CMTime)
    case failed(Error)
}

// Writer and frame state stay on queue. The stream delegate only publishes errors.
final class Video: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "framepress.video", qos: .userInteractive)
    private let writer: AVAssetWriter
    private let input: AVAssetWriterInput
    private let adaptor: AVAssetWriterInputPixelBufferAdaptor
    private let fps: Int32
    private let duration: CMTime?
    private let states: AsyncStream<CaptureState>.Continuation
    private var epoch: CMTime?
    private var nextFrame: Int64 = 0
    private var image: CVPixelBuffer?
    private var pending: [(CMTime, CVPixelBuffer)] = []
    private var timer: DispatchSourceTimer?
    private var failure: Error?
    private var ending = false

    static let pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange

    init(url: URL, source: Source, fps: Int32, duration: Double?, states: AsyncStream<CaptureState>.Continuation) throws {
        self.fps = fps
        self.duration = duration.map { CMTime(seconds: $0, preferredTimescale: 600_000) }
        self.states = states
        writer = try AVAssetWriter(outputURL: url, fileType: .mov)
        input = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.hevc,
            AVVideoWidthKey: source.width, AVVideoHeightKey: source.height,
            AVVideoCompressionPropertiesKey: [
                AVVideoExpectedSourceFrameRateKey: fps,
                AVVideoAllowFrameReorderingKey: false,
            ],
        ])
        input.expectsMediaDataInRealTime = true
        adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
            kCVPixelBufferPixelFormatTypeKey as String: Self.pixelFormat,
            kCVPixelBufferWidthKey as String: source.width,
            kCVPixelBufferHeightKey as String: source.height,
        ])
        guard writer.canAdd(input) else { throw CaptureError("The HEVC encoder cannot accept this capture size.") }
        writer.add(input)
    }

    func stream(_ stream: SCStream, didStopWithError error: Error) {
        states.yield(.failed(error))
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sample: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .screen, !ending, failure == nil, sample.isValid,
              let buffer = sample.imageBuffer,
              let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: false)
                as? [[SCStreamFrameInfo: Any]],
              let rawStatus = attachments.first?[.status] as? Int,
              let status = SCFrameStatus(rawValue: rawStatus),
              status == .complete || status == .started else { return }

        do {
            let pts = sample.presentationTimeStamp
            guard pts.isNumeric else { return }
            if epoch == nil {
                guard writer.startWriting() else { throw writeError }
                guard abs((pts - hostTime()).seconds) < 5 else {
                    throw CaptureError("ScreenCaptureKit frame timestamps do not match the host clock.")
                }
                writer.startSession(atSourceTime: .zero)
                image = try copyImage(buffer)
                epoch = pts
                guard try appendFrame() else { throw writeError }
                startTimer()
                states.yield(.ready(pts))
            } else {
                // Keep the nearest frames while the encoder catches up, plus the latest update.
                if pending.count == 12 { pending.removeLast() }
                pending.append((pts, try copyImage(buffer)))
            }
        } catch {
            fail(error)
        }
    }

    // Own the buffers that outlive the callback so idle frames cannot pin ScreenCaptureKit's surfaces.
    private func copyImage(_ source: CVPixelBuffer) throws -> CVPixelBuffer {
        var target: CVPixelBuffer?
        guard let pool = adaptor.pixelBufferPool,
              CVPixelBufferPoolCreatePixelBuffer(nil, pool, &target) == kCVReturnSuccess,
              let target else { throw CaptureError("Cannot allocate a recording frame.") }
        guard CVPixelBufferLockBaseAddress(source, .readOnly) == kCVReturnSuccess else {
            throw CaptureError("Cannot read a capture frame.")
        }
        defer { CVPixelBufferUnlockBaseAddress(source, .readOnly) }
        guard CVPixelBufferLockBaseAddress(target, []) == kCVReturnSuccess else {
            throw CaptureError("Cannot write a capture frame.")
        }
        defer { CVPixelBufferUnlockBaseAddress(target, []) }
        guard CVPixelBufferGetWidth(source) == CVPixelBufferGetWidth(target),
              CVPixelBufferGetHeight(source) == CVPixelBufferGetHeight(target),
              CVPixelBufferGetPlaneCount(source) == 2, CVPixelBufferGetPlaneCount(target) == 2 else {
            throw CaptureError("ScreenCaptureKit returned an unexpected frame format.")
        }
        for plane in 0..<2 {
            guard let from = CVPixelBufferGetBaseAddressOfPlane(source, plane),
                  let to = CVPixelBufferGetBaseAddressOfPlane(target, plane) else {
                throw CaptureError("Cannot access capture frame pixels.")
            }
            let fromStride = CVPixelBufferGetBytesPerRowOfPlane(source, plane)
            let toStride = CVPixelBufferGetBytesPerRowOfPlane(target, plane)
            let rows = CVPixelBufferGetHeightOfPlane(source, plane)
            if fromStride == toStride {
                memcpy(to, from, rows * toStride)
            } else {
                for row in 0..<rows {
                    memcpy(to + row * toStride, from + row * fromStride, min(fromStride, toStride))
                }
            }
        }
        CVBufferPropagateAttachments(source, target)
        return target
    }

    private var writeError: Error { writer.error ?? CaptureError("Cannot write a video frame.") }

    private func fail(_ error: Error) {
        failure = error
        timer?.cancel()
        states.yield(.failed(error))
    }

    private func startTimer() {
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: .nanoseconds(1_000_000_000 / Int(fps)), leeway: .milliseconds(1))
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            do {
                // Allow a few frames for ScreenCaptureKit delivery jitter.
                try self.fill(until: hostTime() - CMTime(value: 3, timescale: self.fps))
            } catch {
                self.fail(error)
            }
        }
        self.timer = timer
        timer.resume()
    }

    private func fill(until end: CMTime) throws {
        guard let epoch else { return }
        let end = duration.map { min(end, epoch + $0) } ?? end
        while epoch + CMTime(value: nextFrame, timescale: fps) < end {
            let slot = epoch + CMTime(value: nextFrame, timescale: fps)
            // Snap to the nearest output slot so a tiny PTS drift does not add a full frame of lag.
            let cutoff = slot + CMTime(value: 1, timescale: fps * 2)
            while let frame = pending.first, frame.0 <= cutoff {
                image = pending.removeFirst().1
            }
            if try !appendFrame() { break }
        }
    }

    private func appendFrame() throws -> Bool {
        guard writer.status == .writing else { throw writeError }
        guard input.isReadyForMoreMediaData else { return false }
        guard let image else { throw writeError }
        let pts = CMTime(value: nextFrame, timescale: fps)
        guard adaptor.append(image, withPresentationTime: pts) else { throw writeError }
        nextFrame += 1
        return true
    }

    func abort() async {
        await withCheckedContinuation { continuation in
            queue.async {
                self.ending = true
                self.timer?.cancel()
                self.writer.cancelWriting()
                continuation.resume()
            }
        }
    }

    func finish(at end: CMTime) async throws -> Double {
        try await withCheckedThrowingContinuation { continuation in
            queue.async {
                self.ending = true
                self.timer?.cancel()
                guard let epoch = self.epoch else {
                    self.writer.cancelWriting()
                    continuation.resume(throwing: self.failure ?? CaptureError("No screen frames were recorded."))
                    return
                }
                self.finishFrames(at: end, epoch: epoch, retries: 100, continuation: continuation)
            }
        }
    }

    private func finishFrames(at end: CMTime, epoch: CMTime, retries: Int, continuation: CheckedContinuation<Double, Error>) {
        do {
            if let failure { throw failure }
            try fill(until: end)
            let duration = CMTime(value: nextFrame, timescale: fps)
            let requestedEnd = self.duration.map { min(end, epoch + $0) } ?? end
            if epoch + duration < requestedEnd {
                guard retries > 0 else { throw writeError }
                queue.asyncAfter(deadline: .now() + .milliseconds(10)) {
                    self.finishFrames(at: end, epoch: epoch, retries: retries - 1, continuation: continuation)
                }
                return
            }
            writer.endSession(atSourceTime: duration)
            input.markAsFinished()
            writer.finishWriting {
                if self.writer.status == .completed {
                    continuation.resume(returning: duration.seconds)
                } else {
                    continuation.resume(throwing: self.writeError)
                }
            }
        } catch {
            writer.cancelWriting()
            continuation.resume(throwing: error)
        }
    }
}
