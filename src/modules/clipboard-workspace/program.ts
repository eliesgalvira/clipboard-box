import { Data, Effect } from "effect"

import {
  normalizeClipboardText,
  normalizeOptionalPassword,
  normalizePassword,
} from "./model"
import { ClipboardPersistence, SystemClipboard } from "./services"

export interface LoadedClipboard {
  readonly password: string
  readonly text: string
}

export class EmptyPasswordError extends Data.TaggedError(
  "EmptyPasswordError",
)<{}> {}

export const loadClipboard = Effect.fn("ClipboardWorkspace.loadClipboard")(
  function* (password: string | null) {
    const persistence = yield* ClipboardPersistence.asEffect()
    return yield* persistence.load(normalizeOptionalPassword(password))
  },
)

export const openClipboard = Effect.fn("ClipboardWorkspace.openClipboard")(
  function* (rawPassword: string) {
    const password = normalizePassword(rawPassword)

    if (password.length === 0) {
      return yield* new EmptyPasswordError()
    }

    const text = yield* loadClipboard(password)
    const persistence = yield* ClipboardPersistence.asEffect()
    yield* persistence.ensurePassword(password)
    return { password, text } satisfies LoadedClipboard
  },
)

export const saveClipboard = Effect.fn("ClipboardWorkspace.saveClipboard")(
  function* (input: { readonly password: string | null; readonly text: string }) {
    const persistence = yield* ClipboardPersistence.asEffect()
    yield* persistence.save({
      password: normalizeOptionalPassword(input.password),
      text: normalizeClipboardText(input.text),
    })
  },
)

export const copyClipboardText = Effect.fn(
  "ClipboardWorkspace.copyClipboardText",
)(function* (text: string) {
  const clipboard = yield* SystemClipboard.asEffect()
  return yield* clipboard.copyText(normalizeClipboardText(text))
})
