import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

const ALLOWED_EXERCISES = new Set(['squats', 'bicep_curls']);
const ALLOWED_CUES = new Set([
  'good_rep',
  'go_lower',
  'back_straight',
  'stand_tall',
  'curl_higher',
  'elbow_sway',
  'full_extension',
  'visibility_low',
  'no_person',
]);
const FORBIDDEN_MEDIA_KEYS = new Set([
  'video',
  'image',
  'frame',
  'frames',
  'landmarks',
  'pose',
  'dataUrl',
  'base64',
  'blob',
]);

interface SanitizedPayload {
  exercise: 'squats' | 'bicep_curls';
  durationSec: number;
  totalReps: number;
  cleanReps: number;
  avgMinAngle: number;
  avgMaxAngle: number;
  overallMinAngle: number;
  overallMaxAngle: number;
  avgSecondaryAngle: number;
  peakSecondaryAngle: number;
  avgRepDurationSec: number;
  issueCounts: Record<string, number>;
}

function toFiniteBounded(value: unknown, min: number, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  return Math.max(min, Math.min(max, Number(value.toFixed(2))));
}

function sanitizeCoachingPayload(body: unknown): { data?: SanitizedPayload; error?: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Expected a JSON object containing numeric session metrics.' };
  }

  const record = body as Record<string, unknown>;

  for (const key of Object.keys(record)) {
    if (FORBIDDEN_MEDIA_KEYS.has(key)) {
      return {
        error: `Field "${key}" is rejected. FormCoach only accepts numeric session summaries, never video or landmark frames.`,
      };
    }
  }

  const exercise = record.exercise;
  if (typeof exercise !== 'string' || !ALLOWED_EXERCISES.has(exercise)) {
    return { error: 'exercise must be "squats" or "bicep_curls".' };
  }

  const durationSec = toFiniteBounded(record.durationSec, 0, 7200);
  const totalReps = toFiniteBounded(record.totalReps, 0, 1000);
  const cleanReps = toFiniteBounded(record.cleanReps, 0, 1000);
  const avgMinAngle = toFiniteBounded(record.avgMinAngle, 0, 180);
  const avgMaxAngle = toFiniteBounded(record.avgMaxAngle, 0, 180);
  const overallMinAngle = toFiniteBounded(record.overallMinAngle, 0, 180);
  const overallMaxAngle = toFiniteBounded(record.overallMaxAngle, 0, 180);
  const avgSecondaryAngle = toFiniteBounded(record.avgSecondaryAngle, 0, 180);
  const peakSecondaryAngle = toFiniteBounded(record.peakSecondaryAngle, 0, 180);
  const avgRepDurationSec = toFiniteBounded(record.avgRepDurationSec, 0, 120);

  if (
    durationSec === null ||
    totalReps === null ||
    cleanReps === null ||
    avgMinAngle === null ||
    avgMaxAngle === null ||
    overallMinAngle === null ||
    overallMaxAngle === null ||
    avgSecondaryAngle === null ||
    peakSecondaryAngle === null ||
    avgRepDurationSec === null
  ) {
    return { error: 'All numeric session summary fields must be valid finite numbers.' };
  }

  const issueCounts: Record<string, number> = {};
  if (record.issueCounts && typeof record.issueCounts === 'object' && !Array.isArray(record.issueCounts)) {
    for (const [key, val] of Object.entries(record.issueCounts as Record<string, unknown>)) {
      if (!ALLOWED_CUES.has(key)) continue;
      const count = toFiniteBounded(val, 0, 1000);
      if (count !== null && count > 0) {
        issueCounts[key] = Math.round(count);
      }
    }
  }

  return {
    data: {
      exercise: exercise as 'squats' | 'bicep_curls',
      durationSec,
      totalReps: Math.round(totalReps),
      cleanReps: Math.min(Math.round(cleanReps), Math.round(totalReps)),
      avgMinAngle,
      avgMaxAngle,
      overallMinAngle,
      overallMaxAngle,
      avgSecondaryAngle,
      peakSecondaryAngle,
      avgRepDurationSec,
      issueCounts,
    },
  };
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

