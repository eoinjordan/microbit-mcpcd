/**
 * microbit help desk — human-in-the-loop MicroPython hint workflow
 *
 * Students submit code + question → LLM generates a kid-friendly hint →
 * teacher reviews and approves → student sees the approved hint.
 *
 * LLM provider: "ollama" (offline/classroom default) or "anthropic".
 */

import fs from "fs";
import path from "path";
import crypto from "crypto";
import { Router, Request, Response } from "express";

// ─── Config ───────────────────────────────────────────────────────────────────

const LLM_PROVIDER = (process.env.LLM_PROVIDER ?? "ollama").toLowerCase();
const OLLAMA_URL = (process.env.OLLAMA_URL ?? "http://127.0.0.1:11434").replace(/\/$/, "");
const OLLAMA_MODEL = process.env.OLLAMA_MODEL ?? "qwen2.5-coder:7b";
const ANTHROPIC_API_KEY = process.env.ANTHROPIC_API_KEY ?? "";
const ANTHROPIC_MODEL = process.env.ANTHROPIC_MODEL ?? "claude-haiku-4-5-20251001";
const LLM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS ?? 90000);
const REQUESTS_DIR = path.resolve(process.env.HELP_REQUESTS_DIR ?? "./out/requests");

// ─── Types ────────────────────────────────────────────────────────────────────

export type HelpType = "debug" | "extend";
export type HelpStatus =
  | "queued"
  | "pending_llm"
  | "pending_review"
  | "approved"
  | "rejected"
  | "llm_error";

export interface HelpRequest {
  id: string;
  studentName: string;
  className: string;
  code: string;
  question: string;
  helpType: HelpType;
  status: HelpStatus;
  llmSuggestion: string | null;
  llmAt: string | null;
  llmError: string | null;
  flagged: boolean;
  teacherNote: string | null;
  finalResponse: string | null;
  submittedAt: string;
  reviewedAt: string | null;
}

// ─── Persistence ──────────────────────────────────────────────────────────────

function ensureDirs(): void {
  fs.mkdirSync(REQUESTS_DIR, { recursive: true });
}

function requestPath(id: string): string {
  return path.join(REQUESTS_DIR, `${id}.json`);
}

function saveRequest(r: HelpRequest): void {
  ensureDirs();
  fs.writeFileSync(requestPath(r.id), JSON.stringify(r, null, 2) + "\n");
}

function loadRequest(id: string): HelpRequest {
  const p = requestPath(id.trim());
  if (!fs.existsSync(p)) throw new Error(`Request not found: ${id}`);
  return JSON.parse(fs.readFileSync(p, "utf8")) as HelpRequest;
}

function listAllRequests(): HelpRequest[] {
  ensureDirs();
  return fs
    .readdirSync(REQUESTS_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(REQUESTS_DIR, f), "utf8")) as HelpRequest;
      } catch {
        return null;
      }
    })
    .filter((r): r is HelpRequest => r !== null)
    .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt));
}

// ─── LLM ─────────────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `You are a friendly helper for kids learning to code with the BBC micro:bit.
You help children aged 8-14 understand and fix their MicroPython programs.

Rules:
- Explain things simply, as if talking to a 10-year-old
- Be encouraging and positive — celebrate what they got right
- Point to the specific part of the code that needs attention
- Give ONE hint at a time — never write the whole solution for them
- Use simple words and avoid technical jargon
- Keep your reply to 3-5 short sentences
- If you spot any inappropriate content in the question or code, start your reply with [FLAG] on its own line`;

function buildUserMessage(r: HelpRequest): string {
  const action = r.helpType === "extend"
    ? "trying to add something new to"
    : "trying to fix a problem in";
  return `${r.studentName} is ${action} their micro:bit project.

They said: "${r.question}"

Their code:
\`\`\`python
${r.code}
\`\`\`

Please give ${r.studentName} a helpful hint. One hint, keep it simple and encouraging!`;
}

async function callOllama(userMessage: string): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
  try {
    const res = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: userMessage },
        ],
        stream: false,
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Ollama HTTP ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as { message?: { content?: string }; response?: string };
    return data.message?.content ?? data.response ?? "";
  } finally {
    clearTimeout(timer);
  }
}

