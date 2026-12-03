// GI Tracker for Flutter (Android and iOS): screen views, events, identify and revenue, linked to your website's
// visitors and payments. One file; needs `shared_preferences` and `http` in pubspec.yaml.
//
//   await GITracker.instance.start(siteId: 'YOUR_SITE_ID', domain: 'genziitian.in',
//                                  host: 'https://analytics.genziitian.in');
//   GITracker.instance.screen('Course details', props: {'course': 'jee-2027'});
//   GITracker.instance.event('signup');
//   GITracker.instance.identify(userId: 'u_123', email: 'a@b.in');
//   GITracker.instance.revenue(49900, 'INR', orderId: 'order_abc');   // smallest unit; unverified
//
// Automatic screen views: MaterialApp(navigatorObservers: [GITrackerObserver()]) with named routes.
// Deep links: GITracker.instance.handleOpenUrl(uri) from app_links / uni_links.

import 'dart:async';
import 'dart:convert';
import 'dart:io' show Platform;
import 'dart:math';

import 'package:flutter/widgets.dart';
import 'package:http/http.dart' as http;
import 'package:shared_preferences/shared_preferences.dart';

class GITracker with WidgetsBindingObserver {
  GITracker._();
  static final GITracker instance = GITracker._();

  static const _version = '1.0.0';
  static const _sessionTimeout = Duration(minutes: 30);
  static const _maxQueue = 500;

  String _siteId = '';
  String _domain = '';
  Uri? _endpoint;
  SharedPreferences? _prefs;
  bool _debug = false;
  String _userAgent = 'GITracker-Flutter/$_version';
  String _vid = '';
  String _sid = '';
  int _lastActive = 0;
  int _foregroundSince = DateTime.now().millisecondsSinceEpoch;
  String _screen = '/';
  String? _campaign;
  final List<Map<String, dynamic>> _queue = [];
  bool _sending = false;
  Timer? _timer;

  /// The install's visitor id: pass it to your server or payment provider as gi_visitor_id.
  String get visitorId => _vid;

  /// Start tracking. Call once, after WidgetsFlutterBinding.ensureInitialized().
  Future<void> start({required String siteId, required String domain, required String host, String? appId, String? appVersion, bool debug = false}) async {
    _siteId = siteId;
    _domain = domain.replaceFirst(RegExp(r'^https?://'), '').replaceFirst(RegExp(r'^www\.'), '').replaceAll(RegExp(r'/+$'), '');
    _endpoint = Uri.parse('${host.replaceAll(RegExp(r'/+$'), '')}/api/event');
    _debug = debug;
    final p = _prefs = await SharedPreferences.getInstance();
    _vid = p.getString('gi_vid') ?? _uuid();
    await p.setString('gi_vid', _vid);
    _sid = p.getString('gi_sid') ?? _uuid();
    _lastActive = p.getInt('gi_last') ?? 0;
    try {
      final cutoff = DateTime.now().millisecondsSinceEpoch - 86400000;
      final saved = (jsonDecode(p.getString('gi_queue') ?? '[]') as List).cast<Map<String, dynamic>>();
      _queue.insertAll(0, saved.where((e) => (e['ts'] as num? ?? 0) > cutoff));
    } catch (_) {}

    final view = WidgetsBinding.instance.platformDispatcher.views.first;
    final size = view.physicalSize / view.devicePixelRatio;
    final tablet = size.shortestSide >= 600;
    final os = Platform.isIOS ? (tablet ? 'iPadOS' : 'iOS') : (Platform.isAndroid ? 'Android' : Platform.operatingSystem);
    final osVersion = Platform.operatingSystemVersion.replaceAll(RegExp(r'[;()]'), ' ').split(' ').firstWhere((s) => RegExp(r'^\d').hasMatch(s), orElse: () => '');
    _userAgent = 'GITracker-Flutter/$_version ($os $osVersion; ${tablet ? 'Tablet' : 'Mobile'}; ${appId ?? 'app'}/${appVersion ?? '?'})';
    _screenWidth = size.width.round();

    WidgetsBinding.instance.addObserver(this);
    _timer ??= Timer.periodic(const Duration(seconds: 30), (_) => _flush());
    _flush();
  }

  int _screenWidth = 0;

  bool get isOptedOut => _prefs?.getBool('gi_optout') ?? false;

  /// Stop (or resume) all tracking for this install. Remembered across launches.
  Future<void> optOut(bool out) async {
    await _prefs?.setBool('gi_optout', out);
    if (out) {
      _queue.clear();
      await _save();
    }
  }

  /// A deep link or universal link that opened the app: its utm_ parameters credit the session.
  void handleOpenUrl(Uri uri) {
    if (uri.query.contains('utm_')) _campaign = uri.query;
  }

