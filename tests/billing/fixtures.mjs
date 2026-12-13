// These fixtures model calls the routes make at the provider and database
// boundaries. They do not implement or prove the real SQL or Stripe behavior.
import assert from "node:assert/strict"

export const websiteId = "00000000-0000-4000-8000-000000000001"
export const otherWebsiteId = "00000000-0000-4000-8000-000000000002"
export const billingUserId = "synthetic-billing-user"
export const priceId = "price_fixture"
export const firstChargeAt = "2027-01-01T05:00:00.000Z"
export const testKey = "sk_test_fixture_only"
export const signingSecret = "whsec_fixture_only"

export function buildFixture() {
  const fixture = {
    user: {
      id: billingUserId,
      email: "billing@example.invalid",
      email_confirmed_at: "2026-12-01T06:00:00Z",
    },
    tables: {
      wm_websites: [{ id: websiteId, name: "Synthetic site" }],
      wm_stripe_enrollment_approvals: [{
        website_id: websiteId,
        billing_user_id: billingUserId,
        first_charge_on: "2027-01-01",
        first_charge_at: firstChargeAt,
        billing_timezone: "America/New_York",
        updated_at: "2026-12-12T00:00:00Z",
        approved: true,
      }],
      wm_maintenance_plans: [{
        website_id: websiteId,
        monthly_amount_cents: 10000,
        currency: "usd",
        status: "active",
      }],
      wm_stripe_website_accounts: [],
      wm_website_billing: [],
      wm_stripe_checkout_attempts: [],
      wm_stripe_subscription_events: [],
      wm_stripe_billing_contacts: [],
    },
    price: {
      id: priceId,
      livemode: false,
      active: true,
      billing_scheme: "per_unit",
      recurring: { interval: "month", interval_count: 1, usage_type: "licensed" },
      currency: "usd",
      unit_amount: 10000,
    },
    requests: [],
    rpcCalls: [],
    sessions: new Map(),
    invoices: new Map(),
    syncedInvoices: new Map(),
    seenInvoiceEvents: new Set(),
    subscriptions: new Map(),
    failAfterCreate: false,
    afterCreate: null,
    beforeExpire: null,
    expireCalls: [],
    missingMembership: false,
    failFinalize: false,
    failInvoiceSync: false,
    portalCustomers: [],
  }
  return fixture
}

export function createDatabaseMock(fixture, url, key) {
  assert.equal(url, "http://127.0.0.1:54321")
  assert.ok(["fixture-public", "fixture-service"].includes(key))
  function isAuthorized(attempt) {
    return !fixture.missingMembership && fixture.tables.wm_stripe_enrollment_approvals.some(row =>
      row.website_id === attempt.website_id && row.billing_user_id === attempt.billing_user_id &&
      row.approved && row.updated_at === attempt.approval_version)
  }

  return {
    auth: {
      getUser: async (token) => {
        assert.equal(token, "fixture-token")
        return { data: { user: fixture.user }, error: null }
      },
    },
    from(name) {
      const table = name === "wm_checkout_authorization"
        ? fixture.tables.wm_stripe_checkout_attempts.map(row =>
          ({ ...row, authorized: isAuthorized(row) }))
        : fixture.tables[name]
      assert.ok(table, `Unexpected table: ${name}`)
      const filters = []
      let update
      const query = {
        select: () => query,
        eq: (column, value) => {
          filters.push((row) => row[column] === value)
          return query
        },
        neq: (column, value) => {
          filters.push((row) => row[column] !== value)
          return query
        },
        in: (column, values) => {
          filters.push((row) => values.includes(row[column]))
          return query
        },
        order: () => query,
        limit: () => query,
        not: (column, operator, value) => {
          assert.equal(operator, "is")
          return query.neq(column, value)
        },
        single: async () => {
          const rows = read()
          assert.equal(rows.length, 1)
          return { data: rows[0], error: null }
        },
        update: (values) => {
          update = values
          return query
        },
        upsert: async (values, options) => {
          assert.equal(name, "wm_stripe_subscription_events")
          assert.deepEqual(options, { onConflict: "stripe_event_id", ignoreDuplicates: true })
          if (!table.some((row) => row.stripe_event_id === values.stripe_event_id)) {
            table.push(values)
          }
          return { error: null }
        },
        maybeSingle: async () => {
          const rows = read()
          assert.ok(rows.length <= 1, `Ambiguous fixture rows in ${name}`)
          return { data: rows[0] ?? null, error: null }
        },
        then: (resolve, reject) => (
          Promise.resolve({ data: read(), error: null }).then(resolve, reject)
        ),
      }

      function read() {
        const rows = table.filter((row) => filters.every((match) => match(row)))
        return rows.map((row) => ({ ...Object.assign(row, update) }))
      }

      return query
    },
    async rpc(name, args) {
      assert.equal(key, "fixture-service")
      fixture.rpcCalls.push({ name, args })
      if (name === "wm_reserve_approved_checkout") {
        const attempts = fixture.tables.wm_stripe_checkout_attempts
        let attempt = attempts.find((row) =>
          row.website_id === args.p_website_id &&
          row.stripe_livemode === args.p_livemode &&
          row.status !== "expired")
        if (attempt && (!isAuthorized(attempt) || attempt.reconciliation_subscription_id)) {
          return { error: { code: "40001" }, data: null }
        }
        if (!attempt) {
          attempt = {
            id: args.p_id,
            website_id: args.p_website_id,
            billing_user_id: args.p_user_id,
            stripe_livemode: args.p_livemode,
            stripe_price_id: args.p_price_id,
            approval_version: args.p_approval_version,
            stripe_session_id: null,
            request_body: args.p_request_body,
            status: "creating",
            created_at: new Date().toISOString(),
          }
          attempts.push(attempt)
        }
        return { data: { ...attempt }, error: null }
      }

      if (name === "wm_finalize_stripe_checkout") {
        if (fixture.failFinalize) return { data: null, error: { code: "fixture-retry" } }
        const attempt = fixture.tables.wm_stripe_checkout_attempts.find(
          (row) => row.id === args.p_attempt_id,
        )
        const accounts = fixture.tables.wm_stripe_website_accounts
        assert.ok(attempt)
        const existing = accounts.find((row) => row.checkout_attempt_id === attempt.id)
        if (attempt.reconciliation_subscription_id || (!existing && !isAuthorized(attempt))) {
          Object.assign(attempt, {
            status: "completed",
            stripe_session_id: args.p_session_id,
            reconciliation_subscription_id: args.p_subscription_id,
            reconciliation_customer_id: args.p_customer_id,
          })
          return { data: "reconciliation_required", error: null }
        }
        if (!existing) {
          accounts.push({
            website_id: attempt.website_id,
            billing_user_id: attempt.billing_user_id,
            stripe_livemode: args.p_livemode,
            checkout_attempt_id: attempt.id,
            stripe_customer_id: args.p_customer_id,
            stripe_subscription_id: args.p_subscription_id,
          })
        }
        attempt.status = "completed"
        attempt.stripe_session_id = args.p_session_id
        return { data: "bound", error: null }
      }

      assert.equal(name, "wm_sync_stripe_invoice")
      if (fixture.failInvoiceSync) return { error: { code: "fixture-sync-failure" } }

      if (!fixture.seenInvoiceEvents.has(args.p_event_id)) {
        fixture.seenInvoiceEvents.add(args.p_event_id)
        fixture.syncedInvoices.set(args.p_invoice.stripe_invoice_id, args.p_invoice)
      }
      return { error: null }
    },
  }
}

