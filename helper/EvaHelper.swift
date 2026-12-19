// EvaHelper (brief section 8, Milestone 7): the only part of Eva granted Accessibility and Screen
// Recording. A small background app started with `open`, so macOS attributes those permissions
// to it alone. It listens on a Unix socket (owner-only file, same-user peers only) and accepts
// one JSON request per line, each carrying the per-launch token. The command set is fixed here:
// it never runs scripts, shell commands or AppleScript, and it refuses blocked apps and secure
// text fields itself, in addition to Eva's own checks. Screenshots stay in memory and are only
// returned to Eva for the current request.
import AppKit
import ApplicationServices
import Foundation
import LocalAuthentication

// MARK: - Arguments and token

func arg(_ name: String) -> String? {
  let a = CommandLine.arguments
  guard let i = a.firstIndex(of: name), i + 1 < a.count else { return nil }
  return a[i + 1]
}

guard let socketPath = arg("--socket"), let tokenFile = arg("--token-file") else {
  FileHandle.standardError.write("usage: EvaHelper --socket PATH --token-file PATH\n".data(using: .utf8)!)
  exit(2)
}
guard let tokenData = FileManager.default.contents(atPath: tokenFile),
  let token = String(data: tokenData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines), token.count >= 32
else { exit(3) }
try? FileManager.default.removeItem(atPath: tokenFile)  // read once, then gone

// Defence in depth: Eva's config blocklist is checked first in Eva; these are never allowed here.
let hardBlockedApps: Set<String> = [
  "com.apple.systempreferences", "com.apple.Settings", "com.apple.keychainaccess", "com.apple.Terminal", "com.googlecode.iterm2",
  "com.apple.Passwords", "com.1password.1password", "com.agilebits.onepassword7", "com.bitwarden.desktop", "com.lastpass.LastPass",
  "com.dashlane.Dashlane", "org.keepassxc.keepassxc",
]
var extraBlockedNames = Set<String>()

// MARK: - JSON helpers

typealias JSON = [String: Any]
struct Fail: Error { let message: String }
func str(_ a: JSON, _ k: String, max: Int = 10_000) throws -> String {
  guard let v = a[k] as? String, v.count <= max else { throw Fail(message: "missing or invalid \(k)") }
  return v
}

// MARK: - Apps and windows

func runningApps() -> [NSRunningApplication] {
  NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
}
func isBlocked(_ app: NSRunningApplication) -> Bool {
  if let b = app.bundleIdentifier, hardBlockedApps.contains(b) { return true }
  return extraBlockedNames.contains((app.localizedName ?? "").lowercased())
}
func isBlockedName(_ name: String) -> Bool { extraBlockedNames.contains(name.lowercased()) }
func findApp(_ name: String) -> NSRunningApplication? {
  runningApps().first { ($0.localizedName ?? "").caseInsensitiveCompare(name) == .orderedSame }
}
func frontmost() throws -> NSRunningApplication {
  guard let app = NSWorkspace.shared.frontmostApplication else { throw Fail(message: "no frontmost app") }
  if isBlocked(app) { throw Fail(message: "\(app.localizedName ?? "this app") is blocked") }
  return app
}

func listWindows() -> [JSON] {
  let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [JSON] ?? []
  return info.compactMap { w in
    guard (w[kCGWindowLayer as String] as? Int) == 0 else { return nil }
    return ["app": w[kCGWindowOwnerName as String] as? String ?? "", "title": w[kCGWindowName as String] as? String ?? ""]
  }
}

func openApp(_ name: String, _ done: @escaping (Result<JSON, Fail>) -> Void) {
  if isBlockedName(name) { return done(.failure(Fail(message: "\(name) is blocked"))) }
  let paths = ["/Applications/\(name).app", "/System/Applications/\(name).app", "/System/Applications/Utilities/\(name).app", NSHomeDirectory() + "/Applications/\(name).app"]
  guard let path = paths.first(where: { FileManager.default.fileExists(atPath: $0) }) else { return done(.failure(Fail(message: "no app named \(name)"))) }
  let url = URL(fileURLWithPath: path)
  if let b = Bundle(url: url)?.bundleIdentifier, hardBlockedApps.contains(b) { return done(.failure(Fail(message: "\(name) is blocked"))) }
  let cfg = NSWorkspace.OpenConfiguration()
  cfg.activates = true
  NSWorkspace.shared.openApplication(at: url, configuration: cfg) { app, err in
    if let err = err { done(.failure(Fail(message: err.localizedDescription))) } else { done(.success(["opened": app?.localizedName ?? name])) }
  }
}

