// Where the app keeps what it must not lose: the refresh token, the device's token, a sign-out still to send.
import Foundation
#if canImport(Security)
import Security
#endif

public protocol SecureStore: Sendable {
    func read(_ name: String) -> String?
    /// nil removes it.
    func write(_ name: String, _ value: String?)
}

/// For tests, and for a platform with no key store: everything is gone when the app closes.
public final class MemoryStore: SecureStore, @unchecked Sendable {
    private let lock = NSLock()
    private var values: [String: String] = [:]
    public init() {}
    public func read(_ name: String) -> String? { lock.withLock { values[name] } }
    public func write(_ name: String, _ value: String?) { lock.withLock { values[name] = value } }
}

/// iPhone keeps an app's key store items when the app is deleted, and throws its files away. So the app leaves a file,
/// and the store a note that it did: the note without the file is a new install, which starts signed out. An update
/// keeps the file. Neither is there before the first run of this code, so who updates to it stays signed in.
func startOverIfReinstalled(_ store: SecureStore, note: String, file: URL) {
    if FileManager.default.fileExists(atPath: file.path) {
        if store.read(note) == nil { store.write(note, "1") }
        return
    }
    if store.read(note) != nil {
        // The old sign-in is ended at the login too: `LoginSession` sends this when it is in reach.
        if let token = store.read("refresh") { store.write("pending", "\(Int(Date().timeIntervalSince1970 * 1000)) \(token)") }
        for name in ["refresh", "person", "left", "waiting"] { store.write(name, nil) }
    }
    try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    // Without the file, no note: it would sign out at the next start.
    store.write(note, FileManager.default.createFile(atPath: file.path, contents: Data()) ? "1" : nil)
}

#if canImport(Security)
/// The system's key store, this device only: nothing here travels in a backup to another device.
public struct KeychainStore: SecureStore {
    private let service: String
    public init(service: String = Bundle.main.bundleIdentifier ?? "login") {
        self.service = service + ".login"
        #if os(iOS)
        // Only the app itself: an extension has files of its own and may share the app's items.
        if Bundle.main.bundleURL.pathExtension != "appex",
           let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
            startOverIfReinstalled(self, note: "installed " + (Bundle.main.bundleIdentifier ?? ""), file: folder.appendingPathComponent(self.service + ".installed"))
        }
        #endif
    }

    private func item(_ name: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: name,
         kSecUseDataProtectionKeychain as String: true]
    }
    public func read(_ name: String) -> String? {
        var query = item(name)
        query[kSecReturnData as String] = true
        var found: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
    public func write(_ name: String, _ value: String?) {
        SecItemDelete(item(name) as CFDictionary)
        guard let value else { return }
        var add = item(name)
        add[kSecValueData as String] = Data(value.utf8)
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }
}
#endif
