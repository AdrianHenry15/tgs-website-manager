export type WorkspaceView =
  | "overview"
  | "requests"
  | "maintenance"
  | "releases"
  | "recaps"

export type WalkthroughDestination = WorkspaceView | "account"

export type WalkthroughStep = {
  id: string
  title: string
  description: string
  destination: WalkthroughDestination
  target: string
  fallbackTarget?: string
}

export const walkthroughVersion = 1

export const walkthroughSteps = [
  {
    id: "overview",
    title: "Your website workspace",
    description:
      "This overview brings together website requests and items needing your attention. You can explore this walkthrough without submitting requests or changing any settings.",
    destination: "overview",
    target: "workspace-content",
  },
  {
    id: "new-request-button",
    title: "Start a website request",
    description:
      "Choose New request when you need a website change or want to report an issue. We'll explain the form next. You don't need to create anything during this walkthrough.",
    destination: "overview",
    target: "new-request-button",
  },
  {
    id: "client-input",
    title: "Know when we need your help",
    description:
      "Requests needing your input appear here. Open one to read the question and reply under Messages and updates. An empty list means nothing is currently waiting on you.",
    destination: "overview",
    target: "client-input",
  },
  {
    id: "latest-update",
    title: "See what went live",
    description:
      "Your latest published improvement appears here, with a screenshot when available. View update and live link opens the full record. This section stays empty until an update is published.",
    destination: "overview",
    target: "latest-update",
  },
  {
    id: "latest-recap",
    title: "Review your monthly summary",
    description:
      "Your latest published recap brings together completed work, open items, and website updates. Read recap opens the full summary. New workspaces may not have a recap yet.",
    destination: "overview",
    target: "latest-recap",
  },
  {
    id: "requests",
    title: "Describe the change you need",
    description:
      "Choose the website and request type, then enter a specific title and description. Add the page link when useful. Submit only when you're ready—nothing needs to be entered during this walkthrough.",
    destination: "requests",
    target: "request-form",
    fallbackTarget: "request-intake",
  },
  {
    id: "request-status",
    title: "Follow your request's progress",
    description:
      "Each request shows its current status, from Received through work in progress to Live. Waiting on client means we need more information from you. If no requests are listed, you can still continue this walkthrough.",
    destination: "requests",
    target: "request-card",
    fallbackTarget: "workspace-content",
  },
  {
    id: "request-details",
    title: "Review the original request",
    description:
      "Request details contains the description and any page link supplied with the request. Use it to check the original scope before adding more information.",
    destination: "requests",
    target: "request-details",
    fallbackTarget: "workspace-content",
  },
  {
    id: "request-screenshot",
    title: "Show us what you mean",
    description:
      "The Screenshot panel lets you view or attach a supporting image when uploads are available. A screenshot is useful for layout problems, incorrect content, or showing exactly where a change belongs.",
    destination: "requests",
    target: "request-screenshot",
    fallbackTarget: "workspace-content",
  },
  {
    id: "request-messages",
    title: "Keep follow-up messages on the request",
    description:
      "Messages and updates keeps questions, replies, and progress together. Add clarification here rather than creating another request for the same issue. Posting a message is optional and isn't part of completing this tour.",
    destination: "requests",
    target: "request-messages",
    fallbackTarget: "workspace-content",
  },
  {
    id: "maintenance",
    title: "See ongoing maintenance",
    description:
      "Maintenance shows monthly checks and other website work. Choose a month and filter open or completed activity. An open item is planned or unfinished work, not a completed check.",
    destination: "maintenance",
    target: "workspace-content",
  },
  {
    id: "releases",
    title: "Review published improvements",
    description:
      "Website updates records improvements published to your site. Updates can include a summary, publication date, screenshot, and a link to the live page.",
    destination: "releases",
    target: "workspace-content",
  },
  {
    id: "recaps",
    title: "Catch up on the month",
    description:
      "Monthly recaps summarize completed and open website activity. Published recaps appear here as they become available, so this section may be empty when your workspace is new.",
    destination: "recaps",
    target: "workspace-content",
  },
  {
    id: "account",
    title: "Manage your account",
    description:
      "My Account contains password settings, your maintenance agreement, and payment history. Autopay setup and payment-method changes are available to the designated billing contact when enabled.",
    destination: "account",
    target: "workspace-account",
  },
] as const satisfies readonly WalkthroughStep[]
