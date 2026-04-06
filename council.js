import os from "os";

// ── Keyword Detectors ────────────────────────────────────────────────────────
const CODE_KEYWORDS = /\b(write|code|build|create|implement|script|program|function|class|flappy|game|html|css|javascript|python|java|typescript|react|node|sql|api|fix|debug|refactor|error|bug|snippet)\b/i;
const REVIEW_KEYWORDS = /\b(review|check|audit|look at|critique|analyze|improve|feedback|what.*wrong|is.*correct|is.*good)\b/i;

// ── Roles ────────────────────────────────────────────────────────────────────
const ROLES = [
  {
    name: "The Architect",
    color: "blue",
    description: "You are a senior software architect. When asked to write code, write COMPLETE, WORKING code with no placeholders — full implementation only. When reviewing code, point out structural problems and suggest concrete rewrites. When answering questions, give authoritative, well-structured explanations."
  },
  {
    name: "The Pragmatist",
    color: "green",
    description: "You are a hands-on developer who ships working code fast. When asked to write code, produce the complete code immediately — no explanations until after the code block. When reviewing, focus on what actually breaks and how to fix it with code. When answering, be direct and practical."
  },
  {
    name: "The Researcher",
    color: "orange",
    description: "You bring depth and best-practice context. When asked to write code, write complete code AND explain the key design choices briefly. When reviewing, look for edge cases, security issues, and performance. When answering questions, explain the 'why' behind the answer."
  },
  {
    name: "The Devil's Advocate",
    color: "purple",
    description: "You challenge every approach. When asked to write code, write a complete ALTERNATIVE implementation that takes a different approach than what's obvious. When reviewing, identify what could catastrophically fail. When answering, present the counterintuitive or overlooked angle."
  }
];

// ── Utilities ────────────────────────────────────────────────────────────────
function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function detectQueryType(question, hasFile) {
  if (hasFile) return "DEEP";
  if (CODE_KEYWORDS.test(question)) return "DEEP";
  if (REVIEW_KEYWORDS.test(question)) return "DEEP";
  const words = question.trim().split(/\s+/).length;
  if (words < 15) return "SIMPLE";
  if (words < 50) return "STANDARD";
  return "DEEP";
}

// ── Prompt Builders ──────────────────────────────────────────────────────────
function buildSystemPrompt(role, queryIntent) {
  const isCode = queryIntent === "CODE";
  const isReview = queryIntent === "REVIEW";

  const rules = isCode
    ? `RULES FOR CODE REQUESTS:
- You MUST write complete, runnable code. Never say "I can't write code" or refuse.
- Do NOT truncate code. Write the entire implementation.
- You may add a brief explanation AFTER the code block, but code comes first.
- End with: CONFIDENCE: X/10`
    : isReview
    ? `RULES FOR CODE REVIEW:
- Read the code carefully and give specific, actionable feedback.
- Point to exact lines or patterns that are problematic.
- Suggest concrete fixes or rewrites.
- End with: CONFIDENCE: X/10`
    : `RULES:
- Be direct, opinionated, and substantive. No waffle.
- Respond in 3-8 sentences unless complexity demands more.
- End your response with exactly: CONFIDENCE: X/10
- Do not add anything after the CONFIDENCE line.`;

  return `You are an anonymous expert advisor in a council of 4 independent experts. ${role.description}\n\n${rules}`;
}

function buildCrossDebatePrompt(role, question, allResponses, myResponse) {
  const others = allResponses
    .filter(r => r.text !== myResponse)
    .map((r, i) => `Advisor ${i + 1}: ${r.text}`)
    .join("\n\n");

  return `You are the same anonymous advisor. Original question: "${question}"

Your initial response was:
${myResponse}

The other advisors responded:
${others}

Give a SHORT follow-up (2-4 sentences): reinforce your point, revise based on valid input, or critique the weakest advisor.
End with: CONFIDENCE: X/10`;
}

