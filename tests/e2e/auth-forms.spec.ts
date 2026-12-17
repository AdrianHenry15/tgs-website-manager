import { expect, test, type Locator, type Page, type Route } from "@playwright/test"

const portal = "http://127.0.0.1:3100"
const authService = "http://127.0.0.1:54321"
const email = "auth-form@example.invalid"
const password = "fixture-current-password"
const replacement = "fixture-new-password"
const newEmail = "new-auth-form@example.invalid"
const user = {
  id: "00000000-0000-4000-8000-000000000001",
  email,
  aud: "authenticated",
  app_metadata: { provider: "email" },
  user_metadata: {},
}

function session() {
  const expiresAt = Math.floor(Date.now() / 1000) + 3600
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")
  const token = [
    encode({ alg: "HS256", typ: "JWT" }),
    encode({ sub: user.id, exp: expiresAt, aud: "authenticated" }),
    "fixture",
  ].join(".")

  return {
    access_token: token,
    refresh_token: "fixture-refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expiresAt,
    user,
  }
}

// Run with the two loopback Supabase variables from quality-checks.yml.
// The browser uses the real SDK. Every provider response below is synthetic.
async function intercept(page: Page, handleAuth?: (route: Route, path: string) => Promise<void>) {
  const navigations: string[] = []
  await page.route("**/*", async (route) => {
    const request = route.request()
    const url = new URL(request.url())

    if (url.origin === portal && request.isNavigationRequest()) {
      navigations.push(url.pathname + url.search)
      if (request.method() !== "GET" || url.pathname !== "/" ||
          (url.search !== "" && url.search !== "?reset=1")) {
        return route.abort()
      }
    }

    if (url.origin === portal) return route.continue()
    if (url.origin !== authService) return route.abort()
    if (request.method() === "OPTIONS") {
      return route.fulfill({
        status: 204,
        headers: {
          "access-control-allow-origin": portal,
          "access-control-allow-methods": "GET, POST, PUT",
          "access-control-allow-headers": request.headers()["access-control-request-headers"] ?? "",
        },
      })
    }
    if (url.pathname.startsWith("/rest/v1/") && request.method() === "GET") {
      return route.fulfill({ json: [] })
    }
    if (handleAuth && url.pathname.startsWith("/auth/v1/")) {
      return handleAuth(route, url.pathname.split("/").at(-1)!)
    }
    return route.abort()
  })
  return navigations
}

async function checkToggle(page: Page, label: string, autocomplete: string, touch: boolean) {
  const field = page.getByLabel(label, { exact: true })
  const show = page.getByRole("button", { name: `Show ${label.toLowerCase()}`, exact: true })
  const hide = page.getByRole("button", { name: `Hide ${label.toLowerCase()}`, exact: true })
  await expect(field).toHaveAttribute("type", "password")
  await expect(field).toHaveAttribute("autocomplete", autocomplete)
  await expect(field).toHaveAttribute("required", "")
  await expect(show).toHaveAttribute("type", "button")
  await expect(show).toHaveAttribute("aria-controls", (await field.getAttribute("id"))!)
  await field.fill(password)
  await field.focus()

  if (touch) await show.tap()
  else await show.click()
  await expect(field).toBeFocused()
  await expect(field).toHaveAttribute("type", "text")
  await expect(field).toHaveValue(password)

  await page.keyboard.press("Tab")
  await expect(hide).toBeFocused()
  await page.keyboard.press("Space")
  await expect(show).toBeFocused()
  await expect(field).toHaveAttribute("type", "password")
  await expect(field).toHaveValue(password)
}

async function checkLayout(page: Page, form: Locator) {
  await expect(form).toHaveAttribute("method", "post")
  await expect(form.locator("fieldset").first()).toBeEnabled()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()!.width,
  )
}

test("disabled JavaScript leaves the portal without credential controls", async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1440, height: 900 } })
  try {
    const page = await context.newPage()
    const navigations = await intercept(page)
    await page.goto(portal)
    await expect(page.getByText(/enable JavaScript and reload/i)).toBeVisible()
    await expect(page.locator("form, input")).toHaveCount(0)
    await page.keyboard.press("Enter")
    await expect(page).toHaveURL(portal + "/")
    expect(navigations).toEqual(["/"])
  } finally {
    await context.close()
  }
})

