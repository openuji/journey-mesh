// The Localization domain: copy by its purpose, and its text in each Locale.
import { invalid } from "../errors.js";
import { required, type Id, type Labeled, type Table } from "./core.js";

export type ModelMessageMeta = Labeled & Readonly<{ defaultLocale?: Id }>;
export type ModelMessage = Labeled & Readonly<{ meta?: Id; locale?: Id; value?: string }>;
export type ModelLocale = Labeled & Readonly<{ code?: string }>;

export type LocalizationModel = Readonly<{
  messageMetas: Table<ModelMessageMeta>;
  messages: Table<ModelMessage>;
  locales: Table<ModelLocale>;
}>;

/** The text of a Message, or of a MessageMeta in its default Locale. */
export function resolveMessage(model: LocalizationModel, id: Id | undefined): string | undefined {
  if (id === undefined) return undefined;
  const meta = model.messageMetas.get(id);
  if (meta) return resolveMessageMeta(model, meta);
  const message = model.messages.get(id);
  if (!message) invalid(`Expected ${id} to be MessageMeta or Message`);
  if (message.value === undefined) invalid(`Missing ${id}.messageValue`);
  return message.value;
}

function resolveMessageMeta(model: LocalizationModel, meta: ModelMessageMeta): string {
  if (meta.defaultLocale === undefined) invalid(`Missing ${meta.id}.defaultLocale`);
  required(model.locales, meta.defaultLocale, "Locale");
  const messages = [...model.messages.values()].filter((message) => message.meta === meta.id && message.locale === meta.defaultLocale);
  if (messages.length !== 1) invalid(`Expected one Message for ${meta.id} and ${meta.defaultLocale}, found ${messages.length}`);
  if (messages[0].value === undefined) invalid(`Missing ${messages[0].id}.messageValue`);
  return messages[0].value;
}
