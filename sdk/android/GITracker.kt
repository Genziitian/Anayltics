/*
 * GI Tracker for Android: screen views, events, identify and revenue, linked to your website's visitors and
 * payments. One file, no dependencies. Copy it into your app (any package), then:
 *
 *   class App : Application() {
 *     override fun onCreate() {
 *       super.onCreate()
 *       GITracker.init(this, siteId = "YOUR_SITE_ID", domain = "genziitian.in",
 *                      host = "https://analytics.genziitian.in")
 *     }
 *   }
 *
 *   GITracker.screen("Course details", mapOf("course" to "jee-2027"))
 *   GITracker.event("signup")
 *   GITracker.identify(userId = "u_123", email = "a@b.in")      // links app and web visits of the same person
 *   GITracker.revenue(49900, "INR", orderId = "order_abc")        // amount in paise; unverified, prefer webhooks
 *
 * With RevenueCat (Google Play billing), tag purchases with the visitor so they link to the install's source:
 *   Purchases.sharedInstance.setAttributes(mapOf("gi_visitor_id" to GITracker.visitorId))
 * With Razorpay's Android SDK, add GITracker.razorpayNotes() to the order's notes.
 *
 * Privacy: the visitor id is a random install id (no advertising id, no device ids). Events wait in a small
 * offline queue and are sent when the network is back. GITracker.optOut(true) stops everything.
 *
 * Needs <uses-permission android:name="android.permission.INTERNET" />.
 */
package com.gitracker.sdk

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.SharedPreferences
import android.content.res.Configuration
import android.net.Uri
import android.os.Build
import android.os.Bundle
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.TimeUnit

object GITracker {
    private const val VERSION = "1.0.0"
    private const val SESSION_TIMEOUT_MS = 30 * 60 * 1000L
    private const val MAX_QUEUE = 500

    private var siteId = ""
    private var domain = ""
    private var endpoint = ""
    private var debug = false
    private var autoScreens = true
    private var prefs: SharedPreferences? = null
    private var userAgent = "GITracker-Android/$VERSION"
    private var screenWidth = 0

    private val executor: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { r ->
        Thread(r, "gitracker").apply { isDaemon = true }
    }
    private val queue = ArrayDeque<JSONObject>()
    private var sending = false

    private var sessionId = ""
    private var lastActiveAt = 0L
    private var foregroundSince = 0L
    private var startedActivities = 0
    private var currentScreen = "/"
    private var pendingReferrer: String? = null
    private var pendingCampaign: String? = null

    /** The install's visitor id. Pass it to your server or payment provider as gi_visitor_id. */
    val visitorId: String
        get() = prefs?.getString("vid", null) ?: ""

    /** Start tracking. Call once, from Application.onCreate. */
    @JvmStatic
    @JvmOverloads
    fun init(context: Context, siteId: String, domain: String, host: String, autoScreens: Boolean = true, debug: Boolean = false) {
        val app = context.applicationContext as Application
        this.siteId = siteId
        this.domain = domain.removePrefix("https://").removePrefix("http://").removePrefix("www.").trimEnd('/')
        this.endpoint = host.trimEnd('/') + "/api/event"
        this.debug = debug
        this.autoScreens = autoScreens
        val p = app.getSharedPreferences("gitracker", Context.MODE_PRIVATE)
        prefs = p
        if (p.getString("vid", null) == null) p.edit().putString("vid", UUID.randomUUID().toString()).apply()
        sessionId = p.getString("sid", null) ?: UUID.randomUUID().toString()
        lastActiveAt = p.getLong("last", 0L)

        val pm = app.packageManager
        val version = try {
            pm.getPackageInfo(app.packageName, 0).versionName ?: "?"
        } catch (e: Exception) {
            "?"
        }
        val metrics = app.resources.displayMetrics
        screenWidth = (metrics.widthPixels / metrics.density).toInt()
        val tablet = (app.resources.configuration.screenLayout and Configuration.SCREENLAYOUT_SIZE_MASK) >= Configuration.SCREENLAYOUT_SIZE_LARGE
        userAgent = "GITracker-Android/$VERSION (Android ${Build.VERSION.RELEASE}; ${if (tablet) "Tablet" else "Mobile"}; ${app.packageName}/$version)"

        executor.execute { loadQueue() }
        app.registerActivityLifecycleCallbacks(lifecycle)
        // Retry anything left in the queue every 30 seconds while the app runs.
        executor.scheduleWithFixedDelay({ flush() }, 30, 30, TimeUnit.SECONDS)
    }

