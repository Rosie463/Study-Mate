const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: { message: "Method not allowed" } });
  }

  const prompt = req.body && req.body.prompt;
  if (!prompt || typeof prompt !== "string" || prompt.length > 12000) {
    return res.status(400).json({ error: { message: "Bad request" } });
  }

  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    return res.status(500).json({ error: { message: "Server is missing GEMINI_API_KEY" } });
  }

  // Models are tried in order. If one is busy, slow, or missing, the next one is used.
  // To change the list, set GEMINI_MODELS in Vercel, for example: model-one,model-two
  const models = (process.env.GEMINI_MODELS ||
    "gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-2.5-flash")
    .split(",")
    .map(function (m) { return m.trim(); })
    .filter(Boolean);

  // Less "thinking" time = much faster answers. Default is "low".
  // To change it, set GEMINI_THINKING in Vercel to minimal, low, medium, high, or off.
  const level = (process.env.GEMINI_THINKING || "low").trim().toLowerCase();

  const startedAt = Date.now();
  const TOTAL_MS = 56000;       // stop everything after about 56 seconds
  const PER_REQUEST_MS = 40000; // give up on one model after about 40 seconds (long lessons need time)

  let lastStatus = 500;
  let lastMessage = "The AI request failed.";

  for (const model of models) {
    let think = level !== "off";
    for (let attempt = 0; attempt < 2; attempt++) {
      const remaining = TOTAL_MS - (Date.now() - startedAt);
      if (remaining < 4000) {
        return res.status(504).json({
          error: { message: "The AI is very busy right now. Please wait a minute and try again." }
        });
      }

      const controller = new AbortController();
      const timer = setTimeout(function () { controller.abort(); }, Math.min(PER_REQUEST_MS, remaining));

      try {
        const r = await fetch(
          "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "x-goog-api-key": key
            },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: think
                ? { maxOutputTokens: 8192, thinkingConfig: { thinkingLevel: level } }
                : { maxOutputTokens: 8192 }
            }),
            signal: controller.signal
          }
        );

        const data = await r.json().catch(function () { return {}; });

        if (r.ok) {
          const parts =
            (data.candidates &&
              data.candidates[0] &&
              data.candidates[0].content &&
              data.candidates[0].content.parts) ||
            [];
          const text = parts.map(function (p) { return p.text || ""; }).join("");
          if (text) {
            // Same shape the page already expects, so index.html does not change.
            return res.status(200).json({ content: [{ type: "text", text: text }] });
          }
          lastStatus = 502;
          lastMessage = "The AI returned an empty answer. Please try again.";
          break;
        }

        lastStatus = r.status;
        lastMessage = (data.error && data.error.message) || lastMessage;

        // Busy or overloaded: wait a moment, retry once, then move to the next model.
        if (r.status === 503 || r.status === 500 || r.status === 429) {
          if (attempt === 0) {
            await sleep(800);
            continue;
          }
          break;
        }

        // This model may not accept the thinking setting: retry once without it.
        if (r.status === 400 && think) {
          think = false;
          attempt--;
          continue;
        }

        // Model name not found or not allowed: go straight to the next model.
        if (r.status === 404 || r.status === 400) {
          break;
        }

        // Bad key or permissions: other models will not help.
        return res.status(r.status).json({ error: { message: lastMessage } });
      } catch (e) {
        // Timed out or network problem: move on to the next model.
        lastStatus = 504;
        lastMessage = "The AI took too long to answer.";
        break;
      } finally {
        clearTimeout(timer);
      }
    }
  }

  if (lastStatus === 429 || lastStatus === 503 || lastStatus === 504) {
    lastMessage = "The AI is very busy right now. Please wait a minute and try again.";
  }
  return res.status(lastStatus).json({ error: { message: lastMessage } });
}
