import type { Metadata } from "next"
import Link from "next/link"
import {
  linkButtonClass,
  panelClass,
} from "@/components/website-manager/styles"

export const metadata: Metadata = {
  title: "Maintenance Autopay",
  robots: { index: false, follow: false },
}

export default function CheckoutReturnPage() {
  return (
    <main className="min-h-dvh bg-[#10100f] px-5 py-12 text-foreground">
      <section className={`${panelClass} mx-auto max-w-lg space-y-4`}>
        <h1 className="text-2xl font-semibold">Check your autopay status</h1>

        <p className="text-sm leading-6 text-foreground">
          In My Account, open Maintenance &amp; billing and refresh your billing
          status. Check Payment history after your first scheduled billing date.
        </p>

        <Link href="/" className={linkButtonClass}>
          Return to Website Manager
        </Link>
      </section>
    </main>
  )
}
