import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import { beforeEach, mock, test } from "node:test"
import Stripe from "stripe"
import {
  addInvoice,
  attachStripeFixtures,
  billingUserId,
  buildFixture,
  completeCheckout,
  createDatabaseMock,
  firstChargeAt,
  otherWebsiteId,
  priceId,
  signingSecret,
  testKey,
  websiteId,
} from "./fixtures.mjs"

const sourceRoot = new URL("../../src/", import.meta.url)
const billingLibrary = new URL("lib/website-manager/", sourceRoot)
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(specifier.slice(2) + ".ts", sourceRoot).href, context)
    }
    if (context.parentURL?.startsWith(billingLibrary.href)) {
      if (specifier.startsWith("./")) return nextResolve(specifier + ".ts", context)
      if (specifier === "server-only") {
        return nextResolve("data:text/javascript,export%20{}", context)
      }
    }
    return nextResolve(specifier, context)
  },
})

Object.assign(process.env, {
  VERCEL_ENV: "development",
  WM_STRIPE_TEST_CHECKOUT_ENABLED: "true",
  WM_STRIPE_CLIENT_ENROLLMENT_ENABLED: "true",
  WM_STRIPE_LIVE_BILLING_ENABLED: "false",
  NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:54321",
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: "fixture-public",
  WM_SUPABASE_SECRET_KEY: "fixture-service",
  WM_PORTAL_URL: "http://127.0.0.1:3100",
  STRIPE_SECRET_KEY: testKey,
  STRIPE_WEBHOOK_SECRET: signingSecret,
  STRIPE_MAINTENANCE_PRICE_ID: priceId,
})

let fixture
const stripe = new Stripe(testKey)
const clock = new Date("2026-12-23T16:00:00Z")

mock.method(globalThis, "fetch", () => {
  throw new Error("Network access is disabled in billing fixtures")
})
mock.module("@supabase/supabase-js", {
  exports: { createClient: (...args) => createDatabaseMock(fixture, ...args) },
})
mock.module("stripe", {
  exports: {
    default: class FixtureStripe extends Stripe {
      constructor(key, options) {
        super(key, options)
        attachStripeFixtures(this, fixture, key)
      }
    },
  },
})

const checkout = await import("../../src/app/api/maintenance/checkout/route.ts")
const billing = await import("../../src/app/api/maintenance/billing/route.ts")
const webhook = await import("../../src/app/api/stripe/webhook/route.ts")

beforeEach((context) => {
  fixture = buildFixture()
  context.mock.timers.enable({ apis: ["Date"], now: clock })
})

function authenticated(path, body) {
  return new Request(`http://127.0.0.1:3100${path}`, {
    headers: { Authorization: "Bearer fixture-token", "Content-Type": "application/json" },
    ...(body && { method: "POST", body: JSON.stringify(body) }),
  })
}

function enroll(site = websiteId) {
  return checkout.POST(authenticated("/api/maintenance/checkout", { websiteId: site }))
}

function event(type, object, { id = `evt_${type}`, livemode = false, tamper = false } = {}) {
  const timestamp = Math.floor(Date.now() / 1000)
  const payload = JSON.stringify({ id, object: "event", type, livemode, created: timestamp, data: { object } })
  const signature = stripe.webhooks.generateTestHeaderString({ payload, secret: signingSecret, timestamp })
  return webhook.POST(new Request("http://127.0.0.1:3100/api/stripe/webhook", {
    method: "POST",
    headers: { "Stripe-Signature": signature },
    body: tamper ? payload + "\n" : payload,
  }))
}

async function openThenComplete() {
  assert.equal((await enroll()).status, 200)
  return completeCheckout(fixture)
}

