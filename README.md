# 💀 Skull Council

An offline AI council app — 4 anonymous LLM advisors debate your questions and deliver a synthesized verdict. Runs entirely locally via Ollama.

## Requirements

- [Node.js](https://nodejs.org) v18+
- [Ollama](https://ollama.com) running locally with at least one model pulled

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Pull a model in Ollama (if you haven't already)
ollama pull llama3.2

# 3. Start the server
npm start

# 4. Open in browser
http://localhost:3000
```

## First Run

On first load you'll see the Setup Wizard:
1. **Step 1** — Test your Ollama connection (default: `http://localhost:11434`)
2. **Step 2** — Assign a model to each of the 4 councilors
3. **Step 3** — Enter the Chamber and start asking

## Features

- 🔀 **3-round debate** — Independent responses → Cross-debate → Synthesis
- 🎭 **Hidden roles** — The Critic, The Builder, The Researcher, Devil's Advocate
- ⚡ **Smart routing** — SIMPLE (2 models), STANDARD (4 models), DEEP (4 models + fact-check)
- 📁 **File upload** — PDF, images, code files, plain text
- 💾 **Session history** — All sessions saved locally, exportable as MD or JSON
- 📊 **Confidence scores** — Each councilor self-rates their certainty
- 🖥️ **Discord-style UI** — Live streaming, status indicators, members panel

## Performance Tips

- Use quantized models (Q4_K_M) for lower VRAM usage
- Models are called sequentially and unloaded after each response
- Adjust `num_ctx` in `council.js` if you need longer context

## Project Structure

```
skull-council/
├── server.js       # Express backend, routes, SSE, file upload
├── council.js      # Orchestration engine, roles, debate logic
├── storage.js      # Session persistence (lowdb → sessions.json)
├── package.json
├── public/
│   └── index.html  # Complete Discord-style UI (single file)
└── uploads/        # Temp file storage (auto-cleared on start)
```

## Commands

```bash
npm start      # Production
npm run dev    # Auto-restart on file changes (Node 18+)
```
