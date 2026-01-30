import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import axios from "axios";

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

const transport = new StdioServerTransport();
server.connect(transport);
console.log("microbit-mcp server running in MCP stdio mode");