export function attachStripeFixtures(stripe, fixture, key) {
  assert.equal(key, testKey)
  stripe.prices.retrieve = async (id) => {
    assert.equal(id, fixture.price.id)
    return fixture.price
  }
  stripe.checkout.sessions.create = async (params, options) => {
    fixture.requests.push({ params, options })
    if (!fixture.sessions.has(options.idempotencyKey)) {
      fixture.sessions.set(options.idempotencyKey, {
        id: `cs_fixture_${fixture.sessions.size + 1}`,
        metadata: params.metadata,
        client_reference_id: params.client_reference_id,
        mode: params.mode,
        livemode: false,
        status: "open",
        url: "https://checkout.example.invalid/session",
      })
    }
    fixture.afterCreate?.()
    if (fixture.failAfterCreate) {
      fixture.failAfterCreate = false
      throw new Error("Synthetic transport response lost")
    }
    return fixture.sessions.get(options.idempotencyKey)
  }
  stripe.checkout.sessions.retrieve = async (id) => {
    const session = [...fixture.sessions.values()].find((row) => row.id === id)
    assert.ok(session, "Unknown fixture session")
    return session
  }
  stripe.checkout.sessions.expire = async (id) => {
    fixture.expireCalls.push(id)
    const session = await stripe.checkout.sessions.retrieve(id)
    fixture.beforeExpire?.()
    if (session.status !== "open") throw new Error("Session is no longer open")
    session.status = "expired"
    return session
  }
  stripe.subscriptions.retrieve = async (id) => {
    const subscription = fixture.subscriptions.get(id)
    if (!subscription) throw new Error("Unknown fixture subscription")
    return subscription
  }
  stripe.billingPortal.sessions.create = async ({ customer, flow_data }) => {
    assert.equal(flow_data.type, "payment_method_update")
    fixture.portalCustomers.push(customer)
    return { url: "https://billing.example.invalid/session" }
  }
  stripe.invoices.retrieve = async (id) => {
    const invoice = fixture.invoices.get(id)
    assert.ok(invoice, "Unknown fixture invoice")
    return invoice
  }
  stripe.invoices.listLineItems = async (id) => {
    const invoice = fixture.invoices.get(id)
    assert.ok(invoice, "Unknown fixture invoice")
    return { has_more: false, data: invoice.fixtureLines }
  }
}

export function completeCheckout(fixture) {
  const session = [...fixture.sessions.values()][0]
  assert.ok(session)
  Object.assign(session, {
    status: "complete",
    customer: "cus_fixture",
    subscription: "sub_fixture",
    line_items: { data: [{ price: { id: priceId }, quantity: 1 }], has_more: false },
  })
  const subscription = {
    id: session.subscription,
    livemode: false,
    status: "trialing",
    customer: session.customer,
    metadata: { ...session.metadata },
    items: structuredClone(session.line_items),
  }
  fixture.subscriptions.set(subscription.id, subscription)
  return { session, subscription }
}

export function addInvoice(fixture, {
  id,
  due = 10000,
  paid = due,
  start = firstChargeAt,
  end = "2027-02-01T05:00:00Z",
  status = "paid",
  reason = "subscription_cycle",
}) {
  const seconds = (value) => Date.parse(value) / 1000
  const invoice = {
    id,
    customer: "cus_fixture",
    livemode: false,
    status,
    billing_reason: reason,
    currency: "usd",
    amount_due: due,
    amount_paid: paid,
    amount_remaining: due - paid,
    status_transitions: { paid_at: status === "paid" ? seconds(start) : null },
    parent: { subscription_details: { subscription: "sub_fixture" } },
    fixtureLines: [{
      parent: { subscription_item_details: { subscription: "sub_fixture", proration: false } },
      pricing: { price_details: { price: priceId } },
      quantity: 1,
      period: { start: seconds(start), end: seconds(end) },
    }],
  }
  fixture.invoices.set(id, invoice)
  return invoice
}