    /** Stop (or resume) all tracking for this install. Remembered across launches. */
    @JvmStatic
    fun optOut(out: Boolean) {
        prefs?.edit()?.putBoolean("optout", out)?.apply()
        if (out) executor.execute { synchronized(queue) { queue.clear() }; saveQueue() }
    }

    @JvmStatic
    fun isOptedOut(): Boolean = prefs?.getBoolean("optout", false) ?: true

    /**
     * The Play Store install referrer ("utm_source=google&utm_medium=cpc&utm_campaign=diwali"), from the Install
     * Referrer API. The first session is credited to that campaign.
     */
    @JvmStatic
    fun setInstallReferrer(referrer: String) {
        val p = prefs ?: return
        if (p.getBoolean("referrer_used", false)) return
        p.edit().putBoolean("referrer_used", true).apply()
        pendingCampaign = referrer.takeIf { it.isNotBlank() }
        pendingReferrer = "android-app://com.android.vending"
    }

    /** A screen view, like a pageview on the website. */
    @JvmStatic
    @JvmOverloads
    fun screen(name: String, props: Map<String, Any?>? = null) {
        currentScreen = "/" + name.trim().trimStart('/')
        track("pageview", null, props)
    }

    /** A custom event or goal, e.g. "signup" or "course_purchase_started". */
    @JvmStatic
    @JvmOverloads
    fun event(name: String, props: Map<String, Any?>? = null) = track("goal", name, props)

    /** Who this user is. Links their app and web visits, and their payments, to one profile. */
    @JvmStatic
    @JvmOverloads
    fun identify(userId: String?, email: String? = null, name: String? = null, phone: String? = null) {
        val p = JSONObject()
        userId?.let { p.put("user_id", it) }
        email?.let { p.put("email", it) }
        name?.let { p.put("name", it) }
        phone?.let { p.put("phone", it) }
        enqueue(base("identify").put("p", p))
    }

    /**
     * A purchase made in the app, in the smallest unit (paise, cents). It shows as unverified: payments that also
     * reach GI Tracker by webhook (Razorpay, RevenueCat…) are the reliable record.
     */
    @JvmStatic
    @JvmOverloads
    fun revenue(amountMinor: Long, currency: String, orderId: String? = null) {
        val p = JSONObject().put("amount", amountMinor)
        orderId?.let { p.put("id", it) }
        enqueue(base("revenue").put("n", currency.uppercase()).put("p", p))
    }

    /** Notes for a Razorpay order created by your server, so its webhook links the payment to this install. */
    @JvmStatic
    fun razorpayNotes(): Map<String, String> = mapOf("gi_visitor_id" to visitorId, "gi_session_id" to session())

    // ---------- internals

    private fun track(type: String, name: String?, props: Map<String, Any?>?) {
        val e = base(type)
        name?.let { e.put("n", it.take(120)) }
        if (!props.isNullOrEmpty()) {
            val p = JSONObject()
            for ((k, v) in props.entries.take(30)) if (v != null) p.put(k.take(60), if (v is Number || v is Boolean) v else v.toString().take(500))
            e.put("p", p)
        }
        enqueue(e)
    }

    /** The current session, starting a new one after 30 minutes away. */
    @Synchronized
    private fun session(): String {
        val now = System.currentTimeMillis()
        if (lastActiveAt > 0 && now - lastActiveAt > SESSION_TIMEOUT_MS) sessionId = UUID.randomUUID().toString()
        lastActiveAt = now
        prefs?.edit()?.putString("sid", sessionId)?.putLong("last", now)?.apply()
        return sessionId
    }

