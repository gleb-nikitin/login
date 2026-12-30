// Where the app keeps what it must not lose: the refresh token, the device's token, a sign-out still to send.
import Foundation
#if canImport(Security)
import Security
#endif

public protocol SecureStore: Sendable {
    func read(_ name: String) -> String?
    /// The same, but nil only when nothing is kept under the name: throws when the store can't tell.
    func find(_ name: String) throws -> String?
    /// nil removes it.
    func write(_ name: String, _ value: String?)
}

extension SecureStore {
    /// For a store that never fails to read.
    public func find(_ name: String) throws -> String? { read(name) }
}

/// The store or the disk did not answer, or did not keep what was written.
struct Unsure: Error {}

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
/// Where the store or the disk fails, nothing is decided and nobody is signed out: the next start looks again.
func startOverIfReinstalled(_ store: SecureStore, note: String, file: URL) {
    do {
        let noted = try store.find(note) != nil
        if try there(file) {
            if !noted { store.write(note, "1") }
            return
        }
        // The file first: where it can't be written, nothing is touched.
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        guard FileManager.default.createFile(atPath: file.path, contents: Data()) else { return }
        guard noted else { return store.write(note, "1") }
        do { try leave(store) }
        catch {
            // Without the file again, the next start tries once more.
            try? FileManager.default.removeItem(at: file)
        }
    } catch {}
}

/// False only when the file is not there: `fileExists` says the same of one it may not look at.
private func there(_ file: URL) throws -> Bool {
    do { _ = try FileManager.default.attributesOfItem(atPath: file.path) }
    catch CocoaError.fileReadNoSuchFile, CocoaError.fileNoSuchFile { return false }
    return true
}

/// The old sign-in goes from the device, and is ended at the login too: `LoginSession` sends this when it is in reach.
private func leave(_ store: SecureStore) throws {
    if let token = try store.find("refresh") {
        let pending = "\(Int(Date().timeIntervalSince1970 * 1000)) \(token)"
        store.write("pending", pending)
        guard try store.find("pending") == pending else { throw Unsure() }
    }
    for name in ["refresh", "person", "left", "waiting"] {
        store.write(name, nil)
        guard try store.find(name) == nil else { throw Unsure() }
    }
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
    public func read(_ name: String) -> String? { (try? find(name)) ?? nil }
    public func find(_ name: String) throws -> String? {
        var query = item(name)
        query[kSecReturnData as String] = true
        var found: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &found)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = found as? Data else { throw Unsure() }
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