// MARK: - Accessibility

func attr(_ el: AXUIElement, _ name: String) -> AnyObject? {
  var v: AnyObject?
  return AXUIElementCopyAttributeValue(el, name as CFString, &v) == .success ? v : nil
}
func children(_ el: AXUIElement) -> [AXUIElement] { attr(el, kAXChildrenAttribute) as? [AXUIElement] ?? [] }
func role(_ el: AXUIElement) -> String { attr(el, kAXRoleAttribute) as? String ?? "" }
func isSecure(_ el: AXUIElement) -> Bool {
  role(el) == "AXSecureTextField" || (attr(el, kAXSubroleAttribute) as? String) == "AXSecureTextField"
}
func label(_ el: AXUIElement) -> String {
  for k in [kAXTitleAttribute, kAXDescriptionAttribute, "AXLabel", kAXHelpAttribute] {
    if let s = attr(el, k) as? String, !s.isEmpty { return s }
  }
  return ""
}

func focusedWindow(_ app: NSRunningApplication) throws -> AXUIElement {
  let ax = AXUIElementCreateApplication(app.processIdentifier)
  if let w = attr(ax, kAXFocusedWindowAttribute) { return (w as! AXUIElement) }
  if let w = (attr(ax, kAXWindowsAttribute) as? [AXUIElement])?.first { return w }
  throw Fail(message: "\(app.localizedName ?? "the app") has no window Eva can read")
}

let interesting: Set<String> = [
  "AXButton", "AXMenuButton", "AXPopUpButton", "AXCheckBox", "AXRadioButton", "AXTextField", "AXTextArea", "AXSecureTextField",
  "AXLink", "AXTab", "AXStaticText", "AXComboBox", "AXSearchField", "AXCell", "AXRow", "AXHeading", "AXSlider", "AXDisclosureTriangle",
]

/// Outline of the window: role, label, value (never for secure fields) and a path for later actions.
func outline(_ root: AXUIElement, maxNodes: Int = 400) -> [JSON] {
  var out: [JSON] = []
  func walk(_ el: AXUIElement, _ path: [Int], _ depth: Int) {
    if out.count >= maxNodes || depth > 30 { return }
    let r = role(el)
    if interesting.contains(r) {
      var item: JSON = ["path": path.map(String.init).joined(separator: "."), "role": r, "label": label(el)]
      if isSecure(el) {
        item["value"] = "(secure field)"
      } else if let v = attr(el, kAXValueAttribute) as? String, !v.isEmpty {
        item["value"] = String(v.prefix(300))
      }
      if (attr(el, kAXEnabledAttribute) as? Bool) == false { item["enabled"] = false }
      out.append(item)
    }
    for (i, c) in children(el).enumerated() { walk(c, path + [i], depth + 1) }
  }
  walk(root, [], 0)
  return out
}

func element(at path: String, in root: AXUIElement) throws -> AXUIElement {
  var el = root
  if path.isEmpty { return el }
  for p in path.split(separator: ".") {
    guard let i = Int(p) else { throw Fail(message: "bad element path") }
    let c = children(el)
    guard i >= 0, i < c.count else { throw Fail(message: "the window changed; read it again") }
    el = c[i]
  }
  return el
}

/// Resolves a path and checks it is still the element Eva showed the user (role and label).
func expected(_ a: JSON) throws -> AXUIElement {
  let app = try frontmost()
  let el = try element(at: try str(a, "path", max: 200), in: try focusedWindow(app))
  let wantRole = try str(a, "role", max: 60)
  let wantLabel = try str(a, "label", max: 300)
  guard role(el) == wantRole, label(el) == wantLabel else { throw Fail(message: "the element changed since Eva read the window; nothing was done") }
  return el
}

