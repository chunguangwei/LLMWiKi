import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import type { Plugin } from "vite"

// Backport the response ByteString handling from tauri-plugin-http 2.8.3
// while the desktop app uses Tauri 2.11 (the newer plugin requires 2.12).
// Scope this to the plugin module, never global Headers or outbound requests.
export function httpCompat(): Plugin {
  const id = "\0llm-wiki:http"
  return {
    name: "llm-wiki:http-response-bytes",
    enforce: "pre",
    resolveId(source) {
      if (source === "@tauri-apps/plugin-http") return id
    },
    load(moduleId) {
      if (moduleId !== id) return
      const path = fileURLToPath(import.meta.resolve("@tauri-apps/plugin-http"))
      this.addWatchFile(path)
      const source = readFileSync(path, "utf8")
      const marker = "headers: responseHeaders,"
      if (!source.includes(marker) || !source.includes("const dropBody =")) {
        this.error("Recheck HTTP response handling after plugin upgrade")
      }
      return source.replace(marker, "headers: rawHeaders,").replace(
        "const dropBody =",
        `const responseHeaders = rawHeaders.map(([name, value]) => {
          if (!/[^\\x00-\\x7f]/.test(value)) return [name, value]
          const bytes = new TextEncoder().encode(value)
          return [name, Array.from(bytes, byte => String.fromCharCode(byte)).join("")]
        })
        const dropBody =`,
      )
    },
  }
}
