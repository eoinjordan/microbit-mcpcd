/**
 * MakeCode project tools for microbit-mcp
 *
 * Works with MakeCode TypeScript projects (pxt.json + *.ts files) as opposed
 * to C/C++ CODAL projects that use build.py. Both can live side-by-side in the
 * same server.
 */

import fs from "fs";
import path from "path";
import { spawn } from "child_process";

const PXT_BIN = process.env.PXT_BIN ?? "pxt";
const BUILD_TIMEOUT_MS = Number(process.env.MAKECODE_BUILD_TIMEOUT_MS ?? 180000);

// ─── Types ────────────────────────────────────────────────────────────────────

export interface PxtJson {
  name: string;
  description?: string;
  version?: string;
  dependencies?: Record<string, string>;
  files?: string[];
  testFiles?: string[];
  supportedTargets?: string[];
  [key: string]: unknown;
}

export interface MakeCodeSourceFile {
  relativePath: string;
  content: string;
  sizeBytes: number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function requireProjectRoot(projectRoot?: string): string {
  if (!projectRoot) throw new Error("projectRoot is required");
  const resolved = path.resolve(projectRoot);
  if (!fs.existsSync(resolved)) throw new Error(`Project root does not exist: ${resolved}`);
  const pxtPath = path.join(resolved, "pxt.json");
  if (!fs.existsSync(pxtPath)) throw new Error(`Not a MakeCode project (no pxt.json): ${resolved}`);
  return resolved;
}

function resolveWithinRoot(root: string, relativePath: string): string {
  const cleaned = relativePath.replace(/^[\\/]+/, "");
  const resolved = path.resolve(root, cleaned);
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (!resolved.startsWith(rootWithSep)) throw new Error(`Path escapes project root: ${relativePath}`);
  return resolved;
}

function readPxtJson(projectRoot: string): PxtJson {
  return JSON.parse(fs.readFileSync(path.join(projectRoot, "pxt.json"), "utf8")) as PxtJson;
}

function listTypeScriptFiles(dir: string, root: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listTypeScriptFiles(full, root));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      results.push(path.relative(root, full));
    }
  }
  return results;
}

function runPxt(args: string[], cwd: string): Promise<{ exitCode: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(PXT_BIN, args, { cwd, shell: true });
    let stdout = "";
    let stderr = "";
    let finished = false;
    const maxLen = 40000;
    const trim = (s: string) => s.length > maxLen ? s.slice(-maxLen) : s;

    const finish = (code: number | null) => {
      if (finished) return;
      finished = true;
      resolve({ exitCode: code, stdout, stderr });
    };

    child.stdout?.on("data", (d: Buffer) => { stdout = trim(stdout + d.toString()); });
    child.stderr?.on("data", (d: Buffer) => { stderr = trim(stderr + d.toString()); });
    child.on("error", (err) => { stderr = trim(stderr + String(err)); finish(-1); });
    child.on("close", (code) => finish(code));

    setTimeout(() => {
      if (!finished) {
        child.kill();
        stderr = trim(stderr + "\npxt build timed out.");
        finish(-1);
      }
    }, BUILD_TIMEOUT_MS);
  });
}

// ─── Action handlers ──────────────────────────────────────────────────────────

export function readMakeCodeProject(projectRoot: string) {
  const root = requireProjectRoot(projectRoot);
  const pxt = readPxtJson(root);
  const tsFiles = listTypeScriptFiles(root, root).filter((f) => !f.includes("node_modules"));

  const sources: MakeCodeSourceFile[] = tsFiles.map((rel) => {
    const full = path.join(root, rel);
    const content = fs.readFileSync(full, "utf8");
    return { relativePath: rel, content, sizeBytes: content.length };
  });

  return {
    ok: true,
    projectRoot: root,
    name: pxt.name,
    description: pxt.description ?? "",
    version: pxt.version ?? "0.0.0",
    dependencies: pxt.dependencies ?? {},
    sources,
  };
}

export function writeMakeCodeSource(projectRoot: string, relativePath: string, content: string) {
  const root = requireProjectRoot(projectRoot);
  const fullPath = resolveWithinRoot(root, relativePath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");

  // Keep pxt.json files list in sync if this is a new file
  const rel = path.relative(root, fullPath).replace(/\\/g, "/");
  const pxt = readPxtJson(root);
  const filesList = pxt.files ?? [];
  if (!filesList.includes(rel)) {
    pxt.files = [...filesList, rel];
    fs.writeFileSync(path.join(root, "pxt.json"), JSON.stringify(pxt, null, 4) + "\n");
  }

  return { ok: true, path: rel, bytes: content.length };
}

export async function buildMakeCode(projectRoot: string) {
  const root = requireProjectRoot(projectRoot);
  const result = await runPxt(["build"], root);
  const hexPath = path.join(root, "built", "microbit.hex");
  const hexExists = fs.existsSync(hexPath);
  return {
    ok: result.exitCode === 0,
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    hexPath: hexExists ? hexPath : null,
    hexExists,
  };
}

export function validateMakeCodeProject(projectRoot: string) {
  const root = requireProjectRoot(projectRoot);
  const pxt = readPxtJson(root);
  const missing: string[] = [];

  // Check that files listed in pxt.json actually exist
  for (const f of pxt.files ?? []) {
    if (!fs.existsSync(path.join(root, f))) missing.push(f);
  }

  return {
    ok: missing.length === 0,
    projectRoot: root,
    name: pxt.name,
    dependencies: Object.keys(pxt.dependencies ?? {}),
    missing,
  };
}

/**
 * Scaffold a new MakeCode project directory with pxt.json and main.ts.
 * Optionally includes the air-we-share extension and the user's CO2 starter code.
 */
export function initMakeCodeProject(projectRoot: string, opts: {
  name?: string;
  description?: string;
  includeAirWeShare?: boolean;
  starterCode?: string;
} = {}) {
  const root = path.resolve(projectRoot);
  if (fs.existsSync(path.join(root, "pxt.json"))) {
    throw new Error(`pxt.json already exists at ${root}`);
  }
  fs.mkdirSync(root, { recursive: true });

  const name = opts.name ?? path.basename(root);
  const deps: Record<string, string> = {
    core: "*",
    microphone: "*",
  };

  if (opts.includeAirWeShare) {
    deps["pxt-kitronik-air-quality"] = "github:KitronikLtd/pxt-kitronik-air-quality";
    deps["air-we-share"] = "github:eoinjordan/pxt-microbit-airweshare";
  }

  const pxt: PxtJson = {
    name,
    description: opts.description ?? "",
    version: "0.0.1",
    dependencies: deps,
    files: ["main.ts"],
    supportedTargets: ["microbit"],
  };

  const starterCode = opts.starterCode ?? (opts.includeAirWeShare
    ? `// ${name} — CO2 monitoring project
input.onButtonPressed(Button.A, function () {
    basic.showString("" + airWeShare.readCO2());
});

basic.forever(function () {
    airWeShare.showAirQualityIcon();
    basic.pause(5000);
});
`
    : `// ${name}
basic.showString("Hello!");
`);

  fs.writeFileSync(path.join(root, "pxt.json"), JSON.stringify(pxt, null, 4) + "\n");
  fs.writeFileSync(path.join(root, "main.ts"), starterCode);

  return { ok: true, projectRoot: root, name, files: ["pxt.json", "main.ts"], dependencies: deps };
}
