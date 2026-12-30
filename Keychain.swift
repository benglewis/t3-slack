import Foundation
import Security

let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "com.benglewis.t3-slack",
    kSecAttrAccount as String: "slack-user",
]
func check(_ status: OSStatus) {
    guard status == errSecSuccess else {
        FileHandle.standardError.write(Data("Keychain error \(status)\n".utf8))
        exit(1)
    }
}
switch CommandLine.arguments.last {
case "read":
    var request = query
    request[kSecReturnData as String] = true
    var value: CFTypeRef?
    check(SecItemCopyMatching(request as CFDictionary, &value))
    guard let data = value as? Data else { exit(1) }
    FileHandle.standardOutput.write(data)
case "store":
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard data.starts(with: Data("xoxp-".utf8)) else { exit(1) }
    let attributes = [kSecValueData as String: data]
    let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
    if status == errSecItemNotFound {
        check(SecItemAdd(query.merging(attributes) { _, new in new } as CFDictionary, nil))
    } else { check(status) }
case "forget":
    let status = SecItemDelete(query as CFDictionary)
    if status != errSecItemNotFound { check(status) }
default: exit(2)
}
