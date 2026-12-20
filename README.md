# Recall — a local vocabulary trainer

Recall is a Chinese-language English vocabulary trainer built with React, TypeScript, FastAPI and SQLite. This runnable edition includes 20 original sample cards across four study tracks. It runs on your computer and requires no account or API key.

## Run locally

Use Python 3.12, Node.js 22.12+ and npm. From the repository root on macOS or Linux, run:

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

Open [127.0.0.1:8893](http://127.0.0.1:8893/). Stop with Ctrl+C. The server uses a temporary database, never a preconfigured learner database. Normal shutdown removes the temporary library. Browser preferences and files you download can persist. Use sample data only. Keep this app on loopback.

## Try a session

1. Choose L1 and L2, set the batch size to 10 and start a session. Each track has five cards. L4 is a parallel business track.
2. Recall a Chinese meaning. Press Enter to submit or choose **不会**. Finish the group to see the results.
3. Open **borrow** after grading. Expand **单词详解** to compare borrowing and lending. Check the dashboard for updated progress.
4. Start another session to try pause and resume. An ordinary page refresh keeps the current session while the server runs.

## Architecture

- `demo.py` creates sample cards and explicit tier assignments. Course tiers select candidates independently of mastery.
- `backend/store.py` manages sessions, grading and local persistence. `backend/rules.py` computes review state.
- `frontend/src/` contains the study, card, review and dashboard views. The UI talks to the same local origin.
- No recordings, external dictionaries, pretrained learner state or hosted services are required.

## Tests

With the environment above active, run `python -m pytest -q test_demo.py` and `npm --prefix frontend test`. The integration test exercises a ten-question session, answer visibility and lesson access.

See [NOTICE.md](NOTICE.md) for sample and dependency information.

## Try a related word

During a study session, select **联想学习** to find a related word. Try a separate recall, inspect the result, then return to the original question. The current draft stays in place. Opening a future review card requires a replacement so it cannot be scored immediately after you see the answer.

History is filtered before grouping and pagination. The migration ZIP includes the original sample explanation for **borrow**. Use only synthetic data for this demonstration.
