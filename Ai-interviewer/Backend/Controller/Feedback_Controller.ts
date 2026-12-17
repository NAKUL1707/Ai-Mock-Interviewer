import { Request, Response } from "express";
import prisma from "../DB/Prisma";
import { AuthRequest } from "../Middlewares/Auth_Middleware";
import { GROQ_CHAT_URL, GROQ_MODEL } from "../Config/Groq";

const GROQ_API_KEY = process.env.GROQ_API_KEY;

interface ScoredFeedback {
  score: number;
  improvement: string;
  idealAnswer: string;
}

const isScoredFeedback = (value: unknown): value is ScoredFeedback => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const feedback = value as Record<string, unknown>;
  return (
    typeof feedback.score === "number" &&
    Number.isFinite(feedback.score) &&
    feedback.score >= 0 &&
    feedback.score <= 10 &&
    typeof feedback.improvement === "string" &&
    typeof feedback.idealAnswer === "string"
  );
};

export const scoreFeedback = async (req: AuthRequest, res: Response) => {
  try {
    const { questions, answers, config, sessionId } = req.body;

    if (!questions || !answers || !config) {
      return res.status(400).json({ error: "questions, answers and config are required" });
    }

    const pairs = questions.map((q: any, i: number) => ({
      question: q.question,
      answer: answers[i] || "(skipped)",
    }));

    const prompt = `You are an expert interview coach. Score each answer for a ${config.difficulty} level ${config.role} interview.

Questions and answers:
${JSON.stringify(pairs, null, 2)}

Return ONLY a valid JSON object with a "feedbacks" array containing exactly ${questions.length} items. Each item must have:
- "score": number from 0 to 10 (one decimal allowed)
- "improvement": one specific coaching tip (max 15 words)
- "idealAnswer": one paragraph model answer (60-80 words, first person)

Example: {"feedbacks":[{"score":8.5,"improvement":"Use the STAR method more strictly.","idealAnswer":"I would describe the situation, explain my actions, and share the measurable result."}]}`;

    const response = await fetch(GROQ_CHAT_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        max_tokens: 3000,
        temperature: 0.3,
        response_format: { type: "json_object" },
        messages: [
          {
            role: "system",
            content: "You are an expert interview coach. Return valid JSON only, using an object with a feedbacks array. No markdown.",
          },
          { role: "user", content: prompt },
        ],
      }),
    });

    if (!response.ok) {
      const err = await response.text();
      console.error("Groq error:", err);
      throw new Error(`Groq error: ${response.status}`);
    }

    const data = await response.json();
    const rawText = data.choices?.[0]?.message?.content;
    if (typeof rawText !== "string") {
      throw new Error("Groq returned an empty feedback response");
    }

    const parsed: unknown = JSON.parse(rawText);
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed) ||
      !("feedbacks" in parsed) ||
      !Array.isArray(parsed.feedbacks)
    ) {
      throw new Error("Groq returned an invalid feedback response");
    }

    const feedbackItems: unknown[] = parsed.feedbacks;
    const feedbacks = feedbackItems.filter(isScoredFeedback);
    if (feedbacks.length !== questions.length || feedbackItems.length !== questions.length) {
      throw new Error("Groq returned an invalid number or shape of feedback items");
    }

    // save to DB if sessionId provided (and not already saved)
    if (sessionId) {
      const existingQuestions = await prisma.question.findMany({
        where: { sessionId },
      });

      if (existingQuestions.length === 0) {
        for (let i = 0; i < questions.length; i++) {
          const q = await prisma.question.create({
            data: {
              sessionId,
              question: questions[i].question,
              hint: questions[i].hint,
              type: questions[i].type,
              userAnswer: answers[i] || "",
            },
          });

          if (feedbacks[i]) {
            await prisma.feedback.create({
              data: {
                questionId: q.id,
                score: Number(feedbacks[i].score) || 0,
                improvement: feedbacks[i].improvement || "",
                idealAnswer: feedbacks[i].idealAnswer || "",
              },
            });
          }
        }

        // update session avg score
        const avg = feedbacks.reduce((sum: number, f: any) => sum + (Number(f.score) || 0), 0) / (feedbacks.length || 1);
        await prisma.session.update({
          where: { id: sessionId },
          data: { avgScore: Math.round(avg * 10) / 10 },
        });
      }
    }

    res.json({ feedbacks });
  } catch (err) {
    console.error("scoreFeedback error:", err);
    res.status(500).json({ error: "Failed to score feedback" });
  }
};

export const detailFeedback = async (req: AuthRequest, res: Response) => {
  try {
    const GROQ_API_KEY = process.env.GROQ_API_KEY;
    const { question, answer, config } = req.body;

    const prompt = `You are an expert interview coach. Analyze this ${config.difficulty} ${config.role} interview answer.

Question: "${question.question}"
Answer: "${answer || "(no answer provided)"}"

Return ONLY valid JSON with exactly these fields:
{
  "score": <number 0-10, one decimal>,
  "label": <"STRONG" if score>=8, "GOOD" if score>=6, "NEEDS WORK" if below 6>,
  "topic": <3-6 word topic label for this question>,
  "whatWorked": [<2-3 specific things done well, each max 20 words>],
  "improveThis": [<1-2 specific improvements, each max 20 words>],
  "idealAnswer": <one paragraph model answer, 80-120 words, in first person>
  
}`;

    const response = await fetch(GROQ_CHAT_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        max_tokens: 2000,
        temperature: 0.3,
        messages: [
          { role: "system", content: "You are an expert interview coach. Always respond with valid JSON only. No markdown." },
          { role: "user", content: prompt },
        ],
      }),
    });

    if (!response.ok) {
      const err = await response.text();
      console.error("Groq error:", err);
      throw new Error(`Groq error: ${response.status}`);
    }

    const data = await response.json();
    const rawText = data.choices?.[0]?.message?.content ?? "{}";
    const clean = rawText.replace(/```json|```/gi, "").trim();
    const startIdx = clean.indexOf("{");
    const endIdx = clean.lastIndexOf("}");
    const jsonStr = (startIdx !== -1 && endIdx !== -1) ? clean.substring(startIdx, endIdx + 1) : clean;
    const feedback = JSON.parse(jsonStr);

    res.json({ feedback });
  } catch (err) {
    console.error("detailFeedback error:", err);
    res.status(500).json({ error: "Failed to get detailed feedback" });
  }
};