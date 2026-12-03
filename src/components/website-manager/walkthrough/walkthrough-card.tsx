"use client"

import { useEffect, useId, useRef } from "react"
import { buttonClass, secondaryButtonClass } from "../styles"
import type { WalkthroughStep } from "./steps"

type WalkthroughCardProps = {
  step: WalkthroughStep
  stepIndex: number
  totalSteps: number
  onBack: () => void
  onNext: () => void
  onPause: () => void
}

export function WalkthroughCard({
  step,
  stepIndex,
  totalSteps,
  onBack,
  onNext,
  onPause,
}: WalkthroughCardProps) {
  const titleId = useId()
  const descriptionId = useId()
  const cardRef = useRef<HTMLElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const lastStep = stepIndex === totalSteps - 1

  useEffect(() => {
    let highlighted: HTMLElement | null = null
    let previousOutline = ""
    let previousOffset = ""
    let previousPosition = ""
    let previousZIndex = ""
    let frame: number | null = null

    const openedPanels = new Map<HTMLDetailsElement, boolean>()

    function restorePanels() {
      for (const [panel, previouslyOpen] of openedPanels) {
        if (panel.isConnected) {
          panel.open = previouslyOpen
        }
      }

      openedPanels.clear()
    }

    function clearHighlight() {
      if (highlighted) {
        highlighted.style.outline = previousOutline
        highlighted.style.outlineOffset = previousOffset
        highlighted.style.position = previousPosition
        highlighted.style.zIndex = previousZIndex
        highlighted = null
      }

      restorePanels()
    }

    function findTarget() {
      const elements = Array.from(
        document.querySelectorAll<HTMLElement>("[data-wm-tour]"),
      )

      return (
        elements.find((element) => element.dataset.wmTour === step.target) ??
        elements.find(
          (element) => element.dataset.wmTour === step.fallbackTarget,
        ) ??
        null
      )
    }

    function openPanel(panel: HTMLDetailsElement) {
      if (panel.open) return

      if (!openedPanels.has(panel)) {
        openedPanels.set(panel, panel.open)
      }

      panel.open = true
    }

    function revealTarget(target: HTMLElement) {
      // Reveal any containing expandable panels.
      let parent = target.parentElement

      while (parent) {
        if (parent instanceof HTMLDetailsElement) {
          openPanel(parent)
        }

        parent = parent.parentElement
      }

      if (target instanceof HTMLDetailsElement) {
        openPanel(target)
      } else {
        // Screenshot and message targets wrap their own details panel.
        const panel = target.querySelector("details")

        if (panel instanceof HTMLDetailsElement) {
          openPanel(panel)
        }
      }
    }

    function updateHighlight() {
      const target = findTarget()

      if (target === highlighted) return

      clearHighlight()

      if (frame !== null) {
        window.cancelAnimationFrame(frame)
        frame = null
      }

      if (!target) return

      highlighted = target
      previousOutline = target.style.outline
      previousOffset = target.style.outlineOffset

      previousPosition = target.style.position
      previousZIndex = target.style.zIndex

      if (window.getComputedStyle(target).position === "static") {
        target.style.position = "relative"
      }

      target.style.zIndex = "41"

      // Only expand a real target, not its empty-state fallback.
      if (target.dataset.wmTour === step.target) {
        revealTarget(target)
      }

      target.style.outline = "2px solid #8bd0aa"
      target.style.outlineOffset = "6px"

      frame = window.requestAnimationFrame(() => {
        frame = null

        if (!target.isConnected) return

        const card = cardRef.current
        if (!card) return

        const targetRect = target.getBoundingClientRect()
        const cardRect = card.getBoundingClientRect()

        if (targetRect.top < 16 || targetRect.top > cardRect.top - 80) {
          window.scrollTo({
            top: Math.max(0, window.scrollY + targetRect.top - 24),
            behavior: "instant",
          })
        }
      })
    }

    const observer = new MutationObserver(updateHighlight)

    observer.observe(document.body, {
      childList: true,
      subtree: true,
    })

    updateHighlight()
    headingRef.current?.focus({ preventScroll: true })

    return () => {
      observer.disconnect()

      if (frame !== null) {
        window.cancelAnimationFrame(frame)
      }

      clearHighlight()
    }
  }, [step.id, step.target, step.fallbackTarget])

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return

      event.preventDefault()
      onPause()
    }

    document.addEventListener("keydown", handleKeyDown)

    return () => {
      document.removeEventListener("keydown", handleKeyDown)
    }
  }, [onPause])

  return (
    <>
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-40 bg-black/50"
      />

      <aside
        ref={cardRef}
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        className="fixed inset-x-4 bottom-4 z-50 max-h-[70dvh] overflow-y-auto rounded-2xl border border-primary bg-surface p-5 text-foreground shadow-2xl sm:left-auto sm:right-6 sm:w-96">
        <div className="flex items-start justify-between gap-4">
          <p className="text-xs font-medium uppercase tracking-wider text-primary">
            Getting started · {stepIndex + 1} of {totalSteps}
          </p>

          <button
            type="button"
            onClick={onPause}
            className="shrink-0 rounded-md px-2 py-1 text-xs text-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary">
            Close tour
          </button>
        </div>

        <progress
          value={stepIndex + 1}
          max={totalSteps}
          aria-label="Walkthrough progress"
          className="mt-3 h-1.5 w-full accent-primary"
        />

        <h2
          ref={headingRef}
          id={titleId}
          tabIndex={-1}
          className="mt-4 font-sans text-lg font-semibold focus:outline-none">
          {step.title}
        </h2>

        <p id={descriptionId} className="mt-2 text-sm leading-6 text-muted">
          {step.description}
        </p>

        <div className="mt-5 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onBack}
            disabled={stepIndex === 0}
            className={secondaryButtonClass}>
            Back
          </button>

          <button type="button" onClick={onNext} className={buttonClass}>
            {lastStep ? "Finish tour" : "Next"}
          </button>
        </div>

        <p className="mt-3 text-xs leading-5 text-muted">
          Explore at your own pace. No actions are required. Press Escape to
          close the tour.
        </p>
      </aside>
    </>
  )
}
