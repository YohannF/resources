#!/usr/bin/env node
// Compte l'usage des prompts du site dans les sessions locales d'agents
// (Claude Code, Codex, Cursor) et écrit data/usage.json.
// Usage : node scripts/prompt-usage.mjs

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const home = homedir();
const SOURCES = [
  { tool: "Claude Code", dir: path.join(home, ".claude/projects") },
  { tool: "Codex", dir: path.join(home, ".codex/sessions") },
  { tool: "Cursor", dir: path.join(home, ".cursor/projects") },
];
// Le dépôt du site lui-même : y coller un prompt, c'est le cataloguer, pas l'utiliser.
const IGNORED_PROJECTS = new Set(["resources"]);
const SITE_MARKER = "yohannf.github.io/resources";

function unescapeHtml(value) {
  return value
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

function normalize(value) {
  return value
    .toLowerCase()
    .replace(/<[^>]+>/g, " ")
    .replace(/\d+/g, "#")
    .replace(/[^\p{L}\p{N}#]+/gu, " ")
    .trim();
}

function readPrompts() {
  const html = readFileSync(path.join(root, "index.html"), "utf8");
  const prompts = [];
  const re = /<article class="item" id="(prompt-[^"]+)"[^>]*>.*?data-copy="([^"]*)"/gs;
  for (const [, id, raw] of html.matchAll(re)) {
    const text = unescapeHtml(raw);
    const body = text.replace(/^\s*\/[\w:-]+\s+/, "");
    const needle = normalize(body).slice(0, 160);
    // Extrait brut pour rg : le plus long passage sans chiffre, guillemet ni retour.
    const snippet = body.split(/[\d"\\\n]+/).sort((a, b) => b.length - a.length)[0].trim().slice(0, 40);
    prompts.push({ id, needle, snippet });
  }
  return prompts;
}

function candidateFiles(prompts) {
  const args = ["-l", "-i", "-F", "--glob", "*.jsonl", "--glob", "!**/subagents/**", "--glob", "!**/tool-results/**"];
  for (const p of prompts) args.push("-e", p.snippet);
  const files = [];
  for (const source of SOURCES) {
    let out = "";
    try {
      out = execFileSync("rg", [...args, source.dir], { encoding: "utf8", maxBuffer: 64 << 20 });
    } catch (error) {
      if (error.status !== 1) throw error; // 1 = aucun résultat
    }
    for (const file of out.split("\n").filter(Boolean)) files.push({ file, tool: source.tool });
  }
  return files;
}

function projectFromPath(cwd) {
  if (!cwd) return null;
  const worktree = cwd.match(/^(.*?)\/\.(?:claude|codex)\/worktrees\//);
  if (worktree) return path.basename(worktree[1]);
  const cursorWt = cwd.match(/\/\.cursor\/worktrees\/([^/]+)/);
  if (cursorWt) return cursorWt[1];
  const codexWt = cwd.match(/\/\.codex\/worktrees\/[^/]+\/([^/]+)/);
  if (codexWt) return codexWt[1];
  return path.basename(cwd);
}

function projectFromCursorDir(file) {
  const dir = file.split("/.cursor/projects/")[1]?.split("/")[0] ?? "";
  return dir
    .replace(/^Users-[^-]+-cursor-worktrees-/, "")
    .replace(/^Users-[^-]+-(Documents-)?/, "")
    .replace(/-[a-z]{4}$/, "") || dir;
}

function textOf(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part && (part.type === "text" || part.type === "input_text"))
    .map((part) => part.text)
    .join("\n");
}

// Chaque fichier donne une liste de messages humains : { key, date, project, text }.
function humanMessages(file, tool) {
  const lines = readFileSync(file, "utf8").split("\n");
  const messages = [];
  if (tool === "Claude Code") {
    for (const line of lines) {
      if (!line.includes('"type":"user"')) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (entry.type !== "user" || entry.isSidechain || entry.isMeta) continue;
      if (entry.origin && entry.origin.kind !== "human") continue;
      const text = textOf(entry.message?.content);
      if (!text) continue;
      messages.push({ key: entry.uuid || `${file}:${messages.length}`, date: entry.timestamp, project: projectFromPath(entry.cwd), text });
    }
  } else if (tool === "Codex") {
    let cwd = null;
    let subagent = false;
    for (const line of lines) {
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      const payload = entry.payload || {};
      if (entry.type === "session_meta") {
        cwd = payload.cwd;
        subagent = Boolean(payload.parent_thread_id);
      }
      if (subagent) break;
      if (entry.type === "response_item" && payload.type === "message" && payload.role === "user") {
        messages.push({ key: `${file}:${messages.length}`, date: entry.timestamp, project: projectFromPath(cwd), text: textOf(payload.content) });
      }
    }
  } else {
    const fallbackDate = statSync(file).mtime.toISOString();
    for (const line of lines) {
      if (!line.startsWith('{"role":"user"')) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      const text = textOf(entry.message?.content);
      const query = text.match(/<user_query>([\s\S]*?)<\/user_query>/);
      if (!query) continue;
      const stamp = text.match(/<timestamp>([^<]+)<\/timestamp>/);
      const parsed = stamp ? new Date(stamp[1].replace(/\s*\(UTC([+-]\d+)\)/, " GMT$1")) : null;
      const date = parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : fallbackDate;
      messages.push({ key: `${file}:${messages.length}`, date, project: projectFromCursorDir(file), text: query[1] });
    }
  }
  return messages;
}

function main() {
  const prompts = readPrompts();
  const uses = new Map(prompts.map((p) => [p.id, []]));
  const seen = new Set();
  for (const { file, tool } of candidateFiles(prompts)) {
    const sessionHits = new Set();
    for (const message of humanMessages(file, tool)) {
      if (message.text.includes(SITE_MARKER)) continue;
      if (!message.project || IGNORED_PROJECTS.has(message.project)) continue;
      const normalized = normalize(message.text);
      for (const prompt of prompts) {
        if (!normalized.includes(prompt.needle)) continue;
        // Une session compte une fois par prompt ; un message repris dans une autre session aussi.
        const key = `${prompt.id}|${message.key}`;
        if (seen.has(key) || sessionHits.has(prompt.id)) continue;
        seen.add(key);
        sessionHits.add(prompt.id);
        uses.get(prompt.id).push({ date: message.date, project: message.project, tool });
      }
    }
  }
  const out = { generatedAt: new Date().toISOString(), prompts: {} };
  for (const [id, history] of uses) {
    history.sort((a, b) => (a.date < b.date ? 1 : -1));
    out.prompts[id] = { count: history.length, history };
  }
  writeFileSync(path.join(root, "data/usage.json"), `${JSON.stringify(out, null, 2)}\n`);
  for (const [id, { count, history }] of Object.entries(out.prompts)) {
    const last = history[0];
    console.log(`${String(count).padStart(3)}  ${id}${last ? `  (dernier : ${last.date.slice(0, 10)}, ${last.project}, ${last.tool})` : ""}`);
  }
}

main();
