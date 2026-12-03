# GI Tracker app SDKs

Each SDK is one source file that you copy into your app. Each one sends screen views, events, identify and
revenue to the same site as your website. App screens appear in the dashboard as `app://<your domain>/<Screen>`,
with the browser shown as "Android app", "iOS app", "React Native app" or "Flutter app".

| Platform | File | Needs |
|---|---|---|
| Android (Kotlin or Java) | [android/GITracker.kt](android/GITracker.kt) | nothing; `INTERNET` permission |
| iOS (Swift, UIKit or SwiftUI) | [ios/GITracker.swift](ios/GITracker.swift) | nothing |
| React Native / Expo | [react-native/gitracker.ts](react-native/gitracker.ts) | `@react-native-async-storage/async-storage` |
| Flutter | [flutter/gi_tracker.dart](flutter/gi_tracker.dart) | `shared_preferences`, `http` |

All four behave the same way:
- **Visitor id:** a random id for the install. No advertising id and no device ids are used, so iOS needs no
  App Tracking Transparency prompt.
- **Sessions:** a session ends after 30 minutes without activity. Time in the app is sent when it goes to the
  background.
- **Offline queue:** up to 500 events are saved on the device and sent when the network is back. Events older
  than a day are dropped.
- **Opt-out:** `optOut(true)` stops tracking and clears the queue. The setting is remembered across launches.

Use your site's id from **Settings → Install**, your website's domain, and `https://analytics.genziitian.in` as
the host.

## Android

```kotlin
class App : Application() {
  override fun onCreate() {
    super.onCreate()
    GITracker.init(this, siteId = "YOUR_SITE_ID", domain = "genziitian.in", host = "https://analytics.genziitian.in")
  }
}

GITracker.screen("Course details", mapOf("course" to "jee-2027"))   // automatic per Activity unless autoScreens = false
GITracker.event("signup")
GITracker.identify(userId = "u_123", email = "a@b.in")
```

**Play Store campaigns:** pass the Install Referrer API's string to `GITracker.setInstallReferrer(referrer)`. The
first session is credited to that campaign.

## iOS

```swift
GITracker.shared.start(siteId: "YOUR_SITE_ID", domain: "genziitian.in", host: "https://analytics.genziitian.in")
GITracker.shared.screen("Home")              // or .giScreen("Home") on a SwiftUI view
GITracker.shared.event("signup")
GITracker.shared.identify(userId: "u_123", email: "a@b.in")
```

**Campaign links:** call `GITracker.shared.handleOpenURL(url)` in `.onOpenURL`. A universal link's `utm_`
parameters credit the session.

## React Native

```ts
import AsyncStorage from '@react-native-async-storage/async-storage';
import { GITracker } from './gitracker';

GITracker.start({ siteId: 'YOUR_SITE_ID', domain: 'genziitian.in', host: 'https://analytics.genziitian.in', storage: AsyncStorage });
// React Navigation: <NavigationContainer onStateChange={() => GITracker.screen(navigationRef.getCurrentRoute()!.name)}>
GITracker.event('signup');
```

**Campaign links:** pass `Linking.getInitialURL()` and `Linking.addEventListener('url')` URLs to
`GITracker.handleOpenURL(url)`.

## Flutter

```dart
void main() async {
  WidgetsFlutterBinding.ensureInitialized();
  await GITracker.instance.start(siteId: 'YOUR_SITE_ID', domain: 'genziitian.in', host: 'https://analytics.genziitian.in');
  runApp(MaterialApp(navigatorObservers: [GITrackerObserver()], /* named routes */));
}

GITracker.instance.event('signup');
```

**Campaign links:** pass the opening URL (from `app_links`) to `GITracker.instance.handleOpenUrl(uri)`.

## Revenue from apps

Webhooks are the reliable record of a payment, so connect the provider in **Settings → Payments**. Then tag each
purchase with the install's visitor id so the payment is credited to the visitor's source:

- **Google Play and the App Store, through RevenueCat:** set the subscriber attribute `gi_visitor_id` to the SDK's
  `visitorId`. For example, on Android: `Purchases.sharedInstance.setAttributes(mapOf("gi_visitor_id" to GITracker.visitorId))`.
  Then add the RevenueCat webhook from Settings → Payments → Stripe & more.
- **Razorpay:** when your server creates the order, add `razorpayNotes()` (it gives `gi_visitor_id` and
  `gi_session_id`) to the order's `notes`.
- **No webhook:** `revenue(49900, "INR", orderId)` records the amount in the smallest unit (paise, cents). The
  dashboard marks these payments as unverified, because the app reports them itself.

## The same person on app and website

Call `identify` with the same user id or email on the website (`gitracker('identify', …)`) and in the app. Each
visitor then carries that user id, email and phone, so a payment made on either one is matched to that person by
email or phone. The app visitor and the web visitor stay separate profiles, each with its own source.
