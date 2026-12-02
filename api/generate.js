const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: { message: "Method not allowed" } });
  }

  const prompt = req.body && req.body.prompt;
  if (!prompt || typeof prompt !== "string" || prompt.length > 8000) {
    return res.status(400).json({ error: { message: "Bad request" } });
  }

  const key = process.env.GEMINI_API_KEY;
  if (!key) {
    return res.status(500).json({ error: { message: "Server is missing GEMINI_API_KEY" } });
  }

  // Models are tried in order. If one is busy or missing, the next one is used.
  // To change the list, set GEMINI_MODELS in Vercel, for example: model-one,model-two
  const models = (process.env.GEMINI_MODELS ||
    "gemini-3.8-flash,gemini-3.6-flash,gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-2.5-flash")
    .split(",")
    .map(function (m) { return m.trim(); })
    .filter(Boolean);

  let lastStatus = 500;
  let lastMessage = "The AI request failed.";

  for (const model of models) {
    for (let attempt = 0; attempt < 2; attempt++) {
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
              generationConfig: { maxOutputTokens: 8192 }
            })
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
            await sleep(1200);
            continue;
          }
          break;
        }

        // Model name not found or not allowed: go straight to the next model.
        if (r.status === 404 || r.status === 400) {
          break;
        }

        // Bad key or permissions: other models will not help.
        return res.status(r.status).json({ error: { message: lastMessage } });
      } catch (e) {
        lastStatus = 500;
        lastMessage = "Could not reach the AI service";
        break;
      }
    }
  }

  if (lastStatus === 429 || lastStatus === 503) {
    lastMessage = "The AI is very busy right now. Please wait a minute and try again.";
  }
  return res.status(lastStatus).json({ error: { message: lastMessage } });
}