func pressMenu(_ titles: [String]) throws -> JSON {
  let app = try frontmost()
  let ax = AXUIElementCreateApplication(app.processIdentifier)
  guard let bar = attr(ax, kAXMenuBarAttribute) else { throw Fail(message: "no menu bar") }
  var el = bar as! AXUIElement
  for (n, t) in titles.enumerated() {
    // A menu bar item holds an AXMenu whose children are the items; look one level into menus.
    var next: AXUIElement?
    search: for c in children(el) {
      if label(c) == t { next = c; break search }
      if role(c) == "AXMenu" {
        for item in children(c) where label(item) == t { next = item; break search }
      }
    }
    guard let found = next else { throw Fail(message: "no menu item \"\(t)\"") }
    if n < titles.count - 1 { AXUIElementPerformAction(found, kAXPressAction as CFString) }
    el = found
  }
  guard AXUIElementPerformAction(el, kAXPressAction as CFString) == .success else { throw Fail(message: "the menu item did not respond") }
  return ["pressed": titles.joined(separator: " > ")]
}

func focusedElement() throws -> AXUIElement {
  let app = try frontmost()
  let ax = AXUIElementCreateApplication(app.processIdentifier)
  guard let f = attr(ax, kAXFocusedUIElementAttribute) else { throw Fail(message: "no focused field") }
  return (f as! AXUIElement)
}

// MARK: - Keyboard

extension Array {
  func chunked(_ n: Int) -> [[Element]] { stride(from: 0, to: count, by: n).map { Array(self[$0..<Swift.min($0 + n, count)]) } }
}

func typeText(_ text: String) throws -> JSON {
  let f = try focusedElement()
  if isSecure(f) { throw Fail(message: "Eva never types into password fields") }
  // Preferred: insert through accessibility at the cursor (replaces the selection, like typing),
  // then confirm the field's value changed. Falls back to keyboard events.
  let before = attr(f, kAXValueAttribute) as? String
  if AXUIElementSetAttributeValue(f, kAXSelectedTextAttribute as CFString, text as CFString) == .success {
    let now = attr(f, kAXValueAttribute) as? String
    if let now = now, now != before, now.contains(text) { return ["typed": text.count, "method": "accessibility"] }
  }
  let src = CGEventSource(stateID: .hidSystemState)
  // One character per event: apps drop multi-character unicode key events.
  for chunk in Array(text.utf16).chunked(1) {
    for down in [true, false] {
      let e = CGEvent(keyboardEventSource: src, virtualKey: 0, keyDown: down)!
      chunk.withUnsafeBufferPointer { e.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: $0.baseAddress) }
      e.post(tap: .cghidEventTap)
    }
    usleep(3000)
  }
  return ["typed": text.count, "method": "keyboard"]
}

let keyCodes: [String: CGKeyCode] = [
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16,
  "t": 17, "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46, "1": 18, "2": 19, "3": 20, "4": 21, "5": 23,
  "6": 22, "7": 26, "8": 28, "9": 25, "0": 29, "return": 36, "tab": 48, "space": 49, "delete": 51, "escape": 53, "left": 123,
  "right": 124, "down": 125, "up": 126, ",": 43, ".": 47, "/": 44,
]

func shortcut(_ a: JSON) throws -> JSON {
  _ = try frontmost()
  let key = try str(a, "key", max: 10).lowercased()
  guard let code = keyCodes[key] else { throw Fail(message: "unsupported key \(key)") }
  let mods = a["modifiers"] as? [String] ?? []
  var flags = CGEventFlags()
  for m in mods {
    switch m {
    case "cmd": flags.insert(.maskCommand)
    case "shift": flags.insert(.maskShift)
    case "option": flags.insert(.maskAlternate)
    case "control": flags.insert(.maskControl)
    default: throw Fail(message: "unsupported modifier \(m)")
    }
  }
  let src = CGEventSource(stateID: .hidSystemState)
  for down in [true, false] {
    let e = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: down)!
    e.flags = flags
    e.post(tap: .cghidEventTap)
  }
  return ["pressed": (mods + [key]).joined(separator: "+")]
}