test("delayed JavaScript keeps the session check in place until interactive", async ({ page }) => {
  const navigations = await intercept(page)
  let releaseScripts!: () => void
  const scriptsReady = new Promise<void>((resolve) => { releaseScripts = resolve })
  await page.route("**/_next/**", async (route) => {
    if (route.request().resourceType() === "script") await scriptsReady
    await route.fallback()
  })

  try {
    await page.goto("/?reset=1", { waitUntil: "commit" })
    await expect(page.getByRole("status")).toHaveText("Checking your session…")
    await expect(page.locator("form, input")).toHaveCount(0)
    await page.keyboard.press("Enter")
    expect(navigations).toEqual(["/?reset=1"])
  } finally {
    releaseScripts()
  }

  await expect(page.getByText(/this reset link is unavailable/i)).toBeVisible()
  await expect(page.locator("form")).toHaveCount(0)
  await page.getByRole("button", { name: "Back to sign in" }).click()
  await checkLayout(page, page.locator("form"))
  expect(navigations).toEqual(["/?reset=1", "/"])
})

for (const touch of [false, true]) {
  test.describe(touch ? "mobile" : "desktop", () => {
    test.use({
      viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 },
      hasTouch: touch,
      isMobile: touch,
    })

    test("sign-in, reset request, and account changes stay on the page and retry safely", async ({ page }) => {
      let resetAttempts = 0
      let accountUserExpired = false
      let reauthMismatch = false
      const updates: object[] = []
      const navigations = await intercept(page, async (route, path) => {
        const request = route.request()
        switch (path) {
          case "recover": {
            expect(request.method()).toBe("POST")
            expect(request.postDataJSON()).toMatchObject({ email })
            expect(request.postDataJSON()).not.toHaveProperty("password")
            expect(new URL(request.url()).searchParams.get("redirect_to")).toBe(portal + "/?reset=1")
            resetAttempts++
            return route.fulfill({ status: resetAttempts === 1 ? 500 : 200, json: {} })
          }
          case "token": {
            expect(request.method()).toBe("POST")
            const body = request.postDataJSON()
            expect(body.email).toBe(email)
            if (body.password !== password) {
              return route.fulfill({ status: 400, json: { message: "Fixture credentials rejected" } })
            }
            return route.fulfill({ json: {
              ...session(),
              user: reauthMismatch ? { ...user, id: "different-fixture-user" } : user,
            } })
          }
          case "user":
            if (request.method() === "PUT") {
              updates.push(request.postDataJSON())
              return route.fulfill({ json: user })
            }
            return accountUserExpired
              ? route.fulfill({ status: 401, json: { message: "Fixture session expired" } })
              : route.fulfill({ json: user })
          case "logout":
            return route.fulfill({ status: 204 })
          default:
            return route.abort()
        }
      })

      await page.goto("/")
      const form = page.locator("form")
      await checkLayout(page, form)
      await checkToggle(page, "Password", "current-password", touch)
      await page.getByRole("button", { name: "Forgot password?" }).click()
      await checkLayout(page, form)
      await expect(form.locator("input")).toHaveCount(1)
      await page.getByLabel("Email", { exact: true }).fill(email)
      await page.getByLabel("Email", { exact: true }).press("Enter")
      await expect(page.getByRole("main").getByRole("alert")).toHaveText(/could not request a reset link/i)
      await page.getByRole("button", { name: "Send reset link" }).click()
      await expect(page.getByRole("status")).toHaveText(/if an account exists/i)
      expect(resetAttempts).toBe(2)

      await page.getByRole("button", { name: "Back to sign in" }).click()
      await page.getByLabel("Email", { exact: true }).fill(email)
      const signInPassword = page.getByLabel("Password", { exact: true })
      await signInPassword.fill("fixture-wrong-password")
      await signInPassword.press("Enter")
      await expect(page.getByRole("main").getByRole("alert")).toHaveText("Fixture credentials rejected")
      await signInPassword.fill(password)
      await page.getByRole("button", { name: "Sign in", exact: true }).click()
      await page.getByRole("button", { name: "My Account" }).click()

      await checkLayout(page, form)
      await checkToggle(page, "Current password", "current-password", touch)
      await page.getByLabel("New email", { exact: true }).fill(newEmail)
      await page.getByLabel("Confirm new email", { exact: true }).fill("different@example.invalid")
      const emailSubmit = page.getByRole("button", { name: "Send confirmation email" })
      await emailSubmit.click()
      await expect(form.getByRole("alert")).toHaveText(/email addresses don’t match/i)
      await page.getByLabel("Confirm new email", { exact: true }).fill(newEmail)
      accountUserExpired = true
      await emailSubmit.click()
      await expect(form.getByRole("alert")).toHaveText(/session has expired/i)
      accountUserExpired = false
      reauthMismatch = true
      await emailSubmit.click()
      await expect(form.getByRole("alert")).toHaveText(/could not verify your account/i)
      expect(updates).toEqual([])
      reauthMismatch = false
      await emailSubmit.click()
      await expect(form.getByRole("status")).toHaveText(/check your current and new inboxes/i)
      expect(updates).toMatchObject([{ email: newEmail }])

      await page.getByRole("button", { name: "Change password" }).click()
      await checkLayout(page, form)
      await checkToggle(page, "Current password", "current-password", touch)
      await checkToggle(page, "New password", "new-password", touch)
      await checkToggle(page, "Confirm new password", "new-password", touch)
      await page.getByLabel("New password", { exact: true }).fill(replacement)
      await page.getByRole("button", { name: "Show new password", exact: true }).click()
      await expect(page.getByLabel("Current password", { exact: true })).toHaveAttribute("type", "password")
      const confirmation = page.getByLabel("Confirm new password", { exact: true })
      await expect(confirmation).toHaveAttribute("type", "password")
      await confirmation.fill(replacement)
      await confirmation.press("Enter")
      await expect(form.getByRole("status")).toHaveText(/password updated/i)
      expect(updates).toMatchObject([{ email: newEmail }, { password: replacement, current_password: password }])
      await expect(confirmation).toBeEmpty()
      await expect(page).toHaveURL(portal + "/")
      expect(navigations).toEqual(["/"])
    })

    test("recovery checks the session, validates both fields and handles a failed update", async ({ page }) => {
      const recovery = session()
      let attempts = 0
      const navigations = await intercept(page, async (route, path) => {
        const request = route.request()
        if (path === "user" && request.method() === "GET") {
          expect(request.headers().authorization).toBe("Bearer " + recovery.access_token)
          return route.fulfill({ json: user })
        }
        if (path === "user" && request.method() === "PUT") {
          expect(request.postDataJSON()).toMatchObject({ password: replacement })
          attempts++
          return route.fulfill(attempts === 1
            ? { status: 400, json: { message: "Fixture recovery update failed" } }
            : { json: user })
        }
        if (path === "logout") return route.fulfill({ status: 204 })
        return route.abort()
      })
      const hash = new URLSearchParams({
        access_token: recovery.access_token,
        refresh_token: recovery.refresh_token,
        token_type: recovery.token_type,
        expires_in: String(recovery.expires_in),
        type: "recovery",
      })
      await page.goto(`/?reset=1#${hash}`)
      await checkLayout(page, page.locator("form"))
      await checkToggle(page, "New password", "new-password", touch)
      await checkToggle(page, "Confirm password", "new-password", touch)
      await page.getByLabel("New password", { exact: true }).fill(replacement)
      await page.getByRole("button", { name: "Save password" }).click()
      await expect(page.getByRole("main").getByRole("alert")).toHaveText(/passwords don’t match/i)
      expect(attempts).toBe(0)
      await page.getByLabel("Confirm password", { exact: true }).fill(replacement)
      await page.getByLabel("Confirm password", { exact: true }).press("Enter")
      await expect(page.getByRole("main").getByRole("alert")).toHaveText("Fixture recovery update failed")
      await page.getByRole("button", { name: "Save password" }).click()
      await expect(page.getByRole("status")).toHaveText(/password updated/i)
      expect(attempts).toBe(2)
      await expect(page).toHaveURL((url) =>
        url.origin === portal && url.pathname === "/" && url.search === "?reset=1" && url.hash === "",
      )
      await page.getByRole("button", { name: "Back to sign in" }).click()
      await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeEnabled()
      expect(navigations).toEqual(["/?reset=1", "/"])
    })
  })
}