test("A1/A2 | GET exposes the approved instant and POST schedules that instant on the USD monthly Price", async () => {
  const response = await checkout.GET(authenticated("/api/maintenance/checkout"))
  assert.equal(response.status, 200)
  assert.deepEqual((await response.json()).websites, [{
    websiteId, websiteName: "Synthetic site", firstChargeOn: "2027-01-01",
    firstChargeAt, billingTimezone: "America/New_York",
  }])
  const { session, subscription } = await openThenComplete()
  const { params } = fixture.requests[0]
  assert.equal(params.mode, "subscription")
  assert.deepEqual(params.line_items, [{ price: priceId, quantity: 1 }])
  assert.deepEqual(params.allowed_payment_method_types, ["card"])
  assert.equal(params.payment_method_collection, "always")
  assert.equal(params.subscription_data.trial_end, Date.parse(firstChargeAt) / 1000)
  assert.equal(params.subscription_data.trial_settings.end_behavior.missing_payment_method, "cancel")
  assert.equal(params.customer_email, fixture.user.email)
  assert.equal(fixture.rpcCalls[0].args.p_amount_cents, 10000)
  assert.equal(fixture.rpcCalls[0].args.p_currency, "usd")
  assert.deepEqual(params.subscription_data.metadata, params.metadata)
  assert.equal((await event("checkout.session.completed", session)).status, 200)
  assert.deepEqual(fixture.tables.wm_stripe_website_accounts, [{
    website_id: websiteId, billing_user_id: billingUserId,
    stripe_livemode: false, checkout_attempt_id: params.client_reference_id,
    stripe_customer_id: session.customer, stripe_subscription_id: subscription.id,
  }])
})

test("A2 | Exact 48 hours is rejected and 48 hours plus one second is accepted", async (context) => {
  const cutoff = Date.parse(firstChargeAt) - 48 * 60 * 60 * 1000
  context.mock.timers.setTime(cutoff)
  assert.equal((await enroll()).status, 409)
  assert.equal(fixture.sessions.size, 0)
  context.mock.timers.setTime(cutoff - 1000)
  assert.equal((await enroll()).status, 200)
})

test("A2 | The route uses the supplied summer offset and rejects an invalid instant", async (context) => {
  const approval = fixture.tables.wm_stripe_enrollment_approvals[0]
  approval.first_charge_at = "invalid"
  assert.equal((await enroll()).status, 409)
  context.mock.timers.setTime(Date.parse("2027-03-20T00:00:00Z"))
  approval.first_charge_on = "2027-04-01"
  approval.first_charge_at = "2027-04-01T04:00:00Z"
  assert.equal((await enroll()).status, 200)
  assert.equal(fixture.requests[0].params.subscription_data.trial_end, Date.parse(approval.first_charge_at) / 1000)
})

test("A3 | Mismatched Prices never reach reservation or Checkout", async () => {
  const base = structuredClone(fixture.price)
  for (const mismatch of [
    { unit_amount: 9999 }, { currency: "cad" }, { livemode: true },
    { active: false }, { billing_scheme: "tiered" },
    { recurring: { ...base.recurring, interval: "year" } },
    { recurring: { ...base.recurring, interval_count: 2 } },
    { recurring: { ...base.recurring, usage_type: "metered" } },
  ]) {
    fixture.price = { ...base, ...mismatch }
    assert.equal((await enroll()).status, 409, JSON.stringify(mismatch))
  }
  assert.equal(fixture.rpcCalls.length, 0)
  assert.equal(fixture.sessions.size, 0)
})

test("A3 | A second approved site with different pricing cannot use the global USD 100 Price", async () => {
  fixture.tables.wm_websites.push({ id: otherWebsiteId, name: "Second synthetic site" })
  fixture.tables.wm_stripe_enrollment_approvals.push({
    ...fixture.tables.wm_stripe_enrollment_approvals[0], website_id: otherWebsiteId,
  })
  fixture.tables.wm_maintenance_plans.push({
    ...fixture.tables.wm_maintenance_plans[0], website_id: otherWebsiteId,
    monthly_amount_cents: 15000,
  })
  assert.equal((await enroll(otherWebsiteId)).status, 409)
  assert.equal(fixture.sessions.size, 0)
  assert.equal((await enroll()).status, 200)
})

