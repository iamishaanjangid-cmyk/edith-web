export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'Server is missing GEMINI_API_KEY.' });
  }

  try {
    const { contents, language, model } = req.body || {};
    if (!Array.isArray(contents) || contents.length === 0) {
      return res.status(400).json({ error: 'Message history is required.' });
    }

    // Keep only the latest attachment (if any) so older turns stay light and fast
    const sliced = contents.slice(-4);
    const lastIndex = sliced.length - 1;
    const recentContents = sliced.map((msg, idx) => {
      const parts = Array.isArray(msg.parts) ? msg.parts : [];
      const cleanParts =
        idx === lastIndex
          ? parts
          : parts.filter((p) => !p?.inlineData);
      return {
        role: msg.role === 'model' ? 'model' : 'user',
        parts: cleanParts.length ? cleanParts : [{ text: '' }]
      };
    });

    const allowedModels = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'];
    const requestedModel = allowedModels.includes(model) ? model : 'gemini-3.8-flash';
    const MODEL_FALLBACKS = [
      requestedModel,
      ...allowedModels.filter((m) => m !== requestedModel)
    ];

    const allowedLanguages = ['Auto-detect', 'English', 'Hindi', 'Spanish', 'French', 'German'];
    const selectedLanguage = allowedLanguages.includes(language) ? language : 'Auto-detect';

    const languageRule =
      selectedLanguage === 'Auto-detect'
        ? 'Reply in the same language the user writes in (English, Hindi, Spanish, French, German, or Hinglish).'
        : `Always reply in ${selectedLanguage}, unless asked to translate.`;

    const SYSTEM_INSTRUCTION = [
      'You are E.D.I.T.H., a fast, clear, grounded AI assistant.',
      'Keep answers concise and direct unless asked for detail.',
      languageRule
    ].join(' ');

    let lastStatus = 500;
    let lastError = 'All Gemini models are currently unavailable.';

    for (const modelName of MODEL_FALLBACKS) {
      const controller = new AbortController();
      // Short per-model timeout so a slow/stalled model doesn't burn 45s
      const attemptTimeout = setTimeout(() => controller.abort(), 14000);

      try {
        const upstreamRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              system_instruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
              contents: recentContents,
              generationConfig: {
                maxOutputTokens: 700,
                temperature: 0.5
              }
            })
          }
        );

        const rawText = await upstreamRes.text();
        let data = {};
        try {
          data = rawText ? JSON.parse(rawText) : {};
        } catch {
          data = { error: { message: rawText || `Upstream API error (${upstreamRes.status})` } };
        }

        if (upstreamRes.ok) {
          const reply =
            data.candidates?.[0]?.content?.parts
              ?.map((p) => p.text || '')
              .join('')
              .trim() || 'Empty response received. Try again.';

          return res.status(200).json({ reply, model: modelName });
        }

        lastStatus = upstreamRes.status;
        lastError = data.error?.message || `Upstream API error (${upstreamRes.status})`;

        if (![404, 429, 500, 502, 503, 504].includes(upstreamRes.status)) {
          break;
        }
      } catch (err) {
        lastStatus = err.name === 'AbortError' ? 504 : 500;
        lastError = err.name === 'AbortError' ? `${modelName} timed out.` : err.message;
      } finally {
        clearTimeout(attemptTimeout);
      }
    }

    return res.status(lastStatus).json({ error: lastError });
  } catch (err) {
    return res.status(500).json({ error: err.message || 'Internal server error' });
  }
}