    private fun base(type: String): JSONObject {
        val sid = session()
        var url = "app://$domain$currentScreen"
        val e = JSONObject().put("w", siteId).put("t", type).put("vid", visitorId).put("sid", sid).put("sw", screenWidth).put("ts", System.currentTimeMillis())
        // The install's campaign goes with the first event, as if the app's first screen was a landing page.
        pendingCampaign?.let { url += (if (url.contains('?')) "&" else "?") + it; pendingCampaign = null }
        pendingReferrer?.let { e.put("r", it); pendingReferrer = null }
        return e.put("u", url)
    }

    private fun enqueue(e: JSONObject) {
        if (siteId.isEmpty() || isOptedOut()) return
        executor.execute {
            synchronized(queue) {
                queue.addLast(e)
                while (queue.size > MAX_QUEUE) queue.removeFirst()
            }
            saveQueue()
            flush()
        }
    }

    private fun flush() {
        if (sending) return
        sending = true
        try {
            while (true) {
                val e = synchronized(queue) { queue.firstOrNull() } ?: break
                val code = post(e)
                // Sent, or refused for good (bad data): drop it. Network errors and 5xx: keep and retry later.
                if (code in 200..499) synchronized(queue) { queue.removeFirstOrNull() } else break
                saveQueue()
            }
        } finally {
            sending = false
        }
    }

    private fun post(e: JSONObject): Int {
        return try {
            val body = JSONObject(e.toString()).apply { remove("ts") }
            // Events that waited offline keep their place in the session but are sent now.
            val c = URL(endpoint).openConnection() as HttpURLConnection
            c.requestMethod = "POST"
            c.connectTimeout = 10_000
            c.readTimeout = 10_000
            c.doOutput = true
            c.setRequestProperty("Content-Type", "text/plain")
            c.setRequestProperty("User-Agent", userAgent)
            c.outputStream.use { it.write(body.toString().toByteArray()) }
            val code = c.responseCode
            c.disconnect()
            if (debug) android.util.Log.d("GITracker", "${e.optString("t")} ${e.optString("u")} → $code")
            code
        } catch (ex: Exception) {
            if (debug) android.util.Log.d("GITracker", "offline: ${ex.message}")
            -1
        }
    }

    private fun saveQueue() {
        val arr = JSONArray()
        synchronized(queue) { queue.forEach { arr.put(it) } }
        prefs?.edit()?.putString("queue", arr.toString())?.apply()
    }

    private fun loadQueue() {
        val raw = prefs?.getString("queue", null) ?: return
        try {
            val arr = JSONArray(raw)
            // Events older than a day are dropped: their session is long over.
            val cutoff = System.currentTimeMillis() - 24 * 3_600_000L
            synchronized(queue) {
                for (i in 0 until arr.length()) arr.optJSONObject(i)?.takeIf { it.optLong("ts") > cutoff }?.let { queue.addLast(it) }
            }
        } catch (_: Exception) {
        }
        flush()
    }

    private val lifecycle = object : Application.ActivityLifecycleCallbacks {
        override fun onActivityStarted(activity: Activity) {
            if (startedActivities++ == 0) foregroundSince = System.currentTimeMillis()
        }

        override fun onActivityResumed(activity: Activity) {
            if (!autoScreens) return
            // Deep links (https://genziitian.in/course/x opened in the app) keep their campaign parameters.
            val data: Uri? = activity.intent?.data
            val query = data?.query
            if (query != null && query.contains("utm_") && activity.intent?.getBooleanExtra("gi_seen", false) != true) {
                activity.intent?.putExtra("gi_seen", true)
                pendingCampaign = query
                activity.referrer?.let { pendingReferrer = it.toString() }
            }
            screen(activity.javaClass.simpleName.removeSuffix("Activity").ifEmpty { "Home" })
        }

        override fun onActivityStopped(activity: Activity) {
            if (--startedActivities > 0) return
            // Going to the background: record the time spent, and send what's waiting.
            val ms = System.currentTimeMillis() - foregroundSince
            if (ms > 1000) enqueue(base("ping").put("d", ms.coerceAtMost(30 * 60_000L)))
        }

        override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {}
        override fun onActivityPaused(activity: Activity) {}
        override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}
        override fun onActivityDestroyed(activity: Activity) {}
    }
}
