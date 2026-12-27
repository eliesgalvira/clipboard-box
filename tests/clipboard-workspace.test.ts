import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"

import {
  ClipboardPersistenceError,
  copyClipboardText,
  EmptyPasswordError,
  loadClipboard,
  makeClipboardPersistenceLayer,
  MAX_CLIPBOARD_LENGTH,
  openClipboard,
  runClipboardWorkspace,
  saveClipboard,
  type ClipboardWorkspacePorts,
} from "@/modules/clipboard-workspace"

const makePorts = (): {
  readonly ports: ClipboardWorkspacePorts
  readonly storage: Map<string, string>
  readonly copies: Array<string>
  readonly ensured: Array<string>
} => {
  const storage = new Map<string, string>()
  const copies: Array<string> = []
  const ensured: Array<string> = []

  return {
    ports: {
      load: async (password) => storage.get(password ?? "legacy") ?? "",
      save: async ({ password, text }) => {
        storage.set(password ?? "legacy", text)
      },
      ensurePassword: async (password) => {
        ensured.push(password)
        storage.set(password, storage.get(password) ?? "")
      },
      copyText: async (text) => {
        copies.push(text)
        return true
      },
    },
    storage,
    copies,
    ensured,
  }
}

describe("clipboard workspace", () => {
  it.effect("opens and loads password-backed clipboards", () =>
    Effect.gen(function* () {
      const { ports, storage, ensured } = makePorts()

      storage.set("secret", "saved text")

      const opened = yield* Effect.promise(() =>
        runClipboardWorkspace(ports, openClipboard(" secret ")),
      )
      const latest = yield* Effect.promise(() =>
        runClipboardWorkspace(ports, loadClipboard(opened.password)),
      )

      expect(opened).toEqual({ password: "secret", text: "saved text" })
      expect(ensured).toEqual(["secret"])
      expect(latest).toBe("saved text")
    }),
  )

  it.effect("rejects empty passwords", () =>
    Effect.gen(function* () {
      const { ports } = makePorts()

      const didReject = yield* Effect.promise(async () => {
        try {
          await runClipboardWorkspace(ports, openClipboard("   "))
          return false
        } catch (error) {
          expect(error).toBeInstanceOf(EmptyPasswordError)
          return true
        }
      })

      expect(didReject).toBe(true)
    }),
  )

  it.effect("truncates saved and copied text to the maximum length", () =>
    Effect.gen(function* () {
      const { ports, copies, storage } = makePorts()
      const oversized = "x".repeat(MAX_CLIPBOARD_LENGTH + 50)

      yield* Effect.promise(() =>
        runClipboardWorkspace(
          ports,
          saveClipboard({
            password: "secret",
            text: oversized,
          }),
        ),
      )
      const copied = yield* Effect.promise(() =>
        runClipboardWorkspace(ports, copyClipboardText(oversized)),
      )

      expect(copied).toBe(true)
      expect(storage.get("secret")).toHaveLength(MAX_CLIPBOARD_LENGTH)
      expect(copies[0]).toHaveLength(MAX_CLIPBOARD_LENGTH)
    }),
  )

  it.effect("opens a clipboard atomically without ensuring a row on load failure", () =>
    Effect.gen(function* () {
      const { ports, storage, ensured } = makePorts()
      storage.set("beta", "beta original")

      const opened = yield* openClipboard(" beta ").pipe(
        Effect.provide(makeClipboardPersistenceLayer(ports)),
      )
      expect(opened).toEqual({ password: "beta", text: "beta original" })
      expect(ensured).toEqual(["beta"])

      const ensuredOnFailure: Array<string> = []
      let loadAttempts = 0
      const failingLoadPorts: ClipboardWorkspacePorts = {
        ...ports,
        load: async () => {
          loadAttempts += 1
          throw new Error("read failed")
        },
        ensurePassword: async (password) => {
          ensuredOnFailure.push(password)
        },
      }

      const loadError = yield* openClipboard("gamma").pipe(
        Effect.flip,
        Effect.provide(makeClipboardPersistenceLayer(failingLoadPorts)),
      )
      expect(loadError).toBeInstanceOf(ClipboardPersistenceError)
      if (loadError instanceof ClipboardPersistenceError) {
        expect(loadError.operation).toBe("load")
      }
      expect(loadAttempts).toBe(1)
      expect(ensuredOnFailure).toEqual([])

      const failingEnsurePorts: ClipboardWorkspacePorts = {
        ...ports,
        ensurePassword: async () => {
          throw new Error("ensure failed")
        },
      }
      const ensureError = yield* openClipboard("beta").pipe(
        Effect.flip,
        Effect.provide(makeClipboardPersistenceLayer(failingEnsurePorts)),
      )
      expect(ensureError).toBeInstanceOf(ClipboardPersistenceError)
      if (ensureError instanceof ClipboardPersistenceError) {
        expect(ensureError.operation).toBe("ensurePassword")
      }

      const emptyError = yield* openClipboard("   ").pipe(
        Effect.flip,
        Effect.provide(makeClipboardPersistenceLayer(failingLoadPorts)),
      )
      expect(emptyError).toBeInstanceOf(EmptyPasswordError)
      expect(loadAttempts).toBe(1)
    }),
  )
})
