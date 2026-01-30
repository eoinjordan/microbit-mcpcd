const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const app = require('../dist/index.js').default;

const startServer = () => new Promise((resolve) => {
  const server = app.listen(0, () => resolve(server));
});

const request = async (server, urlPath, body) => {
  const address = server.address();
  const url = `http://127.0.0.1:${address.port}${urlPath}`;
  const res = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json };
};

test('health endpoint', async () => {
  const server = await startServer();
  try {
    const res = await request(server, '/health');
    assert.equal(res.status, 200);
    assert.equal(res.json.status, 'ok');
  } finally {
    server.close();
  }
});

test('validate and read/write source', async () => {
  const server = await startServer();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'microbit-mcp-'));
  try {
    fs.mkdirSync(path.join(tmpRoot, 'source'), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, 'build.py'), 'print("ok")\n', 'utf8');
    fs.writeFileSync(path.join(tmpRoot, 'source', 'main.cpp'), 'int main() { return 0; }\n', 'utf8');

    const validate = await request(server, '/validate', { projectRoot: tmpRoot });
    assert.equal(validate.status, 200);
    assert.equal(validate.json.valid, true);

    const read = await request(server, '/read_source', { projectRoot: tmpRoot });
    assert.equal(read.status, 200);
    assert.match(read.json.content, /int main/);

    const write = await request(server, '/write_source', {
      projectRoot: tmpRoot,
      relativePath: 'source/main.cpp',
      content: 'int main() { return 42; }\n',
    });
    assert.equal(write.status, 200);

    const append = await request(server, '/append_source', {
      projectRoot: tmpRoot,
      relativePath: 'source/main.cpp',
      content: '// appended\n',
    });
    assert.equal(append.status, 200);

    const updated = fs.readFileSync(path.join(tmpRoot, 'source', 'main.cpp'), 'utf8');
    assert.match(updated, /return 42/);
    assert.match(updated, /appended/);
  } finally {
    server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
