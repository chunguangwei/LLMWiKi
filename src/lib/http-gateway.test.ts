import { expect, it, vi } from "vitest"
import { fetch as nativeFetch } from "@tauri-apps/plugin-http"

it("reads a gateway response with Unicode metadata without resending the POST", async () => {
  const invoke = vi.fn(async (cmd: string) => {
    if (cmd === "plugin:http|fetch") return 1
    if (cmd === "plugin:http|fetch_send") return {
      status: 200, statusText: "OK", rid: 2, url: "https://example.org",
      headers: [["x-version", "v1（测试）"], ["content-type", "application/json"]],
    }
    throw new Error(cmd)
  })
  let sent = false
  const call = vi.fn(async (cmd: string) => {
    if (cmd !== "plugin:http|fetch_read_body") return invoke(cmd)
    if (sent) return new Uint8Array([1])
    sent = true
    return new Uint8Array([123, 125, 0])
  })
  vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke: call } })
  try {
    const response = await nativeFetch("https://example.org", { method: "POST" })
    expect(response.headers.get("content-type")).toBe("application/json")
    const version = response.headers.get("x-version") ?? ""
    expect(new TextDecoder().decode(Uint8Array.from(version, c => c.charCodeAt(0)))).toBe("v1（测试）")
    expect(await response.clone().json()).toEqual({})
    expect(await response.json()).toEqual({})
    expect(invoke.mock.calls.filter(([name]) => name === "plugin:http|fetch_send")).toHaveLength(1)
  } finally {
    vi.unstubAllGlobals()
  }
})