async function startServer() {
  const app = express();

  // Enforce strict payload size cap so video/image data can never be uploaded.
  app.use(express.json({ limit: '16kb' }));

  // Serve MediaPipe WASM runtime files matching the installed @mediapipe/tasks-vision package.
  const devWasmDir = path.resolve(__dirname, 'node_modules/@mediapipe/tasks-vision/wasm');
  const distWasmDir = path.resolve(__dirname, 'dist/mediapipe/wasm');
  const wasmDir = isProduction && fs.existsSync(distWasmDir) ? distWasmDir : devWasmDir;
  if (fs.existsSync(wasmDir)) {
    app.use('/mediapipe/wasm', express.static(wasmDir, { maxAge: '7d' }));
  }

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'formcoach' });
  });

  app.post('/api/coaching-tips', async (req: Request, res: Response) => {
    const { data, error } = sanitizeCoachingPayload(req.body);
    if (error || !data) {
      res.status(400).json({ error: error ?? 'Invalid session summary payload.' });
      return;
    }

    const ai = getGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'Coaching tips require a configured GEMINI_API_KEY on the server. Add it in Settings > Secrets and try again.',
      });
      return;
    }

    const exerciseName = data.exercise === 'squats' ? 'Squats' : 'Bicep Curls';
    const primaryMetric = data.exercise === 'squats' ? 'knee angle (target bottom ≤ 105°, standing ≥ 155°)' : 'elbow angle (target peak curl ≤ 55°, extended ≥ 150°)';
    const secondaryMetric = data.exercise === 'squats' ? 'torso lean from vertical (warn > 38°)' : 'upper-arm sway from torso (warn > 28°)';

    const prompt = [
      `Exercise: ${exerciseName}`,
      `Duration: ${data.durationSec}s`,
      `Completed reps: ${data.totalReps} (clean-form reps: ${data.cleanReps})`,
      `Average rep duration: ${data.avgRepDurationSec}s`,
      `Primary joint (${primaryMetric}): avg min ${data.avgMinAngle}°, avg max ${data.avgMaxAngle}°, overall range ${data.overallMinAngle}°–${data.overallMaxAngle}°`,
      `Secondary posture (${secondaryMetric}): avg ${data.avgSecondaryAngle}°, peak ${data.peakSecondaryAngle}°`,
      `Form cue counts: ${Object.keys(data.issueCounts).length > 0 ? JSON.stringify(data.issueCounts) : 'none recorded'}`,
    ].join('\n');

    try {
      const interaction = await ai.interactions.create({
        model: 'gemini-helium',
        store: false,
        system_instruction:
          'You are FormCoach, a concise, encouraging strength-training form coach. ' +
          'You receive ONLY numeric exercise summary metrics (never video). ' +
          'Respond strictly in JSON matching the schema. Keep the summary to 1-2 sentences, ' +
          'provide 3 short actionable coaching tips grounded directly in the numbers provided, ' +
          'and pick one crisp focus cue for the next set. Avoid medical diagnosis or injury treatment advice; ' +
          'if metrics show zero reps, gently suggest setup checks (camera framing, lighting, or full-rep range).',
        input: prompt,
        generation_config: {
          thinking_level: 'low',
        },
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              summary: {
                type: 'string',
                description: 'Brief 1-2 sentence encouraging recap tied to the numeric metrics.',
              },
              tips: {
                type: 'array',
                items: { type: 'string' },
                description: 'Exactly 3 short, specific coaching tips referencing the observed angles or cues.',
              },
              nextFocus: {
                type: 'string',
                description: 'One short actionable cue to keep in mind for the next set (under 12 words).',
              },
            },
            required: ['summary', 'tips', 'nextFocus'],
          },
        },
      });

      const raw = interaction.output_text?.trim();
      if (!raw) {
        res.status(502).json({ error: 'The coaching model returned an empty response. Please try again.' });
        return;
      }

      const parsed = JSON.parse(raw) as { summary?: unknown; tips?: unknown; nextFocus?: unknown };
      const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
      const tips = Array.isArray(parsed.tips)
        ? parsed.tips.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).slice(0, 4)
        : [];
      const nextFocus = typeof parsed.nextFocus === 'string' ? parsed.nextFocus.trim() : '';

      if (!summary || tips.length === 0) {
        res.status(502).json({ error: 'Received an incomplete coaching summary. Please try again.' });
        return;
      }

      res.json({
        summary,
        tips,
        nextFocus,
        generatedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      const status =
        err && typeof err === 'object' && 'status' in err && typeof err.status === 'number'
          ? err.status
          : 500;
      const message =
        err instanceof Error ? err.message : 'Unable to generate coaching tips right now.';

      if (status === 401 || status === 403) {
        res.status(status).json({
          error: 'Check your GEMINI_API_KEY configuration in Settings > Secrets and try again.',
        });
        return;
      }
      if (status === 429) {
        res.status(429).json({
          error: 'Rate limit reached while generating coaching tips. Wait a moment and try again.',
        });
        return;
      }
      res.status(502).json({
        error: `Coaching tips request failed: ${message}`,
      });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FormCoach server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start FormCoach server:', err);
  process.exit(1);
});
