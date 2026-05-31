import express, { Request, Response } from "express";
import fs from "fs";
import path from "path";
import { spawn } from "child_process";
import { createHelpDeskRouter, helpDeskStatus } from "./help-desk";
import {
  readMakeCodeProject,
  writeMakeCodeSource,
  buildMakeCode,
  validateMakeCodeProject,
  initMakeCodeProject,
} from "./makecode";

const app = express();
app.use(express.json({ limit: "4mb" }));

// Help desk — student UI at /help, teacher UI at /help/teacher
app.use("/help", createHelpDeskRouter());

const DEFAULT_MAIN = path.join("source", "main.cpp");

const requireProjectRoot = (projectRoot?: string): string => {
  if (!projectRoot) {
    throw new Error("projectRoot is required");
  }
  const resolved = path.resolve(projectRoot);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Project root does not exist: ${resolved}`);
  }
  return resolved;
};

const resolveWithinRoot = (root: string, relativePath: string): string => {
  const cleaned = relativePath.replace(/^[\\/]+/, "");
  const resolved = path.resolve(root, cleaned);
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  if (!resolved.startsWith(rootWithSep)) {
    throw new Error(`Path escapes project root: ${relativePath}`);
  }
  return resolved;
};

const listSourceFiles = (dir: string, root: string): string[] => {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const results: string[] = [];
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listSourceFiles(fullPath, root));
    } else if (entry.isFile()) {
      const lower = entry.name.toLowerCase();
      if (lower.endsWith(".c") || lower.endsWith(".cpp") || lower.endsWith(".h")) {
        results.push(path.relative(root, fullPath));
      }
    }
  }
  return results;
};

const runBuild = (projectRoot: string, timeoutMs: number): Promise<{ exitCode: number | null; stdout: string; stderr: string }> => {
  const pythonCmd = process.env.MICROBIT_PYTHON || process.env.PYTHON || "python";
  return new Promise((resolve) => {
    const child = spawn(pythonCmd, ["build.py"], { cwd: projectRoot });
    let stdout = "";
    let stderr = "";
    let finished = false;
    const maxLen = 20000;

    const finish = (exitCode: number | null) => {
      if (finished) return;
      finished = true;
      resolve({ exitCode, stdout, stderr });
    };

    const trim = (input: string) => (input.length > maxLen ? input.slice(-maxLen) : input);

    child.stdout.on("data", (data) => {
      stdout = trim(stdout + data.toString());
    });

    child.stderr.on("data", (data) => {
      stderr = trim(stderr + data.toString());
    });

    child.on("error", (err) => {
      stderr = trim(stderr + String(err));
      finish(-1);
    });

    child.on("close", (code) => finish(code));

    setTimeout(() => {
      if (!finished) {
        child.kill();
        stderr = trim(stderr + "\nBuild timed out.");
        finish(-1);
      }
    }, timeoutMs);
  });
};

app.get("/health", (_req: Request, res: Response) => {
  res.json({ status: "ok", ...helpDeskStatus() });
});

app.post("/validate", (req: Request, res: Response) => {
  try {
    const projectRoot = requireProjectRoot(req.body.projectRoot);
    const required = [
      path.join(projectRoot, "build.py"),
      path.join(projectRoot, "source"),
      path.join(projectRoot, DEFAULT_MAIN),
    ];
    const missing = required.filter((item) => !fs.existsSync(item)).map((item) => path.relative(projectRoot, item));
    const valid = missing.length === 0;
    res.json({ valid, missing, projectRoot });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/list_sources", (req: Request, res: Response) => {
  try {
    const projectRoot = requireProjectRoot(req.body.projectRoot);
    const sourceDir = path.join(projectRoot, "source");
    const files = listSourceFiles(sourceDir, projectRoot);
    res.json({ files });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/read_source", (req: Request, res: Response) => {
  try {
    const projectRoot = requireProjectRoot(req.body.projectRoot);
    const relativePath = req.body.relativePath || DEFAULT_MAIN;
    const fullPath = resolveWithinRoot(projectRoot, relativePath);
    const content = fs.readFileSync(fullPath, "utf8");
    res.json({ path: path.relative(projectRoot, fullPath), content });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/write_source", (req: Request, res: Response) => {
  try {
    const projectRoot = requireProjectRoot(req.body.projectRoot);
    const relativePath = req.body.relativePath || DEFAULT_MAIN;
    const content = req.body.content ?? "";
    const fullPath = resolveWithinRoot(projectRoot, relativePath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content, "utf8");
    res.json({ success: true, path: path.relative(projectRoot, fullPath), bytes: content.length });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

app.post("/append_source", (req: Request, res: Response) => {
  try {
    const projectRoot = requireProjectRoot(req.body.projectRoot);
    const relativePath = req.body.relativePath || DEFAULT_MAIN;
    const content = req.body.content ?? "";
    const fullPath = resolveWithinRoot(projectRoot, relativePath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.appendFileSync(fullPath, content, "utf8");
    res.json({ success: true, path: path.relative(projectRoot, fullPath), bytes: content.length });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

// ─── MakeCode routes ──────────────────────────────────────────────────────────

app.post("/makecode/validate", (req: Request, res: Response) => {
  try { res.json(validateMakeCodeProject(req.body.projectRoot)); }
  catch (err: any) { res.status(400).json({ error: err?.message ?? String(err) }); }
});

app.post("/makecode/read", (req: Request, res: Response) => {
  try { res.json(readMakeCodeProject(req.body.projectRoot)); }
  catch (err: any) { res.status(400).json({ error: err?.message ?? String(err) }); }
});

app.post("/makecode/write", (req: Request, res: Response) => {
  try { res.json(writeMakeCodeSource(req.body.projectRoot, req.body.relativePath, req.body.content ?? "")); }
  catch (err: any) { res.status(400).json({ error: err?.message ?? String(err) }); }
});

app.post("/makecode/build", async (req: Request, res: Response) => {
  try { res.json(await buildMakeCode(req.body.projectRoot)); }
  catch (err: any) { res.status(400).json({ error: err?.message ?? String(err) }); }
});

app.post("/makecode/init", (req: Request, res: Response) => {
  try { res.json(initMakeCodeProject(req.body.projectRoot, req.body)); }
  catch (err: any) { res.status(400).json({ error: err?.message ?? String(err) }); }
});

// ─── CODAL build route ────────────────────────────────────────────────────────

app.post("/build", async (req: Request, res: Response) => {
  try {
    const projectRoot = requireProjectRoot(req.body.projectRoot);
    const timeoutMs = Number(req.body.timeoutMs) || Number(process.env.MICROBIT_BUILD_TIMEOUT_MS) || 120000;
    const result = await runBuild(projectRoot, timeoutMs);
    const hexPath = path.join(projectRoot, "MICROBIT.hex");
    res.json({
      success: result.exitCode === 0,
      exitCode: result.exitCode,
      stdout: result.stdout,
      stderr: result.stderr,
      hexPath,
      hexExists: fs.existsSync(hexPath),
    });
  } catch (err: any) {
    res.status(400).json({ error: err?.message || String(err) });
  }
});

const PORT = Number(process.env.PORT) || 3040;

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`microbit-mcp REST server listening on port ${PORT}`);
  });
}

export default app;
