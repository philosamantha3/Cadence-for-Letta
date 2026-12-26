import Foundation
import AVFoundation

// The Node host sends one job at a time. This process never opens an output
// device. Web Audio handles playback, interruption and the echo reference.
struct Request: Decodable {
    let id, voice, locale, text: String
    let warm: Bool
}

func reply(_ message: [String: String]) {
    guard var data = try? JSONSerialization.data(withJSONObject: message) else { return }
    data.append(10)
    FileHandle.standardOutput.write(data)
}

let voices = AVSpeechSynthesisVoice.speechVoices()
let synth = AVSpeechSynthesizer()
let target = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24000,
                           channels: 1, interleaved: true)!

func lookup(_ job: Request) -> AVSpeechSynthesisVoice? {
    voices.first { candidate in
        let suffix = candidate.quality == .premium ? " (Premium)" :
            candidate.quality == .enhanced ? " (Enhanced)" : ""
        return candidate.name + suffix == job.voice && candidate.language == job.locale
    }
}

final class Render {
    let job: Request
    var converter: AVAudioConverter?
    var pcm = Data()
    var sent = false, failed = false, ended = false
    init(_ request: Request) { job = request }

    func flush() {
        guard !pcm.isEmpty else { return }
        reply(["id": job.id, "pcm": pcm.base64EncodedString()])
        pcm.removeAll(keepingCapacity: true)
        sent = true
    }

    func receive(_ raw: AVAudioBuffer) {
        guard !ended else { return }
        guard let buffer = raw as? AVAudioPCMBuffer, buffer.frameLength > 0 else {
            ended = true
            if !failed { flush() }
            reply(["id": job.id, "status": !failed && (sent || job.warm) ? "done" : "error"])
            return
        }
        if job.warm || failed { return }
        if converter == nil {
            converter = AVAudioConverter(from: buffer.format, to: target)
            converter?.primeMethod = .none
        }
        let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * 24000 / buffer.format.sampleRate)) + 256
        guard let converter, let out = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else {
            failed = true
            return
        }
        var supplied = false
        let status = converter.convert(to: out, error: nil) { _, state in
            if supplied { state.pointee = .noDataNow; return nil }
            supplied = true
            state.pointee = .haveData
            return buffer
        }
        guard status != .error, let ptr = out.int16ChannelData else {
            failed = true
            return
        }
        pcm.append(UnsafeBufferPointer(start: ptr[0], count: Int(out.frameLength)))
        // Send a quarter second promptly. Then batch writes to the host.
        if pcm.count >= (sent ? 48000 : 12000) { flush() }
    }
}

DispatchQueue.global(qos: .userInitiated).async {
    while let line = readLine() {
        guard let job = try? JSONDecoder().decode(Request.self, from: Data(line.utf8)) else { continue }
        DispatchQueue.main.async {
            guard let voice = lookup(job) else {
                reply(["id": job.id, "status": "error"])
                return
            }
            let utterance = AVSpeechUtterance(string: job.text)
            utterance.voice = voice
            let render = Render(job)
            synth.write(utterance) { render.receive($0) }
        }
    }
    exit(0)
}
RunLoop.main.run()