test("A3 | A legacy subscription missing in the configured mode blocks Checkout", async () => {
  fixture.tables.wm_website_billing.push({ website_id: websiteId, stripe_subscription_id: "sub_wrong_mode" })
  assert.equal((await enroll()).status, 502)
  assert.equal(fixture.sessions.size, 0)
})

test("A4 | Missing sign-in, unconfirmed email, hidden site and non-approvals are denied", async () => {
  assert.equal((await checkout.POST(new Request("http://127.0.0.1/"))).status, 401)
  fixture.user.email_confirmed_at = null
  assert.equal((await enroll()).status, 403)
  fixture.user.email_confirmed_at = "2026-12-01T06:00:00Z"
  assert.equal((await enroll(otherWebsiteId)).status, 403)
  fixture.user.id = "other-user-with-site-access"
  assert.equal((await enroll()).status, 403)
  fixture.user.id = billingUserId
  fixture.tables.wm_stripe_enrollment_approvals[0].approved = false
  assert.equal((await enroll()).status, 403)
  assert.equal(fixture.sessions.size, 0)
})

test("A5 | Concurrent POSTs reuse the reserved request and one provider idempotency key", async () => {
  const replies = await Promise.all([enroll(), enroll()])
  for (const reply of replies) assert.equal(reply.status, 200)
  assert.equal(fixture.tables.wm_stripe_checkout_attempts.length, 1)
  assert.equal(fixture.requests.length, 2)
  assert.deepEqual(fixture.requests[0], fixture.requests[1])
  assert.equal(fixture.sessions.size, 1)
})

test("A5 | Lost response retries the identical provider request without duplicating Checkout", async () => {
  fixture.failAfterCreate = true
  assert.equal((await enroll()).status, 502)
  assert.equal((await enroll()).status, 200)
  assert.deepEqual(fixture.requests[0], fixture.requests[1])
  assert.equal(fixture.sessions.size, 1)
})

test("A5 | A stranded attempt is held at 23 hours and an expired session can be replaced", async (context) => {
  fixture.failAfterCreate = true
  assert.equal((await enroll()).status, 502)
  context.mock.timers.setTime(clock.valueOf() + 23 * 60 * 60 * 1000)
  assert.equal((await enroll()).status, 409)
  assert.equal(fixture.requests.length, 1)

  fixture = buildFixture()
  assert.equal((await enroll()).status, 200)
  const session = [...fixture.sessions.values()][0]
  session.status = "expired"
  assert.equal((await enroll()).status, 409)
  assert.equal(fixture.tables.wm_stripe_checkout_attempts[0].status, "expired")
  assert.equal((await enroll()).status, 200)
  assert.equal(fixture.sessions.size, 2)
})

test("A5/A6 | Signed Checkout replay converges, then a late expiry cannot overwrite completion", async () => {
  const { session } = await openThenComplete()
  assert.equal((await event("checkout.session.completed", session)).status, 200)
  assert.equal((await event("checkout.session.completed", session)).status, 200)
  session.status = "expired"
  assert.equal((await event("checkout.session.expired", session)).status, 200)
  assert.equal(fixture.tables.wm_stripe_checkout_attempts[0].status, "completed")
  assert.equal(fixture.tables.wm_stripe_website_accounts.length, 1)
  assert.equal((await enroll()).status, 409)
})

test("A6 | Bad signatures and verified identity mismatches cannot bind Checkout", async () => {
  const { session, subscription } = await openThenComplete()
  assert.equal((await event("checkout.session.completed", session, { tamper: true })).status, 400)
  assert.equal((await event("checkout.session.completed", session, { livemode: true })).status, 200)
  assert.equal((await event("checkout.session.completed", { ...session, metadata: {} })).status, 200)
  for (const [key, value] of Object.entries({
    website_id: otherWebsiteId, billing_user_id: "wrong-user", checkout_attempt_id: "wrong-attempt",
  })) {
    const prior = subscription.metadata[key]
    subscription.metadata[key] = value
    assert.equal((await event("checkout.session.completed", session)).status, 500)
    subscription.metadata[key] = prior
  }
  for (const [key, value] of [["price", { id: "price_wrong" }], ["quantity", 2]]) {
    const line = subscription.items.data[0]
    const prior = line[key]
    line[key] = value
    assert.equal((await event("checkout.session.completed", session)).status, 500)
    line[key] = prior
  }
  subscription.customer = "cus_wrong"
  assert.equal((await event("checkout.session.completed", session)).status, 500)
  assert.equal(fixture.tables.wm_stripe_website_accounts.length, 0)
})

