import type { MutableRef } from "preact/hooks"
import { useEffect, useRef, useState } from "preact/hooks"

import {
  copyClipboardText,
  EmptyPasswordError,
  loadClipboard,
  normalizeClipboardText,
  normalizeOptionalPassword,
  normalizePassword,
  openClipboard,
  PASSWORD_STORAGE_KEY,
  runClipboardWorkspace,
  saveClipboard,
  type ClipboardWorkspacePorts,
} from "@/modules/clipboard-workspace"

type FeedbackState = "idle" | "running" | "done"
type FeedbackKey = "copy" | "query" | "save"

type ClipboardSession =
  | { readonly status: "empty" }
  | { readonly status: "loading"; readonly password: string }
  | { readonly status: "load-error"; readonly password: string }
  | {
      readonly status: "ready"
      readonly password: string
      readonly text: string
    }

const SUCCESS_FEEDBACK_MS: Record<FeedbackKey, number> = {
  copy: 1600,
  query: 900,
  save: 900,
}

const INITIAL_LOAD_ERROR =
  "Could not load clipboard. Retry with Query or change password."
const LOAD_ERROR = "Could not load clipboard."
const SAVE_ERROR = "Could not save clipboard."
const EMPTY_PASSWORD_ERROR = "Enter a password."

const readStoredPassword = (): string | null => {
  const stored =
    typeof window === "undefined"
      ? null
      : window.localStorage.getItem(PASSWORD_STORAGE_KEY)

  return normalizeOptionalPassword(stored)
}

const storePassword = (password: string | null): void => {
  if (typeof window === "undefined") {
    return
  }

  if (password === null) {
    window.localStorage.removeItem(PASSWORD_STORAGE_KEY)
    return
  }

  window.localStorage.setItem(PASSWORD_STORAGE_KEY, password)
}

export interface ClipboardBoxController {
  readonly inputRef: MutableRef<HTMLTextAreaElement | null>
  readonly passwordInputRef: MutableRef<HTMLInputElement | null>
  readonly text: string
  readonly isLoaded: boolean
  readonly isQuerying: boolean
  readonly isSavingPassword: boolean
  readonly showPasswordInput: boolean
  readonly pendingPassword: string
  readonly password: string | null
  readonly errorMessage: string | null
  readonly passwordError: string | null
  readonly copyFeedback: FeedbackState
  readonly queryFeedback: FeedbackState
  readonly saveFeedback: FeedbackState
  readonly setText: (value: string) => void
  readonly setPendingPassword: (value: string) => void
  readonly togglePasswordInput: () => void
  readonly queryLabel: string
  readonly copyLabel: string
  readonly saveLabel: string
  readonly queryLoading: boolean
  readonly saveLoading: boolean
  readonly onSave: () => Promise<void>
  readonly onQuery: () => Promise<void>
  readonly onCopy: () => Promise<void>
  readonly onSubmitPassword: () => Promise<void>
}