// MARK: - Window capture (in memory only)

func captureFrontWindow() throws -> JSON {
  let app = try frontmost()
  guard CGPreflightScreenCaptureAccess() else { throw Fail(message: "Screen Recording permission is off for EvaHelper") }
  let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [JSON] ?? []
  guard let w = info.first(where: { ($0[kCGWindowOwnerPID as String] as? Int32) == app.processIdentifier && ($0[kCGWindowLayer as String] as? Int) == 0 }),
    let id = w[kCGWindowNumber as String] as? CGWindowID,
    let img = CGWindowListCreateImage(.null, .optionIncludingWindow, id, [.boundsIgnoreFraming, .nominalResolution])
  else { throw Fail(message: "could not capture the window") }
  guard let png = NSBitmapImageRep(cgImage: img).representation(using: .png, properties: [:]) else { throw Fail(message: "could not encode the capture") }
  return ["app": app.localizedName ?? "", "width": img.width, "height": img.height, "png": png.base64EncodedString()]
}

// MARK: - Commands (fixed set)

func handle(_ cmd: String, _ a: JSON, _ done: @escaping (Result<JSON, Fail>) -> Void) {
  do {
    switch cmd {
    case "status":
      done(.success(["accessibility": AXIsProcessTrusted(), "screenRecording": CGPreflightScreenCaptureAccess(), "postEvents": CGPreflightPostEventAccess()]))
    case "requestPermissions":
      let opts = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
      let ax = AXIsProcessTrustedWithOptions(opts)
      let sr = CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess()
      done(.success(["accessibility": ax, "screenRecording": sr]))
    case "setBlockedApps":
      extraBlockedNames = Set((a["names"] as? [String] ?? []).map { $0.lowercased() })
      done(.success(["blocked": extraBlockedNames.count]))
    case "listApps":
      done(.success(["apps": runningApps().map { ["name": $0.localizedName ?? "", "active": $0.isActive, "blocked": isBlocked($0)] as JSON }]))
    case "listWindows":
      done(.success(["windows": listWindows()]))
    case "frontmost":
      let front = NSWorkspace.shared.frontmostApplication
      done(.success(["app": front?.localizedName ?? "", "blocked": front.map(isBlocked) ?? false]))
    case "openApp":
      openApp(try str(a, "name", max: 100), done)
    case "focusApp":
      let name = try str(a, "name", max: 100)
      guard let target = findApp(name) else { throw Fail(message: "\(name) is not running") }
      if isBlocked(target) { throw Fail(message: "\(name) is blocked") }
      target.activate(options: [.activateIgnoringOtherApps])
      done(.success(["focused": name]))
    case "quitApp":
      let name = try str(a, "name", max: 100)
      guard let target = findApp(name) else { throw Fail(message: "\(name) is not running") }
      if isBlocked(target) { throw Fail(message: "\(name) is blocked") }
      done(.success(["quit": target.terminate()]))
    case "readWindow":
      let front = try frontmost()
      let w = try focusedWindow(front)
      done(.success(["app": front.localizedName ?? "", "window": attr(w, kAXTitleAttribute) as? String ?? "", "elements": outline(w)]))
    case "press":
      let el = try expected(a)
      if isSecure(el) { throw Fail(message: "Eva never acts on password fields") }
      guard AXUIElementPerformAction(el, kAXPressAction as CFString) == .success else { throw Fail(message: "the element did not respond to a press") }
      done(.success(["pressed": label(el)]))
    case "focusElement":
      let el = try expected(a)
      if isSecure(el) { throw Fail(message: "Eva never acts on password fields") }
      AXUIElementSetAttributeValue(el, kAXFocusedAttribute as CFString, kCFBooleanTrue)
      done(.success(["focused": label(el)]))
    case "menu":
      guard let titles = a["titles"] as? [String], (1...5).contains(titles.count) else { throw Fail(message: "titles must be 1 to 5 menu names") }
      done(.success(try pressMenu(titles)))
    case "typeText":
      done(.success(try typeText(try str(a, "text", max: 5000))))
    case "shortcut":
      done(.success(try shortcut(a)))
    case "focusedField":
      let f = try focusedElement()
      done(.success(["role": role(f), "label": label(f), "secure": isSecure(f)]))
    case "selectedText":
      let f = try focusedElement()
      if isSecure(f) { throw Fail(message: "Eva never reads password fields") }
      done(.success(["text": String((attr(f, kAXSelectedTextAttribute) as? String ?? "").prefix(20_000))]))
    case "captureWindow":
      done(.success(try captureFrontWindow()))
    case "authenticate":
      let reason = try str(a, "reason", max: 120)
      LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) { ok, err in
        done(ok ? .success(["authenticated": true]) : .failure(Fail(message: err?.localizedDescription ?? "not authenticated")))
      }
    case "shutdown":
      done(.success(["bye": true]))
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { exit(0) }
    default:
      throw Fail(message: "unknown command")
    }
  } catch let f as Fail {
    done(.failure(f))
  } catch {
    done(.failure(Fail(message: "\(error)")))
  }
}

