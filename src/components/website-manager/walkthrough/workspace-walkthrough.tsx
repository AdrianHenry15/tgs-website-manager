"use client"

import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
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
  helpContainer: HTMLDivElement | null
  onNavigate: (destination: WalkthroughDestination) => void
  onRunningChange: (running: boolean) => void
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
  helpContainer,
  onNavigate,
  onRunningChange,
}: WorkspaceWalkthroughProps) {
  const [state, setState] = useState<TourState>(initialState)
  const [ready, setReady] = useState(false)
  const [showCompletion, setShowCompletion] = useState(false)

  const helpRef = useRef<HTMLDetailsElement>(null)
  const launcherRef = useRef<HTMLElement>(null)
  const completionRef = useRef<HTMLParagraphElement>(null)

  const storageKey = `wm-walkthrough:v${walkthroughVersion}:${userId}`
  const running = ready && state.status === "active"
  const canResume = state.status === "paused"

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      setState(readProgress(storageKey))
      setReady(true)
    })

    return () => window.cancelAnimationFrame(frame)
  }, [storageKey])

  useEffect(() => {
    onRunningChange(running)
  }, [running, onRunningChange])

  useEffect(() => {
    if (!showCompletion) return

    completionRef.current?.focus({ preventScroll: true })
    window.scrollTo({ top: 0, behavior: "instant" })
  }, [showCompletion])

  const destination: WalkthroughDestination = accountOpen
    ? "account"
    : activeView

  const savedStep = walkthroughSteps[state.stepIndex]
  const matchingIndex = walkthroughSteps.findIndex(
    (step) => step.destination === destination,
  )

  const stepIndex =
    running &&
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

  function closeHelp() {
    if (helpRef.current) helpRef.current.open = false
  }

  function goTo(index: number) {
    const nextStep = walkthroughSteps[index]
    if (!nextStep) return

    closeHelp()
    setShowCompletion(false)
    onNavigate(nextStep.destination)
    setState({ status: "active", stepIndex: index })
  }

  function pauseTour() {
    closeHelp()
    setState({ status: "paused", stepIndex })
    launcherRef.current?.focus({ preventScroll: true })
  }

  function dismissWelcome() {
    setState({ status: "dismissed", stepIndex })
    launcherRef.current?.focus({ preventScroll: true })
  }

  function next() {
    if (stepIndex === walkthroughSteps.length - 1) {
      closeHelp()
      setState({ status: "completed", stepIndex })
      onNavigate("overview")
      setShowCompletion(true)
      return
    }

    goTo(stepIndex + 1)
  }

  if (!ready) return null

  const helpControls = (
    <div className="flex flex-wrap items-center gap-2">
      {running && (
        <button
          type="button"
          onClick={pauseTour}
          className={secondaryButtonClass}>
          Pause walkthrough
        </button>
      )}

      <details
        ref={helpRef}
        className="relative"
        onKeyDown={(event) => {
          if (event.key !== "Escape" || !helpRef.current?.open) return

          event.preventDefault()
          event.stopPropagation()
          closeHelp()
          launcherRef.current?.focus()
        }}>
        <summary
          ref={launcherRef}
          className={`${secondaryButtonClass} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>
          Help
        </summary>

        <div className="absolute right-0 top-full z-50 mt-2 w-64 rounded-xl border border-border bg-surface p-3 shadow-xl">
          <p className="px-2 py-1 text-xs font-medium text-muted">
            Website Manager walkthrough
          </p>

          <p className="px-2 py-2 text-sm text-muted">
            Explore the workspace without submitting requests or changing
            your account.
          </p>

          {canResume && (
            <button
              type="button"
              onClick={() => goTo(state.stepIndex)}
              className={`${secondaryButtonClass} mt-2 w-full`}>
              Resume walkthrough
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              if (running) {
                pauseTour()
              } else {
                goTo(0)
              }
            }}
            className={`${secondaryButtonClass} mt-2 w-full`}>
            {running
              ? "Pause walkthrough"
              : state.status === "completed"
                ? "Replay walkthrough"
                : canResume
                  ? "Restart walkthrough"
                  : "Start walkthrough"}
          </button>
        </div>
      </details>
    </div>
  )

  return (
    <>
      {helpContainer && createPortal(helpControls, helpContainer)}

      {state.status === "new" && (
        <section className="mb-6 rounded-xl border border-primary/40 bg-primary/5 p-4">
          <h2 className="font-sans font-semibold">
            Welcome to Website Manager
          </h2>

          <p className="mt-2 text-sm leading-6 text-muted">
            Take a short walkthrough of requests, maintenance, website
            updates, and your account. You can close it at any time and
            resume it from Help.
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
              onClick={dismissWelcome}
              className={secondaryButtonClass}>
              Not now
            </button>
          </div>
        </section>
      )}

      {showCompletion && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/40 bg-primary/5 p-4">
          <p
            ref={completionRef}
            tabIndex={-1}
            className="text-sm leading-6 focus:outline-none">
            You’re all set. You can replay the walkthrough from Help.
          </p>

          <button
            type="button"
            onClick={() => {
              setShowCompletion(false)
              launcherRef.current?.focus({ preventScroll: true })
            }}
            className={secondaryButtonClass}>
            Dismiss
          </button>
        </div>
      )}

      {running && (
        <WalkthroughCard
          step={step}
          stepIndex={stepIndex}
          totalSteps={walkthroughSteps.length}
          onBack={() => goTo(stepIndex - 1)}
          onNext={next}
          onPause={pauseTour}
        />
      )}
    </>
  )
}