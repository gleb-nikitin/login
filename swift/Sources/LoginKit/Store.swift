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

/// iPhone keeps an app's key store items when the app is deleted, and throws its files away. So each install has an ID
/// in a file, and the sign-in is kept with the ID it was made under: with another ID it is an earlier install's and is
/// not read. Nothing is deleted for this, so no failure can cost a later sign-in. Where the file can't be read or
/// written, nothing is decided: what is kept is read as it stands.
struct InstallStore: SecureStore {
    private static let signIn: Set = ["refresh", "person", "left", "waiting"]
    private static let mark = "install "
    private let base: any SecureStore
    private let id: String?

    /// `file` nil: this platform, or this part of the app, can't tell an install.
    init(_ base: any SecureStore, file: URL?) {
        self.base = base
        id = file.flatMap(installID)
        guard id != nil else { return }
        // Without an ID is what 1.5.2 kept: an update, so it is this install's from now on.
        for name in Self.signIn {
            if let kept = base.read(name), !kept.hasPrefix(Self.mark) { write(name, kept) }
        }
    }

    func read(_ name: String) -> String? {
        guard let kept = base.read(name), Self.signIn.contains(name), kept.hasPrefix(Self.mark),
              let end = kept.firstIndex(of: "\n") else { return base.read(name) }
        guard id == nil || kept[..<end].dropFirst(Self.mark.count) == id! else { return nil }
        return String(kept[kept.index(after: end)...])
    }

    func write(_ name: String, _ value: String?) {
        guard let id, Self.signIn.contains(name) else { return base.write(name, value) }
        base.write(name, value.map { Self.mark + id + "\n" + $0 })
    }
}

/// This install's ID, made at its first start. nil: it can't be told now.
private func installID(_ file: URL) -> String? {
    func kept() throws -> String? {
        let text = try String(contentsOf: file, encoding: .utf8)
        return text.isEmpty ? nil : text
    }
    do { return try kept() }
    catch CocoaError.fileReadNoSuchFile, CocoaError.fileNoSuchFile {}
    catch { return nil }
    // Written aside and moved in, which fails where another start got there first: both then read the same.
    let aside = file.appendingPathExtension(UUID().uuidString)
    try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    try? Data(UUID().uuidString.utf8).write(to: aside)
    try? FileManager.default.moveItem(at: aside, to: file)
    try? FileManager.default.removeItem(at: aside)
    return (try? kept()) ?? nil
}

#if canImport(Security)
/// The system's key store, this device only: nothing here travels in a backup to another device.
public struct KeychainStore: SecureStore {
    private let kept: InstallStore
    public init(service: String = Bundle.main.bundleIdentifier ?? "login") {
        let name = service + ".login"
        var file: URL?
        #if os(iOS)
        // Only the app itself: an extension has files of its own and may share the app's items.
        if Bundle.main.bundleURL.pathExtension != "appex" {
            file = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?.appendingPathComponent(name + ".installed")
        }
        #endif
        kept = InstallStore(Keychain(service: name), file: file)
    }
    public func read(_ name: String) -> String? { kept.read(name) }
    public func write(_ name: String, _ value: String?) { kept.write(name, value) }
}

private struct Keychain: SecureStore {
    let service: String

    private func item(_ name: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: name,
         kSecUseDataProtectionKeychain as String: true]
    }
    func read(_ name: String) -> String? {
        var query = item(name)
        query[kSecReturnData as String] = true
        var found: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }
    /// Changed in place where there is one: a write that fails leaves what was there.
    func write(_ name: String, _ value: String?) {
        guard let value else { SecItemDelete(item(name) as CFDictionary); return }
        var new: [String: Any] = [kSecValueData as String: Data(value.utf8), kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        guard SecItemUpdate(item(name) as CFDictionary, new as CFDictionary) == errSecItemNotFound else { return }
        new.merge(item(name)) { kept, _ in kept }
        SecItemAdd(new as CFDictionary, nil)
    }
}
#endif
