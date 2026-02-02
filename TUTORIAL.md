# micro:bit MCP Tutorial

This tutorial walks through a dummy flow for micro:bit v2 CODAL projects.

## 1) Prompt (example)
Ask the model:
- Read `source/main.cpp` and add a comment.

## 2) Example LLM output (dummy)

```json
{
  "instruction": "Append a comment",
  "patch": "// appended"
}
```

## 3) Test flow
- Start the server.
- Create a temporary project with `build.py` and `source/main.cpp`.
- Call `/validate`, `/read_source`, `/write_source`, `/append_source`.

## Notes
- Tests are filesystem-only and do not require hardware.