export const useClipboardBoxController = (
  ports: ClipboardWorkspacePorts,
): ClipboardBoxController => {
  const portsRef = useRef(ports)
  portsRef.current = ports

  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const passwordInputRef = useRef<HTMLInputElement | null>(null)
  const feedbackTimeouts = useRef<Partial<Record<FeedbackKey, number>>>({})

  const [session, setSessionState] = useState<ClipboardSession>(() => {
    const storedPassword = readStoredPassword()
    return storedPassword === null
      ? { status: "empty" }
      : { status: "loading", password: storedPassword }
  })
  const sessionRef = useRef<ClipboardSession>(session)
  sessionRef.current = session

  const [isQuerying, setIsQueryingState] = useState<boolean>(
    () => session.status === "loading",
  )
  const isQueryingRef = useRef<boolean>(isQuerying)

  const [isSavingPassword, setIsSavingPasswordState] = useState<boolean>(false)
  const isSavingPasswordRef = useRef<boolean>(false)
  const isSavingRef = useRef<boolean>(false)

  const [showPasswordInput, setShowPasswordInput] = useState<boolean>(false)
  const showPasswordInputRef = useRef<boolean>(showPasswordInput)
  showPasswordInputRef.current = showPasswordInput
  const [pendingPassword, setPendingPassword] = useState<string>("")
  const [sessionError, setSessionError] = useState<string | null>(null)
  const [switchError, setSwitchError] = useState<string | null>(null)
  const [copyFeedback, setCopyFeedback] = useState<FeedbackState>("idle")
  const [queryFeedback, setQueryFeedback] = useState<FeedbackState>("idle")
  const [saveFeedback, setSaveFeedback] = useState<FeedbackState>("idle")

  const mountedRef = useRef<boolean>(true)
  const sessionGenerationRef = useRef<number>(0)
  const loadRequestIdRef = useRef<number>(0)
  const switchRequestIdRef = useRef<number>(0)

  const commitSession = (next: ClipboardSession) => {
    sessionRef.current = next
    setSessionState(next)
  }

  const setQuerying = (next: boolean) => {
    isQueryingRef.current = next
    setIsQueryingState(next)
  }

  const setSavingPassword = (next: boolean) => {
    isSavingPasswordRef.current = next
    setIsSavingPasswordState(next)
  }

  const clearFeedbackTimer = (key: FeedbackKey) => {
    const timeout = feedbackTimeouts.current[key]

    if (timeout !== undefined) {
      window.clearTimeout(timeout)
      delete feedbackTimeouts.current[key]
    }
  }

  const settleFeedback = (
    key: FeedbackKey,
    setState: (value: FeedbackState) => void,
  ) => {
    clearFeedbackTimer(key)
    setState("done")
    feedbackTimeouts.current[key] = window.setTimeout(() => {
      setState("idle")
      delete feedbackTimeouts.current[key]
    }, SUCCESS_FEEDBACK_MS[key])
  }

  const resetFeedback = (
    key: FeedbackKey,
    setState: (value: FeedbackState) => void,
  ) => {
    clearFeedbackTimer(key)
    setState("idle")
  }

  const focusEditor = () => {
    if (sessionRef.current.status === "ready" && !showPasswordInputRef.current) {
      inputRef.current?.focus()
    }
  }

  const setText = (value: string) => {
    const current = sessionRef.current
    if (
      current.status !== "ready" ||
      isQueryingRef.current ||
      isSavingPasswordRef.current
    ) {
      return
    }

    commitSession({
      ...current,
      text: normalizeClipboardText(value),
    })
    setSessionError(null)
  }

  const loadActivePassword = async (
    targetPassword: string,
    options: { readonly manual: boolean },
  ) => {
    const generation = sessionGenerationRef.current
    const loadId = ++loadRequestIdRef.current

    setSessionError(null)
    setQuerying(true)

    if (options.manual) {
      clearFeedbackTimer("query")
      setQueryFeedback("running")
    }

    if (sessionRef.current.status === "load-error") {
      commitSession({ status: "loading", password: targetPassword })
    }

    const isCurrent = () =>
      mountedRef.current &&
      sessionGenerationRef.current === generation &&
      loadRequestIdRef.current === loadId

    try {
      const latest = await runClipboardWorkspace(
        portsRef.current,
        loadClipboard(targetPassword),
      )

      if (!isCurrent()) {
        return
      }

      commitSession({
        status: "ready",
        password: targetPassword,
        text: latest,
      })
      setSessionError(null)
      if (options.manual) {
        resetFeedback("query", setQueryFeedback)
      }
      setQuerying(false)
      if (options.manual) {
        focusEditor()
      }
    } catch (error) {
      console.error(error)

      if (!isCurrent()) {
        return
      }

      const wasInitialLoad = sessionRef.current.status === "loading"
      if (wasInitialLoad) {
        commitSession({ status: "load-error", password: targetPassword })
      }
      setSessionError(wasInitialLoad ? INITIAL_LOAD_ERROR : LOAD_ERROR)
      if (options.manual) {
        resetFeedback("query", setQueryFeedback)
      }
      setQuerying(false)
      if (options.manual && !wasInitialLoad) {
        focusEditor()
      }
    }
  }

  useEffect(() => {
    mountedRef.current = true
    const initial = sessionRef.current

    if (initial.status === "loading") {
      void loadActivePassword(initial.password, { manual: false })
    }

    return () => {
      mountedRef.current = false
      sessionGenerationRef.current += 1
      switchRequestIdRef.current += 1
      clearFeedbackTimer("copy")
      clearFeedbackTimer("query")
      clearFeedbackTimer("save")
    }
  }, [])

  const onSave = async () => {
    const current = sessionRef.current
    if (
      current.status !== "ready" ||
      isQueryingRef.current ||
      isSavingPasswordRef.current ||
      isSavingRef.current
    ) {
      return
    }

    const generation = sessionGenerationRef.current
    const snapshot = {
      password: current.password,
      text: current.text,
    }

    isSavingRef.current = true
    setSessionError(null)
    clearFeedbackTimer("save")
    setSaveFeedback("running")

    try {
      await runClipboardWorkspace(portsRef.current, saveClipboard(snapshot))
      if (!mountedRef.current || sessionGenerationRef.current !== generation) {
        return
      }
      settleFeedback("save", setSaveFeedback)
    } catch (error) {
      console.error(error)
      if (!mountedRef.current || sessionGenerationRef.current !== generation) {
        return
      }
      resetFeedback("save", setSaveFeedback)
      setSessionError(SAVE_ERROR)
    } finally {
      if (sessionGenerationRef.current === generation) {
        isSavingRef.current = false
      }
    }
  }

  const onQuery = async () => {
    const current = sessionRef.current
    if (
      current.status === "empty" ||
      isQueryingRef.current ||
      isSavingPasswordRef.current ||
      isSavingRef.current
    ) {
      return
    }

    await loadActivePassword(current.password, { manual: true })
  }

  const onCopy = async () => {
    const current = sessionRef.current
    if (
      current.status !== "ready" ||
      isQueryingRef.current ||
      isSavingPasswordRef.current
    ) {
      return
    }

    const generation = sessionGenerationRef.current
    const textToCopy = current.text

    clearFeedbackTimer("copy")
    setCopyFeedback("running")

    try {
      const didCopy = await runClipboardWorkspace(
        portsRef.current,
        copyClipboardText(textToCopy),
      )

      if (!mountedRef.current || sessionGenerationRef.current !== generation) {
        return
      }

      if (didCopy) {
        settleFeedback("copy", setCopyFeedback)
      } else {
        resetFeedback("copy", setCopyFeedback)
      }
    } catch (error) {
      console.error(error)
      if (!mountedRef.current || sessionGenerationRef.current !== generation) {
        return
      }
      resetFeedback("copy", setCopyFeedback)
    } finally {
      if (mountedRef.current && sessionGenerationRef.current === generation) {
        focusEditor()
      }
    }
  }

  const onSubmitPassword = async () => {
    if (isSavingPasswordRef.current || isSavingRef.current) {
      return
    }

    const rawPassword = pendingPassword
    const normalized = normalizePassword(rawPassword)
    const current = sessionRef.current

    if (current.status === "ready" && current.password === normalized) {
      setSwitchError(null)
      setShowPasswordInput(false)
      setPendingPassword("")
      return
    }

    const switchId = ++switchRequestIdRef.current

    setSavingPassword(true)
    setSwitchError(null)

    try {
      const loaded = await runClipboardWorkspace(
        portsRef.current,
        openClipboard(rawPassword),
      )

      if (!mountedRef.current || switchRequestIdRef.current !== switchId) {
        return
      }

      sessionGenerationRef.current += 1
      loadRequestIdRef.current += 1
      isSavingRef.current = false
      setQuerying(false)
      resetFeedback("query", setQueryFeedback)
      resetFeedback("save", setSaveFeedback)
      resetFeedback("copy", setCopyFeedback)

      storePassword(loaded.password)
      commitSession({
        status: "ready",
        password: loaded.password,
        text: loaded.text,
      })
      setSessionError(null)
      setSwitchError(null)
      setShowPasswordInput(false)
      setPendingPassword("")
    } catch (error) {
      console.error(error)
      if (!mountedRef.current || switchRequestIdRef.current !== switchId) {
        return
      }
      setSwitchError(
        error instanceof EmptyPasswordError ? EMPTY_PASSWORD_ERROR : LOAD_ERROR,
      )
    } finally {
      if (switchRequestIdRef.current === switchId) {
        isSavingPasswordRef.current = false
        if (mountedRef.current) {
          setIsSavingPasswordState(false)
        }
      }
    }
  }

  const togglePasswordInput = () => {
    setShowPasswordInput((open) => {
      const nextOpen = !open
      if (!nextOpen) {
        setSwitchError(null)
      }
      return nextOpen
    })
  }

  const password = session.status === "empty" ? null : session.password
  const isLoaded = session.status === "ready"
  const text = session.status === "ready" ? session.text : ""
  const errorMessage = sessionError
  const passwordError = showPasswordInput ? switchError : null

  return {
    inputRef,
    passwordInputRef,
    text,
    isLoaded,
    isQuerying,
    isSavingPassword,
    showPasswordInput,
    pendingPassword,
    password,
    errorMessage,
    passwordError,
    copyFeedback,
    queryFeedback,
    saveFeedback,
    setText,
    setPendingPassword,
    togglePasswordInput,
    queryLabel: queryFeedback === "running" ? "Loading" : "Query",
    copyLabel:
      copyFeedback === "running"
        ? "Copying"
        : copyFeedback === "done"
          ? "Copied"
          : "Copy",
    saveLabel:
      saveFeedback === "running"
        ? "Saving"
        : saveFeedback === "done"
          ? "Saved"
          : "Save",
    queryLoading: queryFeedback === "running",
    saveLoading: saveFeedback === "running",
    onSave,
    onQuery,
    onCopy,
    onSubmitPassword,
  }
}
