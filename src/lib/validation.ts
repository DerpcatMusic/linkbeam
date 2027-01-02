import { z } from "zod";
import { BUTTON_STYLES, PAGE_BACKGROUND_STYLES } from "@lib/page-style";
import { platformLabels } from "@lib/types";

const isrcPattern = /^[A-Za-z]{2}[A-Za-z0-9]{3}\d{7}$/;

export const importInputSchema = z
  .string()
  .min(1)
  .refine((value) => {
    const trimmed = value.trim();
    if (isrcPattern.test(trimmed.replace(/[^A-Za-z0-9]/g, ""))) return true;
    try {
      new URL(trimmed);
      return true;
    } catch {
      return false;
    }
  }, "Import input must be a URL or ISRC.");

export const importBodySchema = z.object({
  trackId: z.string().optional(),
  importInput: importInputSchema.optional(),
  sourceUrl: importInputSchema.optional(),
  isrc: z.string().optional(),
  title: z.string().optional(),
  artistName: z.string().optional(),
  artistNames: z.array(z.string()).optional(),
  artworkUrl: z.url().optional(),
  releaseAt: z.string().optional()
}).refine((data) => Boolean(data.importInput || data.sourceUrl), {
  message: "Import input is required.",
  path: ["importInput"]
});

export const destinationsSchema = z.object(
  Object.fromEntries(Object.keys(platformLabels).map((key) => [key, z.url().or(z.literal("")).optional()]))
);

export const linkBodySchema = z.object({
  linkName: z.string().min(1),
  slug: z.string().min(1),
  trackId: z.string().min(1),
  mode: z.enum(["presave", "live"]),
  destinations: destinationsSchema,
  viewEventName: z.enum(["PageView", "ViewContent"]).optional(),
  clickEventName: z.enum(["ViewContent", "Lead", "Stream_Click"]).nullable().optional(),
  learningClickEventName: z.enum(["ViewContent", "Lead", "Stream_Click"]).nullable().optional(),
  spotifyOpenBehavior: z.enum(["web", "playlist_context", "app_first"]).optional(),
  spotifyContextUrl: z.url().or(z.literal("")).nullable().optional(),
  status: z.enum(["draft", "published", "archived"]).optional(),
  releaseKey: z.string().nullable().optional(),
  upc: z.string().nullable().optional(),
  releaseAt: z.string().nullable().optional(),
  pageBackgroundStyle: z.enum(PAGE_BACKGROUND_STYLES).optional(),
  buttonStyle: z.enum(BUTTON_STYLES).optional(),
  pageStyleOptions: z.record(z.string(), z.unknown()).optional(),
  previewAudioUrl: z.url().or(z.literal("")).nullable().optional(),
  geoRoutingJson: z.string().nullable().optional(),
  oauthPresaveEnabled: z.boolean().optional(),
  spotifyTrackUri: z.string().max(160).nullable().optional()
}).refine((data) => !data.learningClickEventName || data.learningClickEventName !== data.clickEventName, {
  message: "Learning event must differ from the primary click event.",
  path: ["learningClickEventName"]
});

export const upsertReleaseBodySchema = z.object({
  releaseKey: z.string().min(1),
  slug: z.string().min(1),
  linkName: z.string().min(1).optional(),
  upc: z.string().nullable().optional(),
  isrc: z.string().nullable().optional(),
  title: z.string().min(1),
  artistName: z.string().min(1),
  artistNames: z.array(z.string()).optional(),
  artworkUrl: z.url().nullable().optional(),
  releaseAt: z.string().nullable().optional(),
  mode: z.enum(["presave", "live"]).default("presave"),
  status: z.enum(["draft", "published", "archived"]).default("published"),
  spotifyOpenBehavior: z.enum(["web", "playlist_context", "app_first"]).optional(),
  destinations: destinationsSchema.default({})
});

export const subscribeBodySchema = z.object({
  linkId: z.string().min(1),
  email: z.email(),
  website: z.string().optional()
});

export const settingsBodySchema = z.object({
  metaPixelId: z.string().optional(),
  metaApiVersion: z.string().regex(/^v\d+\.\d+$/, "Meta API version must look like v23.0.").or(z.literal("")).optional(),
  metaTestEventCode: z.string().optional(),
  metaAdAccountId: z.string().optional(),
  tiktokPixelId: z.string().optional(),
  ga4MeasurementId: z.string().optional()
}).strict();

const onboardingStepIds = [
  "welcome",
  "resources",
  "secrets",
  "database",
  "auth",
  "first-link",
  "pixel",
  "complete"
] as const;

export const onboardingBodySchema = z.object({
  step: z.enum(onboardingStepIds).optional(),
  completed: z.boolean().optional(),
  skipStep: z.enum(onboardingStepIds).optional(),
  skipWizard: z.boolean().optional()
});