test("A6 | Production-mode handlers reject test configuration using no live key", async () => {
  const mode = process.env.VERCEL_ENV
  try {
    process.env.VERCEL_ENV = "production"
    process.env.WM_STRIPE_LIVE_BILLING_ENABLED = "true"
    assert.equal((await enroll()).status, 503)
    assert.equal((await event("checkout.session.completed", {})).status, 503)
    assert.equal(fixture.sessions.size, 0)
  } finally {
    process.env.VERCEL_ENV = mode
    process.env.WM_STRIPE_LIVE_BILLING_ENABLED = "false"
  }
})

test("A7 | Retry an invoice after binding and reconcile zero-dollar setup and two paid periods", async () => {
  const { session, subscription } = await openThenComplete()
  const zero = addInvoice(fixture, {
    id: "in_zero", due: 0, reason: "subscription_create",
    start: clock.toISOString(), end: firstChargeAt,
  })
  assert.equal((await event("invoice.paid", zero, { id: "evt_trial" })).status, 500)
  assert.equal((await event("checkout.session.completed", session)).status, 200)
  assert.equal((await event("invoice.paid", zero, { id: "evt_trial" })).status, 200)
  assert.equal(fixture.syncedInvoices.get(zero.id).amount_paid_cents, 0)
  assert.equal(fixture.syncedInvoices.get(zero.id).amount_due_cents, 0)
  const trial = await billing.GET(authenticated("/api/maintenance/billing"))
  assert.equal((await trial.json()).billing[0].status, "trialing")

  subscription.status = "active"
  for (const [id, start, end] of [
    ["in_january", firstChargeAt, "2027-02-01T05:00:00.000Z"],
    ["in_february", "2027-02-01T05:00:00.000Z", "2027-03-01T05:00:00.000Z"],
  ]) {
    const invoice = addInvoice(fixture, { id, start, end })
    assert.equal((await event("invoice.paid", invoice, { id: `evt_${id}` })).status, 200)
    assert.equal((await event("invoice.paid", invoice, { id: `evt_${id}` })).status, 200)
    const saved = fixture.syncedInvoices.get(id)
    assert.equal(saved.amount_paid_cents, 10000)
    assert.equal(saved.amount_remaining_cents, 0)
    assert.equal(saved.service_period_start, start)
    assert.equal(saved.service_period_end, end)
    assert.equal(saved.website_id, websiteId)
  }
  assert.equal(fixture.syncedInvoices.size, 3)
  const active = await billing.GET(authenticated("/api/maintenance/billing"))
  assert.equal((await active.json()).billing[0].status, "active")
})

test("A7/A8 | Sync failure retries, and a late failure event reconciles the current paid invoice", async () => {
  const { session } = await openThenComplete()
  assert.equal((await event("checkout.session.completed", session)).status, 200)
  const invoice = addInvoice(fixture, { id: "in_retry", status: "open", paid: 0 })
  fixture.failInvoiceSync = true
  assert.equal((await event("invoice.payment_failed", invoice)).status, 500)
  fixture.failInvoiceSync = false
  assert.equal((await event("invoice.payment_failed", invoice)).status, 200)
  assert.equal(fixture.syncedInvoices.get(invoice.id).amount_remaining_cents, 10000)
  addInvoice(fixture, { id: invoice.id })
  assert.equal((await event("invoice.paid", invoice)).status, 200)
  assert.equal((await event("invoice.payment_failed", invoice, { id: "evt_late_failure" })).status, 200)
  assert.equal(fixture.syncedInvoices.get(invoice.id).status, "paid")
  assert.equal(fixture.syncedInvoices.size, 1)
  fixture.invoices.get(invoice.id).fixtureLines[0].parent.subscription_item_details.proration = true
  assert.equal((await event("invoice.updated", invoice)).status, 500)
  assert.equal(fixture.syncedInvoices.get(invoice.id).status, "paid")
})

