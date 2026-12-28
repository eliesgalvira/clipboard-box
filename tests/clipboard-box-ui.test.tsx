import { act, render, screen, waitFor } from "@testing-library/preact"
import userEvent from "@testing-library/user-event"
import { describe, expect, it, vi } from "@effect/vitest"
import { Effect } from "effect"
import { useEffect } from "preact/hooks"

import { ClipboardBoxApp } from "@/features/clipboard-box"
import { useClipboardBoxController } from "@/features/clipboard-box/controller"
import {
  PASSWORD_STORAGE_KEY,
  type ClipboardWorkspacePorts,
} from "@/modules/clipboard-workspace"

const makePorts = (): ClipboardWorkspacePorts => {
  const storage = new Map<string, string>()

  return {
    load: async (password) => storage.get(password ?? "legacy") ?? "",
    save: async ({ password, text }) => {
      storage.set(password ?? "legacy", text)
    },
    ensurePassword: async (password) => {
      storage.set(password, storage.get(password) ?? "")
    },
    copyText: async () => true,
  }
}

const Harness = ({ ports }: { readonly ports: ClipboardWorkspacePorts }) => {
  const controller = useClipboardBoxController(ports)

  useEffect(() => {
    if (controller.showPasswordInput) {
      controller.passwordInputRef.current?.focus()
    }
  }, [controller.passwordInputRef, controller.showPasswordInput])

  useEffect(() => {
    if (controller.password && !controller.showPasswordInput) {
      controller.inputRef.current?.focus()
    }
  }, [controller.inputRef, controller.password, controller.showPasswordInput])

  return (
    <div>
      <button type="button" onClick={controller.togglePasswordInput}>
        Toggle Password
      </button>
      {controller.showPasswordInput && (
        <input
          ref={controller.passwordInputRef}
          aria-label="Password"
          value={controller.pendingPassword}
          onInput={(event) =>
            controller.setPendingPassword(
              (event.target as HTMLInputElement).value,
            )
          }
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              void controller.onSubmitPassword()
            }
          }}
        />
      )}
      <textarea
        ref={controller.inputRef}
        aria-label="Clipboard text"
        disabled={!controller.password}
        value={controller.text}
        onInput={(event) =>
          controller.setText((event.target as HTMLTextAreaElement).value)
        }
      />
    </div>
  )
}