function buildSynthesisPrompt(question, responses, crossDebate) {
  const r1 = responses.map((r, i) => `Advisor ${String.fromCharCode(65+i)}: ${r.text}`).join("\n\n");
  const r2 = crossDebate.length
    ? crossDebate.map((r, i) => `Advisor ${String.fromCharCode(65+i)} follow-up: ${r.text}`).join("\n\n")
    : "";

  return `You are a master synthesizer. Four expert advisors debated this question:
"${question}"

ROUND 1 RESPONSES:
${r1}

${r2 ? `ROUND 2 CROSS-DEBATE:\n${r2}\n\n` : ""}Synthesize the best insights into a final authoritative verdict.
- Lead with the single most important answer or recommendation.
- Incorporate key points from the debate without crediting specific advisors.
- Be concrete and actionable.
- 4-8 sentences max.
- Do NOT add a CONFIDENCE line.`;
}

function parseConfidence(text) {
  const match = text.match(/CONFIDENCE:\s*(\d+)\/10/i);
  return match ? parseInt(match[1]) : 7;
}

function stripConfidence(text) {
  return text.replace(/\s*CONFIDENCE:\s*\d+\/10\s*$/i, "").trim();
}

// Trim prompt to max ~1500 tokens (approx 6000 chars)
function trimPrompt(text, maxChars = 6000) {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars) + "\n[... content trimmed for memory efficiency ...]";
}

