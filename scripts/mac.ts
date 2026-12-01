// Run Quorum natively on a Mac, with no Docker: the Ollama app runs models on the Mac's GPU,
// Claude Code and Codex use your own logins, and whisper.cpp hears you if it is installed.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkCLI } from "../src/models.ts";

const port = Number(process.env.PORT ?? 4710);
const url = "http://127.0.0.1:" + port;
const ollama = process.env.OLLAMA_URL ?? "http://127.0.0.1:11434";
const env: NodeJS.ProcessEnv = { ...process.env, PORT: String(port), OLLAMA_URL: ollama };
const say = (line: string) => console.log("  " + line);
const has = (command: string, args = ["--version"]) =>
  spawnSync(command, args, { stdio: "ignore" }).status === 0;

if (process.platform !== "darwin") say("This launcher is meant for macOS; carrying on anyway.");

// Nothing else may already answer on the port, such as the Docker app.
try {
  await fetch(url + "/api/health", { signal: AbortSignal.timeout(1000) });
  console.error("Something already runs on " + url + ". Stop it (docker compose stop quorum) or choose another port: PORT=4712 npm run mac");
  process.exit(1);
} catch {
  /* The port is free. */
}

console.log("Quorum on this Mac\n");

// Models: the native Ollama app uses Metal, unlike Ollama inside Docker.
try {
  const response = await fetch(ollama + "/api/tags", { signal: AbortSignal.timeout(2000) });
  const { models = [] } = (await response.json()) as { models?: Array<{ name: string }> };
  say(models.length
    ? "Ollama: " + models.length + " local model" + (models.length === 1 ? "" : "s") + " (" + models.slice(0, 3).map((m) => m.name).join(", ") + (models.length > 3 ? ", …" : "") + ")"
    : "Ollama is running but has no models. For useful executives pull one, e.g.: ollama pull qwen3:8b");
} catch {
  say("Ollama is not running at " + ollama + ". Install and open the app for local models: brew install --cask ollama");
}

// Claude Code and Codex, with the logins you already have.
const [claude, codex] = await Promise.all([checkCLI("claude"), checkCLI("codex")]);
for (const [name, status] of [["Claude Code", claude], ["Codex", codex]] as const)
  say(name + ": " + (!status.installed ? "not installed" : status.authenticated ? "ready" : "installed, not logged in"));
if (claude.installed || codex.installed) env.QUORUM_ENABLE_CLI = "1";

// Speech to text: a configured service, else whisper.cpp with a model file in .quorum/models.
if (!env.WHISPER_URL && !env.WHISPER_MODEL) {
  const folder = resolve(process.env.QUORUM_DATA ?? ".quorum", "models");
  const model = existsSync(folder) ? readdirSync(folder).find((f) => /^ggml-.*\.bin$/.test(f)) : undefined;
  if (model) env.WHISPER_MODEL = join(folder, model);
}
const whisperBin = env.WHISPER_BIN ?? "whisper-cli";
if (env.WHISPER_URL) say("Speech to text: " + env.WHISPER_URL);
else if (env.WHISPER_MODEL && has(whisperBin, ["--help"]) && has(env.FFMPEG_BIN ?? "ffmpeg", ["-version"]))
  say("Speech to text: whisper.cpp with " + env.WHISPER_MODEL);
else {
  delete env.WHISPER_MODEL;
  say("Speech to text: off. To talk in voice rooms: brew install whisper-cpp ffmpeg, then put a model such as");
  say("  ggml-base.en.bin from https://huggingface.co/ggerganov/whisper.cpp in .quorum/models/");
}
say("Voices: " + (env.KOKORO_URL ? "Kokoro at " + env.KOKORO_URL : "your Mac's built-in voices"));

console.log("\nStarting " + url + " (Ctrl+C to stop)\n");
const server = spawn(process.execPath, ["src/server.ts"], { env, stdio: "inherit" });
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => server.kill(signal));
server.on("exit", (code) => process.exit(code ?? 0));

// Open the browser once the app answers.
for (let tries = 0; tries < 50; tries++) {
  try {
    if ((await fetch(url + "/api/health", { signal: AbortSignal.timeout(500) })).ok) {
      if (!process.env.QUORUM_NO_OPEN) spawn("open", [url], { stdio: "ignore" });
      break;
    }
  } catch {
    /* Not up yet. */
  }
  await new Promise((done) => setTimeout(done, 200));
}
