import { readFile } from "node:fs/promises";
import path from "node:path";
import { env } from "./env";
import { HttpError } from "./types";

// ZCode sends requests to the Z.ai Coding Plan's Anthropic-compatible
// endpoint. This adapter calls that endpoint directly with the key ZCode
// stores, so no ZCode process runs per request.
const defaultBaseURL = "https://api.z.ai/api/anthropic";
export const defaultZcodeModel = "GLM-5.3-Flash";

export type ZcodeModel = { id: string; efforts: string[]; maxOutput?: number };
export type ZcodeProvider = {
  baseURL: string;
  apiKey: string;
  models: ZcodeModel[];
};

// Used when ZCode's config is missing, such as with ZCODE_API_KEY alone.
const fallbackModels: ZcodeModel[] = [
  { id: defaultZcodeModel, efforts: ["low", "high", "max"] },
];

export function zcodeConfigPath(): string {
  return (
    env.ZCODE_CONFIG_PATH ??
    path.join(env.HOME ?? "/tmp", ".zcode", "v2", "config.json")
  );
}

// Reread on every call, so a key changed in ZCode applies without a restart.
export async function loadZcodeProvider(): Promise<ZcodeProvider> {
  const saved = await readSavedProvider();
  const options = record(saved?.options);
  const apiKey =
    env.ZCODE_API_KEY ??
    (typeof options.apiKey === "string" ? options.apiKey : "");
  if (!apiKey)
    throw new HttpError(
      503,
      "provider_not_configured",
      "ZCode has no Z.ai Coding Plan API key. Set ZCODE_API_KEY or configure the provider in ZCode.",
    );
  const baseURL =
    env.ZCODE_BASE_URL ??
    (typeof options.baseURL === "string" && options.baseURL
      ? options.baseURL
      : defaultBaseURL);
  const models = saved ? imageModels(saved) : [];
  return {
    baseURL: baseURL.replace(/\/+$/, ""),
    apiKey,
    models: models.length > 0 ? models : fallbackModels,
  };
}

export async function listZcodeModels(): Promise<ZcodeModel[]> {
  const saved = await readSavedProvider();
  const models = saved ? imageModels(saved) : [];
  return models.length > 0 ? models : fallbackModels;
}

async function readSavedProvider(): Promise<Record<string, unknown> | null> {
  const text = await readFile(zcodeConfigPath(), "utf8").catch(() => null);
  if (text === null) return null;
  let config: unknown;
  try {
    config = JSON.parse(text);
  } catch {
    return null;
  }
  const saved = record(record(record(config).provider)[env.ZCODE_PROVIDER_ID]);
  if (Object.keys(saved).length === 0) return null;
  if (saved.enabled === false || saved.systemDisabledReason)
    throw new HttpError(
      503,
      "provider_not_configured",
      `ZCode provider ${env.ZCODE_PROVIDER_ID} is disabled`,
    );
  if (saved.kind !== undefined && saved.kind !== "anthropic")
    throw new HttpError(
      503,
      "provider_not_configured",
      `ZCode provider ${env.ZCODE_PROVIDER_ID} is not Anthropic-compatible`,
    );
  return saved;
}

function imageModels(saved: Record<string, unknown>): ZcodeModel[] {
  return Object.entries(record(saved.models)).flatMap(
    ([id, value]): ZcodeModel[] => {
      const entry = record(value);
      const input = record(entry.modalities).input;
      if (!Array.isArray(input) || !input.includes("image")) return [];
      if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(id)) return [];
      const variants = record(entry.reasoning).variants;
      const efforts = Array.isArray(variants)
        ? variants.filter(
            (effort): effort is string =>
              typeof effort === "string" &&
              /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(effort),
          )
        : [];
      const output = record(entry.limit).output;
      return [
        {
          id,
          efforts,
          maxOutput:
            typeof output === "number" && output > 0 ? output : undefined,
        },
      ];
    },
  );
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