async function callAnthropic(userMessage: string): Promise<string> {
  if (!ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY not set");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS);
  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: 512,
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: userMessage }],
      }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Anthropic HTTP ${res.status}: ${await res.text()}`);
    const data = (await res.json()) as { content?: Array<{ text?: string }> };
    return data.content?.[0]?.text ?? "";
  } finally {
    clearTimeout(timer);
  }
}

async function generateHint(r: HelpRequest): Promise<string> {
  const msg = buildUserMessage(r);
  return LLM_PROVIDER === "anthropic" ? callAnthropic(msg) : callOllama(msg);
}

function runLlmAsync(id: string): void {
  setImmediate(async () => {
    try {
      let r = loadRequest(id);
      r.status = "pending_llm";
      saveRequest(r);
      const hint = await generateHint(r);
      r = loadRequest(id);
      if (r.status === "pending_llm") {
        r.llmSuggestion = hint.trim();
        r.flagged = hint.trimStart().startsWith("[FLAG]");
        r.status = "pending_review";
        r.llmAt = new Date().toISOString();
        saveRequest(r);
        console.log(`[help-desk] ${id}: hint ready (${hint.length} chars${r.flagged ? ", FLAGGED" : ""})`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`[help-desk] ${id} LLM failed:`, msg);
      try {
        const r = loadRequest(id);
        r.status = "llm_error";
        r.llmError = msg;
        saveRequest(r);
      } catch {}
    }
  });
}

// ─── Action handlers (re-exported for MCP tool use) ──────────────────────────

export interface SubmitParams {
  studentName: string;
  code: string;
  question: string;
  helpType: HelpType;
  className?: string;
}

export function actionSubmitHelp(params: SubmitParams) {
  const { studentName, code, question, helpType, className = "" } = params;
  if (!studentName?.trim()) throw new Error("studentName is required");
  if (!code?.trim()) throw new Error("code is required");
  if (!question?.trim()) throw new Error("question is required");
  if (!["debug", "extend"].includes(helpType)) throw new Error("helpType must be 'debug' or 'extend'");

  const id = crypto.randomUUID();
  const r: HelpRequest = {
    id,
    studentName: studentName.slice(0, 60),
    className: className.slice(0, 60),
    code,
    question: question.slice(0, 1000),
    helpType,
    status: "queued",
    llmSuggestion: null,
    llmAt: null,
    llmError: null,
    flagged: false,
    teacherNote: null,
    finalResponse: null,
    submittedAt: new Date().toISOString(),
    reviewedAt: null,
  };
  saveRequest(r);
  runLlmAsync(id);
  return { ok: true, id, status: "queued" };
}

export function actionListRequests(statusFilter?: string) {
  let requests = listAllRequests();
  if (statusFilter) requests = requests.filter((r) => r.status === statusFilter);
  return {
    ok: true,
    count: requests.length,
    requests: requests.map(({ id, studentName, className, helpType, status, flagged, submittedAt, reviewedAt }) => ({
      id, studentName, className, helpType, status, flagged, submittedAt, reviewedAt,
    })),
  };
}

export function actionGetRequest(id: string) {
  if (!id?.trim()) throw new Error("id is required");
  return { ok: true, request: loadRequest(id) };
}

export function actionReviewRequest(id: string, decision: "approve" | "reject", editedResponse?: string, teacherNote?: string) {
  if (!id?.trim()) throw new Error("id is required");
  if (!["approve", "reject"].includes(decision)) throw new Error("decision must be 'approve' or 'reject'");
  const r = loadRequest(id);
  r.teacherNote = teacherNote?.trim() ?? null;
  r.reviewedAt = new Date().toISOString();
  if (decision === "approve") {
    r.finalResponse = editedResponse?.trim() || r.llmSuggestion || "";
    r.status = "approved";
  } else {
    r.finalResponse = teacherNote?.trim() || "Your teacher will come and help you in person.";
    r.status = "rejected";
  }
  saveRequest(r);
  return { ok: true, id, status: r.status };
}

export function actionGetResponse(id: string) {
  if (!id?.trim()) throw new Error("id is required");
  const r = loadRequest(id);
  const base = { ok: true, id, status: r.status, studentName: r.studentName, helpType: r.helpType, submittedAt: r.submittedAt };
  if (r.status === "approved" || r.status === "rejected") {
    return { ...base, response: r.finalResponse };
  }
  return base;
}

export function helpDeskStatus() {
  const pending = listAllRequests().filter((r) => r.status === "pending_review" || r.status === "llm_error").length;
  return {
    llmProvider: LLM_PROVIDER,
    ollamaUrl: LLM_PROVIDER === "ollama" ? OLLAMA_URL : null,
    ollamaModel: LLM_PROVIDER === "ollama" ? OLLAMA_MODEL : null,
    anthropicModel: LLM_PROVIDER === "anthropic" ? ANTHROPIC_MODEL : null,
    pendingReview: pending,
  };
}

// ─── HTML pages ───────────────────────────────────────────────────────────────

export const STUDENT_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>micro:bit Help Desk</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:system-ui,sans-serif;background:#f0f4ff;color:#1a1a2e;min-height:100vh;padding:1rem}
    .container{max-width:680px;margin:0 auto}
    header{text-align:center;padding:2rem 0 1.5rem}
    header h1{font-size:2rem;color:#5c2d91}
    header p{color:#555;margin-top:.5rem}
    .card{background:white;border-radius:12px;padding:2rem;box-shadow:0 2px 12px rgba(0,0,0,.08);margin-bottom:1rem}
    label{display:block;font-weight:600;color:#333;margin-bottom:.4rem;margin-top:1.2rem}
    label:first-of-type{margin-top:0}
    input,textarea{width:100%;padding:.7rem;border:2px solid #ddd;border-radius:8px;font-size:1rem;font-family:inherit}
    input:focus,textarea:focus{outline:none;border-color:#5c2d91}
    textarea.code{font-family:'Courier New',monospace;font-size:.88rem;background:#1a1a2e;color:#a8ff78;border-color:#1a1a2e;resize:vertical}
    .btn{display:block;width:100%;padding:1rem;border:none;border-radius:10px;font-size:1.1rem;font-weight:bold;cursor:pointer;margin-top:1.5rem}
    .btn-primary{background:#5c2d91;color:white}.btn-primary:hover{background:#7b3fbd}
    .btn-secondary{background:#eee;color:#333;margin-top:.8rem;font-size:1rem}.btn-secondary:hover{background:#ddd}
    .ht-group{display:grid;grid-template-columns:1fr 1fr;gap:.8rem;margin-top:.5rem}
    .ht-btn{border:2px solid #ddd;border-radius:10px;padding:1rem;cursor:pointer;text-align:center;background:white}
    .ht-btn.selected{border-color:#5c2d91;background:#f5f0ff}
    .ht-btn .emoji{font-size:1.8rem;display:block;margin-bottom:.3rem}
    .ht-btn .lbl{font-weight:600;font-size:.9rem}.ht-btn .desc{font-size:.78rem;color:#666;margin-top:.2rem}
    .badge{display:inline-block;padding:.3rem .8rem;border-radius:20px;font-size:.85rem;font-weight:600;margin-bottom:1rem}
    .badge-wait{background:#fef3c7;color:#92400e}.badge-check{background:#dbeafe;color:#1e40af}.badge-ready{background:#d1fae5;color:#065f46}
    .ref-code{font-family:monospace;font-size:1.5rem;color:#5c2d91;font-weight:bold;background:#f5f0ff;padding:.5rem 1rem;border-radius:6px;display:inline-block;margin:.5rem 0}
    .response-box{background:#f0fdf4;border:2px solid #10b981;border-radius:10px;padding:1.2rem;margin-top:1rem;line-height:1.6;white-space:pre-wrap}
    .spinner{display:inline-block;width:1rem;height:1rem;border:2px solid #ddd;border-top-color:#5c2d91;border-radius:50%;animation:spin .8s linear infinite;margin-right:.5rem;vertical-align:middle}
    @keyframes spin{to{transform:rotate(360deg)}}
    .small{font-size:.85rem;color:#666}.hidden{display:none}
    h2{font-size:1.3rem;color:#5c2d91;margin-bottom:.5rem}
  </style>
</head>
<body>
<div class="container">
  <header><h1>🔧 micro:bit Help Desk</h1><p>Stuck on your project? Ask for a hint!</p></header>
  <div id="formView">
    <div class="card">
      <label>Your first name</label>
      <input type="text" id="studentName" placeholder="e.g. Alex" maxlength="40" autocomplete="off">
      <label>What do you need help with?</label>
      <div class="ht-group">
        <div class="ht-btn selected" id="btn-debug" onclick="selectHT('debug')">
          <span class="emoji">🐛</span><div class="lbl">Fix a bug</div><div class="desc">Something isn't working</div>
        </div>
        <div class="ht-btn" id="btn-extend" onclick="selectHT('extend')">
          <span class="emoji">✨</span><div class="lbl">Add something new</div><div class="desc">Make it do more</div>
        </div>
      </div>
      <label>Describe the problem or what you want to add</label>
      <textarea id="question" rows="3" placeholder="e.g. My LED display shows nothing when I press button A" maxlength="500"></textarea>
      <label>Paste your micro:bit code here</label>
      <textarea id="code" class="code" rows="15" placeholder="from microbit import *&#10;&#10;# paste your code here..."></textarea>
      <button class="btn btn-primary" onclick="submitHelp()">Ask for a Hint 🙋</button>
    </div>
  </div>
  <div id="statusView" class="hidden">
    <div class="card" style="border-left:5px solid #5c2d91">
      <div id="statusBadge" class="badge badge-wait">Sending...</div>
      <h2 id="statusTitle">Your request was sent!</h2>
      <p id="statusMsg"><span class="spinner"></span>Getting a hint ready for you...</p>
      <div style="margin-top:1rem">
        <p class="small">Your reference code:</p>
        <span class="ref-code" id="refCode"></span>
        <p class="small">Keep this in case you need it later.</p>
      </div>
      <div id="responseBox" class="response-box hidden"></div>
      <button class="btn btn-secondary" onclick="checkStatus()">Check again 🔄</button>
      <button class="btn btn-secondary" onclick="startOver()">New request</button>
    </div>
  </div>
</div>
<script>
let currentId=null,pollTimer=null,helpType='debug';
function selectHT(t){helpType=t;document.getElementById('btn-debug').classList.toggle('selected',t==='debug');document.getElementById('btn-extend').classList.toggle('selected',t==='extend');}
async function submitHelp(){
  const n=document.getElementById('studentName').value.trim(),q=document.getElementById('question').value.trim(),c=document.getElementById('code').value.trim();
  if(!n){alert('Please enter your name!');return;}if(!q){alert('Please describe what you need help with!');return;}if(!c){alert('Please paste your code!');return;}
  try{
    const res=await fetch('/help/submit',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({studentName:n,question:q,code:c,helpType})});
    const data=await res.json();if(!data.ok)throw new Error(data.error||'Submit failed');
    currentId=data.id;document.getElementById('refCode').textContent=currentId.slice(0,8).toUpperCase();
    document.getElementById('formView').classList.add('hidden');document.getElementById('statusView').classList.remove('hidden');
    updateDisplay('queued',null);startPolling();
  }catch(e){alert('Something went wrong: '+e.message);}
}
function updateDisplay(status,response){
  const badge=document.getElementById('statusBadge'),title=document.getElementById('statusTitle'),msg=document.getElementById('statusMsg'),rb=document.getElementById('responseBox');
  rb.classList.add('hidden');
  const s={queued:{c:'badge-wait',t:'Sending... ⏳',h:'Your request was sent!',m:'<span class="spinner"></span>Getting a hint ready...'},pending_llm:{c:'badge-check',t:'Reading your code 🤔',h:'Your code is being checked!',m:'<span class="spinner"></span>The helper is reading your code...'},pending_review:{c:'badge-check',t:'With teacher 👩‍🏫',h:"Your hint is with your teacher!",m:'Your teacher is checking your hint. Nearly there! 😊'},llm_error:{c:'badge-wait',t:'Sorry 😅',h:'Hmm, something went a bit wrong',m:'Your teacher will come and help you directly.'},approved:{c:'badge-ready',t:'Hint ready! 💡',h:"Here's your hint!",m:''},rejected:{c:'badge-wait',t:'See your teacher 👋',h:'Your teacher will help you in person',m:''}};
  const st=s[status]||s.queued;badge.className='badge '+st.c;badge.innerHTML=st.t;title.textContent=st.h;msg.innerHTML=st.m;
  if((status==='approved'||status==='rejected')&&response){rb.classList.remove('hidden');rb.textContent=response;stopPolling();}
  if(status==='llm_error')stopPolling();
}
async function checkStatus(){
  if(!currentId)return;
  try{const res=await fetch('/help/response/'+currentId);const data=await res.json();if(data.ok)updateDisplay(data.status,data.response||null);}catch{}
}
function startPolling(){stopPolling();pollTimer=setInterval(checkStatus,6000);}
function stopPolling(){if(pollTimer){clearInterval(pollTimer);pollTimer=null;}}
function startOver(){stopPolling();currentId=null;document.getElementById('statusView').classList.add('hidden');document.getElementById('formView').classList.remove('hidden');}
</script>
</body></html>`;

