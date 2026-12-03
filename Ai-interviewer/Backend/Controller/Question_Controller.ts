import { Request, Response } from "express";
import { AuthRequest } from "../Middlewares/Auth_Middleware";
import { GROQ_CHAT_URL, GROQ_MODEL } from "../Config/Groq";



export const generateQuestions = async (req: AuthRequest, res: Response) => {
  try {
    const GROQ_API_KEY = process.env.GROQ_API_KEY;
    const { role, language, focus, difficulty } = req.body;

    // role and language are each optional, but at least one must be present —
    // otherwise we have nothing to base questions on. focus/difficulty stay required.
    if ((!role && !language) || !focus || !difficulty) {
      return res.status(400).json({ error: "role or language (at least one), plus focus and difficulty, are required" });
    }

    const focusLabel =
      focus === "both"       ? "both Technical and HR"
      : focus === "technical"  ? "Technical only"
      : focus === "hr"         ? "HR / behavioral only"
      : "5 quick-fire mixed";

    const count = focus === "quick" ? 5 : 8;

    // Build the "who/what this interview is about" phrase depending on which
    // of role/language are present.
    let subjectLabel: string;
    if (role && language) {
      subjectLabel = `a ${difficulty} level ${role} candidate, with interview questions specifically testing their ${language} knowledge`;
    } else if (role) {
      subjectLabel = `a ${difficulty} level ${role} candidate`;
    } else {
      subjectLabel = `a ${difficulty} level candidate being tested specifically on ${language} knowledge`;
    }

    const prompt = `You are an expert interview coach. Generate exactly ${count} interview questions for ${subjectLabel}. Focus: ${focusLabel}.

Return ONLY a valid JSON array, no markdown, no explanation. Each item must have exactly these fields:
- "question": the interview question (string)
- "hint": a short coaching tip (string)
- "type": either "TECHNICAL" or "HR" (string)

Example:
[{"question":"...","hint":"...","type":"TECHNICAL"}]`;

    const response = await fetch(GROQ_CHAT_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        max_tokens: 2500,
        temperature: 0.7,
        messages: [
          {
            role: "system",
            content: "You are an expert interview coach. Always respond with valid JSON only. No markdown.",
          },
          { role: "user", content: prompt },
        ],
      }),
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error("Groq error:", errorText);
      throw new Error(`Groq error: ${response.status}`);
    }

    const data = await response.json();
    const rawText = data.choices?.[0]?.message?.content ?? "[]";
    const clean = rawText.replace(/```json|```/gi, "").trim();
    const startIdx = clean.indexOf("[");
    const endIdx = clean.lastIndexOf("]");
    const jsonStr = (startIdx !== -1 && endIdx !== -1) ? clean.substring(startIdx, endIdx + 1) : clean;
    const questions = JSON.parse(jsonStr);

    res.json({ questions });
  } catch (err) {
    console.error("GenerateQuestions error:", err);
    res.status(500).json({ error: "Failed to generate questions" });
  }
};