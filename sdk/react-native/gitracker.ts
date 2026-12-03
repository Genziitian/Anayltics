/**
 * GI Tracker for React Native (and Expo): screen views, events, identify and revenue, linked to your website's
 * visitors and payments. One file; uses AsyncStorage (or any storage with getItem / setItem) to remember the install.
 *
 *   import AsyncStorage from '@react-native-async-storage/async-storage';
 *   import { GITracker } from './gitracker';
 *
 *   GITracker.start({ siteId: 'YOUR_SITE_ID', domain: 'genziitian.in', host: 'https://analytics.genziitian.in', storage: AsyncStorage });
 *   GITracker.screen('Course details', { course: 'jee-2027' });
 *   GITracker.event('signup');
 *   GITracker.identify({ userId: 'u_123', email: 'a@b.in' });
 *   GITracker.revenue(49900, 'INR', { orderId: 'order_abc' });
 *
 * React Navigation: call GITracker.screen(route.name) from NavigationContainer's onStateChange.
 * Deep links: GITracker.handleOpenURL(url) with Linking.getInitialURL() / Linking.addEventListener('url').
 */
import { AppState, Dimensions, Platform, type AppStateStatus } from 'react-native';

export interface GIStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
}

type Event = Record<string, unknown> & { ts: number };

const VERSION = '1.0.0';
const SESSION_TIMEOUT = 30 * 60_000;
const MAX_QUEUE = 500;

const uuid = () =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });

class Tracker {
  private siteId = '';
  private domain = '';
  private endpoint = '';
  private storage: GIStorage | null = null;
  private debug = false;
  private vid = '';
  private sid = '';
  private lastActive = 0;
  private queue: Event[] = [];
  private sending = false;
  private screenPath = '/';
  private campaign: string | null = null;
  private foregroundSince = Date.now();
  private optedOut = false;
  private ready: Promise<void> | null = null;
  private userAgent = `GITracker-ReactNative/${VERSION}`;

  /** Start tracking. Call once, when the app starts. */
  start(o: { siteId: string; domain: string; host: string; storage: GIStorage; appId?: string; appVersion?: string; debug?: boolean }) {
    this.siteId = o.siteId;
    this.domain = o.domain.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
    this.endpoint = o.host.replace(/\/+$/, '') + '/api/event';
    this.storage = o.storage;
    this.debug = !!o.debug;
    const tablet = Platform.OS === 'ios' ? (Platform as { isPad?: boolean }).isPad : Math.min(Dimensions.get('window').width, Dimensions.get('window').height) >= 600;
    const os = Platform.OS === 'ios' ? (tablet ? 'iPadOS' : 'iOS') : 'Android';
    this.userAgent = `GITracker-ReactNative/${VERSION} (${os} ${Platform.Version}; ${tablet ? 'Tablet' : 'Mobile'}; ${o.appId ?? 'app'}/${o.appVersion ?? '?'})`;
    this.ready = this.load();
    AppState.addEventListener('change', (s: AppStateStatus) => this.onAppState(s));
    setInterval(() => this.flush(), 30_000);
  }

  /** The install's visitor id: pass it to your server or payment provider as gi_visitor_id. */
  get visitorId() {
    return this.vid;
  }

  async optOut(out: boolean) {
    this.optedOut = out;
    if (out) this.queue = [];
    await this.storage?.setItem('gi_optout', out ? '1' : '0');
    await this.save();
  }

  /** A deep link or universal link that opened the app: its utm_ parameters credit the session. */
  handleOpenURL(url: string | null) {
    const q = url?.split('?')[1]?.split('#')[0];
    if (q && q.includes('utm_')) this.campaign = q;
  }

  screen(name: string, props?: Record<string, unknown>) {
    this.screenPath = '/' + name.trim().replace(/^\/+/, '');
    this.track('pageview', undefined, props);
  }

  event(name: string, props?: Record<string, unknown>) {
    this.track('goal', name.slice(0, 120), props);
  }

