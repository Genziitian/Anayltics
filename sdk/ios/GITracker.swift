// GI Tracker for iOS: screen views, events, identify and revenue, linked to your website's visitors and payments.
// One file, no dependencies. Add it to your app target, then:
//
//   GITracker.shared.start(siteId: "YOUR_SITE_ID", domain: "genziitian.in", host: "https://analytics.genziitian.in")
//   GITracker.shared.screen("Course details", props: ["course": "jee-2027"])
//   GITracker.shared.event("signup")
//   GITracker.shared.identify(userId: "u_123", email: "a@b.in")   // links app and web visits of the same person
//   GITracker.shared.revenue(49900, currency: "INR", orderId: "order_abc")  // smallest unit; unverified
//
// SwiftUI: `.onAppear { GITracker.shared.screen("Home") }` on each screen (or `.giScreen("Home")`).
// With RevenueCat: Purchases.shared.attribution.setAttributes(["gi_visitor_id": GITracker.shared.visitorId])
//
// Privacy: the visitor id is a random install id (no IDFA, no device ids), so no App Tracking Transparency prompt
// is needed. Events wait in a small offline queue. GITracker.shared.optOut(true) stops everything.

import Foundation
#if canImport(UIKit)
import UIKit
#endif
#if canImport(SwiftUI)
import SwiftUI
#endif

public final class GITracker: @unchecked Sendable {
    public static let shared = GITracker()

    private let version = "1.0.0"
    private let sessionTimeout: TimeInterval = 30 * 60
    private let maxQueue = 500
    private let defaults = UserDefaults(suiteName: "gitracker") ?? .standard
    private let lock = NSLock()
    private let session: URLSession = {
        let c = URLSessionConfiguration.default
        c.timeoutIntervalForRequest = 10
        return URLSession(configuration: c)
    }()

    private var siteId = ""
    private var domain = ""
    private var endpoint: URL?
    private var userAgent = "GITracker-iOS/1.0.0"
    private var screenWidth = 0
    private var debug = false

    private var queue: [[String: Any]] = []
    private var sending = false
    private var sessionId = ""
    private var lastActiveAt: TimeInterval = 0
    private var foregroundSince = Date()
    private var currentScreen = "/"
    private var pendingCampaign: String?
    private var pendingReferrer: String?
    private var timer: Timer?

    private init() {}

    /// The install's visitor id. Pass it to your server or payment provider as gi_visitor_id.
    public var visitorId: String {
        if let v = defaults.string(forKey: "vid") { return v }
        let v = UUID().uuidString.lowercased()
        defaults.set(v, forKey: "vid")
        return v
    }

