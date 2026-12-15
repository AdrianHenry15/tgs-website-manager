"use client"

import { useEffect, useRef, useState } from "react"
import { supabase } from "@/lib/supabase"
import { panelClass, secondaryButtonClass } from "../styles"

type EnrollmentOption = {
  websiteId: string
  websiteName: string
  firstChargeAt: string
  billingTimezone: string
}

function formatBillingStart(option: EnrollmentOption) {
  if (!option.billingTimezone) return null

  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "long",
      timeStyle: "short",
      timeZone: option.billingTimezone,
    }).format(Date.parse(option.firstChargeAt))
  } catch {
    return null
  }
}

export function MaintenanceEnrollment() {
  const [options, setOptions] = useState<EnrollmentOption[]>([])
  const [mode, setMode] = useState<"test" | "live">("test")
  const [error, setError] = useState("")
  const [opening, setOpening] = useState<string | null>(null)
  const busy = useRef(false)

  useEffect(() => {
    const controller = new AbortController()

    async function load() {
      try {
        const { data } = await supabase.auth.getSession()
        const token = data.session?.access_token

        if (!token || controller.signal.aborted) return

        const response = await fetch("/api/maintenance/checkout", {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
          cache: "no-store",
        })

        if (!response.ok) {
          throw new Error("Enrollment unavailable.")
        }

        const result = (await response.json()) as {
          enabled: boolean
          mode?: "test" | "live"
          websites: EnrollmentOption[]
        }

        if (controller.signal.aborted) return

        setOptions(result.enabled ? result.websites : [])
        setMode(result.mode ?? "test")
      } catch {
        if (!controller.signal.aborted) {
          setError(
            "Could not load enrollment options. Reopen My Account to retry.",
          )
        }
      }
    }

    void load()
    return () => controller.abort()
  }, [])

  async function enroll(websiteId: string) {
    if (busy.current) return

    busy.current = true
    setOpening(websiteId)
    setError("")

    try {
      const { data } = await supabase.auth.getSession()
      const token = data.session?.access_token

      if (!token) {
        setError("Sign in again.")
        return
      }

      const response = await fetch("/api/maintenance/checkout", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ websiteId }),
      })

      const result = (await response.json()) as {
        url?: string
        error?: string
      }

      if (!response.ok || !result.url) {
        setError(result.error ?? "Could not open enrollment.")
        return
      }

      window.location.assign(result.url)
    } catch {
      setError("Could not confirm checkout. Retry the saved attempt.")
    } finally {
      busy.current = false
      setOpening(null)
    }
  }

  if (options.length === 0 && !error) return null

  return (
    <section className={`${panelClass} space-y-4`}>
      <h3 className="font-semibold">
        Monthly autopay enrollment
        {mode === "test" ? " · Sandbox" : ""}
      </h3>

      {mode === "test" && options.length > 0 && (
        <p className="text-sm text-muted">
          Test enrollment only. No real payments are collected.
        </p>
      )}

      {options.map((option) => {
        const billingStart = formatBillingStart(option)

        return (
          <div
            key={option.websiteId}
            className="space-y-3 rounded-xl border border-border p-4">
            <p className="font-medium">{option.websiteName}</p>

            {billingStart ? (
              <p className="text-sm text-muted">
                Billing is scheduled to start on {billingStart} ({option.billingTimezone}).
                Set up your payment method now and review the first billing date
                and monthly price in Stripe before confirming.
              </p>
            ) : (
              <p className="text-sm text-muted">
                Contact TGS to confirm the billing start before enrolling.
              </p>
            )}

            <button
              type="button"
              disabled={!billingStart || opening !== null}
              onClick={() => void enroll(option.websiteId)}
              className={secondaryButtonClass}>
              {opening === option.websiteId
                ? "Opening Stripe…"
                : "Set up monthly autopay"}
            </button>
          </div>
        )
      })}

      {error && (
        <p role="alert" className="text-sm text-red-400">
          {error}
        </p>
      )}
    </section>
  )
}
