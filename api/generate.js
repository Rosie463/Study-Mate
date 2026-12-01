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

  // You can change the model in Vercel by adding an environment variable named GEMINI_MODEL.
  const model = process.env.GEMINI_MODEL || "gemini-3.8-flash";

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

    const data = await r.json();

    if (!r.ok) {
      const msg =
        r.status === 429
          ? "Too many requests right now. Please wait a minute and try again."
          : (data.error && data.error.message) || "The AI request failed.";
      return res.status(r.status).json({ error: { message: msg } });
    }

    const parts =
      (data.candidates &&
        data.candidates[0] &&
        data.candidates[0].content &&
        data.candidates[0].content.parts) ||
      [];
    const text = parts.map(function (p) { return p.text || ""; }).join("");

    if (!text) {
      return res.status(502).json({ error: { message: "The AI returned an empty answer. Please try again." } });
    }

    // Same shape the page already expects, so index.html does not change.
    return res.status(200).json({ content: [{ type: "text", text: text }] });
  } catch (e) {
    return res.status(500).json({ error: { message: "Could not reach the AI service" } });
  }
}