// MARK: - Socket server

// The helper lives only as long as Eva is connected: when the last session ends (Eva quit or
// crashed), it exits instead of lingering with its permissions.
let sessionLock = NSLock()
var sessions = 0

func session(_ c: Int32) {
  sessionLock.lock()
  sessions += 1
  sessionLock.unlock()
  defer {
    sessionLock.lock()
    sessions -= 1
    let none = sessions == 0
    sessionLock.unlock()
    if none { DispatchQueue.main.async { exit(0) } }
  }
  let out = FileHandle(fileDescriptor: c, closeOnDealloc: false)
  let lock = NSLock()
  func reply(_ obj: JSON) {
    guard var data = try? JSONSerialization.data(withJSONObject: obj) else { return }
    data.append(0x0A)
    lock.lock()
    out.write(data)
    lock.unlock()
  }
  var pending = Data()
  var buf = [UInt8](repeating: 0, count: 65536)
  while true {
    let n = read(c, &buf, buf.count)
    if n <= 0 { break }
    pending.append(contentsOf: buf[0..<n])
    if pending.count > 1_000_000 { break }
    while let nl = pending.firstIndex(of: 0x0A) {
      let line = pending.subdata(in: pending.startIndex..<nl)
      pending.removeSubrange(pending.startIndex...nl)
      guard let req = (try? JSONSerialization.jsonObject(with: line)) as? JSON, let id = req["id"] as? Int else { continue }
      guard (req["token"] as? String) == token else {
        reply(["id": id, "ok": false, "error": "bad token"])
        continue
      }
      let cmd = req["cmd"] as? String ?? ""
      let a = req["args"] as? JSON ?? [:]
      DispatchQueue.main.async {
        handle(cmd, a) { r in
          switch r {
          case .success(let v): reply(["id": id, "ok": true, "result": v])
          case .failure(let f): reply(["id": id, "ok": false, "error": f.message])
          }
        }
      }
    }
  }
  close(c)
}

func serve() {
  unlink(socketPath)
  let fd = socket(AF_UNIX, SOCK_STREAM, 0)
  var addr = sockaddr_un()
  addr.sun_family = sa_family_t(AF_UNIX)
  let bytes = Array(socketPath.utf8)
  guard bytes.count < MemoryLayout.size(ofValue: addr.sun_path) else { exit(4) }
  withUnsafeMutableBytes(of: &addr.sun_path) { buf in for (i, b) in bytes.enumerated() { buf[i] = b } }
  let old = umask(0o077)
  let bound = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
  umask(old)
  guard bound == 0, listen(fd, 4) == 0 else { exit(5) }
  chmod(socketPath, 0o600)
  DispatchQueue.global().async {
    while true {
      let c = accept(fd, nil, nil)
      if c < 0 { continue }
      var uid: uid_t = 0
      var gid: gid_t = 0
      guard getpeereid(c, &uid, &gid) == 0, uid == getuid() else {  // same user only
        close(c)
        continue
      }
      DispatchQueue.global().async { session(c) }
    }
  }
}

let application = NSApplication.shared
application.setActivationPolicy(.prohibited)
serve()
application.run()