test("A8/A10 | Only the linked billing user can open the payment-method portal", async () => {
  const { session, subscription } = await openThenComplete()
  assert.equal((await event("checkout.session.completed", session)).status, 200)
  assert.equal((await event("customer.subscription.updated", subscription)).status, 200)
  assert.equal((await event("customer.subscription.updated", subscription)).status, 200)
  assert.equal(fixture.tables.wm_stripe_subscription_events.length, 1)
  const openPortal = () => billing.POST(authenticated("/api/maintenance/billing", { websiteId }))
  assert.equal((await openPortal()).status, 200)
  fixture.user.id = "other-site-member"
  assert.equal((await openPortal()).status, 403)
  fixture.user.id = billingUserId
  fixture.tables.wm_websites = []
  assert.equal((await openPortal()).status, 404)
  assert.deepEqual(fixture.portalCustomers, [session.customer])
})

test("A8 | Terminal invoice states and current subscription status remain distinct", async () => {
  const { session, subscription } = await openThenComplete()
  assert.equal((await event("checkout.session.completed", session)).status, 200)
  for (const [status, type] of [["void", "voided"], ["uncollectible", "marked_uncollectible"]]) {
    const invoice = addInvoice(fixture, { id: `in_${status}`, status, paid: 0 })
    assert.equal((await event(`invoice.${type}`, invoice)).status, 200)
    assert.equal(fixture.syncedInvoices.get(invoice.id).status, status)
    assert.equal(fixture.syncedInvoices.get(invoice.id).amount_paid_cents, 0)
  }
  for (const status of ["past_due", "paused", "canceled"]) {
    subscription.status = status
    const response = await billing.GET(authenticated("/api/maintenance/billing"))
    assert.equal((await response.json()).billing[0].status, status)
  }
})

test("A9 | A direct subscription without a verified attempt cannot bind or sync", async () => {
  const { session, subscription } = await openThenComplete()
  delete session.metadata.checkout_attempt_id
  delete subscription.metadata.checkout_attempt_id
  const invoice = addInvoice(fixture, { id: "in_unbound" })
  assert.equal((await event("checkout.session.completed", session)).status, 200)
  assert.equal((await event("customer.subscription.created", subscription)).status, 200)
  assert.equal((await event("invoice.paid", invoice)).status, 200)
  assert.equal(fixture.tables.wm_stripe_website_accounts.length, 0)
  assert.equal(fixture.syncedInvoices.size, 0)
  const status = await billing.GET(authenticated("/api/maintenance/billing"))
  assert.deepEqual((await status.json()).billing, [])
})

test("Stripe 23.1 Checkout serializes the card filter using an in-process HTTP client", async () => {
  assert.equal((await enroll()).status, 200)
  let request
  const localStripe = new Stripe(testKey, {
    httpClient: Stripe.createFetchHttpClient(async (url, init) => {
      request = { url, init }
      return new Response(JSON.stringify({ id: "cs_serialization_fixture" }), {
        headers: { "Content-Type": "application/json" },
      })
    }),
  })
  const { params, options } = fixture.requests[0]
  await localStripe.checkout.sessions.create(params, options)
  assert.equal(new URL(request.url).pathname, "/v1/checkout/sessions")
  const form = new URLSearchParams(request.init.body)
  assert.equal(form.get("allowed_payment_method_types[0]"), "card")
  assert.equal(form.get("subscription_data[trial_end]"), String(params.subscription_data.trial_end))
})

const { expireRevokedCheckouts } = await import("../../src/lib/website-manager/expire-revoked-checkouts.ts")