    /// Start tracking. Call once, early (App init or application(_:didFinishLaunchingWithOptions:)).
    public func start(siteId: String, domain: String, host: String, debug: Bool = false) {
        self.siteId = siteId
        self.domain = domain.replacingOccurrences(of: "https://", with: "").replacingOccurrences(of: "http://", with: "")
            .replacingOccurrences(of: "www.", with: "").trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        self.endpoint = URL(string: host.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/api/event")
        self.debug = debug
        sessionId = defaults.string(forKey: "sid") ?? UUID().uuidString.lowercased()
        lastActiveAt = defaults.double(forKey: "last")

        let bundle = Bundle.main
        let appId = bundle.bundleIdentifier ?? "app"
        let appVersion = bundle.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
        let os = ProcessInfo.processInfo.operatingSystemVersion
        var osName = "iOS"
        var form = "Mobile"
        #if canImport(UIKit) && !os(watchOS)
        let idiom = UIDevice.current.userInterfaceIdiom
        if idiom == .pad { osName = "iPadOS"; form = "Tablet" }
        screenWidth = Int(UIScreen.main.bounds.width)
        #endif
        userAgent = "GITracker-iOS/\(version) (\(osName) \(os.majorVersion).\(os.minorVersion); \(form); \(appId)/\(appVersion))"

        if let saved = defaults.array(forKey: "queue") as? [[String: Any]] {
            let cutoff = Date().timeIntervalSince1970 * 1000 - 24 * 3_600_000
            queue = saved.filter { ($0["ts"] as? Double ?? 0) > cutoff }
        }
        #if canImport(UIKit) && !os(watchOS)
        let nc = NotificationCenter.default
        nc.addObserver(self, selector: #selector(didEnterBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        nc.addObserver(self, selector: #selector(willEnterForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
        #endif
        DispatchQueue.main.async { [weak self] in
            self?.timer = Timer.scheduledTimer(withTimeInterval: 30, repeats: true) { [weak self] _ in self?.flush() }
        }
        flush()
    }

    /// Stop (or resume) all tracking for this install. Remembered across launches.
    public func optOut(_ out: Bool) {
        defaults.set(out, forKey: "optout")
        if out { lock.lock(); queue.removeAll(); lock.unlock(); saveQueue() }
    }

    public var isOptedOut: Bool { defaults.bool(forKey: "optout") }

    /// A universal link or URL that opened the app: its utm_ parameters credit the session to that campaign.
    public func handleOpenURL(_ url: URL) {
        guard let q = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedQuery, q.contains("utm_") else { return }
        pendingCampaign = q
    }

    /// A screen view, like a pageview on the website.
    public func screen(_ name: String, props: [String: Any]? = nil) {
        currentScreen = "/" + name.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
        track("pageview", name: nil, props: props)
    }

    /// A custom event or goal, e.g. "signup".
    public func event(_ name: String, props: [String: Any]? = nil) {
        track("goal", name: String(name.prefix(120)), props: props)
    }

    /// Who this user is. Links their app and web visits, and their payments, to one profile.
    public func identify(userId: String?, email: String? = nil, name: String? = nil, phone: String? = nil) {
        var p: [String: Any] = [:]
        if let userId { p["user_id"] = userId }
        if let email { p["email"] = email }
        if let name { p["name"] = name }
        if let phone { p["phone"] = phone }
        var e = base("identify")
        e["p"] = p
        enqueue(e)
    }

    /// A purchase in the smallest unit (paise, cents). Shown as unverified: webhooks (RevenueCat, Razorpay…) are
    /// the reliable record.
    public func revenue(_ amountMinor: Int, currency: String, orderId: String? = nil) {
        var e = base("revenue")
        e["n"] = currency.uppercased()
        var p: [String: Any] = ["amount": amountMinor]
        if let orderId { p["id"] = orderId }
        e["p"] = p
        enqueue(e)
    }

    /// Notes for a Razorpay order your server creates, so its webhook links the payment to this install.
    public func razorpayNotes() -> [String: String] {
        ["gi_visitor_id": visitorId, "gi_session_id": currentSession()]
    }

    // MARK: - internals

    private func track(_ type: String, name: String?, props: [String: Any]?) {
        var e = base(type)
        if let name { e["n"] = name }
        if let props, !props.isEmpty {
            var p: [String: Any] = [:]
            for (k, v) in props.prefix(30) {
                p[String(k.prefix(60))] = (v is NSNumber || v is Bool) ? v : String(String(describing: v).prefix(500))
            }
            e["p"] = p
        }
        enqueue(e)
    }

    private func currentSession() -> String {
        lock.lock(); defer { lock.unlock() }
        let now = Date().timeIntervalSince1970
        if lastActiveAt > 0 && now - lastActiveAt > sessionTimeout { sessionId = UUID().uuidString.lowercased() }
        lastActiveAt = now
        defaults.set(sessionId, forKey: "sid")
        defaults.set(now, forKey: "last")
        return sessionId
    }

    private func base(_ type: String) -> [String: Any] {
        var url = "app://\(domain)\(currentScreen)"
        var e: [String: Any] = ["w": siteId, "t": type, "vid": visitorId, "sid": currentSession(), "sw": screenWidth,
                                "ts": Date().timeIntervalSince1970 * 1000]
        if let c = pendingCampaign { url += (url.contains("?") ? "&" : "?") + c; pendingCampaign = nil }
        if let r = pendingReferrer { e["r"] = r; pendingReferrer = nil }
        e["u"] = url
        return e
    }

    private func enqueue(_ e: [String: Any]) {
        guard !siteId.isEmpty, !isOptedOut else { return }
        lock.lock()
        queue.append(e)
        if queue.count > maxQueue { queue.removeFirst(queue.count - maxQueue) }
        lock.unlock()
        saveQueue()
        flush()
    }

    private func saveQueue() {
        lock.lock(); let q = queue; lock.unlock()
        defaults.set(q, forKey: "queue")
    }

    private func flush() {
        lock.lock()
        guard !sending, let first = queue.first, let endpoint else { lock.unlock(); return }
        sending = true
        lock.unlock()

        var body = first
        body.removeValue(forKey: "ts")
        var req = URLRequest(url: endpoint)
        req.httpMethod = "POST"
        req.setValue("text/plain", forHTTPHeaderField: "Content-Type")
        req.setValue(userAgent, forHTTPHeaderField: "User-Agent")
        req.httpBody = try? JSONSerialization.data(withJSONObject: body)
        session.dataTask(with: req) { [weak self] _, response, error in
            guard let self else { return }
            let code = (response as? HTTPURLResponse)?.statusCode ?? -1
            if self.debug { print("GITracker \(body["t"] ?? "") \(body["u"] ?? "") → \(code) \(error?.localizedDescription ?? "")") }
            self.lock.lock()
            self.sending = false
            // Sent, or refused for good (bad data): drop it. Offline or 5xx: keep it for the next try.
            let done = (200..<500).contains(code)
            if done, !self.queue.isEmpty { self.queue.removeFirst() }
            self.lock.unlock()
            if done { self.saveQueue(); self.flush() }
        }.resume()
    }

    @objc private func didEnterBackground() {
        let ms = Int(Date().timeIntervalSince(foregroundSince) * 1000)
        if ms > 1000 {
            var e = base("ping")
            e["d"] = min(ms, 30 * 60_000)
            enqueue(e)
        }
    }

    @objc private func willEnterForeground() {
        foregroundSince = Date()
        flush()
    }
}

#if canImport(SwiftUI)
@available(iOS 13.0, macOS 10.15, *)
public extension View {
    /// Records a screen view when this view appears.
    func giScreen(_ name: String, props: [String: Any]? = nil) -> some View {
        onAppear { GITracker.shared.screen(name, props: props) }
    }
}
#endif