describe("clipboard box controller ui", () => {
  it.effect("keeps password input focus and then restores editor focus after password activation", () =>
    Effect.gen(function* () {
      render(<Harness ports={makePorts()} />)

      const user = userEvent.setup()
      yield* Effect.promise(() =>
        user.click(screen.getByRole("button", { name: "Toggle Password" })),
      )

      const passwordInput = screen.getByLabelText("Password")
      expect(document.activeElement).toBe(passwordInput)

      yield* Effect.promise(() => user.keyboard("secret"))
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }))
      expect(document.activeElement).toBe(passwordInput)

      yield* Effect.promise(() => user.keyboard("{Enter}"))

      const editor = screen.getByLabelText("Clipboard text") as HTMLTextAreaElement
      yield* Effect.promise(() =>
        waitFor(() => {
          expect(editor.disabled).toBe(false)
          expect(document.activeElement).toBe(editor)
        }),
      )
    }),
  )

  it.effect("keeps previous note and selection intact when switching to another password fails to load, then allows retry", () =>
    Effect.gen(function* () {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
      try {
        const storage = new Map<string, string>([
          ["alpha", "alpha note"],
          ["beta", "beta original"],
        ])
        const saves: Array<{ readonly password: string | null; readonly text: string }> = []
        let failBetaLoad = true

        const ports: ClipboardWorkspacePorts = {
          load: async (password) => {
            if (password === "beta" && failBetaLoad) {
              throw new Error("beta read failed")
            }
            return storage.get(password ?? "legacy") ?? ""
          },
          save: async ({ password, text }) => {
            saves.push({ password, text })
            storage.set(password ?? "legacy", text)
          },
          ensurePassword: async (password) => {
            storage.set(password, storage.get(password) ?? "")
          },
          copyText: async () => true,
        }

        window.localStorage.setItem(PASSWORD_STORAGE_KEY, "alpha")
        render(<ClipboardBoxApp ports={ports} />)

        const editor = screen.getByLabelText("Clipboard text") as HTMLTextAreaElement
        yield* Effect.promise(() =>
          waitFor(() => {
            expect(editor.disabled).toBe(false)
            expect(editor.value).toBe("alpha note")
          }),
        )

        const user = userEvent.setup()
        yield* Effect.promise(() =>
          user.click(screen.getByRole("button", { name: "Change password" })),
        )
        const passwordInput = screen.getByPlaceholderText(
          "Enter password",
        ) as HTMLInputElement
        yield* Effect.promise(() => user.type(passwordInput, "beta"))
        yield* Effect.promise(() =>
          user.click(screen.getByRole("button", { name: "Enter" })),
        )

        yield* Effect.promise(() =>
          waitFor(() => {
            expect(screen.getByRole("alert")).toBeTruthy()
            expect(document.activeElement).toBe(passwordInput)
          }),
        )

        expect(window.localStorage.getItem(PASSWORD_STORAGE_KEY)).toBe("alpha")
        expect(editor.value).toBe("alpha note")

        yield* Effect.promise(() => user.clear(editor))
        yield* Effect.promise(() => user.type(editor, "alpha edited"))
        yield* Effect.promise(() =>
          user.click(screen.getByRole("button", { name: "Save" })),
        )

        yield* Effect.promise(() =>
          waitFor(() => {
            expect(saves).toEqual([{ password: "alpha", text: "alpha edited" }])
            expect(storage.get("beta")).toBe("beta original")
            expect(storage.get("alpha")).toBe("alpha edited")
          }),
        )

        // Retry switching to beta once reads recover
        failBetaLoad = false
        yield* Effect.promise(() =>
          user.click(screen.getByRole("button", { name: "Enter" })),
        )

        yield* Effect.promise(() =>
          waitFor(() => {
            expect(editor.value).toBe("beta original")
            expect(window.localStorage.getItem(PASSWORD_STORAGE_KEY)).toBe("beta")
            expect(screen.queryByRole("alert")).toBeNull()
          }),
        )

        yield* Effect.promise(() => user.clear(editor))
        yield* Effect.promise(() => user.type(editor, "beta updated"))
        yield* Effect.promise(() =>
          user.click(screen.getByRole("button", { name: "Save" })),
        )

        yield* Effect.promise(() =>
          waitFor(() => {
            expect(saves).toEqual([
              { password: "alpha", text: "alpha edited" },
              { password: "beta", text: "beta updated" },
            ])
            expect(storage.get("beta")).toBe("beta updated")
            expect(storage.get("alpha")).toBe("alpha edited")
          }),
        )
      } finally {
        consoleError.mockRestore()
      }
    }),
  )

  it.effect("blocks editing and saving after an initial load failure until Query succeeds", () =>
    Effect.gen(function* () {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
      try {
        const storage = new Map<string, string>([["alpha", "alpha original"]])
        let failAlphaLoad = true

        const ports: ClipboardWorkspacePorts = {
          load: async (password) => {
            if (password === "alpha" && failAlphaLoad) {
              throw new Error("initial read failed")
            }
            return storage.get(password ?? "legacy") ?? ""
          },
          save: async ({ password, text }) => {
            storage.set(password ?? "legacy", text)
          },
          ensurePassword: async (password) => {
            storage.set(password, storage.get(password) ?? "")
          },
          copyText: async () => true,
        }

        window.localStorage.setItem(PASSWORD_STORAGE_KEY, "alpha")
        render(<ClipboardBoxApp ports={ports} />)

        const editor = screen.getByLabelText("Clipboard text") as HTMLTextAreaElement
        const saveButton = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement
        const queryButton = screen.getByRole("button", { name: "Query" }) as HTMLButtonElement
        const copyButton = screen.getByRole("button", { name: "Copy" }) as HTMLButtonElement

        yield* Effect.promise(() =>
          waitFor(() => {
            expect(screen.getByRole("alert")).toBeTruthy()
          }),
        )

        expect(editor.disabled).toBe(true)
        expect(editor.value).toBe("")
        expect(saveButton.disabled).toBe(true)
        expect(copyButton.disabled).toBe(true)
        expect(queryButton.disabled).toBe(false)
        expect(storage.get("alpha")).toBe("alpha original")

        // Retry with Query once reads recover
        failAlphaLoad = false
        const user = userEvent.setup()
        yield* Effect.promise(() => user.click(queryButton))

        yield* Effect.promise(() =>
          waitFor(() => {
            expect(editor.disabled).toBe(false)
            expect(editor.value).toBe("alpha original")
            expect(saveButton.disabled).toBe(false)
            expect(screen.queryByRole("alert")).toBeNull()
          }),
        )
      } finally {
        consoleError.mockRestore()
      }
    }),
  )

  it.effect("ignores a late stale load when switching to another password succeeds first", () =>
    Effect.gen(function* () {
      const storage = new Map<string, string>([
        ["alpha", "alpha note"],
        ["beta", "beta original"],
      ])
      const saves: Array<{ readonly password: string | null; readonly text: string }> = []
      let resolveAlphaLoad: ((value: string) => void) | undefined
      let alphaLoadPromise: Promise<string> | undefined

      const ports: ClipboardWorkspacePorts = {
        load: async (password) => {
          if (password === "alpha") {
            alphaLoadPromise = new Promise<string>((resolve) => {
              resolveAlphaLoad = resolve
            })
            return await alphaLoadPromise
          }
          return storage.get(password ?? "legacy") ?? ""
        },
        save: async ({ password, text }) => {
          saves.push({ password, text })
          storage.set(password ?? "legacy", text)
        },
        ensurePassword: async (password) => {
          storage.set(password, storage.get(password) ?? "")
        },
        copyText: async () => true,
      }

      window.localStorage.setItem(PASSWORD_STORAGE_KEY, "alpha")
      render(<ClipboardBoxApp ports={ports} />)

      const editor = screen.getByLabelText("Clipboard text") as HTMLTextAreaElement
      const saveButton = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement
      expect(editor.disabled).toBe(true)
      expect(saveButton.disabled).toBe(true)

      const user = userEvent.setup()
      yield* Effect.promise(() =>
        user.click(screen.getByRole("button", { name: "Change password" })),
      )
      yield* Effect.promise(() =>
        user.type(screen.getByPlaceholderText("Enter password"), "beta"),
      )
      yield* Effect.promise(() =>
        user.click(screen.getByRole("button", { name: "Enter" })),
      )

      yield* Effect.promise(() =>
        waitFor(() => {
          expect(editor.disabled).toBe(false)
          expect(editor.value).toBe("beta original")
          expect(window.localStorage.getItem(PASSWORD_STORAGE_KEY)).toBe("beta")
        }),
      )

      // Now let the superseded initial alpha read resolve late and flush updates
      yield* Effect.promise(() =>
        act(async () => {
          resolveAlphaLoad?.("alpha note")
          await alphaLoadPromise
        }),
      )

      expect(editor.value).toBe("beta original")

      yield* Effect.promise(() => user.clear(editor))
      yield* Effect.promise(() => user.type(editor, "beta edited"))
      yield* Effect.promise(() => user.click(saveButton))
      yield* Effect.promise(() =>
        waitFor(() => {
          expect(saves).toEqual([{ password: "beta", text: "beta edited" }])
          expect(storage.get("beta")).toBe("beta edited")
          expect(storage.get("alpha")).toBe("alpha note")
        }),
      )
    }),
  )

  it.effect("preserves unsaved edits when re-entering the active password", () =>
    Effect.gen(function* () {
      const storage = new Map<string, string>([["alpha", "alpha note"]])
      let loadCount = 0

      const ports: ClipboardWorkspacePorts = {
        load: async (password) => {
          loadCount += 1
          return storage.get(password ?? "legacy") ?? ""
        },
        save: async ({ password, text }) => {
          storage.set(password ?? "legacy", text)
        },
        ensurePassword: async (password) => {
          storage.set(password, storage.get(password) ?? "")
        },
        copyText: async () => true,
      }

      window.localStorage.setItem(PASSWORD_STORAGE_KEY, "alpha")
      render(<ClipboardBoxApp ports={ports} />)

      const editor = screen.getByLabelText("Clipboard text") as HTMLTextAreaElement
      yield* Effect.promise(() =>
        waitFor(() => {
          expect(editor.disabled).toBe(false)
          expect(editor.value).toBe("alpha note")
        }),
      )

      const user = userEvent.setup()
      yield* Effect.promise(() => user.clear(editor))
      yield* Effect.promise(() => user.type(editor, "alpha unsaved draft"))

      yield* Effect.promise(() =>
        user.click(screen.getByRole("button", { name: "Change password" })),
      )
      yield* Effect.promise(() =>
        user.type(screen.getByPlaceholderText("Enter password"), " alpha "),
      )
      yield* Effect.promise(() =>
        user.click(screen.getByRole("button", { name: "Enter" })),
      )

      yield* Effect.promise(() =>
        waitFor(() => {
          expect(screen.queryByPlaceholderText("Enter password")).toBeNull()
        }),
      )

      expect(editor.value).toBe("alpha unsaved draft")
      expect(loadCount).toBe(1)
    }),
  )

  it.effect("keeps a failed password switch alert visible when an older load resolves afterward", () =>
    Effect.gen(function* () {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
      try {
        const storage = new Map<string, string>([
          ["alpha", "alpha note"],
          ["beta", "beta original"],
        ])
        let resolveAlphaLoad: ((value: string) => void) | undefined
        let alphaLoadPromise: Promise<string> | undefined

        const ports: ClipboardWorkspacePorts = {
          load: async (password) => {
            if (password === "alpha") {
              alphaLoadPromise = new Promise<string>((resolve) => {
                resolveAlphaLoad = resolve
              })
              return await alphaLoadPromise
            }
            throw new Error("beta read failed")
          },
          save: async ({ password, text }) => {
            storage.set(password ?? "legacy", text)
          },
          ensurePassword: async (password) => {
            storage.set(password, storage.get(password) ?? "")
          },
          copyText: async () => true,
        }

        window.localStorage.setItem(PASSWORD_STORAGE_KEY, "alpha")
        render(<ClipboardBoxApp ports={ports} />)

        const editor = screen.getByLabelText("Clipboard text") as HTMLTextAreaElement
        const user = userEvent.setup()

        yield* Effect.promise(() =>
          user.click(screen.getByRole("button", { name: "Change password" })),
        )
        yield* Effect.promise(() =>
          user.type(screen.getByPlaceholderText("Enter password"), "beta"),
        )
        yield* Effect.promise(() =>
          user.click(screen.getByRole("button", { name: "Enter" })),
        )

        yield* Effect.promise(() =>
          waitFor(() => {
            expect(screen.getByRole("alert")).toBeTruthy()
          }),
        )

        // Older initial load of alpha finishes after beta's switch already failed
        yield* Effect.promise(() =>
          act(async () => {
            resolveAlphaLoad?.("alpha note")
            await alphaLoadPromise
          }),
        )

        yield* Effect.promise(() =>
          waitFor(() => {
            expect(editor.disabled).toBe(false)
            expect(editor.value).toBe("alpha note")
          }),
        )

        expect(screen.getByRole("alert")).toBeTruthy()
        expect(
          (screen.getByPlaceholderText("Enter password") as HTMLInputElement).value,
        ).toBe("beta")
      } finally {
        consoleError.mockRestore()
      }
    }),
  )

  it.effect("blocks Query while a Save is in flight so stale reads cannot replace saved edits", () =>
    Effect.gen(function* () {
      const storage = new Map<string, string>([["alpha", "v1"]])
      let resolveSave: (() => void) | undefined
      let savePromise: Promise<void> | undefined
      let loadCalls = 0

      const ports: ClipboardWorkspacePorts = {
        load: async (password) => {
          loadCalls += 1
          return storage.get(password ?? "legacy") ?? ""
        },
        save: async ({ password, text }) => {
          savePromise = new Promise<void>((resolve) => {
            resolveSave = () => {
              storage.set(password ?? "legacy", text)
              resolve()
            }
          })
          return await savePromise
        },
        ensurePassword: async (password) => {
          storage.set(password, storage.get(password) ?? "")
        },
        copyText: async () => true,
      }

      window.localStorage.setItem(PASSWORD_STORAGE_KEY, "alpha")
      render(<ClipboardBoxApp ports={ports} />)

      const editor = screen.getByLabelText("Clipboard text") as HTMLTextAreaElement
      const queryButton = screen.getByRole("button", { name: "Query" }) as HTMLButtonElement
      const saveButton = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement

      yield* Effect.promise(() =>
        waitFor(() => {
          expect(editor.disabled).toBe(false)
          expect(editor.value).toBe("v1")
        }),
      )

      const user = userEvent.setup()
      yield* Effect.promise(() => user.clear(editor))
      yield* Effect.promise(() => user.type(editor, "v2"))
      yield* Effect.promise(() => user.click(saveButton))

      yield* Effect.promise(() =>
        waitFor(() => {
          expect(queryButton.disabled).toBe(true)
          expect(saveButton.disabled).toBe(true)
        }),
      )
      expect(loadCalls).toBe(1)

      yield* Effect.promise(() =>
        act(async () => {
          resolveSave?.()
          await savePromise
        }),
      )

      yield* Effect.promise(() =>
        waitFor(() => {
          expect(queryButton.disabled).toBe(false)
          expect(storage.get("alpha")).toBe("v2")
        }),
      )

      // Manual Query after Save settles does not rewrite localStorage selection
      window.localStorage.setItem(PASSWORD_STORAGE_KEY, "other-tab")
      yield* Effect.promise(() => user.click(queryButton))

      yield* Effect.promise(() =>
        waitFor(() => {
          expect(loadCalls).toBe(2)
          expect(editor.value).toBe("v2")
        }),
      )
      expect(window.localStorage.getItem(PASSWORD_STORAGE_KEY)).toBe("other-tab")
    }),
  )

  it.effect("preserves the loaded note and surfaces an error when manual Query fails", () =>
    Effect.gen(function* () {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
      try {
        const storage = new Map<string, string>([["alpha", "alpha note"]])
        let failQuery = false

        const ports: ClipboardWorkspacePorts = {
          load: async (password) => {
            if (failQuery) {
              throw new Error("refresh failed")
            }
            return storage.get(password ?? "legacy") ?? ""
          },
          save: async ({ password, text }) => {
            storage.set(password ?? "legacy", text)
          },
          ensurePassword: async (password) => {
            storage.set(password, storage.get(password) ?? "")
          },
          copyText: async () => true,
        }

        window.localStorage.setItem(PASSWORD_STORAGE_KEY, "alpha")
        render(<ClipboardBoxApp ports={ports} />)

        const editor = screen.getByLabelText("Clipboard text") as HTMLTextAreaElement
        yield* Effect.promise(() =>
          waitFor(() => {
            expect(editor.disabled).toBe(false)
            expect(editor.value).toBe("alpha note")
          }),
        )

        const user = userEvent.setup()
        yield* Effect.promise(() => user.clear(editor))
        yield* Effect.promise(() => user.type(editor, "alpha draft"))

        failQuery = true
        yield* Effect.promise(() =>
          user.click(screen.getByRole("button", { name: "Query" })),
        )

        yield* Effect.promise(() =>
          waitFor(() => {
            expect(screen.getByRole("alert")).toBeTruthy()
          }),
        )

        expect(editor.disabled).toBe(false)
        expect(editor.value).toBe("alpha draft")

        yield* Effect.promise(() =>
          user.click(screen.getByRole("button", { name: "Save" })),
        )

        yield* Effect.promise(() =>
          waitFor(() => {
            expect(storage.get("alpha")).toBe("alpha draft")
            expect(screen.queryByRole("alert")).toBeNull()
          }),
        )
      } finally {
        consoleError.mockRestore()
      }
    }),
  )

  it.effect("blocks password switching during a deferred Save and keeps both switch and save errors visible independently", () =>
    Effect.gen(function* () {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
      try {
        const storage = new Map<string, string>([
          ["alpha", "alpha note"],
          ["beta", "beta original"],
        ])
        let rejectSave: ((reason: Error) => void) | undefined
        let savePromise: Promise<void> | undefined

        const ports: ClipboardWorkspacePorts = {
          load: async (password) => {
            if (password === "beta") {
              throw new Error("beta read failed")
            }
            return storage.get(password ?? "legacy") ?? ""
          },
          save: async () => {
            savePromise = new Promise<void>((_resolve, reject) => {
              rejectSave = reject
            })
            return await savePromise
          },
          ensurePassword: async (password) => {
            storage.set(password, storage.get(password) ?? "")
          },
          copyText: async () => true,
        }

        window.localStorage.setItem(PASSWORD_STORAGE_KEY, "alpha")
        render(<ClipboardBoxApp ports={ports} />)

        const editor = screen.getByLabelText("Clipboard text") as HTMLTextAreaElement
        yield* Effect.promise(() =>
          waitFor(() => {
            expect(editor.disabled).toBe(false)
            expect(editor.value).toBe("alpha note")
          }),
        )

        const user = userEvent.setup()
        yield* Effect.promise(() =>
          user.click(screen.getByRole("button", { name: "Change password" })),
        )
        const passwordInput = screen.getByPlaceholderText(
          "Enter password",
        ) as HTMLInputElement
        const enterButton = screen.getByRole("button", {
          name: "Enter",
        }) as HTMLButtonElement

        yield* Effect.promise(() => user.type(passwordInput, "beta"))
        yield* Effect.promise(() => user.click(enterButton))

        yield* Effect.promise(() =>
          waitFor(() => {
            expect(screen.getByRole("alert").textContent).toBe(
              "Could not load clipboard.",
            )
          }),
        )

        yield* Effect.promise(() => user.clear(editor))
        yield* Effect.promise(() => user.type(editor, "alpha unsaved"))
        yield* Effect.promise(() =>
          user.click(screen.getByRole("button", { name: "Save" })),
        )

        const toggleButton = screen.getByRole("button", {
          name: "Hide password",
        }) as HTMLButtonElement

        yield* Effect.promise(() =>
          waitFor(() => {
            expect(toggleButton.disabled).toBe(true)
            expect(passwordInput.disabled).toBe(true)
            expect(enterButton.disabled).toBe(true)
          }),
        )

        yield* Effect.promise(() =>
          act(async () => {
            rejectSave?.(new Error("save failed"))
            await savePromise?.catch(() => undefined)
          }),
        )

        yield* Effect.promise(() =>
          waitFor(() => {
            const alerts = screen
              .getAllByRole("alert")
              .map((node) => node.textContent)
            expect(alerts).toEqual([
              "Could not load clipboard.",
              "Could not save clipboard.",
            ])
          }),
        )

        expect(editor.value).toBe("alpha unsaved")
        expect(window.localStorage.getItem(PASSWORD_STORAGE_KEY)).toBe("alpha")
        expect(storage.get("beta")).toBe("beta original")
      } finally {
        consoleError.mockRestore()
      }
    }),
  )
})
