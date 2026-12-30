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

#if canImport(Security)
/// The system's key store, this device only: nothing here travels in a backup to another device.
public struct KeychainStore: SecureStore {
    private let service: String
    public init(service: String = Bundle.main.bundleIdentifier ?? "login") { self.service = service + ".login" }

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
