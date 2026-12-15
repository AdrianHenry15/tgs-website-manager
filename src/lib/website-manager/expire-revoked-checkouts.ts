import type { SupabaseClient } from "@supabase/supabase-js"
import Stripe from "stripe"
import { getStripeMode, isStripeKeyForMode } from "./stripe-mode"
import { verifyStripeCheckout } from "./verify-stripe-checkout"

export async function expireRevokedCheckouts(admin: SupabaseClient) {
  const mode = getStripeMode()
  if (!mode) return

  const key = process.env.STRIPE_SECRET_KEY?.trim()
  if (!isStripeKeyForMode(key, mode)) throw new Error("Stripe mode is not configured.")

  const livemode = mode === "live"
  const { data, error } = await admin
    .from("wm_checkout_authorization")
    .select("id, stripe_session_id")
    .eq("stripe_livemode", livemode)
    .eq("authorized", false)
    .in("status", ["creating", "open"])
    .not("stripe_session_id", "is", null)
    .order("id")
    .limit(20)

  if (error) throw new Error("Revoked Checkout lookup failed.")
  if (!data?.length) return

  const stripe = new Stripe(key, { timeout: 5000, maxNetworkRetries: 0 })
  const results = await Promise.allSettled(data.map(async ({ id, stripe_session_id }) => {
    try {
      await verifyStripeCheckout(admin, stripe, stripe_session_id, livemode)
    } catch (error) {
      console.error("Revoked Checkout cleanup needs retry", { attemptId: id, livemode })
      throw error
    }
  }))

  if (results.some(result => result.status === "rejected")) {
    throw new Error("Some revoked Checkouts could not be processed.")
  }
}
