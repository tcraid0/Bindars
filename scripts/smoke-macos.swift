// Exercise Finder-style document open and guarded quit without UI scripting.
// A new home for each launch keeps the fixture out of the user's recent files.
import AppKit

struct SmokeError: Error, CustomStringConvertible {
    let description: String
    init(_ message: String) { description = message }
}

struct Settings: Decodable {
    struct History: Decodable {
        struct File: Decodable { let path: String }
        let files: [File]
    }
    let recent: History?
    enum CodingKeys: String, CodingKey { case recent = "recent-files" }
}

@MainActor
func checkOpen(_ app: URL, identifier: String, arch: String, name: String, contents: String) async throws {
    let manager = FileManager.default
    // Foundation can abbreviate /private/var to the /var symlink. Bindars
    // rejects symlinks in any ancestor of its settings directory.
    guard let resolved = realpath(manager.temporaryDirectory.path, nil) else {
        throw SmokeError("Cannot resolve the temporary directory")
    }
    defer { free(resolved) }
    let home = URL(fileURLWithPath: String(cString: resolved), isDirectory: true)
        .appendingPathComponent("bindars-smoke-" + UUID().uuidString, isDirectory: true)
    try manager.createDirectory(at: home, withIntermediateDirectories: false)
    defer { try? manager.removeItem(at: home) }
    let document = home.appendingPathComponent(name)
    try contents.write(to: document, atomically: true, encoding: .utf8)
    let settings = home.appendingPathComponent("Library/Application Support/\(identifier)/settings.json")

    let options = NSWorkspace.OpenConfiguration()
    options.createsNewApplicationInstance = true
    options.activates = false
    options.hides = true
    options.environment = ["HOME": home.path, "CFFIXED_USER_HOME": home.path]
    let process = try await NSWorkspace.shared.open([document], withApplicationAt: app, configuration: options)
    guard process.bundleURL?.resolvingSymlinksInPath() == app else {
        throw SmokeError("Launch Services opened the wrong app")
    }
    defer { if !process.isTerminated { process.forceTerminate() } }

    // A recent entry requires the packaged WebView to start, read the document
    // through Tauri, and persist the result through the native settings store.
    let deadline = Date().addingTimeInterval(45)
    while true {
        guard !process.isTerminated else { throw SmokeError("App exited while opening \(name)") }
        if manager.fileExists(atPath: settings.path) {
            let saved = try JSONDecoder().decode(Settings.self, from: Data(contentsOf: settings))
            if saved.recent?.files.first?.path == document.path { break }
        }
        guard Date() < deadline else {
            let reason = manager.fileExists(atPath: settings.path) ? "missing Recent entry" : "missing settings.json"
            throw SmokeError("Timed out opening \(name) (\(reason))")
        }
        try await Task.sleep(for: .milliseconds(200))
    }

    let expected = arch == "x86_64" ? NSBundleExecutableArchitectureX86_64 : NSBundleExecutableArchitectureARM64
    guard process.executableArchitecture == expected else {
        throw SmokeError("Expected \(arch), got CPU type \(process.executableArchitecture)")
    }
    process.terminate()
    let quitDeadline = Date().addingTimeInterval(15)
    while !process.isTerminated {
        guard Date() < quitDeadline else { throw SmokeError("Timed out quitting after \(name)") }
        try await Task.sleep(for: .milliseconds(200))
    }
    guard try String(contentsOf: document, encoding: .utf8) == contents else {
        throw SmokeError("Opening \(name) changed the source file")
    }
    print("Opened \(name) on \(arch), quit and verified the original contents.")
}

do {
    guard CommandLine.arguments.count == 3, ["arm64", "x86_64"].contains(CommandLine.arguments[2]) else {
        throw SmokeError("Usage: xcrun swift scripts/smoke-macos.swift path/to/Bindars.app arm64|x86_64")
    }
    let arch = CommandLine.arguments[2]
    let app = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true).resolvingSymlinksInPath()
    guard let identifier = Bundle(url: app)?.bundleIdentifier else { throw SmokeError("Invalid app bundle") }
    try await checkOpen(app, identifier: identifier, arch: arch, name: "Read me.md", contents: "# Welcome\n\nA **Markdown** document.\n")
    try await checkOpen(app, identifier: identifier, arch: arch, name: "Scene.fountain", contents: "INT. STUDIO - DAY\n\nSAM\nWelcome.\n")
} catch {
    print("macOS smoke test failed: \(error)")
    exit(1)
}