test("Revocation after provider creation expires the session before returning a URL", async () => {
  fixture.afterCreate = () => { fixture.tables.wm_stripe_enrollment_approvals[0].approved = false }
  const response = await enroll()
  assert.equal(response.status, 409)
  assert.equal((await response.json()).url, undefined)
  const attempt = fixture.tables.wm_stripe_checkout_attempts[0]
  assert.equal(attempt.status, "expired")
  assert.deepEqual(fixture.expireCalls, [attempt.stripe_session_id])
})

test("Cleanup expires only unauthorized open sessions, even after enrollment is paused", async () => {
  assert.equal((await enroll()).status, 200)
  const admin = createDatabaseMock(fixture, process.env.NEXT_PUBLIC_SUPABASE_URL, "fixture-service")
  await expireRevokedCheckouts(admin)
  assert.equal(fixture.expireCalls.length, 0)
  fixture.missingMembership = true
  const flag = process.env.WM_STRIPE_CLIENT_ENROLLMENT_ENABLED
  try {
    process.env.WM_STRIPE_CLIENT_ENROLLMENT_ENABLED = "false"
    await expireRevokedCheckouts(admin)
    await expireRevokedCheckouts(admin)
  } finally {
    process.env.WM_STRIPE_CLIENT_ENROLLMENT_ENABLED = flag
  }
  assert.equal(fixture.expireCalls.length, 1)
  assert.equal(fixture.tables.wm_stripe_checkout_attempts[0].status, "expired")
})

test("Completion winning the expiry race is tracked and blocks a replacement", async () => {
  assert.equal((await enroll()).status, 200)
  const session = [...fixture.sessions.values()][0]
  fixture.tables.wm_stripe_enrollment_approvals[0].updated_at = "2026-12-24T00:00:00Z"
  fixture.beforeExpire = () => completeCheckout(fixture)
  const admin = createDatabaseMock(fixture, process.env.NEXT_PUBLIC_SUPABASE_URL, "fixture-service")
  await expireRevokedCheckouts(admin)
  assert.equal(fixture.tables.wm_stripe_website_accounts.length, 0)
  const attempt = fixture.tables.wm_stripe_checkout_attempts[0]
  assert.equal(attempt.reconciliation_subscription_id, session.subscription)
  assert.equal((await event("checkout.session.completed", session)).status, 200)
  assert.equal((await enroll()).status, 409)
  assert.equal(fixture.sessions.size, 1)
  const invoice = addInvoice(fixture, { id: "in_reconciliation_fixture" })
  assert.equal((await event("invoice.paid", invoice)).status, 200)
  assert.equal(fixture.syncedInvoices.size, 0)
})

test("Failed provider expiration keeps the open attempt for retry", async () => {
  assert.equal((await enroll()).status, 200)
  fixture.missingMembership = true
  fixture.beforeExpire = () => { throw new Error("Synthetic Stripe outage") }
  const admin = createDatabaseMock(fixture, process.env.NEXT_PUBLIC_SUPABASE_URL, "fixture-service")
  await assert.rejects(expireRevokedCheckouts(admin))
  assert.equal(fixture.tables.wm_stripe_checkout_attempts[0].status, "open")
  fixture.beforeExpire = null
  await expireRevokedCheckouts(admin)
  assert.equal(fixture.tables.wm_stripe_checkout_attempts[0].status, "expired")
})

test("Completion is retried after a failed database write and valid replay survives revocation", async () => {
  const { session } = await openThenComplete()
  fixture.failFinalize = true
  assert.equal((await event("checkout.session.completed", session)).status, 500)
  fixture.failFinalize = false
  assert.equal((await event("checkout.session.completed", session)).status, 200)
  fixture.missingMembership = true
  assert.equal((await event("checkout.session.completed", session)).status, 200)
  assert.equal(fixture.tables.wm_stripe_website_accounts.length, 1)
  assert.equal(fixture.tables.wm_stripe_checkout_attempts[0].reconciliation_subscription_id, undefined)
})
