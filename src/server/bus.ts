import { EventEmitter } from 'node:events';

/**
 * Things that happened, for alerts (alerts.ts) to pick up:
 *  payment / refund        { site, payment }               a payment or refund was stored for the first time
 *  monitorDown / monitorUp { site, monitor, cause, downForMs }
 *  newError                { site, group, reopened, path }
 *  webhookFailed           { site, provider, reason }      a payment webhook was rejected
 *  webhookMissed           { site, provider, count }       the API sync found payments no webhook delivered
 */
export const bus = new EventEmitter();
bus.setMaxListeners(30);
