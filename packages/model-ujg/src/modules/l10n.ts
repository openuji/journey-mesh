// The Localization domain: copy by its purpose, and its text in each Locale.
import type { Id, Labeled, Table } from "./core.js";

export type ModelMessageMeta = Labeled & Readonly<{ defaultLocale?: Id }>;
export type ModelMessage = Labeled & Readonly<{ meta?: Id; locale?: Id; value?: string }>;
export type ModelLocale = Labeled & Readonly<{ code?: string }>;

export type LocalizationModel = Readonly<{
  messageMetas: Table<ModelMessageMeta>;
  messages: Table<ModelMessage>;
  locales: Table<ModelLocale>;
}>;
