import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import axios from "axios";
import {
  readMakeCodeProject,
  writeMakeCodeSource,
  buildMakeCode,
  validateMakeCodeProject,
  initMakeCodeProject,
} from "./makecode";
import {
  actionSubmitHelp,
  actionListRequests,
  actionGetRequest,
  actionReviewRequest,
  actionGetResponse,
  type HelpType,
} from "./help-desk";

const apiBaseUrl = (() => {
  const explicit = process.env.MICROBIT_API_URL?.trim();
  if (explicit) {
    return explicit.replace(/\/+$/, "");
  }
  const port = process.env.MICROBIT_API_PORT ?? process.env.PORT ?? "3040";
  return `http://localhost:${port}`;
})();

const callLocal = async (path: string, body: unknown) => {
  try {
    const res = await axios.post(`${apiBaseUrl}${path}`, body);
    return res.data;
  } catch (err: any) {
    return { error: err?.response?.data || err.message };
  }
};

const server = new McpServer({
  name: "microbit-claude-mcp",
  version: "0.1.0",
});

server.registerTool(
  "validate",
  {
    description: "Validate a micro:bit CODAL project root.",
    inputSchema: { projectRoot: z.string().describe("Path to the project root") },
  },
  async ({ projectRoot }) => {
    const result = await callLocal("/validate", { projectRoot });
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  }
);

server.registerTool(
  "list_sources",
  {
    description: "List C/C++ source files under the project's source directory.",
    inputSchema: { projectRoot: z.string().describe("Path to the project root") },
  },
  async ({ projectRoot }) => {
    const result = await callLocal("/list_sources", { projectRoot });
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  }
);

server.registerTool(
  "read_source",
  {
    description: "Read a source file (defaults to source/main.cpp).",
    inputSchema: {
      projectRoot: z.string().describe("Path to the project root"),
      relativePath: z.string().optional().describe("Path relative to project root"),
    },
  },
  async ({ projectRoot, relativePath }) => {
    const result = await callLocal("/read_source", { projectRoot, relativePath });
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  }
);

server.registerTool(
  "write_source",
  {
    description: "Write a source file (defaults to source/main.cpp).",
    inputSchema: {
      projectRoot: z.string().describe("Path to the project root"),
      relativePath: z.string().optional().describe("Path relative to project root"),
      content: z.string().describe("File contents"),
    },
  },
  async ({ projectRoot, relativePath, content }) => {
    const result = await callLocal("/write_source", { projectRoot, relativePath, content });
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  }
);

server.registerTool(
  "append_source",
  {
    description: "Append to a source file (defaults to source/main.cpp).",
    inputSchema: {
      projectRoot: z.string().describe("Path to the project root"),
      relativePath: z.string().optional().describe("Path relative to project root"),
      content: z.string().describe("Text to append"),
    },
  },
  async ({ projectRoot, relativePath, content }) => {
    const result = await callLocal("/append_source", { projectRoot, relativePath, content });
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  }
);

server.registerTool(
  "build",
  {
    description: "Run build.py to generate MICROBIT.hex.",
    inputSchema: {
      projectRoot: z.string().describe("Path to the project root"),
      timeoutMs: z.number().optional().describe("Optional build timeout in ms"),
    },
  },
  async ({ projectRoot, timeoutMs }) => {
    const result = await callLocal("/build", { projectRoot, timeoutMs });
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  }
);

// ─── MakeCode tools ───────────────────────────────────────────────────────────

