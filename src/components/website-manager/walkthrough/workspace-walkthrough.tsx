"use client"

import { useEffect, useRef, useState } from "react"
import { buttonClass, secondaryButtonClass } from "../styles"
import {
  walkthroughSteps,
  walkthroughVersion,
  type WalkthroughDestination,
  type WorkspaceView,
} from "./steps"
import { WalkthroughCard } from "./walkthrough-card"

type TourStatus = "new" | "active" | "paused" | "completed" | "dismissed"

type TourState = {
  status: TourStatus
  stepIndex: number
}

type WorkspaceWalkthroughProps = {
  userId: string
  activeView: WorkspaceView
  accountOpen: boolean
  onNavigate: (destination: WalkthroughDestination) => void
}

const initialState: TourState = {
  status: "new",
  stepIndex: 0,
}

function readProgress(key: string): TourState {
  try {
    const raw = window.localStorage.getItem(key)

    if (!raw) return initialState

    const saved: unknown = JSON.parse(raw)

    if (!saved || typeof saved !== "object") return initialState

    const record = saved as Record<string, unknown>
    const validStatuses = ["new", "active", "paused", "completed", "dismissed"]

    if (
      typeof record.status !== "string" ||
      !validStatuses.includes(record.status) ||
      typeof record.stepIndex !== "number" ||
      !Number.isInteger(record.stepIndex) ||
      record.stepIndex < 0 ||
      record.stepIndex >= walkthroughSteps.length
    ) {
      return initialState
    }

    return {
      // Reloading offers Resume instead of taking over the page.
      status:
        record.status === "active" ? "paused" : (record.status as TourStatus),
      stepIndex: record.stepIndex,
    }
  } catch {
    return initialState
  }
}

export function WorkspaceWalkthrough({
  userId,
  activeView,
  accountOpen,
  onNavigate,
}: WorkspaceWalkthroughProps) {
  const [state, setState] = useState<TourState>(initialState)
  const [ready, setReady] = useState(false)
  const launcherRef = useRef<HTMLButtonElement>(null)

  const storageKey = `wm-walkthrough:v${walkthroughVersion}:${userId}`

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setState(readProgress(storageKey))
      setReady(true)
    })

    return () => window.cancelAnimationFrame(frame)
  }, [storageKey])

  const destination: WalkthroughDestination = accountOpen
    ? "account"
    : activeView

  const savedStep = walkthroughSteps[state.stepIndex]

  // Follow manual navigation while the tour is running.
  // Next/Back can still visit every step, including multiple steps
  // belonging to the same screen.
  const matchingIndex = walkthroughSteps.findIndex(
    (step) => step.destination === destination,
  )

  const stepIndex =
    state.status === "active" &&
    savedStep.destination !== destination &&
    matchingIndex !== -1
      ? matchingIndex
      : state.stepIndex

  const step = walkthroughSteps[stepIndex]

  useEffect(() => {
    if (!ready) return

    try {
      window.localStorage.setItem(
        storageKey,
        JSON.stringify({
          status: state.status,
          stepIndex,
        }),
      )
    } catch {
      // The tour remains usable when browser storage is unavailable.
    }
  }, [ready, state.status, stepIndex, storageKey])

  function goTo(index: number) {
    const nextStep = walkthroughSteps[index]

    if (!nextStep) return

    onNavigate(nextStep.destination)
    setState({ status: "active", stepIndex: index })
  }

  function closeTour(status: "paused" | "completed" | "dismissed") {
    setState({ status, stepIndex })

    // The launcher stays mounted when the floating card closes.
    launcherRef.current?.focus({ preventScroll: true })
  }

  function next() {
    if (stepIndex === walkthroughSteps.length - 1) {
      closeTour("completed")
      return
    }

    goTo(stepIndex + 1)
  }

  if (!ready) return null

  const canResume = state.status === "paused"
  const running = state.status === "active"

  return (
    <>
      <div className="mb-6 space-y-3">
        <button
          ref={launcherRef}
          type="button"
          onClick={() => {
            if (running) {
              closeTour("paused")
            } else {
              goTo(canResume ? state.stepIndex : 0)
            }
          }}
          className={secondaryButtonClass}>
          {running
            ? "Pause walkthrough"
            : canResume
              ? "Resume walkthrough"
              : state.status === "completed"
                ? "Replay walkthrough"
                : "Start walkthrough"}
        </button>

        {state.status === "new" && (
          <div className="rounded-xl border border-primary/40 bg-primary/5 p-4">
            <h2 className="font-sans font-semibold">
              Welcome to Website Manager
            </h2>

            <p className="mt-2 text-sm leading-6 text-muted">
              Take a short walkthrough of requests, maintenance, website
              updates, and your account. You can skip it, close it at any time,
              or replay it later.
            </p>

            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => goTo(0)}
                className={buttonClass}>
                Show me around
              </button>

              <button
                type="button"
                onClick={() => closeTour("dismissed")}
                className={secondaryButtonClass}>
                Not now
              </button>
            </div>
          </div>
        )}
      </div>

      {running && (
        <WalkthroughCard
          step={step}
          stepIndex={stepIndex}
          totalSteps={walkthroughSteps.length}
          onBack={() => goTo(stepIndex - 1)}
          onNext={next}
          onPause={() => closeTour("paused")}
        />
      )}
    </>
  )
}
