-- Phase E: more payment providers (Stripe, Cashfree, PhonePe, PayU, Lemon Squeezy, Paddle, Polar, Creem, Gumroad,
-- Shopify, WooCommerce, RevenueCat). One row per site and provider; the secret never goes back to the browser.
CREATE TABLE payment_connections (
  site_id TEXT NOT NULL,
  provider TEXT NOT NULL,
  secret TEXT NOT NULL,
  extra JSONB NOT NULL DEFAULT '{}',
  created_at BIGINT NOT NULL,
  last_event_at BIGINT,
  last_error TEXT,
  events INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, provider)
);