  identify(u: { userId?: string; email?: string; name?: string; phone?: string }) {
    this.enqueue('identify', { p: { user_id: u.userId, email: u.email, name: u.name, phone: u.phone } });
  }

  /** A purchase in the smallest unit (paise, cents). Shown as unverified; webhooks are the reliable record. */
  revenue(amountMinor: number, currency: string, o: { orderId?: string } = {}) {
    this.enqueue('revenue', { n: currency.toUpperCase(), p: { amount: Math.round(amountMinor), id: o.orderId } });
  }

  /** Notes for a Razorpay order your server creates, so its webhook links the payment to this install. */
  razorpayNotes() {
    return { gi_visitor_id: this.vid, gi_session_id: this.session() };
  }

  // ---------- internals

  private async load() {
    const s = this.storage!;
    this.vid = (await s.getItem('gi_vid')) ?? uuid();
    await s.setItem('gi_vid', this.vid);
    this.sid = (await s.getItem('gi_sid')) ?? uuid();
    this.lastActive = Number(await s.getItem('gi_last')) || 0;
    this.optedOut = (await s.getItem('gi_optout')) === '1';
    try {
      const saved = JSON.parse((await s.getItem('gi_queue')) ?? '[]') as Event[];
      this.queue = [...saved.filter((e) => e.ts > Date.now() - 86_400_000), ...this.queue];
    } catch {}
  }

  private session() {
    const now = Date.now();
    if (this.lastActive && now - this.lastActive > SESSION_TIMEOUT) this.sid = uuid();
    this.lastActive = now;
    this.storage?.setItem('gi_sid', this.sid);
    this.storage?.setItem('gi_last', String(now));
    return this.sid;
  }

  private track(t: string, n?: string, props?: Record<string, unknown>) {
    const p = props ? Object.fromEntries(Object.entries(props).slice(0, 30).map(([k, v]) => [k.slice(0, 60), typeof v === 'number' || typeof v === 'boolean' ? v : String(v).slice(0, 500)])) : undefined;
    this.enqueue(t, { n, p });
  }

  private async enqueue(t: string, extra: Record<string, unknown>) {
    await this.ready;
    if (!this.siteId || this.optedOut) return;
    let u = `app://${this.domain}${this.screenPath}`;
    if (this.campaign) {
      u += (u.includes('?') ? '&' : '?') + this.campaign;
      this.campaign = null;
    }
    const e: Event = { w: this.siteId, t, u, vid: this.vid, sid: this.session(), sw: Math.round(Dimensions.get('window').width), ...extra, ts: Date.now() };
    this.queue.push(e);
    if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE);
    await this.save();
    this.flush();
  }

  private save() {
    return this.storage?.setItem('gi_queue', JSON.stringify(this.queue)) ?? Promise.resolve();
  }

  private async flush() {
    if (this.sending || !this.queue.length) return;
    this.sending = true;
    try {
      while (this.queue.length) {
        const { ts: _ts, ...body } = this.queue[0];
        let code = -1;
        try {
          const res = await fetch(this.endpoint, { method: 'POST', headers: { 'Content-Type': 'text/plain', 'User-Agent': this.userAgent }, body: JSON.stringify(body) });
          code = res.status;
        } catch {}
        if (this.debug) console.log('GITracker', body.t, body.u, code);
        // Sent, or refused for good: drop it. Offline or 5xx: keep it for later.
        if (code < 200 || code >= 500) break;
        this.queue.shift();
        await this.save();
      }
    } finally {
      this.sending = false;
    }
  }

  private onAppState(s: AppStateStatus) {
    if (s === 'active') {
      this.foregroundSince = Date.now();
      this.flush();
    } else if (s === 'background') {
      const d = Date.now() - this.foregroundSince;
      if (d > 1000) this.enqueue('ping', { d: Math.min(d, 30 * 60_000) });
    }
  }
}

export const GITracker = new Tracker();
