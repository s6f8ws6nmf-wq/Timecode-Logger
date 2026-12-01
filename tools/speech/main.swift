// tcl-speech – free speech-to-text for Timecode Logger using Apple's speech recognition
// (the engine behind macOS dictation). No account, no API key.
//
// stdin  (one JSON per line): {"id":"1","wav":"/path/chunk.wav"}
// stdout (one JSON per line): {"event":"ready",...} once, then {"id":"1","ok":true,"segments":[{"start":0.1,"end":2.3,"text":"…"}]}
// "tcl-speech --locales" lists the supported languages and exits.
import Foundation
import Speech
import Vision
import ImageIO
import CoreGraphics

setvbuf(stdout, nil, _IOLBF, 0)
func emit(_ obj: [String: Any]) {
    if let d = try? JSONSerialization.data(withJSONObject: obj), let s = String(data: d, encoding: .utf8) { print(s); fflush(stdout) }
}

let args = CommandLine.arguments

// "tcl-speech --ocr": Apple Vision text recognition for the camera TC sync (offline, macOS 10.15+).
// stdin {"id":"1","png":"<base64>"} → stdout {"id":"1","ok":true,"text":"…","mirrored":false}
// When nothing that looks like a timecode is found, the mirrored image is tried too.
if args.contains("--ocr") {
    func recognize(_ img: CGImage) -> String {
        let req = VNRecognizeTextRequest()
        req.recognitionLevel = .accurate
        req.usesLanguageCorrection = false
        let h = VNImageRequestHandler(cgImage: img, options: [:])
        try? h.perform([req])
        let obs = (req.results as? [VNRecognizedTextObservation]) ?? []
        return obs.compactMap { $0.topCandidates(1).first?.string }.joined(separator: " ")
    }
    func mirrored(_ img: CGImage) -> CGImage? {
        guard let ctx = CGContext(data: nil, width: img.width, height: img.height, bitsPerComponent: 8, bytesPerRow: 0,
                                  space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
        ctx.translateBy(x: CGFloat(img.width), y: 0); ctx.scaleBy(x: -1, y: 1)
        ctx.draw(img, in: CGRect(x: 0, y: 0, width: img.width, height: img.height))
        return ctx.makeImage()
    }
    let tcRe = try! NSRegularExpression(pattern: "\\d{1,2}\\s*[:;.]\\s*\\d{2}\\s*[:;.]\\s*\\d{2}")
    func looksLikeTc(_ s: String) -> Bool { tcRe.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil }
    emit(["event": "ready", "mode": "ocr"])
    while let line = readLine() {
        guard let d = line.data(using: .utf8),
              let j = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
              let id = j["id"] as? String, let b64 = j["png"] as? String,
              let data = Data(base64Encoded: b64),
              let src = CGImageSourceCreateWithData(data as CFData, nil),
              let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { continue }
        var text = recognize(img), flip = false
        if !looksLikeTc(text), let m = mirrored(img) {
            let t2 = recognize(m)
            if looksLikeTc(t2) { text = t2; flip = true }
        }
        emit(["id": id, "ok": true, "text": text, "mirrored": flip])
    }
    exit(0)
}

if args.contains("--locales") {
    let ids = SFSpeechRecognizer.supportedLocales().map { $0.identifier }.sorted()
    print(ids.joined(separator: " "))
    exit(0)
}
let localeId = args.count > 1 && !args[1].hasPrefix("-") ? args[1] : "sk-SK"
guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: localeId)) else {
    emit(["event": "error", "error": "unsupported-locale", "locale": localeId]); exit(2)
}

func segments(_ t: SFTranscription) -> [[String: Any]] {
    // words → sentences: split on pauses longer than 0.8 s
    var out: [[String: Any]] = []
    var words: [String] = []
    var start = 0.0, end = 0.0
    for s in t.segments {
        if !words.isEmpty && s.timestamp - end > 0.8 {
            out.append(["start": start, "end": end, "text": words.joined(separator: " ")]); words = []
        }
        if words.isEmpty { start = s.timestamp }
        words.append(s.substring)
        end = s.timestamp + s.duration
    }
    if !words.isEmpty { out.append(["start": start, "end": end, "text": words.joined(separator: " ")]) }
    if out.count <= 1 && !t.formattedString.isEmpty {        // keep Apple's punctuation for a single sentence
        return [["start": start, "end": max(end, start), "text": t.formattedString]]
    }
    return out
}

func readLoop() {
    while let line = readLine() {
        guard let d = line.data(using: .utf8),
              let j = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
              let id = j["id"] as? String, let path = j["wav"] as? String else { continue }
        let sem = DispatchSemaphore(value: 0)
        var finished = false
        var task: SFSpeechRecognitionTask?
        let req = SFSpeechURLRecognitionRequest(url: URL(fileURLWithPath: path))
        req.shouldReportPartialResults = false
        req.taskHint = .dictation
        DispatchQueue.main.async {
            task = recognizer.recognitionTask(with: req) { result, error in
                if finished { return }
                if let r = result, r.isFinal {
                    finished = true
                    emit(["id": id, "ok": true, "segments": segments(r.bestTranscription)])
                    sem.signal()
                } else if let e = error as NSError? {
                    finished = true
                    // 1110 / 203 = nothing was said in this chunk
                    if e.code == 1110 || e.code == 203 { emit(["id": id, "ok": true, "segments": []]) }
                    else { emit(["id": id, "ok": false, "error": e.localizedDescription, "code": e.code, "domain": e.domain]) }
                    sem.signal()
                }
            }
        }
        if sem.wait(timeout: .now() + 60) == .timedOut {
            DispatchQueue.main.async { task?.cancel() }
            emit(["id": id, "ok": false, "error": "timeout"])
        }
    }
    exit(0)
}

SFSpeechRecognizer.requestAuthorization { status in
    switch status {
    case .authorized:
        emit(["event": "ready", "locale": localeId, "available": recognizer.isAvailable, "onDevice": recognizer.supportsOnDeviceRecognition])
        DispatchQueue.global().async { readLoop() }
    default:
        emit(["event": "denied", "status": status.rawValue]); exit(3)
    }
}
RunLoop.main.run()
