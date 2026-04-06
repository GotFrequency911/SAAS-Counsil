import { JSONFilePreset } from "lowdb/node";

let db;

async function getDb() {
  if (!db) {
    db = await JSONFilePreset("sessions.json", { sessions: [] });
  }
  return db;
}

export async function saveSession(session) {
  const d = await getDb();
  const entry = { id: session.id || crypto.randomUUID(), ...session };
  d.data.sessions.unshift(entry);
  await d.write();
  return entry;
}

export async function listSessions() {
  const d = await getDb();
  return d.data.sessions.map(s => ({
    id: s.id,
    timestamp: s.timestamp,
    question: s.question?.slice(0, 80),
    queryType: s.queryType,
    avgConfidence: s.avgConfidence
  }));
}

export async function getSession(id) {
  const d = await getDb();
  return d.data.sessions.find(s => s.id === id) || null;
}

export async function deleteSession(id) {
  const d = await getDb();
  d.data.sessions = d.data.sessions.filter(s => s.id !== id);
  await d.write();
}

export function exportMarkdown(session) {
  const lines = [
    `# Skull Council — Session`,
    `**Date:** ${new Date(session.timestamp).toLocaleString()}`,
    `**Query:** ${session.question}`,
    `**Mode:** ${session.queryType}`,
    `**Avg Confidence:** ${session.avgConfidence}/10`,
    ``,
    `## Round 1 — Responses`,
    ``
  ];
  for (const r of session.round1 || []) {
    lines.push(`### Councilor ${r.label} (${r.role}) — ${r.confidence}/10`);
    lines.push(r.text);
    lines.push(``);
  }
  if (session.round2?.length) {
    lines.push(`## Round 2 — Cross-Debate`, ``);
    for (const r of session.round2) {
      lines.push(`### Councilor ${r.label} — ${r.confidence}/10`);
      lines.push(r.text);
      lines.push(``);
    }
  }
  lines.push(`## Council Verdict`, ``, session.verdict || "");
  return lines.join("\n");
}