server.registerTool(
  "makecode_validate",
  {
    description: "Validate a MakeCode (pxt.json) project — checks that pxt.json exists and all listed source files are present.",
    inputSchema: { projectRoot: z.string().describe("Path to the MakeCode project root (must contain pxt.json).") },
  },
  async ({ projectRoot }) => {
    try {
      return { content: [{ type: "text", text: JSON.stringify(validateMakeCodeProject(projectRoot)) }] };
    } catch (err: unknown) {
      return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
  }
);

server.registerTool(
  "makecode_read",
  {
    description: "Read all TypeScript source files from a MakeCode project. Returns pxt.json metadata and every .ts file content.",
    inputSchema: { projectRoot: z.string().describe("Path to the MakeCode project root.") },
  },
  async ({ projectRoot }) => {
    try {
      return { content: [{ type: "text", text: JSON.stringify(readMakeCodeProject(projectRoot)) }] };
    } catch (err: unknown) {
      return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
  }
);

server.registerTool(
  "makecode_write",
  {
    description: "Write or overwrite a TypeScript source file in a MakeCode project. Adds the file to pxt.json if it is new.",
    inputSchema: {
      projectRoot: z.string().describe("Path to the MakeCode project root."),
      relativePath: z.string().describe("File path relative to project root, e.g. 'main.ts'."),
      content: z.string().describe("TypeScript source code to write."),
    },
  },
  async ({ projectRoot, relativePath, content }) => {
    try {
      return { content: [{ type: "text", text: JSON.stringify(writeMakeCodeSource(projectRoot, relativePath, content)) }] };
    } catch (err: unknown) {
      return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
  }
);

server.registerTool(
  "makecode_build",
  {
    description: "Build a MakeCode project using the pxt CLI. Produces built/microbit.hex. Requires pxt to be installed (npm install -g pxt).",
    inputSchema: { projectRoot: z.string().describe("Path to the MakeCode project root.") },
  },
  async ({ projectRoot }) => {
    try {
      return { content: [{ type: "text", text: JSON.stringify(await buildMakeCode(projectRoot)) }] };
    } catch (err: unknown) {
      return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
  }
);

server.registerTool(
  "makecode_init",
  {
    description: "Scaffold a new MakeCode project with pxt.json and main.ts. Pass includeAirWeShare: true to add the CO2 monitoring extension and starter code.",
    inputSchema: {
      projectRoot: z.string().describe("Directory to create the project in."),
      name: z.string().optional().describe("Project name."),
      description: z.string().optional().describe("Project description."),
      includeAirWeShare: z.boolean().optional().describe("Include air-we-share CO2 extension and starter code."),
      starterCode: z.string().optional().describe("Custom TypeScript starter code for main.ts."),
    },
  },
  async ({ projectRoot, name, description, includeAirWeShare, starterCode }) => {
    try {
      return { content: [{ type: "text", text: JSON.stringify(initMakeCodeProject(projectRoot, { name, description, includeAirWeShare, starterCode })) }] };
    } catch (err: unknown) {
      return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
  }
);

// ─── Help desk tools ───────────────────────────────────────────────────────────

server.registerTool(
  "submit_help",
  {
    description: "Submit a micro:bit MicroPython help request from a student. Triggers async LLM hint generation; teacher must review before the student sees the hint. Returns a request ID.",
    inputSchema: {
      studentName: z.string().describe("Student's first name."),
      code: z.string().describe("The student's MicroPython source code."),
      question: z.string().describe("What the student is asking — what's wrong or what they want to add."),
      helpType: z.enum(["debug", "extend"]).describe("'debug' for something not working, 'extend' for adding new behaviour."),
      className: z.string().optional().describe("Optional class or group name (e.g. '4B')."),
    },
  },
  async ({ studentName, code, question, helpType, className }) => {
    try {
      const result = actionSubmitHelp({ studentName, code, question, helpType: helpType as HelpType, className });
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (err: unknown) {
      return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
  }
);

server.registerTool(
  "list_requests",
  {
    description: "List all student help requests. Filter by status to focus on requests needing review.",
    inputSchema: {
      status: z.enum(["queued", "pending_llm", "pending_review", "approved", "rejected", "llm_error"]).optional()
        .describe("Optional status filter. Omit to list all."),
    },
  },
  async ({ status }) => {
    const result = actionListRequests(status);
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  }
);

server.registerTool(
  "get_request",
  {
    description: "Get full details of a student help request: code, question, AI hint, and current status.",
    inputSchema: {
      id: z.string().describe("Request UUID returned by submit_help."),
    },
  },
  async ({ id }) => {
    try {
      const result = actionGetRequest(id);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (err: unknown) {
      return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
  }
);

server.registerTool(
  "review_request",
  {
    description: "Teacher reviews an AI-generated hint: approve it (student sees the hint) or redirect the student to ask in person.",
    inputSchema: {
      id: z.string().describe("Request UUID."),
      decision: z.enum(["approve", "reject"]).describe("'approve' sends the hint to the student. 'reject' redirects them to the teacher."),
      editedResponse: z.string().optional().describe("Final hint text to send (AI suggestion, edited, or new). Used when approving."),
      teacherNote: z.string().optional().describe("Private note for the teacher's records. Not shown to the student."),
    },
  },
  async ({ id, decision, editedResponse, teacherNote }) => {
    try {
      const result = actionReviewRequest(id, decision, editedResponse, teacherNote);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (err: unknown) {
      return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
  }
);

server.registerTool(
  "get_response",
  {
    description: "Check the status of a help request and retrieve the approved hint when ready. Used to poll for a student's hint.",
    inputSchema: {
      id: z.string().describe("Request UUID returned by submit_help."),
    },
  },
  async ({ id }) => {
    try {
      const result = actionGetResponse(id);
      return { content: [{ type: "text", text: JSON.stringify(result) }] };
    } catch (err: unknown) {
      return { content: [{ type: "text", text: `Error: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
    }
  }
);

const transport = new StdioServerTransport();
server.connect(transport);
console.log("microbit-mcp server running in MCP stdio mode");