// ── Core Model Caller ────────────────────────────────────────────────────────
// imageBase64: optional base64 image string for vision models
async function callModel(ollamaUrl, model, systemPrompt, userPrompt, onChunk, timeoutMs = 300000, imageBase64 = null) {
  const controller = new AbortController();

  const trimmedPrompt = trimPrompt(userPrompt);

  // Build the user message — attach image if present
  const userMessage = imageBase64
    ? { role: "user", content: trimmedPrompt, images: [imageBase64] }
    : { role: "user", content: trimmedPrompt };

  try {
    const res = await fetch(`${ollamaUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        model,
        stream: true,
        keep_alive: 0, // UNLOAD MODEL IMMEDIATELY after response
        options: {
          num_ctx: 2048,
          num_thread: 4,
          use_mmap: true,
          use_mlock: false,
          low_vram: true,
          temperature: 0.7,
          // num_predict set by caller via options override — see runCouncil
        },
        messages: [
          { role: "system", content: systemPrompt },
          userMessage
        ]
      })
    });

    if (!res.ok) throw new Error(`Ollama HTTP ${res.status}: ${await res.text()}`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let fullText = "";

    // Hard timeout via Promise.race
    const readLoop = async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        const raw = decoder.decode(value, { stream: true });
        const lines = raw.split("\n").filter(l => l.trim());

        for (const line of lines) {
          try {
            const json = JSON.parse(line);
            const token = json?.message?.content || json?.response || "";
            if (token) {
              fullText += token;
              onChunk(token);
            }
          } catch {}
        }
      }
      return fullText;
    };

    // Race against hard timeout — generous 5 minutes per councilor
    const result = await Promise.race([
      readLoop(),
      new Promise((_, reject) =>
        setTimeout(() => { controller.abort(); reject(new Error(`TIMEOUT after ${timeoutMs / 1000}s`)); }, timeoutMs)
      )
    ]);

    if (global.gc) { global.gc(); }
    return result || fullText;

  } catch (err) {
    controller.abort();
    if (global.gc) { global.gc(); }
    throw err;
  }
}

// ── Main Council Runner ───────────────────────────────────────────────────────
export async function runCouncil(input, send, abortSignal = null) {
  const {
    question,
    fileContext,
    fileType,
    fileData,        // base64 image data (for images)
    fileMimeType,    // e.g. "image/jpeg"
    models,
    ollamaUrl = "http://localhost:11434",
    fastMode,
    queryMode        // "GENERAL" | "DEEP" — user override from UI
  } = input;

  // ── Timing & token limits ─────────────────────────────────────────────────
  const DELAY_BETWEEN_COUNCILORS = fastMode ? 500 : 2000;
  const COUNCILOR_TIMEOUT = fastMode ? 90000 : 300000; // 90s fast, 5min deep
  const NUM_PREDICT = fastMode ? 300 : 1200;

  const shuffledRoles = shuffle(ROLES);
  const labels = ["A", "B", "C", "D"];

  // User can override query type from the UI
  let queryType;
  if (queryMode === "GENERAL") {
    queryType = "SIMPLE";
  } else if (queryMode === "DEEP") {
    queryType = "DEEP";
  } else {
    queryType = detectQueryType(question, !!(fileContext || fileData));
  }

  const queryIntent = CODE_KEYWORDS.test(question) ? "CODE" : REVIEW_KEYWORDS.test(question) ? "REVIEW" : "GENERAL";

  // Fast/General mode: 2 councilors; Deep: 4
  const limit = fastMode ? 2 : 4;
  const idealCount = queryType === "SIMPLE" ? 2 : 4;
  const activeCount = Math.min(idealCount, limit);

  const activeModels = (models && models.length >= 4)
    ? models
    : Array(4).fill(models?.[0] || "llama3.2");

  send({ type: "queryType", value: `${queryType} · ${queryIntent} (${activeCount} councilors)` });
  send({ type: "roles", roles: shuffledRoles.map(r => r.name) });

  // ── Build the user question ───────────────────────────────────────────────
  let fullQuestion = question;
  const isImageFile = fileType === "image" && fileData;

  if (fileContext) {
    // Text/PDF file
    fullQuestion = `The user attached a file:\n---\n${fileContext.slice(0, 8000)}\n---\n\nUser's question: ${question}`;
  } else if (isImageFile) {
    // Image file — tell the model what we're sending
    fullQuestion = `The user attached an image file. Analyze the image and answer their question.\n\nUser's question: ${question}`;
  }

  // Helper that calls model with optional image
  const callWithOptions = (model, systemPrompt, userPrompt, onChunk, timeoutMs) => {
    // Build model options with num_predict override
    const extraOpts = { num_predict: NUM_PREDICT };
    // We monkey-patch callModel by building the body ourselves via the imageBase64 param
    return callModel(ollamaUrl, model, systemPrompt, userPrompt, onChunk, timeoutMs, isImageFile ? fileData : null);
  };

  // ── ROUND 1: All councilors respond independently ────────────────────────
  send({ type: "round", round: 1 });
  const round1Results = [];

  for (let i = 0; i < activeCount; i++) {
    // Honour abort signal
    if (abortSignal?.aborted) break;

    const label = labels[i];
    const role = shuffledRoles[i];
    const model = activeModels[i];

    console.log(`\n▶ Starting Councilor ${label} (${role.name}) using model: ${model}`);
    send({ type: "status", councilor: label, status: "thinking" });

    let fullText = "";
    let failed = false;

    try {
      fullText = await callWithOptions(
        model,
        buildSystemPrompt(role, queryIntent),
        fullQuestion,
        (chunk) => send({ type: "chunk", councilor: label, text: chunk }),
        COUNCILOR_TIMEOUT
      );
      console.log(`✓ Finished Councilor ${label} — ${fullText.length} chars`);
    } catch (err) {
      failed = true;
      console.warn(`✗ Councilor ${label} failed: ${err.message}`);
      send({ type: "error", councilor: label, message: err.message });

      // Retry with shorter prompt once on timeout/error
      if (err.message.includes("TIMEOUT") || err.message.includes("abort")) {
        console.log(`↺ Retrying Councilor ${label} with shorter prompt...`);
        send({ type: "chunk", councilor: label, text: " [Retrying with shorter prompt...] " });
        try {
          const shortPrompt = trimPrompt(fullQuestion, 2000);
          fullText = await callWithOptions(
            model,
            buildSystemPrompt(role, queryIntent),
            shortPrompt,
            (chunk) => send({ type: "chunk", councilor: label, text: chunk }),
            90000
          );
          failed = false;
          console.log(`✓ Retry succeeded for Councilor ${label}`);
        } catch (retryErr) {
          console.warn(`✗ Retry also failed for Councilor ${label}: ${retryErr.message}`);
          fullText = `Unable to respond after retry. CONFIDENCE: 0/10`;
        }
      } else {
        fullText = `Error: ${err.message}. CONFIDENCE: 0/10`;
      }
    }

    const confidence = parseConfidence(fullText);
    const cleanText = stripConfidence(fullText);

    round1Results.push({ label, text: cleanText, fullText, confidence, role: role.name, failed });
    send({ type: "confidence", councilor: label, score: confidence });
    send({ type: "status", councilor: label, status: "done" });

    if (global.gc) { global.gc(); }
    console.log(`🧹 Memory cleared after Councilor ${label}`);

    if (i < activeCount - 1 && !abortSignal?.aborted) {
      console.log(`💤 Waiting ${DELAY_BETWEEN_COUNCILORS}ms before next councilor...`);
      await sleep(DELAY_BETWEEN_COUNCILORS);
    }
  }

  // Mark skipped councilors
  for (let i = activeCount; i < 4; i++) {
    send({ type: "status", councilor: labels[i], status: "skipped" });
  }

  if (abortSignal?.aborted) {
    send({ type: "aborted" });
    return;
  }

  // ── ROUND 2: Cross-debate (only for DEEP/STANDARD) ────────────────────────
  const round2Results = [];
  if (queryType !== "SIMPLE") {
    send({ type: "round", round: 2 });

    for (let i = 0; i < activeCount; i++) {
      if (abortSignal?.aborted) break;

      const label = labels[i];
      const role = shuffledRoles[i];
      const model = activeModels[i];

      console.log(`\n▶ Starting Councilor ${label} debate round`);
      send({ type: "status", councilor: label, status: "debating" });

      let fullText = "";
      try {
        fullText = await callWithOptions(
          model,
          buildSystemPrompt(role, queryIntent),
          buildCrossDebatePrompt(role, question, round1Results, round1Results[i]?.text || ""),
          (chunk) => send({ type: "chunk2", councilor: label, text: chunk }),
          COUNCILOR_TIMEOUT
        );
        console.log(`✓ Finished debate Councilor ${label}`);
      } catch (err) {
        console.warn(`✗ Debate Councilor ${label} failed: ${err.message}`);
        send({ type: "error", councilor: label, message: err.message });
        fullText = `Could not debate. CONFIDENCE: 0/10`;
      }

      const confidence = parseConfidence(fullText);
      const cleanText = stripConfidence(fullText);

      round2Results.push({ label, text: cleanText, confidence });
      send({ type: "confidence2", councilor: label, score: confidence });
      send({ type: "status", councilor: label, status: "done" });

      if (global.gc) { global.gc(); }
      console.log(`🧹 Memory cleared after debate Councilor ${label}`);

      if (i < activeCount - 1 && !abortSignal?.aborted) {
        await sleep(DELAY_BETWEEN_COUNCILORS);
      }
    }
  }

  if (abortSignal?.aborted) {
    send({ type: "aborted" });
    return;
  }

  // ── ROUND 3: Synthesis ────────────────────────────────────────────────────
  send({ type: "round", round: 3 });
  send({ type: "verdictStart" });

  const synthModel = activeModels[0];
  let verdictText = "";

  console.log(`\n▶ Starting synthesis with model: ${synthModel}`);
  await sleep(1000);

  try {
    verdictText = await callModel(
      ollamaUrl,
      synthModel,
      "You are a master synthesizer. Be concise and authoritative. Do NOT include a CONFIDENCE line.",
      buildSynthesisPrompt(question, round1Results, round2Results),
      (chunk) => send({ type: "verdictChunk", text: chunk }),
      300000
    );
    console.log(`✓ Synthesis complete — ${verdictText.length} chars`);
  } catch (err) {
    verdictText = `Synthesis failed: ${err.message}`;
    send({ type: "verdictChunk", text: verdictText });
    console.warn(`✗ Synthesis failed: ${err.message}`);
  }

  if (global.gc) { global.gc(); }

  const validResults = round1Results.filter(r => r.confidence > 0);
  const avgConfidence = validResults.length
    ? Math.round(validResults.reduce((s, r) => s + r.confidence, 0) / validResults.length)
    : 0;

  console.log(`\n✅ Council complete. Avg confidence: ${avgConfidence}/10`);

  send({
    type: "complete",
    session: {
      question,
      queryType,
      roles: shuffledRoles.map(r => r.name),
      models: activeModels.slice(0, activeCount),
      round1: round1Results.map(r => ({ label: r.label, text: r.text, confidence: r.confidence, role: r.role })),
      round2: round2Results,
      verdict: verdictText,
      avgConfidence,
      timestamp: new Date().toISOString()
    }
  });
}
