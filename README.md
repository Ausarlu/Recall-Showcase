# Recall — Local-First English Vocabulary & Listening/Reading Trainer

Recall is a local-first, privacy-respecting English vocabulary, phrase, listening, and reading trainer built with **React, TypeScript, FastAPI, and SQLite**. Designed for long-term CEFR C1 / Cambridge C1 Advanced (CAE) preparation and real-world communication, it runs entirely on loopback with zero accounts, zero cloud lock-in, and zero required API keys.

This runnable showcase ships with **25 original sample cards** (20 words across four tracks `L1–L4` + 5 independent `P-track` phrases and phrasal verbs) and 2 sample usage explanations so you can explore the full learning workflow locally in seconds.

![Recall Home Screen](docs/screenshots/home.png)

---

## Core Features

- **Spaced Review & Dual-Track Practice**
  - **Free-text Chinese Recall (`A Mode`)** with deterministic grading, multi-meaning matching, manual confirmation/correction, and undo.
  - **Fast Self-Review Mode** with keyboard-first flow (`Enter` to confirm, deliberate click-only for "unknown" to prevent accidental taps) and batch review settlement.
  - **Anti-Spoiler Protection**: opening cards or launching **Related-Word Practice (`联想学习`)** during an active session preserves drafts and protects queued review candidates.
- **Audio, Listening & Zero-Overhead Shadowing**
  - **Hybrid Local Pronunciation (`/api/pronounce`)**: supports local audio caching and optional offline neural TTS (Kokoro-82M) with automatic fallback to the browser's native `en-US` Speech Synthesis API when running out of the box.
  - **Listening Trainer (`02 听力精练`)**: continuous sentence playback prioritized by recently studied/weak words or P-track phrases, 3 subtitle modes (blind / English / bilingual), speed & accent controls, and zero-memory browser-native **shadowing recording (`MediaRecorder`)** for instant A/B self-comparison.
  - **Listening-to-Meaning Toggle & Standalone Dictation (`🎧 听音拼写`)**: hide spelling during review to train audio recognition, or launch the independent spelling trainer with variant-aware matching and character-level diff highlights.
- **Reading & Subtitle Catcher (`03 阅读捕词`)**
  - Paste articles, social posts, emails, or `SRT/VTT` subtitles (timestamps cleaned automatically).
  - Highlights **P-track phrases**, **in-progress library words**, and **unknown words** against your live mastery state, while keeping mastered words visually clean.
  - Click any unknown word or select a phrase to capture it directly into the library with its source sentence pre-filled, or copy a one-click AI grammar breakdown prompt.
- **Independent Phrase Track (`P 轨`) & Rich Cards**
  - Tracks phrasal verbs and C1 discourse expressions (`figure out`, `by no means`, `follow up`, `in the long run`, `on the same page`) independently from single-word lemma counts across the dashboard, filters, and study selectors.
  - Structured usage explanations (`单词详解`), safe local **Markdown personal notes** with live preview, personal IPA overrides, and full-fidelity ZIP migration backups.

---

## Architecture

```mermaid
flowchart LR
    UI["React + TypeScript SPA<br/>(Study / Listening / Reading / Dashboard)"] -->|HTTP JSON & Audio Blob| API["FastAPI Local Server<br/>(127.0.0.1 only)"]
    API --> Store["SQLite Event Store<br/>(backend/store.py + rules.py)"]
    API --> Reading["Text & Subtitle Analyzer<br/>(backend/reading.py)"]
    API --> Audio["Pronunciation Service<br/>(backend/pronounce.py)"]
    Audio -->|Optional Local Cache / TTS| Cache["Local Audio Cache"]
    UI -.->|Zero-Config Fallback| WebSpeech["Browser SpeechSynthesis & MediaRecorder"]
```

- `demo.py`: spins up an isolated temporary SQLite database with 25 synthetic cards (`L1–L4` + `P-track`) and 2 usage lessons; automatically cleans up on shutdown.
- `backend/store.py` & `backend/rules.py`: deterministic spaced-repetition state machine, session integrity, correction history, and backup/restore verification.
- `backend/reading.py` & `backend/pronounce.py`: read-only subtitle/text matcher and decoupled local audio endpoint.
- `frontend/src/`: modular React views (`QuickReview`, `Dictation`, `Listening`, `Reading`, `LearningCard`, `Association`, `Dashboard`).

---

## Run Locally

Requires **Python 3.12+**, **Node.js 22.12+**, and **npm**. From the repository root on macOS or Linux:

```sh
python3.12 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.lock
cd frontend
npm ci --ignore-scripts
npm run build
cd ..
python demo.py
```

Open [http://127.0.0.1:8893](http://127.0.0.1:8893/) in your browser. Press `Ctrl+C` to stop.

> The demo always uses a temporary database and synthetic sample data only. Keep the server bound to loopback (`127.0.0.1`).

---

## Suggested Demo Walkthrough

1. **Study & Self-Review (`01 学习首页`)**: Choose `L1`, `L2`, or `P 短语与表达`, run a quick session, test **联想学习**, and open **`borrow`** or **`figure out`** after grading to inspect **单词详解** and Markdown personal notes.
2. **Dictation (`🎧 听音拼写`)**: Launch from the home screen to practice English spelling with instant character-level diff feedback.
3. **Listening & Shadowing (`02 听力精练`)**: Switch to `P · 短语与表达`, test blind listening, and try the browser-native `🎙️ 跟读录一句` A/B recording comparison.
4. **Reading Catcher (`03 阅读捕词`)**: Paste any English paragraph (e.g., *"By no means should we delay the shipment; let us figure out the issue."*) to see phrase highlighting, mastery color-coding, and one-click word capture.

---

## Tests

```sh
python -m pytest -q test_demo.py test_association.py
npm --prefix frontend test
```

## Notice & Sharing Terms

This repository is shared for portfolio review and demonstration. No open-source license has been selected for the project source or sample cards; see [NOTICE.md](NOTICE.md) for third-party dependency licenses.