export const TEACHER_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>Teacher Dashboard — micro:bit Help</title>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:system-ui,sans-serif;background:#f8f9fa;color:#1a1a2e}
    header{background:#1a1a2e;color:white;padding:1rem 2rem;display:flex;justify-content:space-between;align-items:center}
    header h1{font-size:1.2rem}
    .count-badge{background:#5c2d91;color:white;padding:.3rem .8rem;border-radius:20px;font-size:.85rem}
    main{max-width:920px;margin:0 auto;padding:1.5rem}
    .toolbar{display:flex;gap:.5rem;margin-bottom:1.5rem;flex-wrap:wrap;align-items:center}
    .filter-btn{border:2px solid #ddd;background:white;padding:.5rem 1.2rem;border-radius:20px;cursor:pointer;font-size:.9rem;font-weight:500}
    .filter-btn.active{border-color:#5c2d91;background:#5c2d91;color:white}
    .refresh-btn{margin-left:auto;background:#eee;border:none;padding:.5rem 1rem;border-radius:20px;cursor:pointer;font-size:.9rem}
    .req-card{background:white;border-radius:12px;box-shadow:0 1px 6px rgba(0,0,0,.06);margin-bottom:.8rem;overflow:hidden;border-left:5px solid #ddd}
    .req-card.st-pending_review{border-left-color:#f59e0b}.req-card.st-approved{border-left-color:#10b981}.req-card.st-rejected{border-left-color:#9ca3af}.req-card.st-llm_error{border-left-color:#ef4444}.req-card.flagged{border-left-color:#dc2626!important}
    .card-hdr{padding:1rem 1.2rem;display:flex;align-items:center;gap:.7rem;cursor:pointer;flex-wrap:wrap}
    .card-hdr:hover{background:#fafafa}
    .sname{font-weight:700;min-width:80px}
    .badge{display:inline-block;padding:.2rem .6rem;border-radius:12px;font-size:.75rem;font-weight:600}
    .bd-debug{background:#dbeafe;color:#1e40af}.bd-extend{background:#d1fae5;color:#065f46}.bd-pend{background:#fef3c7;color:#92400e}.bd-approved{background:#d1fae5;color:#065f46}.bd-rejected{background:#f3f4f6;color:#374151}.bd-error{background:#fee2e2;color:#991b1b}.bd-flag{background:#fee2e2;color:#dc2626}
    .time-str{font-size:.8rem;color:#888;margin-left:auto}
    .chevron{font-size:.85rem;color:#aaa;transition:transform .2s}
    .open .chevron{transform:rotate(90deg)}
    .card-body{padding:0 1.2rem 1.4rem;border-top:1px solid #f0f0f0}
    .slabel{font-size:.75rem;font-weight:700;text-transform:uppercase;letter-spacing:.05em;color:#888;margin:1rem 0 .4rem}
    .q-text{background:#f8f9fa;border-radius:8px;padding:.8rem;font-size:.95rem;line-height:1.5}
    pre.code{background:#1a1a2e;color:#a8ff78;border-radius:8px;padding:1rem;font-size:.82rem;overflow:auto;line-height:1.5;max-height:280px;white-space:pre}
    textarea.sugg{width:100%;border:2px solid #ddd;border-radius:8px;padding:.8rem;font-family:inherit;font-size:.95rem;line-height:1.6;resize:vertical;min-height:110px}
    textarea.sugg:focus{outline:none;border-color:#5c2d91}
    .note-input{width:100%;border:2px solid #ddd;border-radius:8px;padding:.7rem;font-family:inherit;font-size:.9rem}
    .action-row{display:flex;gap:.8rem;margin-top:1rem}
    .btn-approve{background:#10b981;color:white;border:none;padding:.7rem 1.5rem;border-radius:8px;font-size:.95rem;font-weight:600;cursor:pointer;flex:1}.btn-approve:hover{background:#059669}
    .btn-reject{background:#f3f4f6;color:#374151;border:2px solid #ddd;padding:.7rem 1.5rem;border-radius:8px;font-size:.95rem;font-weight:600;cursor:pointer}.btn-reject:hover{background:#e5e7eb}
    .done-banner{background:#d1fae5;border-radius:8px;padding:.8rem;color:#065f46;font-weight:600;margin-top:1rem;text-align:center}
    .rejected-banner{background:#f3f4f6;border-radius:8px;padding:.8rem;color:#374151;font-weight:600;margin-top:1rem;text-align:center}
    .final-box{background:#f0fdf4;border:2px solid #10b981;border-radius:8px;padding:.8rem;white-space:pre-wrap;line-height:1.6}
    .err-box{font-size:.85rem;color:#dc2626;background:#fee2e2;border-radius:6px;padding:.6rem;font-family:monospace}
    .empty{text-align:center;padding:3rem;color:#888}.empty .ico{font-size:3rem;margin-bottom:1rem}
  </style>
</head>
<body>
<header><h1>🔧 micro:bit Help Desk — Teacher Dashboard</h1><span class="count-badge" id="pendingCount">Loading...</span></header>
<main>
  <div class="toolbar">
    <button class="filter-btn active" id="f-all" onclick="setFilter('all')">All</button>
    <button class="filter-btn" id="f-pending_review" onclick="setFilter('pending_review')">Needs Review</button>
    <button class="filter-btn" id="f-approved" onclick="setFilter('approved')">Approved</button>
    <button class="filter-btn" id="f-rejected" onclick="setFilter('rejected')">Redirected</button>
    <button class="refresh-btn" onclick="loadRequests()">↺ Refresh</button>
  </div>
  <div id="list"><div style="text-align:center;padding:2rem;color:#888">Loading requests...</div></div>
</main>
<script>
let allReqs=[],filter='all',expanded={};
async function loadRequests(){
  try{
    const res=await fetch('/help/requests');const data=await res.json();if(!data.ok)return;
    allReqs=data.requests||[];render();
    const n=allReqs.filter(r=>r.status==='pending_review'||r.status==='llm_error').length;
    document.getElementById('pendingCount').textContent=n===0?'✓ All done':n+' to review';
  }catch(e){console.error(e);}
}
function setFilter(f){filter=f;['all','pending_review','approved','rejected'].forEach(k=>document.getElementById('f-'+k).classList.toggle('active',k===f));render();}
function fmt(iso){const d=new Date(iso);return d.toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})+' · '+d.toLocaleDateString([],{day:'numeric',month:'short'});}
function esc(s){return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function statusBadge(s){const m={queued:['bd-pend','Waiting...'],pending_llm:['bd-pend','Getting hint...'],pending_review:['bd-pend','Needs Review ⚡'],approved:['bd-approved','Approved ✓'],rejected:['bd-rejected','Redirected'],llm_error:['bd-error','Hint failed ⚠️']};const[c,l]=m[s]||['bd-pend',s];return'<span class="badge '+c+'">'+esc(l)+'</span>';}
function render(){
  const list=document.getElementById('list');
  let reqs=filter==='all'?allReqs:allReqs.filter(r=>r.status===filter);
  if(!reqs.length){list.innerHTML='<div class="empty"><div class="ico">📭</div><p>No requests here yet</p></div>';return;}
  list.innerHTML=reqs.map(r=>{
    const isOpen=expanded[r.id];
    const flagBadge=r.flagged?'<span class="badge bd-flag">⚑ Flagged</span>':'';
    const htBadge='<span class="badge bd-'+(r.helpType||'debug')+'">'+(r.helpType==='extend'?'✨ Extend':'🐛 Fix bug')+'</span>';
    const body=isOpen?'<div class="card-body" id="b-'+r.id+'"><em style="color:#888">Loading...</em></div>':'';
    return'<div class="req-card st-'+r.status+(r.flagged?' flagged':'')+'" id="c-'+r.id+'">'+'<div class="card-hdr'+(isOpen?' open':'')+'" onclick="toggle(\''+r.id+'\')">'+'<span class="sname">'+esc(r.studentName)+'</span>'+htBadge+statusBadge(r.status)+flagBadge+'<span class="time-str">'+fmt(r.submittedAt)+'</span>'+'<span class="chevron">▶</span></div>'+body+'</div>';
  }).join('');
  reqs.filter(r=>expanded[r.id]).forEach(r=>loadBody(r.id));
}
async function toggle(id){
  if(expanded[id]){expanded[id]=false;document.getElementById('c-'+id).querySelector('.card-hdr').classList.remove('open');const b=document.getElementById('b-'+id);if(b)b.remove();return;}
  expanded[id]=true;const card=document.getElementById('c-'+id);card.querySelector('.card-hdr').classList.add('open');
  let b=document.getElementById('b-'+id);if(!b){b=document.createElement('div');b.className='card-body';b.id='b-'+id;b.innerHTML='<em style="color:#888">Loading...</em>';card.appendChild(b);}
  await loadBody(id);
}
async function loadBody(id){
  const b=document.getElementById('b-'+id);if(!b)return;
  try{const res=await fetch('/help/requests/'+id);const data=await res.json();if(!data.ok)throw new Error(data.error);b.innerHTML=bodyHtml(data.request);}
  catch(e){b.innerHTML='<div class="err-box">'+esc(e.message)+'</div>';}
}
function bodyHtml(r){
  const canReview=r.status==='pending_review'||r.status==='llm_error';
  const isDone=r.status==='approved'||r.status==='rejected';
  let h='<div class="slabel">Question</div><div class="q-text">'+esc(r.question)+'</div><div class="slabel">Code</div><pre class="code">'+esc(r.code)+'</pre>';
  if(r.llmError)h+='<div class="slabel">Hint Error</div><div class="err-box">'+esc(r.llmError)+'</div>';
  if(canReview)h+='<div class="slabel">AI Suggestion — edit before approving</div><textarea class="sugg" id="e-'+r.id+'">'+esc(r.llmSuggestion||'')+'</textarea><div class="slabel">Teacher note (private)</div><input class="note-input" type="text" id="n-'+r.id+'" placeholder="optional note"><div class="action-row"><button class="btn-approve" onclick="review(\''+r.id+'\',\'approve\')">✓ Approve &amp; Send</button><button class="btn-reject" onclick="review(\''+r.id+'\',\'reject\')">→ I\'ll help them myself</button></div>';
  if(isDone)h+='<div class="slabel">Response sent</div><div class="final-box">'+esc(r.finalResponse||'')+'</div>'+(r.status==='approved'?'<div class="done-banner">✓ Hint sent to student</div>':'<div class="rejected-banner">→ Student redirected to you</div>');
  return h;
}
async function review(id,decision){
  const editEl=document.getElementById('e-'+id),noteEl=document.getElementById('n-'+id);
  try{
    const res=await fetch('/help/requests/'+id+'/review',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({decision,editedResponse:editEl?.value.trim()||'',teacherNote:noteEl?.value.trim()||''})});
    const data=await res.json();if(!data.ok)throw new Error(data.error);
    expanded[id]=false;await loadRequests();
  }catch(e){alert('Error: '+e.message);}
}
loadRequests();setInterval(loadRequests,30000);
</script>
</body></html>`;

// ─── Express router ───────────────────────────────────────────────────────────

export function createHelpDeskRouter(): Router {
  const router = Router();

  router.get("/", (_req: Request, res: Response) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.send(STUDENT_HTML);
  });

  router.get("/teacher", (_req: Request, res: Response) => {
    res.setHeader("content-type", "text/html; charset=utf-8");
    res.send(TEACHER_HTML);
  });

  // REST API — student
  router.post("/submit", (req: Request, res: Response) => {
    try {
      res.json(actionSubmitHelp(req.body));
    } catch (err: unknown) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.get("/response/:id", (req: Request, res: Response) => {
    try {
      res.json(actionGetResponse(String(req.params.id)));
    } catch (err: unknown) {
      res.status(404).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // REST API — teacher
  router.get("/requests", (_req: Request, res: Response) => {
    res.json(actionListRequests());
  });

  router.get("/requests/:id", (req: Request, res: Response) => {
    try {
      res.json(actionGetRequest(String(req.params.id)));
    } catch (err: unknown) {
      res.status(404).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  router.post("/requests/:id/review", (req: Request, res: Response) => {
    try {
      const { decision, editedResponse, teacherNote } = req.body;
      res.json(actionReviewRequest(String(req.params.id), decision, editedResponse, teacherNote));
    } catch (err: unknown) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  return router;
}