  void screen(String name, {Map<String, Object?>? props}) {
    _screen = '/${name.trim().replaceFirst(RegExp(r'^/+'), '')}';
    _track('pageview', null, props);
  }

  void event(String name, {Map<String, Object?>? props}) => _track('goal', name.length > 120 ? name.substring(0, 120) : name, props);

  void identify({String? userId, String? email, String? name, String? phone}) {
    _enqueue('identify', {
      'p': {if (userId != null) 'user_id': userId, if (email != null) 'email': email, if (name != null) 'name': name, if (phone != null) 'phone': phone},
    });
  }

  /// A purchase in the smallest unit (paise, cents). Shown as unverified; webhooks are the reliable record.
  void revenue(int amountMinor, String currency, {String? orderId}) {
    _enqueue('revenue', {
      'n': currency.toUpperCase(),
      'p': {'amount': amountMinor, if (orderId != null) 'id': orderId},
    });
  }

  /// Notes for a Razorpay order your server creates, so its webhook links the payment to this install.
  Map<String, String> razorpayNotes() => {'gi_visitor_id': _vid, 'gi_session_id': _session()};

  // ---------- internals

  static String _uuid() {
    final r = Random.secure();
    final b = List<int>.generate(16, (_) => r.nextInt(256));
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    final h = b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();
    return '${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-${h.substring(16, 20)}-${h.substring(20)}';
  }

  String _session() {
    final now = DateTime.now().millisecondsSinceEpoch;
    if (_lastActive > 0 && now - _lastActive > _sessionTimeout.inMilliseconds) _sid = _uuid();
    _lastActive = now;
    _prefs?.setString('gi_sid', _sid);
    _prefs?.setInt('gi_last', now);
    return _sid;
  }

  void _track(String type, String? name, Map<String, Object?>? props) {
    Map<String, Object?>? p;
    if (props != null && props.isNotEmpty) {
      p = {};
      for (final e in props.entries.take(30)) {
        final v = e.value;
        if (v == null) continue;
        final k = e.key.length > 60 ? e.key.substring(0, 60) : e.key;
        final s = v.toString();
        p[k] = (v is num || v is bool) ? v : (s.length > 500 ? s.substring(0, 500) : s);
      }
    }
    _enqueue(type, {if (name != null) 'n': name, if (p != null) 'p': p});
  }

  void _enqueue(String type, Map<String, Object?> extra) {
    if (_siteId.isEmpty || isOptedOut) return;
    var u = 'app://$_domain$_screen';
    if (_campaign != null) {
      u += (u.contains('?') ? '&' : '?') + _campaign!;
      _campaign = null;
    }
    _queue.add({'w': _siteId, 't': type, 'u': u, 'vid': _vid, 'sid': _session(), 'sw': _screenWidth, ...extra, 'ts': DateTime.now().millisecondsSinceEpoch});
    if (_queue.length > _maxQueue) _queue.removeRange(0, _queue.length - _maxQueue);
    _save();
    _flush();
  }

  Future<void> _save() async => _prefs?.setString('gi_queue', jsonEncode(_queue));

  Future<void> _flush() async {
    if (_sending || _queue.isEmpty || _endpoint == null) return;
    _sending = true;
    try {
      while (_queue.isNotEmpty) {
        final body = Map<String, dynamic>.from(_queue.first)..remove('ts');
        var code = -1;
        try {
          final res = await http.post(_endpoint!, headers: {'Content-Type': 'text/plain', 'User-Agent': _userAgent}, body: jsonEncode(body)).timeout(const Duration(seconds: 10));
          code = res.statusCode;
        } catch (_) {}
        if (_debug) debugPrint('GITracker ${body['t']} ${body['u']} -> $code');
        // Sent, or refused for good: drop it. Offline or 5xx: keep it for later.
        if (code < 200 || code >= 500) break;
        _queue.removeAt(0);
        await _save();
      }
    } finally {
      _sending = false;
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) {
      _foregroundSince = DateTime.now().millisecondsSinceEpoch;
      _flush();
    } else if (state == AppLifecycleState.paused) {
      final d = DateTime.now().millisecondsSinceEpoch - _foregroundSince;
      if (d > 1000) _enqueue('ping', {'d': min(d, 30 * 60000)});
    }
  }
}

/// Records a screen view for every named route: MaterialApp(navigatorObservers: [GITrackerObserver()]).
class GITrackerObserver extends RouteObserver<PageRoute<dynamic>> {
  void _record(Route<dynamic>? route) {
    final name = route?.settings.name;
    if (route is PageRoute && name != null) GITracker.instance.screen(name == '/' ? 'Home' : name);
  }

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) {
    super.didPush(route, previousRoute);
    _record(route);
  }

  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) {
    super.didReplace(newRoute: newRoute, oldRoute: oldRoute);
    _record(newRoute);
  }

  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) {
    super.didPop(route, previousRoute);
    _record(previousRoute);
  }
}
